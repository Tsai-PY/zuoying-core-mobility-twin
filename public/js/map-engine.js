/**
 * 左營核心區公共運輸即時位置系統 — v6.0 建築白模光影 × 精簡三運具模式
 *
 * 遵循專家白模修正指令：
 * 1. 建築白模視覺：屋頂/立面明暗分離（高對比方向日光）、建築輪廓線、地面 AO 偏移陰影、依建物高度分層透明度。
 * 2. 夜間降藍去飽和：改採低飽和深石墨／黑曜石色階，搭配 GPU 建築窗光點（baimo-window-lights.geojson）與微發光輪廓線。
 * 3. 高雄巨蛋精確橢圓穹頂：採用 Half-Edge 精確多邊形與 44 邊平滑橢圓穹頂分層（baimo-buildings.geojson，僅 233 KB）。
 * 4. 3D 建物預設開啟＋自動傾角：開圖與開啟 3D 時自動傾斜鏡頭（pitch >= 46°–50°），避免俯視扁平色塊感。
 * 5. 柔和羽化區塊邊界：博愛路 ±800m × 大順—新莊仔區塊外緣改採多層漸層羽化遮罩，消除生硬矩形切邊。
 * 6. 路線線條手動開關（預設關閉），移除干擾視線的 DTM 等高線按鈕（保留底層檔案）；三運具標記永遠置頂不被建物遮擋。
 */
