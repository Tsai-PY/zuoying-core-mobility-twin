/**
 * 左營核心區立體都市模型與交通即時資訊系統 — v4.3 極速開圖 + 3D 地貌 + 日夜免重載引擎
 *
 * P0 加速開圖：
 * - 內嵌輕量 Inline Style（免除遠端 style.json 請求，首屏提速 1+ 秒）。
 * - 雙底圖預掛載 + setPaintProperty / setLight 即時日夜切換，完全不重載圖磚與 GeoJSON。
 * - 地圖 ready 前不掛載 DOM 車輛標記；外圍 OSM 延伸建物於首屏後延遲掛載（Deferred Load）。
 *
 * P0 3D 地貌與建模分層：
 * - 全畫面 AWS Terrarium Terrain-RGB 高程圖磚，啟用 MapLibre 3D Terrain（垂直誇張 1.8×）與 Hillshade 山坡陰影。
 * - DXF 核心區（1,013 棟 TopoExport Overture 2026 實測樓高建物）+ 遠景淡色 Footprint（縮小不消失）。
 * - DXF 框外：延遲載入 OSM 向量建物淡色顯示作為周邊街廓延伸，標示來源區隔。
 * - 日間斜射方向光（setLight）+ 建築灰藍色階，徹底消除全白平面感。
 * - 提高 Taiwan DTM 2024 5m 等高線對比度，夜間清晰可見。
 */
