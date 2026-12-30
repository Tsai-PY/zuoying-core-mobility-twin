/**
 * 左營核心區公共運輸即時位置系統 — v5.0 精簡三運具模式（公車 / 輕軌 / 捷運）
 *
 * 遵循專家修正指令：
 * 1. 停用 3D terrain 與 hillshade，採用平面 Esri 底圖（無地形起伏）；保留 TopoExport 3D 建物（可開關）且標記永遠置頂不被建物遮擋。
 * 2. 開圖預設完全隱藏所有交通路線線條、路況色帶、車流 VD、YouBike、停車場、公車站牌與等高線。
 * 3. 畫面只顯示三運具標記：
 *    - 市區公車即時位置（放大顯示膠囊標記、縮小自動 GPU 叢集聚合）
 *    - 環狀輕軌即時位置（C22–C24，放大顯示膠囊標記、縮小自動叢集聚合）
 *    - 高雄捷運紅線 R14 巨蛋站 / R13 凹子底站（車站標記 + 雙向到站分鐘數，明確標示「到站看板，非列車位置」，不假裝列車移動）
 * 4. 零重載日夜切換 + 首屏極速開圖。
 */
(function () {
  const OPENFREEMAP_PLANET_URL = 'https://tiles.openfreemap.org/planet';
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
        ? { anchor: 'viewport', color: '#fff8eb', intensity: 0.62, position: [1.5, 210, 32] }
        : { anchor: 'viewport', color: '#bae6fd', intensity: 0.45, position: [1.3, 195, 42] },
      layers: [
        {
          id: 'bg-canvas',
          type: 'background',
          paint: { 'background-color': isLight ? '#e2e8f0' : '#060c16' },
        },
        {
          id: 'lyr-basemap-dark',
          type: 'raster',
          source: 'basemap-dark',
          layout: { visibility: isLight ? 'none' : 'visible' },
          paint: { 'raster-fade-duration': 100 },
        },
        {
          id: 'lyr-basemap-light',
          type: 'raster',
          source: 'basemap-light',
          layout: { visibility: isLight ? 'visible' : 'none' },
          paint: { 'raster-fade-duration': 100, 'raster-contrast': 0.06 },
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

      // 遵循 2026-12-30 合併指令：開圖預設只顯示公車、輕軌、捷運看板；建物／等高線／路線／其他圖層預設全部關閉（保留手動開關）
      this.layers = {
        buses: true,
        lrt: true,
        mrt: true,
        buildings: false,
        contours: false,
      };

      this.map = null;
      this.mapReady = false;
      this.outerOsmAdded = false;
      this.routeLookup = new Map();
      this.vehicleMarkers = new Map(); // 公車 & 輕軌即時標記（放大顯示，縮小時由 GPU 叢集取代）
      this.mrtMarkers = new Map();     // 捷運 R14 / R13 固定車站看板標記（不移動）
      this.gmap = null;
      this.gMarkers = [];
      this.initStartMs = performance.now();
      this.lastClusterSync = 0;
    }

    init(staticGis) {
      this.initStartMs = performance.now();
      this.staticGis = staticGis;
      this.routeLookup.clear();
      for (const r of staticGis.busRoutes || []) {
        this.routeLookup.set(r.routeId, r.coords);
        this.routeLookup.set(r.routeName, r.coords);
      }
      this.klrtCoords = staticGis.klrtTrack?.features?.[0]?.geometry?.coordinates || [];

      this.onProgress?.(40, '初始化平面底圖與 3D 建物…');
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
        this.addBuildingLayers();
        this.addDtmContourLayer();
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

    getBuildingColors(isLight) {
      const h = ['coalesce', ['get', 'h'], 12];
      return isLight
        ? ['interpolate', ['linear'], h, 6, '#94a3b8', 24, '#64748b', 60, '#475569', 120, '#334155']
        : ['interpolate', ['linear'], h, 6, '#15253d', 24, '#1e385c', 60, '#284d7a', 120, '#336699'];
    }

    /** 反向遮罩：完全隱藏「大順路—新莊仔路 × 博愛路 ±800m」區塊以外的底圖，只顯示此核心區塊 */
    addOutsideBlockMask() {
      const isLight = this.theme === 'light';
      const b = this.staticGis.bounds;
      const outerRing = [
        [119.5, 21.8],
        [121.2, 21.8],
        [121.2, 23.5],
        [119.5, 23.5],
        [119.5, 21.8],
      ];
      // 內孔（反方向繞序）露出核心區塊
      const innerHole = [
        [b.minLng, b.minLat],
        [b.minLng, b.maxLat],
        [b.maxLng, b.maxLat],
        [b.maxLng, b.minLat],
        [b.minLng, b.minLat],
      ];

      this.map.addSource('src-outside-mask', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [outerRing, innerHole] },
        },
      });
      this.map.addLayer({
        id: 'lyr-outside-mask',
        type: 'fill',
        source: 'src-outside-mask',
        paint: {
          'fill-color': isLight ? '#e2e8f0' : '#060c16',
          'fill-opacity': 1,
        },
      });

      this.map.addSource('src-block-frame', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: innerHole },
        },
      });
      this.map.addLayer({
        id: 'lyr-block-frame',
        type: 'line',
        source: 'src-block-frame',
        paint: {
          'line-color': isLight ? '#0d9488' : '#2dd4bf',
          'line-width': 2,
          'line-opacity': 0.7,
        },
      });
    }

    /** 依裝置尺寸自動完整框住整個「大順路—新莊仔路 × 博愛路 ±800m」區塊 */
    fitWholeBlock(animate = true) {
      if (!this.map || !this.staticGis) return;
      const b = this.staticGis.bounds;
      const w = window.innerWidth;
      const padding =
        w <= 640
          ? { top: 76, bottom: 92, left: 16, right: 16 }
          : w <= 1024
            ? { top: 82, bottom: 90, left: 340, right: 72 }
            : { top: 84, bottom: 92, left: 384, right: 86 };
      this.map.fitBounds(
        [
          [b.minLng, b.minLat],
          [b.maxLng, b.maxLat],
        ],
        { padding, pitch: 28, bearing: 0, duration: animate ? 700 : 0 }
      );
    }

    /** 僅載入 TopoExport 3D 建物（無路線線條、無等高線、無地形起伏） */
    addBuildingLayers() {
      const isLight = this.theme === 'light';
      const isMobile = window.innerWidth <= 640;
      const vis = this.layers.buildings ? 'visible' : 'none';
      const tpxH = ['coalesce', ['get', 'h'], 12];

      this.map.addSource('topoexport-buildings', { type: 'geojson', data: './data/topoexport-buildings.geojson' });

      // 遠景淡色 footprint（縮小不消失）
      this.map.addLayer({
        id: 'topoexport-buildings-footprint',
        type: 'fill',
        source: 'topoexport-buildings',
        minzoom: 11.5,
        maxzoom: 15.0,
        layout: { visibility: vis },
        paint: {
          'fill-color': isLight ? '#94a3b8' : '#1e3a5f',
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 14.5, 0.12],
        },
      });

      this.map.addLayer({
        id: 'topoexport-buildings-tall',
        type: 'fill-extrusion',
        source: 'topoexport-buildings',
        minzoom: 12.2,
        filter: ['>=', tpxH, 24],
        layout: { visibility: vis },
        paint: {
          'fill-extrusion-color': this.getBuildingColors(isLight),
          'fill-extrusion-height': tpxH,
          'fill-extrusion-base': 0,
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity': isLight ? 0.88 : 0.82,
        },
      });

      this.map.addLayer({
        id: 'topoexport-buildings-detail',
        type: 'fill-extrusion',
        source: 'topoexport-buildings',
        minzoom: isMobile ? 14.8 : 13.8,
        filter: isMobile ? ['all', ['>=', tpxH, 10], ['<', tpxH, 24]] : ['<', tpxH, 24],
        layout: { visibility: vis },
        paint: {
          'fill-extrusion-color': this.getBuildingColors(isLight),
          'fill-extrusion-height': tpxH,
          'fill-extrusion-base': 0,
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity': isLight ? 0.82 : 0.76,
        },
      });

      // Baimo (白模 2026-12-31) 高雄巨蛋＋漢神巨蛋細緻多層次 3D 地標模型（已去除舊 TopoExport 重疊區塊）
      this.map.addSource('baimo-arena-landmark', { type: 'geojson', data: './data/baimo-arena-landmark.geojson' });
      const baimoH = ['coalesce', ['get', 'h'], 12];
      this.map.addLayer({
        id: 'baimo-arena-3d',
        type: 'fill-extrusion',
        source: 'baimo-arena-landmark',
        minzoom: 12.2,
        layout: { visibility: vis },
        paint: {
          'fill-extrusion-color': isLight
            ? ['interpolate', ['linear'], baimoH, 8, '#94a3b8', 28, '#64748b', 50, '#475569', 76, '#1e293b']
            : ['interpolate', ['linear'], baimoH, 8, '#1e3a5f', 28, '#2b5482', 50, '#3872a8', 76, '#38bdf8'],
          'fill-extrusion-height': baimoH,
          'fill-extrusion-base': 0,
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity': isLight ? 0.94 : 0.92,
        },
      });
    }

    /** 保留 DTM 2024 5m 等高線圖層程式與資料（預設關閉，之後可手動開啟） */
    addDtmContourLayer() {
      const isLight = this.theme === 'light';
      const vis = this.layers.contours ? 'visible' : 'none';
      this.map.addSource('topoexport-terrain', { type: 'geojson', data: './data/topoexport-terrain.geojson' });
      this.map.addLayer({
        id: 'topoexport-dtm-contours',
        type: 'line',
        source: 'topoexport-terrain',
        filter: ['==', ['get', 'kind'], 'contour'],
        layout: { visibility: vis },
        paint: {
          'line-color': isLight ? '#0f766e' : '#38bdf8',
          'line-width': 1.8,
          'line-dasharray': [3, 2],
          'line-opacity': 0.85,
        },
      });
    }

    /** DXF 框外延遲載入淡色 OSM 建物（僅在使用者手動開啟 3D 建物時掛載，完全不拖慢首屏） */
    addDeferredOuterOsmBuildings() {
      if (!this.map || this.outerOsmAdded) return;
      this.outerOsmAdded = true;
      const isLight = this.theme === 'light';
      const vis = this.layers.buildings ? 'visible' : 'none';
      try {
        this.map.addSource('openmaptiles-outer', { type: 'vector', url: OPENFREEMAP_PLANET_URL });
        const osmH = ['coalesce', ['get', 'render_height'], 12];
        const beforeId = this.map.getLayer('topoexport-buildings-footprint') ? 'topoexport-buildings-footprint' : undefined;
        this.map.addLayer(
          {
            id: 'osm-outer-3d',
            source: 'openmaptiles-outer',
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 13.6,
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': isLight ? '#cbd5e1' : '#111e30',
              'fill-extrusion-height': osmH,
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-vertical-gradient': true,
              'fill-extrusion-opacity': isLight ? 0.48 : 0.42,
            },
          },
          beforeId
        );
      } catch (_) {}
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
      for (const entry of this.vehicleMarkers.values()) {
        entry.el.style.display = showIndividual ? 'inline-flex' : 'none';
      }
      for (const entry of this.mrtMarkers.values()) {
        entry.el.style.display = showIndividual ? 'inline-flex' : 'none';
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

      this.map.setPaintProperty('bg-canvas', 'background-color', isLight ? '#e2e8f0' : '#060c16');
      if (this.map.getLayer('lyr-outside-mask')) {
        this.map.setPaintProperty('lyr-outside-mask', 'fill-color', isLight ? '#e2e8f0' : '#060c16');
      }
      if (this.map.getLayer('lyr-block-frame')) {
        this.map.setPaintProperty('lyr-block-frame', 'line-color', isLight ? '#0d9488' : '#2dd4bf');
      }
      this.map.setLayoutProperty('lyr-basemap-dark', 'visibility', isLight ? 'none' : 'visible');
      this.map.setLayoutProperty('lyr-basemap-light', 'visibility', isLight ? 'visible' : 'none');

      this.map.setLight(
        isLight
          ? { anchor: 'viewport', color: '#fff8eb', intensity: 0.62, position: [1.5, 210, 32] }
          : { anchor: 'viewport', color: '#bae6fd', intensity: 0.45, position: [1.3, 195, 42] }
      );

      const bColors = this.getBuildingColors(isLight);
      for (const id of ['topoexport-buildings-tall', 'topoexport-buildings-detail']) {
        if (this.map.getLayer(id)) this.map.setPaintProperty(id, 'fill-extrusion-color', bColors);
      }
      if (this.map.getLayer('topoexport-buildings-footprint')) {
        this.map.setPaintProperty('topoexport-buildings-footprint', 'fill-color', isLight ? '#94a3b8' : '#1e3a5f');
      }
      if (this.map.getLayer('baimo-arena-3d')) {
        const baimoH = ['coalesce', ['get', 'h'], 12];
        this.map.setPaintProperty(
          'baimo-arena-3d',
          'fill-extrusion-color',
          isLight
            ? ['interpolate', ['linear'], baimoH, 8, '#94a3b8', 28, '#64748b', 50, '#475569', 76, '#1e293b']
            : ['interpolate', ['linear'], baimoH, 8, '#1e3a5f', 28, '#2b5482', 50, '#3872a8', 76, '#38bdf8']
        );
      }
      if (this.map.getLayer('osm-outer-3d')) {
        this.map.setPaintProperty('osm-outer-3d', 'fill-extrusion-color', isLight ? '#cbd5e1' : '#111e30');
      }
    }

    findItem(type, id) {
      const s = this.snapshot;
      if (!s) return null;
      if (type === 'bus') return s.buses.find((x) => x.id === id);
      if (type === 'lrt') return s.lrtTrains.find((x) => x.id === id);
      if (type === 'mrt_station') return s.mrtStations.find((x) => x.stationId === id);
      return null;
    }

    selectEntity(type, id, fly = true) {
      const key = `${type}:${id}`;
      this.selectedKey = key;
      for (const [k, entry] of this.vehicleMarkers.entries()) entry.el.classList.toggle('selected', k === key);
      for (const [k, entry] of this.mrtMarkers.entries()) entry.el.classList.toggle('selected', k === key);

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
      for (const entry of this.vehicleMarkers.values()) entry.el.classList.remove('selected');
      for (const entry of this.mrtMarkers.values()) entry.el.classList.remove('selected');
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
          if (visible && !this.outerOsmAdded) this.addDeferredOuterOsmBuildings();
          for (const lid of ['baimo-arena-3d', 'topoexport-buildings-footprint', 'topoexport-buildings-tall', 'topoexport-buildings-detail', 'osm-outer-3d']) {
            if (this.map.getLayer(lid)) this.map.setLayoutProperty(lid, 'visibility', vis);
          }
        } else if (key === 'contours') {
          if (this.map.getLayer('topoexport-dtm-contours')) {
            this.map.setLayoutProperty('topoexport-dtm-contours', 'visibility', vis);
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
    }
  }

  window.BoaiCoreMapEngine = BoaiCoreMapEngine;
})();