(function () {
  const CLUSTER_ZOOM_THRESHOLD = 13.4;

  function distLocal(a, b) {
    return Math.hypot((b[0] - a[0]) * 102650, (b[1] - a[1]) * 110742);
  }

  function samplePolylinePoint(coords, t) {
    if (!coords || coords.length < 2) return null;
    const clamped = ((t % 1) + 1) % 1;
    const cum = [0];
    for (let i = 0; i < coords.length - 1; i++) {
      cum.push(cum[i] + distLocal(coords[i], coords[i + 1]));
    }
    const total = cum[cum.length - 1] || 1;
    const d = clamped * total;
    for (let i = 0; i < cum.length - 1; i++) {
      if (d <= cum[i + 1] || i === cum.length - 2) {
        const seg = cum[i + 1] - cum[i] || 1;
        const r = (d - cum[i]) / seg;
        return [
          coords[i][0] + (coords[i + 1][0] - coords[i][0]) * r,
          coords[i][1] + (coords[i + 1][1] - coords[i][1]) * r,
        ];
      }
    }
    return coords[coords.length - 1];
  }

  const BOAI_BLOCK_BOUNDS = [120.2952, 22.6566, 120.3108, 22.6718]; // [minLng, minLat, maxLng, maxLat]

  /** 純平面雙底圖 Inline Style（僅載入博愛±800m區塊內圖磚，區塊外以遮罩完全不顯示） */
  function createFlatInlineStyle(initialTheme) {
    const isLight = initialTheme === 'light';
    return {
      version: 8,
      sources: {
        'basemap-dark': {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          bounds: BOAI_BLOCK_BOUNDS,
          maxzoom: 16,
        },
        'basemap-light': {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          bounds: BOAI_BLOCK_BOUNDS,
          maxzoom: 16,
        },
      },
      light: isLight
        ? { anchor: 'viewport', color: '#fffbf0', intensity: 0.78, position: [1.5, 225, 28] }
        : { anchor: 'viewport', color: '#cbd5e1', intensity: 0.42, position: [1.4, 210, 38] },
      layers: [
        {
          id: 'bg-canvas',
          type: 'background',
          paint: { 'background-color': isLight ? '#e5e9f0' : '#0b0f17' },
        },
        {
          id: 'lyr-basemap-dark',
          type: 'raster',
          source: 'basemap-dark',
          layout: { visibility: isLight ? 'none' : 'visible' },
          paint: {
            'raster-fade-duration': 100,
            'raster-contrast': 0.16,
            'raster-brightness-min': 0.06,
            'raster-saturation': -0.25,
          },
        },
        {
          id: 'lyr-basemap-light',
          type: 'raster',
          source: 'basemap-light',
          layout: { visibility: isLight ? 'visible' : 'none' },
          paint: {
            'raster-fade-duration': 100,
            'raster-contrast': 0.18,
            'raster-brightness-max': 0.96,
            'raster-saturation': -0.15,
          },
        },
      ],
    };
  }

  class BoaiCoreMapEngine {
    constructor({ onSelect, onCameraChange, onProgress, onReady }) {
      this.onSelect = onSelect;
      this.onCameraChange = onCameraChange;
      this.onProgress = onProgress;
      this.onReady = onReady;

      this.engine = 'maplibre';
      this.theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
      this.staticGis = null;
      this.snapshot = null;
      this.selectedKey = null;
      this.followingKey = null;
      this.orbitActive = false;

      // v6.4 方案 B：公車／輕軌／捷運／YouBike 預設開啟；停車空位與 VD 車流預設關閉（可一鍵開關免畫面雜亂）
      this.layers = {
        buses: true,
        lrt: true,
        mrt: true,
        bikes: true,
        parking: false,
        vd: false,
        buildings: true,
        routes: false,
      };

      this.map = null;
      this.mapReady = false;
      this.routeLookup = new Map();
      this.vehicleMarkers = new Map();    // 公車 & 輕軌即時標記（放大顯示，縮小時由 GPU 叢集取代）
      this.lrtStationMarkers = new Map(); // 輕軌 C22–C24 到站看板（TDX 無輕軌 GPS 時顯示真實看板）
      this.mrtMarkers = new Map();        // 捷運 R14 / R13 固定車站看板標記（不移動）
      this.bikeMarkers = new Map();       // YouBike 2.0 橘黃色站點與可借／可還標記
      this.parkingMarkers = new Map();    // 路外停車場空位標記（預設關閉）
      this.vdMarkers = new Map();         // VD 車流偵測標記（預設關閉）
      this.gmap = null;
      this.gMarkers = [];
      this.initStartMs = performance.now();
      this.lastClusterSync = 0;
    }

    init(staticGis, buildingsPromise = null) {
      this.initStartMs = performance.now();
      this.staticGis = staticGis;
      this.buildingsPromise = buildingsPromise;
      this.windowLightsLoaded = false;
      this.routeLookup.clear();
      for (const r of staticGis.busRoutes || []) {
        this.routeLookup.set(r.routeId, r.coords);
        this.routeLookup.set(r.routeName, r.coords);
      }
      this.klrtCoords = staticGis.klrtTrack?.features?.[0]?.geometry?.coordinates || [];

      this.onProgress?.(40, '初始化底圖與 3D 白模…');
      this.initMapLibre();
      this.startAnimationLoop();
    }

    initMapLibre() {
      const container = document.getElementById('maplibreContainer');
      if (!window.maplibregl || !container) return;

      const preset01 = this.staticGis.presets[0];
      const b = this.staticGis.bounds;
      // 放寬縮小與旋轉空間（minZoom: 12.6），讓筆電／iPad／手機都能完整看見整個博愛路 ±800m × 大順—新莊仔區塊
      const maxBounds = [
        [b.minLng - 0.015, b.minLat - 0.012],
        [b.maxLng + 0.015, b.maxLat + 0.012],
      ];

      this.map = new window.maplibregl.Map({
        container,
        style: createFlatInlineStyle(this.theme),
        center: preset01.center,
        zoom: preset01.zoom,
        pitch: preset01.pitch,
        bearing: preset01.bearing,
        minZoom: 12.6,
        maxPitch: 68,
        maxBounds,
        antialias: window.innerWidth > 640,
        attributionControl: false,
        fadeDuration: 80,
      });

      this.map.on('style.load', () => {
        if (this.mapReady) return;
        this.onProgress?.(78, '載入博愛±800m 區塊底圖與三運具標記…');
        this.addOutsideBlockMask();
        this.addRouteLayers();
        this.addBuildingLayers();
        this.addTransitClusterLayers();
        this.mapReady = true;

        // 預設初始鏡頭自動框住整個「大順—新莊仔 × 博愛 ±800m」區塊，確保開圖即完整可見
        this.fitWholeBlock(false);

        requestAnimationFrame(() => {
          const elapsedMs = Math.round(performance.now() - this.initStartMs);
          this.onProgress?.(100, `就緒 (${(elapsedMs / 1000).toFixed(2)}s)`);
          this.onReady?.({ mapReadyMs: elapsedMs });
          if (this.snapshot) this.updateSnapshot(this.snapshot);
        });
      });

      this.map.on('move', () => {
        const c = this.map.getCenter();
        this.onCameraChange?.({ lng: c.lng, lat: c.lat, zoom: this.map.getZoom() });
      });

      this.map.on('zoom', () => {
        this.updateZoomClusteringVisibility();
      });

      this.map.on('dragstart', () => {
        this.orbitActive = false;
        if (this.followingKey) {
          this.followingKey = null;
          this.onCameraChange?.({ followStopped: true });
        }
      });
    }

    getBuildingColors(isLight, tier = 'tall') {
      const h = ['coalesce', ['get', 'h'], 12];
      if (tier === 'landmark') {
        return isLight
          ? ['interpolate', ['linear'], h, 8, '#f1f5f9', 24, '#f8fafc', 42, '#ffffff', 76, '#e2e8f0']
          : ['interpolate', ['linear'], h, 8, '#232a36', 24, '#2d3646', 42, '#3a4659', 76, '#475569'];
      }
      if (tier === 'detail') {
        return isLight
          ? ['interpolate', ['linear'], h, 4, '#dde3ec', 14, '#e5eaf2', 23, '#edf1f7']
          : ['interpolate', ['linear'], h, 4, '#161b24', 14, '#1c222e', 23, '#222a38'];
      }
      return isLight
        ? ['interpolate', ['linear'], h, 24, '#eef2f6', 50, '#f8fafc', 120, '#e2e8f0']
        : ['interpolate', ['linear'], h, 24, '#1e2430', 50, '#283140', 120, '#364152'];
    }

    /** 柔和羽化邊界遮罩：在博愛路 ±800m × 大順—新莊仔區塊外緣建立多層漸層過渡，消除生硬矩形切邊 */
    addOutsideBlockMask() {
      const isLight = this.theme === 'light';
      const bgColor = isLight ? '#e5e9f0' : '#0b0f17';
      const b = this.staticGis.bounds;
      const makeRectCCW = (minLng, minLat, maxLng, maxLat) => [
        [minLng, minLat],
        [maxLng, minLat],
        [maxLng, maxLat],
        [minLng, maxLat],
        [minLng, minLat],
      ];
      const makeRectCW = (minLng, minLat, maxLng, maxLat) => [
        [minLng, minLat],
        [minLng, maxLat],
        [maxLng, maxLat],
        [maxLng, minLat],
        [minLng, minLat],
      ];

      // 多層漸層羽化帶（由內向外逐步淡出至背景色，避免生硬切邊）
      const rings = [
        { id: 'lyr-feather-1', padIn: -0.0005, padOut: 0.0, opacity: 0.22 },
        { id: 'lyr-feather-2', padIn: 0.0, padOut: 0.00045, opacity: 0.55 },
        { id: 'lyr-feather-3', padIn: 0.00045, padOut: 0.00095, opacity: 0.84 },
      ];
      for (const r of rings) {
        const outer = makeRectCCW(b.minLng - r.padOut, b.minLat - r.padOut, b.maxLng + r.padOut, b.maxLat + r.padOut);
        const hole = makeRectCW(b.minLng - r.padIn, b.minLat - r.padIn, b.maxLng + r.padIn, b.maxLat + r.padIn);
        this.map.addSource(`src-${r.id}`, {
          type: 'geojson',
          data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [outer, hole] } },
        });
        this.map.addLayer({
          id: r.id,
          type: 'fill',
          source: `src-${r.id}`,
          paint: { 'fill-color': bgColor, 'fill-opacity': r.opacity },
        });
      }

      // 最外層完全遮罩（隱藏核心區塊外的多餘地圖）
      const worldOuter = makeRectCCW(119.5, 21.8, 121.2, 23.5);
      const outerHole = makeRectCW(b.minLng - 0.00095, b.minLat - 0.00095, b.maxLng + 0.00095, b.maxLat + 0.00095);
      this.map.addSource('src-outside-mask', {
        type: 'geojson',
        data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [worldOuter, outerHole] } },
      });
      this.map.addLayer({
        id: 'lyr-outside-mask',
        type: 'fill',
        source: 'src-outside-mask',
        paint: { 'fill-color': bgColor, 'fill-opacity': 1 },
      });

      // 低干擾虛線範圍參考框
      const exactFrame = makeRectCW(b.minLng, b.minLat, b.maxLng, b.maxLat);
      this.map.addSource('src-block-frame', {
        type: 'geojson',
        data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: exactFrame } },
      });
      this.map.addLayer({
        id: 'lyr-block-frame',
        type: 'line',
        source: 'src-block-frame',
        paint: {
          'line-color': isLight ? '#64748b' : '#475569',
          'line-width': 1.2,
          'line-dasharray': [4, 3],
          'line-opacity': 0.45,
        },
      });
    }

    /** 依裝置尺寸自動完整框住整個「大順路—新莊仔路 × 博愛路 ±800m」區塊，並保持 3D 立體傾角 */
    fitWholeBlock(animate = true) {
      if (!this.map || !this.staticGis) return;
      const b = this.staticGis.bounds;
      const w = window.innerWidth;
      const padding =
        w <= 640
          ? { top: 72, bottom: 88, left: 14, right: 14 }
          : w <= 1024
            ? { top: 78, bottom: 86, left: 196, right: 64 }
            : { top: 80, bottom: 88, left: 208, right: 76 };
      this.map.fitBounds(
        [
          [b.minLng, b.minLat],
          [b.maxLng, b.maxLat],
        ],
        { padding, pitch: this.layers.buildings ? 46 : 24, bearing: -8, duration: animate ? 700 : 0 }
      );
    }

    /** 真實 OSM 路線線條圖層（公車 / 環狀輕軌 / 捷運紅線；預設關閉，可由進階圖層手動開啟） */
    addRouteLayers() {
      const vis = this.layers.routes ? 'visible' : 'none';
      const busFeatures = (this.staticGis.busRoutes || []).map((r) => ({
        type: 'Feature',
        properties: { name: r.routeName, kind: 'bus' },
        geometry: { type: 'LineString', coordinates: r.coords },
      }));
      const klrtFeatures = this.staticGis.klrtTrack?.features || [];
      const mrtFeatures = this.staticGis.mrtTrack?.features || [];

      this.map.addSource('src-routes-bus', { type: 'geojson', data: { type: 'FeatureCollection', features: busFeatures } });
      this.map.addSource('src-routes-klrt', { type: 'geojson', data: { type: 'FeatureCollection', features: klrtFeatures } });
      this.map.addSource('src-routes-mrt', { type: 'geojson', data: { type: 'FeatureCollection', features: mrtFeatures } });

      this.map.addLayer({
        id: 'lyr-routes-bus',
        type: 'line',
        source: 'src-routes-bus',
        layout: { visibility: vis, 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#0ea5e9', 'line-width': 2.2, 'line-opacity': 0.65 },
      });
      this.map.addLayer({
        id: 'lyr-routes-klrt',
        type: 'line',
        source: 'src-routes-klrt',
        layout: { visibility: vis, 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#10b981', 'line-width': 3.2, 'line-opacity': 0.85 },
      });
      this.map.addLayer({
        id: 'lyr-routes-mrt',
        type: 'line',
        source: 'src-routes-mrt',
        layout: { visibility: vis, 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#f43f5e', 'line-width': 3.2, 'line-dasharray': [4, 2], 'line-opacity': 0.82 },
      });
    }

    /** 延遲載入夜間窗光點（日間完全不下載 88KB 檔案，夜間才於首屏後載入） */
    ensureWindowLightsLoaded() {
      if (this.windowLightsLoaded || !this.map || !this.mapReady) return;
      this.windowLightsLoaded = true;
      fetch('./data/baimo-window-lights.geojson')
        .then((r) => (r.ok ? r.json() : null))
        .then((geo) => {
          if (geo && this.map?.getSource('baimo-window-lights')) {
            this.map.getSource('baimo-window-lights').setData(geo);
          }
        })
        .catch(() => {});
    }

    /** 建築白模 3D 建物圖層（預載 GeoJSON 零重複請求 + AO 陰影 + 精確多邊形/巨蛋橢圓穹頂 + 夜間延遲載入 GPU 窗光點） */
    addBuildingLayers() {
      const isLight = this.theme === 'light';
      const isMobile = window.innerWidth <= 640;
      const vis = this.layers.buildings ? 'visible' : 'none';
      const nightLightVis = !isLight && this.layers.buildings ? 'visible' : 'none';
      const bH = ['coalesce', ['get', 'h'], 12];
      const emptyFC = { type: 'FeatureCollection', features: [] };

      this.map.addSource('baimo-buildings', { type: 'geojson', data: this.buildingsPromise ? emptyFC : './data/baimo-buildings.geojson' });
      this.map.addSource('baimo-window-lights', { type: 'geojson', data: emptyFC });

      if (this.buildingsPromise) {
        this.buildingsPromise.then((geo) => {
          if (geo && this.map?.getSource('baimo-buildings')) {
            this.map.getSource('baimo-buildings').setData(geo);
          } else if (this.map?.getSource('baimo-buildings')) {
            this.map.getSource('baimo-buildings').setData('./data/baimo-buildings.geojson');
          }
        });
      }
      if (!isLight && this.layers.buildings) {
        setTimeout(() => this.ensureWindowLightsLoaded(), 120);
      }

      // 0. 地面環境光遮蔽與偏移陰影 (AO / Drop Shadow)
      this.map.addLayer({
        id: 'baimo-ao-shadow',
        type: 'fill',
        source: 'baimo-buildings',
        minzoom: 12.6,
        layout: { visibility: vis },
        paint: {
          'fill-color': isLight ? '#334155' : '#000000',
          'fill-opacity': isLight ? 0.22 : 0.48,
          'fill-translate': [3.5, 4.5],
          'fill-translate-anchor': 'viewport',
        },
      });

      // 1. 高雄巨蛋橢圓穹頂／漢神巨蛋地標 (lm == 1)
      this.map.addLayer({
        id: 'baimo-buildings-landmark',
        type: 'fill-extrusion',
        source: 'baimo-buildings',
        minzoom: 12.6,
        filter: ['==', ['get', 'lm'], 1],
        layout: { visibility: vis },
        paint: {
          'fill-extrusion-color': this.getBuildingColors(isLight, 'landmark'),
          'fill-extrusion-height': bH,
          'fill-extrusion-base': 0,
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity': isLight ? 0.96 : 0.93,
        },
      });

      // 2. 周邊白模高樓 (>= 24m，高不透明度強化天際線層次)
      this.map.addLayer({
        id: 'baimo-buildings-tall',
        type: 'fill-extrusion',
        source: 'baimo-buildings',
        minzoom: 12.6,
        filter: ['all', ['!=', ['get', 'lm'], 1], ['>=', bH, 24]],
        layout: { visibility: vis },
        paint: {
          'fill-extrusion-color': this.getBuildingColors(isLight, 'tall'),
          'fill-extrusion-height': bH,
          'fill-extrusion-base': 0,
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity': isLight ? 0.92 : 0.90,
        },
      });

      // 3. 周邊白模中低層街區建物 (< 24m，較低透明度讓地標與路網更易讀)
      this.map.addLayer({
        id: 'baimo-buildings-detail',
        type: 'fill-extrusion',
        source: 'baimo-buildings',
        minzoom: isMobile ? 14.5 : 13.4,
        filter: isMobile
          ? ['all', ['!=', ['get', 'lm'], 1], ['>=', bH, 10], ['<', bH, 24]]
          : ['all', ['!=', ['get', 'lm'], 1], ['<', bH, 24]],
        layout: { visibility: vis },
        paint: {
          'fill-extrusion-color': this.getBuildingColors(isLight, 'detail'),
          'fill-extrusion-height': bH,
          'fill-extrusion-base': 0,
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity': isLight ? 0.78 : 0.76,
        },
      });

      // 4. 夜間 GPU 建築窗光點（僅夜間且開啟 3D 建物時顯示；已依專家意見移除藍色建物輪廓線，只保留建物面與陰影）
      this.map.addLayer({
        id: 'baimo-window-lights',
        type: 'circle',
        source: 'baimo-window-lights',
        minzoom: 13.4,
        layout: { visibility: nightLightVis },
        paint: {
          'circle-color': ['case', ['==', ['get', 'k'], 'c'], '#7dd3fc', '#fde68a'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13.4, 1.3, 16.5, 2.5],
          'circle-opacity': 0.80,
          'circle-blur': 0.35,
        },
      });
    }

    /** 縮小地圖時的 GPU 三運具聚合圓球（zoom < 14.3 自動啟用聚合，點擊自動放大展開） */
    addTransitClusterLayers() {
      this.map.addSource('src-transit-cluster', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        cluster: true,
        clusterMaxZoom: 15,
        clusterRadius: 48,
      });

      this.map.addLayer({
        id: 'lyr-transit-cluster',
        type: 'circle',
        source: 'src-transit-cluster',
        maxzoom: CLUSTER_ZOOM_THRESHOLD,
        paint: {
          'circle-color': ['case', ['has', 'point_count'], '#0ea5e9', ['get', 'color']],
          'circle-radius': ['case', ['has', 'point_count'], ['step', ['get', 'point_count'], 16, 6, 22], 9],
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.95,
        },
      });

      this.map.on('mouseenter', 'lyr-transit-cluster', () => {
        this.map.getCanvas().style.cursor = 'pointer';
      });
      this.map.on('mouseleave', 'lyr-transit-cluster', () => {
        this.map.getCanvas().style.cursor = '';
      });
      this.map.on('click', 'lyr-transit-cluster', (e) => {
        const f = e.features?.[0];
        if (!f) return;
        if (f.properties.cluster) {
          this.flyTo(f.geometry.coordinates[0], f.geometry.coordinates[1], CLUSTER_ZOOM_THRESHOLD + 0.8, 52);
        } else {
          this.selectEntity(f.properties.entityType, f.properties.id, true);
        }
      });
    }

    updateZoomClusteringVisibility() {
      if (!this.map) return;
      const showIndividual = this.map.getZoom() >= CLUSTER_ZOOM_THRESHOLD;
      const display = showIndividual ? 'inline-flex' : 'none';
      for (const mapObj of [this.vehicleMarkers, this.lrtStationMarkers, this.mrtMarkers, this.bikeMarkers, this.parkingMarkers, this.vdMarkers]) {
        for (const entry of mapObj.values()) entry.el.style.display = display;
      }
    }

    updateSnapshot(snapshot) {
      this.snapshot = snapshot;
      if (this.engine === 'google') {
        this.syncGoogleMarkers();
        return;
      }
      if (!this.map || !this.mapReady) return;

      // 1. 公車 & 輕軌即時標記
      const activeVehicleKeys = new Set();
      if (this.layers.buses) {
        for (const bus of snapshot.buses) {
          const key = `bus:${bus.id}`;
          activeVehicleKeys.add(key);
          const rawRoad = this.routeLookup.get(bus.routeId) || this.routeLookup.get(bus.routeName) || null;
          const roadCoords = rawRoad && bus.dirNum === 1 ? [...rawRoad].reverse() : rawRoad;
          this.upsertVehicleMarker(key, bus, 'bus', `🚌 ${bus.routeName}`, roadCoords);
        }
      }
      if (this.layers.lrt) {
        for (const train of snapshot.lrtTrains) {
          const key = `lrt:${train.id}`;
          activeVehicleKeys.add(key);
          const trackCoords = this.klrtCoords.length >= 2 ? (train.dirNum === 1 ? [...this.klrtCoords].reverse() : this.klrtCoords) : null;
          this.upsertVehicleMarker(key, train, 'lrt', `🚈 ${train.trainNo}`, trackCoords);
        }
      }
      for (const [key, entry] of this.vehicleMarkers.entries()) {
        if (!activeVehicleKeys.has(key)) {
          entry.marker.remove();
          this.vehicleMarkers.delete(key);
        }
      }

      // 1B. 輕軌 C22–C24 到站看板（TDX 真即時無輕軌列車 GPS 時，誠實顯示車站到站看板）
      const activeLrtStKeys = new Set();
      if (this.layers.lrt && (!snapshot.lrtTrains || snapshot.lrtTrains.length === 0)) {
        for (const st of snapshot.lrtStations || []) {
          const key = `lrt_station:${st.stationId}`;
          activeLrtStKeys.add(key);
          const mins = (st.arrivals || []).map((a) => (a.estimateMin !== null ? `${a.estimateMin}分` : '進站')).slice(0, 2).join('/');
          this.upsertSimpleMarker(this.lrtStationMarkers, key, st, 'lrt_station', st.stationId, 'lrt', `🚈 ${st.stationId} ${st.name} · ${mins || '看板'}`, '輕軌到站看板');
        }
      }
      for (const [key, entry] of this.lrtStationMarkers.entries()) {
        if (!activeLrtStKeys.has(key)) { entry.marker.remove(); this.lrtStationMarkers.delete(key); }
      }

      // 2. 高雄捷運紅線車站到站看板標記（固定車站位置，絕不假裝列車移動）
      const activeMrtKeys = new Set();
      if (this.layers.mrt) {
        for (const st of snapshot.mrtStations || []) {
          const key = `mrt_station:${st.stationId}`;
          activeMrtKeys.add(key);
          const north = st.arrivals?.[0]?.estimateMin ?? '--';
          const south = st.arrivals?.[1]?.estimateMin ?? '--';
          const label = `🚇 ${st.stationId} ${st.name} · 北${north}分/南${south}分`;
          this.upsertMrtMarker(key, st, label);
        }
      }
      for (const [key, entry] of this.mrtMarkers.entries()) {
        if (!activeMrtKeys.has(key)) {
          entry.marker.remove();
          this.mrtMarkers.delete(key);
        }
      }

      // 3. YouBike 2.0 站點與可租／可還數量標記
      const activeBikeKeys = new Set();
      if (this.layers.bikes) {
        for (const bk of snapshot.bikes || []) {
          const key = `bike:${bk.id}`;
          activeBikeKeys.add(key);
          const label = `🚲 借${bk.availableRent}/還${bk.availableReturn}`;
          this.upsertBikeMarker(key, bk, label);
        }
      }
      for (const [key, entry] of this.bikeMarkers.entries()) {
        if (!activeBikeKeys.has(key)) {
          entry.marker.remove();
          this.bikeMarkers.delete(key);
        }
      }

      // 4. 路外停車場空位標記（預設關閉，可一鍵開啟）
      const activeParkKeys = new Set();
      if (this.layers.parking) {
        for (const pk of snapshot.parking || []) {
          const key = `parking:${pk.id}`;
          activeParkKeys.add(key);
          const cls = pk.isFull ? 'parking full' : 'parking';
          const label = pk.isFull ? '🅿 滿位' : `🅿 空${pk.availableSpaces}`;
          this.upsertSimpleMarker(this.parkingMarkers, key, pk, 'parking', pk.id, cls, label, `${pk.name}（剩餘 ${pk.availableSpaces}/${pk.totalSpaces} 格）`);
        }
      }
      for (const [key, entry] of this.parkingMarkers.entries()) {
        if (!activeParkKeys.has(key)) { entry.marker.remove(); this.parkingMarkers.delete(key); }
      }

      // 5. VD 車流偵測標記（預設關閉，可一鍵開啟）
      const activeVdKeys = new Set();
      if (this.layers.vd) {
        for (const vd of snapshot.vdDetectors || []) {
          const key = `vd:${vd.id}`;
          activeVdKeys.add(key);
          const label = vd.speed > 0 ? `📡 ${vd.speed}km/h` : `📡 ${vd.name}`;
          this.upsertSimpleMarker(this.vdMarkers, key, vd, 'vd', vd.id, 'vd', label, `${vd.name}（均速 ${vd.speed} km/h，5分鐘 ${vd.volume5Min} 輛）`);
        }
      }
      for (const [key, entry] of this.vdMarkers.entries()) {
        if (!activeVdKeys.has(key)) { entry.marker.remove(); this.vdMarkers.delete(key); }
      }

      this.syncClusterSource();
      this.updateZoomClusteringVisibility();
    }

    syncClusterSource() {
      if (!this.map || !this.mapReady) return;
      const features = [];
      for (const entry of this.vehicleMarkers.values()) {
        features.push({
          type: 'Feature',
          properties: {
            id: entry.item.id,
            entityType: entry.item.type,
            color: entry.cls === 'lrt' ? '#10b981' : '#06b6d4',
          },
          geometry: { type: 'Point', coordinates: [entry.curLng, entry.curLat] },
        });
      }
      for (const entry of this.lrtStationMarkers.values()) {
        features.push({
          type: 'Feature',
          properties: { id: entry.item.stationId, entityType: 'lrt_station', color: '#10b981' },
          geometry: { type: 'Point', coordinates: [entry.item.lng, entry.item.lat] },
        });
      }
      for (const entry of this.mrtMarkers.values()) {
        features.push({
          type: 'Feature',
          properties: {
            id: entry.item.stationId,
            entityType: 'mrt_station',
            color: '#e11d48',
          },
          geometry: { type: 'Point', coordinates: [entry.item.lng, entry.item.lat] },
        });
      }
      for (const entry of this.bikeMarkers.values()) {
        features.push({
          type: 'Feature',
          properties: {
            id: entry.item.id,
            entityType: 'bike',
            color: '#f59e0b',
          },
          geometry: { type: 'Point', coordinates: [entry.item.lng, entry.item.lat] },
        });
      }
      for (const entry of this.parkingMarkers.values()) {
        features.push({
          type: 'Feature',
          properties: { id: entry.item.id, entityType: 'parking', color: entry.item.isFull ? '#f43f5e' : '#3b82f6' },
          geometry: { type: 'Point', coordinates: [entry.item.lng, entry.item.lat] },
        });
      }
      for (const entry of this.vdMarkers.values()) {
        features.push({
          type: 'Feature',
          properties: { id: entry.item.id, entityType: 'vd', color: '#2dd4bf' },
          geometry: { type: 'Point', coordinates: [entry.item.lng, entry.item.lat] },
        });
      }
      this.map.getSource('src-transit-cluster')?.setData({ type: 'FeatureCollection', features });
    }

    upsertVehicleMarker(key, item, cls, label, pathCoords) {
      let entry = this.vehicleMarkers.get(key);
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `map-pill transit-top ${cls}`;
        el.textContent = label;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectEntity(item.type, item.id, true);
        });
        const marker = new window.maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([item.lng, item.lat])
          .addTo(this.map);
        entry = { marker, el, curLng: item.lng, curLat: item.lat, targetLng: item.lng, targetLat: item.lat, item, pathCoords, cls };
        this.vehicleMarkers.set(key, entry);
      } else {
        entry.el.textContent = label;
        entry.targetLng = item.lng;
        entry.targetLat = item.lat;
        entry.item = item;
        entry.pathCoords = pathCoords;
      }
      entry.el.classList.toggle('selected', this.selectedKey === key);
    }

    upsertMrtMarker(key, station, label) {
      let entry = this.mrtMarkers.get(key);
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'map-pill transit-top mrt';
        el.title = '到站看板，非列車位置';
        el.textContent = label;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectEntity('mrt_station', station.stationId, true);
        });
        const marker = new window.maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([station.lng, station.lat])
          .addTo(this.map);
        entry = { marker, el, item: station };
        this.mrtMarkers.set(key, entry);
      } else {
        entry.el.textContent = label;
        entry.item = station;
      }
      entry.el.classList.toggle('selected', this.selectedKey === key);
    }

    upsertBikeMarker(key, bike, label) {
      let entry = this.bikeMarkers.get(key);
      const tip = `${bike.name}（可借 ${bike.availableRent} 輛 / 可還 ${bike.availableReturn} 格）`;
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'map-pill transit-top bike';
        el.title = tip;
        el.textContent = label;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectEntity('bike', bike.id, true);
        });
        const marker = new window.maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([bike.lng, bike.lat])
          .addTo(this.map);
        entry = { marker, el, item: bike };
        this.bikeMarkers.set(key, entry);
      } else {
        entry.el.textContent = label;
        entry.el.title = tip;
        entry.item = bike;
      }
      entry.el.classList.toggle('selected', this.selectedKey === key);
    }

    upsertSimpleMarker(store, key, item, entityType, entityId, cls, label, tip) {
      let entry = store.get(key);
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `map-pill transit-top ${cls}`;
        el.title = tip;
        el.textContent = label;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectEntity(entityType, entityId, true);
        });
        const marker = new window.maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([item.lng, item.lat])
          .addTo(this.map);
        entry = { marker, el, item };
        store.set(key, entry);
      } else {
        entry.el.className = `map-pill transit-top ${cls}`;
        entry.el.textContent = label;
        entry.el.title = tip;
        entry.item = item;
      }
      entry.el.classList.toggle('selected', this.selectedKey === key);
    }

    startAnimationLoop() {
      const tick = (ts) => {
        if (this.engine === 'maplibre' && this.map && this.mapReady) {
          const nowSec = Date.now() / 1000;
          for (const [key, entry] of this.vehicleMarkers.entries()) {
            const it = entry.item;
            if (entry.pathCoords && entry.pathCoords.length >= 2 && typeof it.cycleSec === 'number' && typeof it.phase === 'number') {
              const t = it.speed > 0 ? ((nowSec / it.cycleSec) + it.phase) % 1 : it.progress;
              const pos = samplePolylinePoint(entry.pathCoords, t);
              if (pos) {
                entry.curLng = pos[0];
                entry.curLat = pos[1];
                entry.marker.setLngLat(pos);
              }
            } else {
              const dLng = entry.targetLng - entry.curLng;
              const dLat = entry.targetLat - entry.curLat;
              if (Math.abs(dLng) > 1e-7 || Math.abs(dLat) > 1e-7) {
                entry.curLng += dLng * 0.12;
                entry.curLat += dLat * 0.12;
                entry.marker.setLngLat([entry.curLng, entry.curLat]);
              }
            }
            if (this.followingKey === key) {
              this.map.easeTo({ center: [entry.curLng, entry.curLat], duration: 120 });
            }
          }

          if (ts - this.lastClusterSync > 1000 && this.map.getZoom() < CLUSTER_ZOOM_THRESHOLD) {
            this.lastClusterSync = ts;
            this.syncClusterSource();
          }

          if (this.orbitActive) {
            this.map.setBearing((this.map.getBearing() + 0.12) % 360);
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }

    setTheme(theme) {
      this.theme = theme;
      if (this.engine !== 'maplibre' || !this.map || !this.mapReady) return;
      const isLight = theme === 'light';
      const bgColor = isLight ? '#e5e9f0' : '#0b0f17';

      this.map.setPaintProperty('bg-canvas', 'background-color', bgColor);
      for (const id of ['lyr-outside-mask', 'lyr-feather-1', 'lyr-feather-2', 'lyr-feather-3']) {
        if (this.map.getLayer(id)) this.map.setPaintProperty(id, 'fill-color', bgColor);
      }
      if (this.map.getLayer('lyr-block-frame')) {
        this.map.setPaintProperty('lyr-block-frame', 'line-color', isLight ? '#64748b' : '#475569');
      }
      this.map.setLayoutProperty('lyr-basemap-dark', 'visibility', isLight ? 'none' : 'visible');
      this.map.setLayoutProperty('lyr-basemap-light', 'visibility', isLight ? 'visible' : 'none');

      this.map.setLight(
        isLight
          ? { anchor: 'viewport', color: '#fffbf0', intensity: 0.78, position: [1.5, 225, 28] }
          : { anchor: 'viewport', color: '#cbd5e1', intensity: 0.42, position: [1.4, 210, 38] }
      );

      if (this.map.getLayer('baimo-ao-shadow')) {
        this.map.setPaintProperty('baimo-ao-shadow', 'fill-color', isLight ? '#334155' : '#000000');
        this.map.setPaintProperty('baimo-ao-shadow', 'fill-opacity', isLight ? 0.22 : 0.48);
      }
      if (this.map.getLayer('baimo-buildings-landmark')) {
        this.map.setPaintProperty('baimo-buildings-landmark', 'fill-extrusion-color', this.getBuildingColors(isLight, 'landmark'));
        this.map.setPaintProperty('baimo-buildings-landmark', 'fill-extrusion-opacity', isLight ? 0.96 : 0.93);
      }
      if (this.map.getLayer('baimo-buildings-tall')) {
        this.map.setPaintProperty('baimo-buildings-tall', 'fill-extrusion-color', this.getBuildingColors(isLight, 'tall'));
        this.map.setPaintProperty('baimo-buildings-tall', 'fill-extrusion-opacity', isLight ? 0.92 : 0.90);
      }
      if (this.map.getLayer('baimo-buildings-detail')) {
        this.map.setPaintProperty('baimo-buildings-detail', 'fill-extrusion-color', this.getBuildingColors(isLight, 'detail'));
        this.map.setPaintProperty('baimo-buildings-detail', 'fill-extrusion-opacity', isLight ? 0.78 : 0.76);
      }
      if (this.map.getLayer('baimo-window-lights')) {
        const showLights = !isLight && this.layers.buildings;
        if (showLights) this.ensureWindowLightsLoaded();
        this.map.setLayoutProperty('baimo-window-lights', 'visibility', showLights ? 'visible' : 'none');
      }
    }

    findItem(type, id) {
      const s = this.snapshot;
      if (!s) return null;
      if (type === 'bus') return s.buses.find((x) => x.id === id);
      if (type === 'lrt') return s.lrtTrains.find((x) => x.id === id);
      if (type === 'lrt_station') return (s.lrtStations || []).find((x) => x.stationId === id);
      if (type === 'mrt_station') return s.mrtStations.find((x) => x.stationId === id);
      if (type === 'bike') return (s.bikes || []).find((x) => x.id === id);
      if (type === 'parking') return (s.parking || []).find((x) => x.id === id);
      if (type === 'vd') return (s.vdDetectors || []).find((x) => x.id === id);
      return null;
    }

    selectEntity(type, id, fly = true) {
      const key = `${type}:${id}`;
      this.selectedKey = key;
      for (const mapObj of [this.vehicleMarkers, this.lrtStationMarkers, this.mrtMarkers, this.bikeMarkers, this.parkingMarkers, this.vdMarkers]) {
        for (const [k, entry] of mapObj.entries()) entry.el.classList.toggle('selected', k === key);
      }

      const item = this.findItem(type, id);
      const liveEntry = this.vehicleMarkers.get(key);
      if (item && fly) {
        const lng = liveEntry ? liveEntry.curLng : item.lng;
        const lat = liveEntry ? liveEntry.curLat : item.lat;
        this.flyTo(lng, lat, 16.2, 52);
      }
      if (item) this.onSelect?.(type, item);
    }

    clearSelection() {
      this.selectedKey = null;
      this.followingKey = null;
      for (const mapObj of [this.vehicleMarkers, this.lrtStationMarkers, this.mrtMarkers, this.bikeMarkers, this.parkingMarkers, this.vdMarkers]) {
        for (const entry of mapObj.values()) entry.el.classList.remove('selected');
      }
    }

    toggleFollow(type, id) {
      const key = `${type}:${id}`;
      this.followingKey = this.followingKey === key ? null : key;
      return this.followingKey === key;
    }

    flyTo(lng, lat, zoom = 15.8, pitch = 52, bearing = undefined) {
      this.orbitActive = false;
      if (this.engine === 'google' && this.gmap) {
        this.gmap.panTo({ lat, lng });
        this.gmap.setZoom(Math.round(zoom));
        return;
      }
      if (!this.map) return;
      const opts = { center: [lng, lat], zoom, pitch, duration: 750, essential: true };
      if (typeof bearing === 'number') opts.bearing = bearing;
      this.map.flyTo(opts);
    }

    applyPreset(preset) {
      this.followingKey = null;
      if (preset.id === '05') {
        this.fitWholeBlock(true);
        return;
      }
      this.flyTo(preset.center[0], preset.center[1], preset.zoom, preset.pitch, preset.bearing);
    }

    setLayerVisibility(key, visible) {
      this.layers[key] = visible;
      if (this.engine === 'maplibre' && this.map && this.mapReady) {
        const vis = visible ? 'visible' : 'none';
        if (key === 'buildings') {
          for (const lid of ['baimo-ao-shadow', 'baimo-buildings-landmark', 'baimo-buildings-tall', 'baimo-buildings-detail']) {
            if (this.map.getLayer(lid)) this.map.setLayoutProperty(lid, 'visibility', vis);
          }
          if (this.map.getLayer('baimo-window-lights')) {
            const showLights = visible && this.theme !== 'light';
            if (showLights) this.ensureWindowLightsLoaded();
            this.map.setLayoutProperty('baimo-window-lights', 'visibility', showLights ? 'visible' : 'none');
          }
          // 開啟 3D 建物時若目前為俯視角，自動傾斜至 50° 呈現立體感
          if (visible && this.map.getPitch() < 35) {
            this.map.easeTo({ pitch: 50, duration: 550 });
          }
        } else if (key === 'routes') {
          for (const lid of ['lyr-routes-bus', 'lyr-routes-klrt', 'lyr-routes-mrt']) {
            if (this.map.getLayer(lid)) this.map.setLayoutProperty(lid, 'visibility', vis);
          }
        }
      }
      if (this.snapshot) this.updateSnapshot(this.snapshot);
    }

    toggleOrbit() { this.orbitActive = !this.orbitActive; return this.orbitActive; }
    resetNorth() { if (this.map) this.map.easeTo({ bearing: 0, duration: 400 }); }
    zoomBy(delta) {
      if (this.engine === 'google' && this.gmap) { this.gmap.setZoom((this.gmap.getZoom() || 15) + delta); return; }
      if (this.map) this.map.easeTo({ zoom: this.map.getZoom() + delta, duration: 250 });
    }

    async switchEngine(targetEngine, apiKey) {
      const mlEl = document.getElementById('maplibreContainer');
      const gmEl = document.getElementById('googleMapContainer');
      if (targetEngine === 'maplibre') {
        this.engine = 'maplibre'; mlEl.classList.remove('hidden'); gmEl.classList.add('hidden');
        this.map?.resize(); if (this.snapshot) this.updateSnapshot(this.snapshot); return { ok: true };
      }
      if (!apiKey) return { ok: false, error: '請先輸入有效的 Google Maps API Key。' };
      try {
        await this.loadGoogleMapsScript(apiKey);
        this.engine = 'google'; mlEl.classList.add('hidden'); gmEl.classList.remove('hidden');
        if (!this.gmap) {
          this.gmap = new window.google.maps.Map(gmEl, { center: { lat: 22.6642, lng: 120.3005 }, zoom: 15, mapTypeControl: false, streetViewControl: false });
        }
        if (this.snapshot) this.syncGoogleMarkers();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message || '載入 Google Maps API 失敗' };
      }
    }

    loadGoogleMapsScript(apiKey) {
      if (window.google && window.google.maps) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=zh-TW`;
        s.async = true; s.onload = () => resolve(); s.onerror = () => reject(new Error('Google Maps JS API 載入失敗'));
        document.head.appendChild(s);
      });
    }

    syncGoogleMarkers() {
      if (!this.gmap || !this.snapshot) return;
      this.gMarkers.forEach((m) => m.setMap(null));
      this.gMarkers = [];
      const add = (item, label, color) => {
        const m = new window.google.maps.Marker({
          position: { lat: item.lat, lng: item.lng }, map: this.gmap, title: label,
          icon: { path: window.google.maps.SymbolPath.CIRCLE, scale: 10, fillColor: color, fillOpacity: 0.94, strokeColor: '#fff', strokeWeight: 2 },
        });
        m.addListener('click', () => this.onSelect?.(item.type, item));
        this.gMarkers.push(m);
      };
      if (this.layers.buses) this.snapshot.buses.forEach((b) => add(b, b.routeName, '#0284c7'));
      if (this.layers.lrt) this.snapshot.lrtTrains.forEach((t) => add(t, t.trainNo, '#059669'));
      if (this.layers.mrt) this.snapshot.mrtStations.forEach((s) => add(s, `${s.stationId} ${s.name}`, '#e11d48'));
      if (this.layers.bikes) (this.snapshot.bikes || []).forEach((bk) => add(bk, `${bk.name} 借${bk.availableRent}/還${bk.availableReturn}`, '#f59e0b'));
    }
  }

  window.BoaiCoreMapEngine = BoaiCoreMapEngine;
})();