(function () {
  const OPENFREEMAP_PLANET_URL = 'https://tiles.openfreemap.org/planet';
  const TERRARIUM_DEM_TILES = ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'];
  const TERRAIN_EXAGGERATION = 1.8;

  const LEVEL_COLORS = {
    smooth: '#2dd4bf',
    moderate: '#fb923c',
    congested: '#f43f5e',
  };

  function distLocal(a, b) {
    return Math.hypot((b[0] - a[0]) * 102650, (b[1] - a[1]) * 110742);
  }

  function samplePolylineWithTrail(coords, t, trailSpan = 0.055) {
    if (!coords || coords.length < 2) return null;
    const clamped = ((t % 1) + 1) % 1;
    const cum = [0];
    for (let i = 0; i < coords.length - 1; i++) {
      cum.push(cum[i] + distLocal(coords[i], coords[i + 1]));
    }
    const total = cum[cum.length - 1] || 1;
    const pointAtDist = (targetD) => {
      const d = Math.max(0, Math.min(total, targetD));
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
    };
    const headDist = clamped * total;
    const tailDist = Math.max(0, headDist - trailSpan * total);
    const head = pointAtDist(headDist);
    const trail = [pointAtDist(tailDist)];
    for (let i = 1; i < coords.length - 1; i++) {
      if (cum[i] > tailDist && cum[i] < headDist) trail.push(coords[i]);
    }
    trail.push(head);
    return { head, trail };
  }

  /** 建立內嵌式雙底圖 + 3D 地形 Style（零 style.json 網路延遲、日夜切換不重載圖磚） */
  function createFastInlineStyle(initialTheme) {
    const isLight = initialTheme === 'light';
    return {
      version: 8,
      sources: {
        'basemap-dark': {
          type: 'raster',
          tiles: [
            'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
            'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
            'https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
          ],
          tileSize: 256,
          maxzoom: 19,
        },
        'basemap-light': {
          type: 'raster',
          tiles: [
            'https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
            'https://b.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
            'https://c.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
          ],
          tileSize: 256,
          maxzoom: 19,
        },
        'terrain-dem': {
          type: 'raster-dem',
          tiles: TERRARIUM_DEM_TILES,
          tileSize: 256,
          maxzoom: 14,
          encoding: 'terrarium',
        },
      },
      terrain: {
        source: 'terrain-dem',
        exaggeration: TERRAIN_EXAGGERATION,
      },
      light: isLight
        ? { anchor: 'viewport', color: '#fff8eb', intensity: 0.65, position: [1.5, 210, 32] }
        : { anchor: 'viewport', color: '#bae6fd', intensity: 0.45, position: [1.3, 195, 42] },
      layers: [
        {
          id: 'bg-canvas',
          type: 'background',
          paint: { 'background-color': isLight ? '#dbe3ee' : '#060c16' },
        },
        {
          id: 'lyr-basemap-dark',
          type: 'raster',
          source: 'basemap-dark',
          layout: { visibility: isLight ? 'none' : 'visible' },
          paint: { 'raster-fade-duration': 120 },
        },
        {
          id: 'lyr-basemap-light',
          type: 'raster',
          source: 'basemap-light',
          layout: { visibility: isLight ? 'visible' : 'none' },
          paint: { 'raster-fade-duration': 120, 'raster-contrast': 0.08 },
        },
        {
          id: 'lyr-hillshade',
          type: 'hillshade',
          source: 'terrain-dem',
          paint: {
            'hillshade-exaggeration': isLight ? 0.55 : 0.42,
            'hillshade-illumination-direction': 315,
            'hillshade-shadow-color': isLight ? '#334155' : '#020617',
            'hillshade-highlight-color': isLight ? '#ffffff' : '#38bdf8',
            'hillshade-accent-color': isLight ? '#475569' : '#0f766e',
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

      this.layers = {
        vd: true,
        traffic: true,
        transit: true,
        bikes: true,
        parking: true,
        eta: false,
        buildings: true,
      };

      this.map = null;
      this.mapReady = false;
      this.outerOsmAdded = false;
      this.routeLookup = new Map();
      this.vehicleMarkers = new Map();
      this.landmarkMarkers = [];
      this.gmap = null;
      this.gMarkers = [];
      this.lastTrailUpdate = 0;
      this.initStartMs = performance.now();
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

      this.onProgress?.(35, '初始化 3D 地形與雙底圖樣式…');
      this.initMapLibre();
      this.startAnimationLoop();
    }

    initMapLibre() {
      const container = document.getElementById('maplibreContainer');
      if (!window.maplibregl || !container) return;

      const preset01 = this.staticGis.presets[0];
      const b = this.staticGis.bounds;
      const maxBounds = [
        [b.minLng - 0.025, b.minLat - 0.020],
        [b.maxLng + 0.025, b.maxLat + 0.020],
      ];

      this.map = new window.maplibregl.Map({
        container,
        style: createFastInlineStyle(this.theme),
        center: preset01.center,
        zoom: preset01.zoom,
        pitch: preset01.pitch,
        bearing: preset01.bearing,
        minZoom: 12.2,
        maxPitch: 74,
        maxBounds,
        antialias: window.innerWidth > 640,
        attributionControl: false,
        fadeDuration: 100,
      });

      this.map.on('load', () => {
        this.onProgress?.(72, '載入 TopoExport 3D 建物與 DTM 等高線…');
        this.addCore3DLayers();
        this.addRealtimeGpuLayers();
        this.bindGpuLayerClicks();
        this.mapReady = true;
        this.renderLandmarks();

        const elapsedMs = Math.round(performance.now() - this.initStartMs);
        this.onProgress?.(100, `3D 地貌與核心圖層就緒 (${(elapsedMs / 1000).toFixed(2)}s)`);
        this.onReady?.({ mapReadyMs: elapsedMs, terrainExaggeration: TERRAIN_EXAGGERATION });

        if (this.snapshot) this.updateSnapshot(this.snapshot);

        // 首屏完成後延遲掛載 DXF 框外 OSM 向量建物（淡色區隔，不拖慢首屏開圖）
        const defer = window.requestIdleCallback || ((fn) => setTimeout(fn, 450));
        defer(() => this.addDeferredOuterOsmBuildings());
      });

      this.map.on('move', () => {
        const c = this.map.getCenter();
        this.onCameraChange?.({ lng: c.lng, lat: c.lat, zoom: this.map.getZoom() });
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
      // 日間採用建築模型灰藍色階 + 斜射光陰影，避免全白平面感
      return isLight
        ? ['interpolate', ['linear'], h, 6, '#94a3b8', 24, '#64748b', 60, '#475569', 120, '#1e293b']
        : ['interpolate', ['linear'], h, 6, '#172a45', 24, '#22446e', 60, '#2e6196', 120, '#38bdf8'];
    }

    /** Stage 1: TopoExport 1,013 棟核心建物（含遠景 footprint）+ 高對比 DTM 等高線 + 輕軌／捷運軌道 */
    addCore3DLayers() {
      const isLight = this.theme === 'light';
      const isMobile = window.innerWidth <= 640;
      const vis = this.layers.buildings ? 'visible' : 'none';
      const tpxH = ['coalesce', ['get', 'h'], 12];

      // 1. TopoExport 公園綠地與高對比 Taiwan DTM 2024 5m 等高線
      this.map.addSource('topoexport-terrain', { type: 'geojson', data: './data/topoexport-terrain.geojson' });
      this.map.addLayer({
        id: 'topoexport-green-fill',
        type: 'fill',
        source: 'topoexport-terrain',
        filter: ['==', ['get', 'kind'], 'green'],
        layout: { visibility: vis },
        paint: { 'fill-color': isLight ? '#4ade80' : '#059669', 'fill-opacity': isLight ? 0.38 : 0.34 },
      });
      this.map.addLayer({
        id: 'topoexport-dtm-contours',
        type: 'line',
        source: 'topoexport-terrain',
        filter: ['==', ['get', 'kind'], 'contour'],
        layout: { visibility: vis },
        paint: {
          'line-color': isLight ? '#0f766e' : '#38bdf8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.4, 16, 2.2],
          'line-dasharray': [3, 2],
          'line-opacity': isLight ? 0.85 : 0.92,
        },
      });

      // 2. TopoExport 合併 3D 建物（0B4756 + 48503A，共 1,013 棟實測樓高）
      this.map.addSource('topoexport-buildings', { type: 'geojson', data: './data/topoexport-buildings.geojson' });

      // 2a. 遠景平面 Footprint（縮小不整批消失！）
      this.map.addLayer({
        id: 'topoexport-buildings-footprint',
        type: 'fill',
        source: 'topoexport-buildings',
        minzoom: 11.5,
        maxzoom: 15.2,
        layout: { visibility: vis },
        paint: {
          'fill-color': isLight ? '#64748b' : '#1e3a5f',
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.55, 14.5, 0.15],
        },
      });

      // 2b. LOD 1：高樓與地標 3D 擠出 (>= 24m，遠景即立體顯示)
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
          'fill-extrusion-opacity': isLight ? 0.94 : 0.9,
        },
      });

      // 2c. LOD 2：中低層街區 3D 擠出（近景全展開）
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
          'fill-extrusion-opacity': isLight ? 0.88 : 0.84,
        },
      });

      // 3. 核心四路邊界框 + 真實 OSM 捷運紅線與環狀輕軌軌道
      this.map.addSource('boai-buffer', { type: 'geojson', data: this.staticGis.boundary });
      this.map.addLayer({
        id: 'boai-buffer-line',
        type: 'line',
        source: 'boai-buffer',
        paint: {
          'line-color': isLight ? '#0d9488' : '#2dd4bf',
          'line-width': 2.2,
          'line-dasharray': [5, 3],
          'line-opacity': 0.72,
        },
      });

      if (this.staticGis.mrtTrack) {
        this.map.addSource('mrt-track', { type: 'geojson', data: this.staticGis.mrtTrack });
        this.map.addLayer({
          id: 'mrt-track-line',
          type: 'line',
          source: 'mrt-track',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#f43f5e', 'line-width': 3, 'line-dasharray': [3, 3], 'line-opacity': 0.7 },
        });
      }

      this.map.addSource('klrt-track', { type: 'geojson', data: this.staticGis.klrtTrack });
      this.map.addLayer({
        id: 'klrt-track-glow',
        type: 'line',
        source: 'klrt-track',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#10b981', 'line-width': 10, 'line-opacity': 0.24 },
      });
      this.map.addLayer({
        id: 'klrt-track-core',
        type: 'line',
        source: 'klrt-track',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#34d399', 'line-width': 3.5, 'line-opacity': 0.95 },
      });
    }

    /** 延遲載入 DXF 框外 OSM 向量建物（淡色低不透明度作為周邊脈絡，不拖慢首屏開圖、置於 TopoExport 下層） */
    addDeferredOuterOsmBuildings() {
      if (!this.map || this.outerOsmAdded) return;
      this.outerOsmAdded = true;
      const isLight = this.theme === 'light';
      const vis = this.layers.buildings ? 'visible' : 'none';

      try {
        this.map.addSource('openmaptiles-outer', { type: 'vector', url: OPENFREEMAP_PLANET_URL });
        const osmH = ['coalesce', ['get', 'render_height'], ['*', ['coalesce', ['get', 'render_min_height'], 4], 3.2], 12];

        // 置於 topoexport-buildings-footprint 下層，確保核心區以精細 TopoExport 建物為主視覺
        const beforeId = this.map.getLayer('topoexport-buildings-footprint') ? 'topoexport-buildings-footprint' : undefined;

        // 框外遠景淡色 Footprint（確保縮小與邊界外都有建築肌理）
        this.map.addLayer(
          {
            id: 'osm-outer-footprint',
            source: 'openmaptiles-outer',
            'source-layer': 'building',
            type: 'fill',
            minzoom: 12.2,
            layout: { visibility: vis },
            paint: {
              'fill-color': isLight ? '#94a3b8' : '#1e293b',
              'fill-opacity': isLight ? 0.35 : 0.42,
            },
          },
          beforeId
        );

        // 框外淡色估計 3D 建物（與核心 DXF 建物明顯色差區分，待補 DXF 後可直接替換）
        this.map.addLayer(
          {
            id: 'osm-outer-3d',
            source: 'openmaptiles-outer',
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 13.6,
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': isLight ? '#cbd5e1' : '#132033',
              'fill-extrusion-height': osmH,
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-vertical-gradient': true,
              'fill-extrusion-opacity': isLight ? 0.55 : 0.48,
            },
          },
          beforeId
        );
      } catch (err) {
        console.warn('[Deferred OSM outer buildings skipped]', err.message);
      }
    }

    /** Stage 2: GPU 路況色帶 + 車輛行進光尾 + 叢集標記 */
    addRealtimeGpuLayers() {
      const emptyFC = { type: 'FeatureCollection', features: [] };

      this.map.addSource('src-traffic', { type: 'geojson', data: emptyFC });
      this.map.addLayer({
        id: 'lyr-traffic',
        type: 'line',
        source: 'src-traffic',
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: this.layers.traffic ? 'visible' : 'none' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3, 17, 7.5],
          'line-opacity': 0.78,
        },
      });

      this.map.addSource('src-trails', { type: 'geojson', data: emptyFC });
      this.map.addLayer({
        id: 'lyr-trails',
        type: 'line',
        source: 'src-trails',
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: this.layers.transit ? 'visible' : 'none' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3.5, 17, 7],
          'line-opacity': 0.92,
        },
      });

      this.addClusteredPointLayer('src-vd', 'lyr-vd', '#0ea5e9', ['get', 'color'], this.layers.vd);
      this.addClusteredPointLayer('src-bikes', 'lyr-bikes', '#84cc16', '#a3e635', this.layers.bikes);
      this.addClusteredPointLayer('src-parking', 'lyr-parking', '#3b82f6', ['case', ['get', 'isFull'], '#f43f5e', '#60a5fa'], this.layers.parking);
      this.addClusteredPointLayer('src-eta', 'lyr-eta', '#9333ea', ['get', 'color'], this.layers.eta);
    }

    addClusteredPointLayer(sourceId, layerPrefix, clusterColor, pointColor, visible) {
      const vis = visible ? 'visible' : 'none';
      this.map.addSource(sourceId, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        cluster: true,
        clusterMaxZoom: 15.2,
        clusterRadius: 40,
      });
      this.map.addLayer({
        id: `${layerPrefix}-cluster`,
        type: 'circle',
        source: sourceId,
        filter: ['has', 'point_count'],
        layout: { visibility: vis },
        paint: {
          'circle-color': clusterColor,
          'circle-radius': ['step', ['get', 'point_count'], 13, 5, 17],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#06101e',
          'circle-opacity': 0.9,
        },
      });
      this.map.addLayer({
        id: layerPrefix,
        type: 'circle',
        source: sourceId,
        filter: ['!', ['has', 'point_count']],
        layout: { visibility: vis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 5.5, 17, 10],
          'circle-color': pointColor,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#06101e',
        },
      });
    }

    bindGpuLayerClicks() {
      const layers = [
        { id: 'lyr-traffic', kind: 'traffic' },
        { id: 'lyr-vd', kind: 'vd' },
        { id: 'lyr-bikes', kind: 'bike' },
        { id: 'lyr-parking', kind: 'parking' },
        { id: 'lyr-eta', kind: 'eta' },
      ];
      for (const { id, kind } of layers) {
        this.map.on('mouseenter', id, () => { this.map.getCanvas().style.cursor = 'pointer'; });
        this.map.on('mouseleave', id, () => { this.map.getCanvas().style.cursor = ''; });
        this.map.on('click', id, (e) => {
          const f = e.features?.[0];
          if (!f) return;
          this.selectEntity(f.properties.entityType || kind, f.properties.id, true);
        });
      }
      for (const cid of ['lyr-vd-cluster', 'lyr-bikes-cluster', 'lyr-parking-cluster', 'lyr-eta-cluster']) {
        this.map.on('click', cid, (e) => {
          const f = e.features?.[0];
          if (f) this.flyTo(f.geometry.coordinates[0], f.geometry.coordinates[1], this.map.getZoom() + 1.5, 55);
        });
      }
    }

    renderLandmarks() {
      this.landmarkMarkers.forEach((m) => m.remove());
      this.landmarkMarkers = [];
      if (!this.map || !this.mapReady || !this.staticGis) return;
      for (const lm of this.staticGis.landmarks) {
        const el = document.createElement('div');
        el.className = 'map-landmark-label';
        el.textContent = lm.name;
        const marker = new window.maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([lm.lng, lm.lat]).addTo(this.map);
        this.landmarkMarkers.push(marker);
      }
    }

    updateSnapshot(snapshot) {
      this.snapshot = snapshot;
      if (this.engine === 'google') {
        this.syncGoogleMarkers();
        return;
      }
      // P0：地圖 ready 前不渲染任何 DOM 標記與圖層，避免殼層先出亂跳
      if (!this.map || !this.mapReady) return;

      this.map.getSource('src-traffic')?.setData({
        type: 'FeatureCollection',
        features: snapshot.roadSections.map((s) => ({
          type: 'Feature',
          properties: { id: s.id, entityType: 'traffic', color: LEVEL_COLORS[s.level] || '#2dd4bf' },
          geometry: { type: 'LineString', coordinates: s.coords },
        })),
      });

      this.map.getSource('src-vd')?.setData({
        type: 'FeatureCollection',
        features: snapshot.vdDetectors.map((d) => ({
          type: 'Feature',
          properties: { id: d.id, entityType: 'vd', color: LEVEL_COLORS[d.level] || '#2dd4bf' },
          geometry: { type: 'Point', coordinates: [d.lng, d.lat] },
        })),
      });

      this.map.getSource('src-bikes')?.setData({
        type: 'FeatureCollection',
        features: snapshot.bikes.map((b) => ({
          type: 'Feature',
          properties: { id: b.id, entityType: 'bike' },
          geometry: { type: 'Point', coordinates: [b.lng, b.lat] },
        })),
      });

      this.map.getSource('src-parking')?.setData({
        type: 'FeatureCollection',
        features: snapshot.parking.map((p) => ({
          type: 'Feature',
          properties: { id: p.id, entityType: 'parking', isFull: p.isFull },
          geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
        })),
      });

      this.map.getSource('src-eta')?.setData({
        type: 'FeatureCollection',
        features: [
          ...snapshot.busStops.map((s) => ({ type: 'Feature', properties: { id: s.stopId, entityType: 'bus_stop', color: '#c084fc' }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } })),
          ...snapshot.lrtStations.map((s) => ({ type: 'Feature', properties: { id: s.stationId, entityType: 'lrt_station', color: '#34d399' }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } })),
          ...snapshot.mrtStations.map((s) => ({ type: 'Feature', properties: { id: s.stationId, entityType: 'mrt_station', color: '#f43f5e' }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } })),
        ],
      });

      const activeKeys = new Set();
      if (this.layers.transit) {
        for (const bus of snapshot.buses) {
          const key = `bus:${bus.id}`;
          activeKeys.add(key);
          const rawRoad = this.routeLookup.get(bus.routeId) || this.routeLookup.get(bus.routeName) || null;
          const roadCoords = rawRoad && bus.dirNum === 1 ? [...rawRoad].reverse() : rawRoad;
          this.upsertVehicleMarker(key, bus, 'bus', `🚌 ${bus.routeName}`, roadCoords);
        }
        for (const train of snapshot.lrtTrains) {
          const key = `lrt:${train.id}`;
          activeKeys.add(key);
          const trackCoords = this.klrtCoords.length >= 2 ? (train.dirNum === 1 ? [...this.klrtCoords].reverse() : this.klrtCoords) : null;
          this.upsertVehicleMarker(key, train, 'lrt', `🚈 ${train.trainNo}`, trackCoords);
        }
      }
      for (const [key, entry] of this.vehicleMarkers.entries()) {
        if (!activeKeys.has(key)) {
          entry.marker.remove();
          this.vehicleMarkers.delete(key);
        }
      }
    }

    upsertVehicleMarker(key, item, cls, label, pathCoords) {
      let entry = this.vehicleMarkers.get(key);
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `map-pill ${cls}`;
        el.textContent = label;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectEntity(item.type, item.id, true);
        });
        const marker = new window.maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([item.lng, item.lat]).addTo(this.map);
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

    startAnimationLoop() {
      const tick = (ts) => {
        if (this.engine === 'maplibre' && this.map && this.mapReady) {
          const nowSec = Date.now() / 1000;
          const trailFeatures = [];

          for (const [key, entry] of this.vehicleMarkers.entries()) {
            const it = entry.item;
            if (entry.pathCoords && entry.pathCoords.length >= 2 && typeof it.cycleSec === 'number' && typeof it.phase === 'number') {
              const t = it.speed > 0 ? ((nowSec / it.cycleSec) + it.phase) % 1 : it.progress;
              const sampled = samplePolylineWithTrail(entry.pathCoords, t, entry.cls === 'lrt' ? 0.08 : 0.055);
              if (sampled) {
                entry.curLng = sampled.head[0];
                entry.curLat = sampled.head[1];
                entry.marker.setLngLat(sampled.head);
                if (sampled.trail.length >= 2) {
                  trailFeatures.push({
                    type: 'Feature',
                    properties: { color: entry.cls === 'lrt' ? '#34d399' : '#22d3ee' },
                    geometry: { type: 'LineString', coordinates: sampled.trail },
                  });
                }
              }
            } else {
              const dLng = entry.targetLng - entry.curLng;
              const dLat = entry.targetLat - entry.curLat;
              if (Math.abs(dLng) > 1e-7 || Math.abs(dLat) > 1e-7) {
                entry.curLng += dLng * 0.1;
                entry.curLat += dLat * 0.1;
                entry.marker.setLngLat([entry.curLng, entry.curLat]);
              }
            }
            if (this.followingKey === key) {
              this.map.easeTo({ center: [entry.curLng, entry.curLat], duration: 120 });
            }
          }

          if (ts - this.lastTrailUpdate > 80) {
            this.lastTrailUpdate = ts;
            this.map.getSource('src-trails')?.setData({ type: 'FeatureCollection', features: trailFeatures });
          }

          if (this.orbitActive) {
            this.map.setBearing((this.map.getBearing() + 0.12) % 360);
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }

    /** 日夜切換零重載（只切換底圖可見度、方向光與色階變數，<16ms 完成） */
    setTheme(theme) {
      this.theme = theme;
      if (this.engine !== 'maplibre' || !this.map || !this.mapReady) return;
      const isLight = theme === 'light';

      this.map.setPaintProperty('bg-canvas', 'background-color', isLight ? '#dbe3ee' : '#060c16');
      this.map.setLayoutProperty('lyr-basemap-dark', 'visibility', isLight ? 'none' : 'visible');
      this.map.setLayoutProperty('lyr-basemap-light', 'visibility', isLight ? 'visible' : 'none');

      // 調整方向光以營造日間建物立面陰影與立體色差
      this.map.setLight(
        isLight
          ? { anchor: 'viewport', color: '#fff8eb', intensity: 0.65, position: [1.5, 210, 32] }
          : { anchor: 'viewport', color: '#bae6fd', intensity: 0.45, position: [1.3, 195, 42] }
      );

      // 更新全畫面山坡陰影 (Hillshade)
      this.map.setPaintProperty('lyr-hillshade', 'hillshade-exaggeration', isLight ? 0.55 : 0.42);
      this.map.setPaintProperty('lyr-hillshade', 'hillshade-shadow-color', isLight ? '#334155' : '#020617');
      this.map.setPaintProperty('lyr-hillshade', 'hillshade-highlight-color', isLight ? '#ffffff' : '#38bdf8');
      this.map.setPaintProperty('lyr-hillshade', 'hillshade-accent-color', isLight ? '#475569' : '#0f766e');

      // 更新核心 TopoExport 建物與等高線
      const bColors = this.getBuildingColors(isLight);
      for (const id of ['topoexport-buildings-tall', 'topoexport-buildings-detail']) {
        if (this.map.getLayer(id)) {
          this.map.setPaintProperty(id, 'fill-extrusion-color', bColors);
          this.map.setPaintProperty(id, 'fill-extrusion-opacity', isLight ? 0.92 : 0.88);
        }
      }
      if (this.map.getLayer('topoexport-buildings-footprint')) {
        this.map.setPaintProperty('topoexport-buildings-footprint', 'fill-color', isLight ? '#64748b' : '#1e3a5f');
      }
      if (this.map.getLayer('topoexport-dtm-contours')) {
        this.map.setPaintProperty('topoexport-dtm-contours', 'line-color', isLight ? '#0f766e' : '#38bdf8');
      }
      if (this.map.getLayer('topoexport-green-fill')) {
        this.map.setPaintProperty('topoexport-green-fill', 'fill-color', isLight ? '#4ade80' : '#059669');
      }
      if (this.map.getLayer('boai-buffer-line')) {
        this.map.setPaintProperty('boai-buffer-line', 'line-color', isLight ? '#0d9488' : '#2dd4bf');
      }
      if (this.map.getLayer('osm-outer-footprint')) {
        this.map.setPaintProperty('osm-outer-footprint', 'fill-color', isLight ? '#94a3b8' : '#1e293b');
      }
      if (this.map.getLayer('osm-outer-3d')) {
        this.map.setPaintProperty('osm-outer-3d', 'fill-extrusion-color', isLight ? '#cbd5e1' : '#132033');
      }
    }

    findItem(type, id) {
      const s = this.snapshot;
      if (!s) return null;
      if (type === 'bus') return s.buses.find((x) => x.id === id);
      if (type === 'lrt') return s.lrtTrains.find((x) => x.id === id);
      if (type === 'vd') return s.vdDetectors.find((x) => x.id === id);
      if (type === 'traffic') return s.roadSections.find((x) => x.id === id);
      if (type === 'bike') return s.bikes.find((x) => x.id === id);
      if (type === 'parking') return s.parking.find((x) => x.id === id);
      if (type === 'bus_stop') return s.busStops.find((x) => x.stopId === id);
      if (type === 'lrt_station') return s.lrtStations.find((x) => x.stationId === id);
      if (type === 'mrt_station') return s.mrtStations.find((x) => x.stationId === id);
      return null;
    }

    selectEntity(type, id, fly = true) {
      const key = `${type}:${id}`;
      this.selectedKey = key;
      for (const [k, entry] of this.vehicleMarkers.entries()) {
        entry.el.classList.toggle('selected', k === key);
      }
      const item = this.findItem(type, id);
      const liveEntry = this.vehicleMarkers.get(key);
      if (item && fly) {
        const lng = liveEntry ? liveEntry.curLng : item.lng;
        const lat = liveEntry ? liveEntry.curLat : item.lat;
        this.flyTo(lng, lat, 16.5, 58);
      }
      if (item) this.onSelect?.(type, item);
    }

    clearSelection() {
      this.selectedKey = null;
      this.followingKey = null;
      for (const entry of this.vehicleMarkers.values()) entry.el.classList.remove('selected');
    }

    toggleFollow(type, id) {
      const key = `${type}:${id}`;
      this.followingKey = this.followingKey === key ? null : key;
      return this.followingKey === key;
    }

    flyTo(lng, lat, zoom = 16.0, pitch = 56, bearing = undefined) {
      this.orbitActive = false;
      if (this.engine === 'google' && this.gmap) {
        this.gmap.panTo({ lat, lng });
        this.gmap.setZoom(Math.round(zoom));
        return;
      }
      if (!this.map) return;
      const opts = { center: [lng, lat], zoom, pitch, duration: 800, essential: true };
      if (typeof bearing === 'number') opts.bearing = bearing;
      this.map.flyTo(opts);
    }

    applyPreset(preset) {
      this.followingKey = null;
      this.flyTo(preset.center[0], preset.center[1], preset.zoom, preset.pitch, preset.bearing);
    }

    setLayerVisibility(key, visible) {
      this.layers[key] = visible;
      if (this.engine === 'maplibre' && this.map && this.mapReady) {
        const vis = visible ? 'visible' : 'none';
        const mapLayerMap = {
          vd: ['lyr-vd', 'lyr-vd-cluster'],
          traffic: ['lyr-traffic'],
          transit: ['lyr-trails'],
          bikes: ['lyr-bikes', 'lyr-bikes-cluster'],
          parking: ['lyr-parking', 'lyr-parking-cluster'],
          eta: ['lyr-eta', 'lyr-eta-cluster'],
          buildings: [
            'topoexport-buildings-footprint',
            'topoexport-buildings-tall',
            'topoexport-buildings-detail',
            'topoexport-dtm-contours',
            'topoexport-green-fill',
            'osm-outer-footprint',
            'osm-outer-3d',
          ],
        };
        for (const lid of mapLayerMap[key] || []) {
          if (this.map.getLayer(lid)) this.map.setLayoutProperty(lid, 'visibility', vis);
        }
      }
      if (this.snapshot) this.updateSnapshot(this.snapshot);
    }

    toggleOrbit() { this.orbitActive = !this.orbitActive; return this.orbitActive; }
    resetNorth() { if (this.map) this.map.easeTo({ bearing: 0, duration: 450 }); }
    zoomBy(delta) {
      if (this.engine === 'google' && this.gmap) { this.gmap.setZoom((this.gmap.getZoom() || 15) + delta); return; }
      if (this.map) this.map.easeTo({ zoom: this.map.getZoom() + delta, duration: 280 });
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
          icon: { path: window.google.maps.SymbolPath.CIRCLE, scale: 10, fillColor: color, fillOpacity: 0.92, strokeColor: '#fff', strokeWeight: 2 },
        });
        m.addListener('click', () => this.onSelect?.(item.type, item));
        this.gMarkers.push(m);
      };
      if (this.layers.transit) {
        this.snapshot.buses.forEach((b) => add(b, b.routeName, '#0284c7'));
        this.snapshot.lrtTrains.forEach((t) => add(t, t.trainNo, '#059669'));
      }
      if (this.layers.bikes) this.snapshot.bikes.forEach((b) => add(b, b.name, '#65a30d'));
      if (this.layers.parking) this.snapshot.parking.forEach((p) => add(p, p.name, p.isFull ? '#dc2626' : '#2563eb'));
    }
  }

  window.BoaiCoreMapEngine = BoaiCoreMapEngine;
})();
