/**
 * 左營核心區立體都市模型與交通即時資訊系統 — v4.0 真實道路貼合 + Zoom LOD 3D 引擎
 *
 * v4.0 關鍵特性（對齊影片效果與建議書 v4.0）：
 * 1. 大範圍（大順／新莊仔／中華／自由，2.0 × 1.5 km）+ Zoom 分級細節（LOD）3D 建物：
 *    - 遠景（zoom 13.0–14.8）僅渲染高樓／地標（>=24m）維持流暢；近景（>=14.8）展開完整街區建物。
 * 2. 真實 OSM 道路與軌道貼合行駛（60fps On-Road Gliding）：
 *    - 公車與輕軌列車直接沿 OpenStreetMap 真實道路／軌道折線節點連續滑行，視覺 100% 對齊底圖車道與軌道。
 *    - 同步繪製車輛行進光尾（Trail）與高雄捷運紅線（博愛路地下軌道）對齊線。
 * 3. GPU 原生叢集（Cluster）：YouBike、停車場、到站預估站點縮小時自動合併，放大自動展開。
 */
(function () {
  const NIGHT_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';
  const DAY_STYLE = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
  const OPENFREEMAP_PLANET_URL = 'https://tiles.openfreemap.org/planet';

  const LEVEL_COLORS = {
    smooth: '#2dd4bf',
    moderate: '#fb923c',
    congested: '#f43f5e',
  };

  function distLocal(a, b) {
    return Math.hypot((b[0] - a[0]) * 102650, (b[1] - a[1]) * 110742);
  }

  /** 沿真實 OSM 折線在進度 t ∈ [0, 1] 計算精確位置與一段尾跡折線 */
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

  class BoaiCoreMapEngine {
    constructor({ onSelect, onCameraChange }) {
      this.onSelect = onSelect;
      this.onCameraChange = onCameraChange;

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
      this.routeLookup = new Map();
      this.vehicleMarkers = new Map();
      this.landmarkMarkers = [];
      this.gmap = null;
      this.gMarkers = [];
      this.lastTrailUpdate = 0;
    }

    init(staticGis) {
      this.staticGis = staticGis;
      this.routeLookup.clear();
      for (const r of staticGis.busRoutes || []) {
        this.routeLookup.set(r.routeId, r.coords);
        this.routeLookup.set(r.routeName, r.coords);
      }
      this.klrtCoords = staticGis.klrtTrack?.features?.[0]?.geometry?.coordinates || [];

      this.initMapLibre();
      this.startAnimationLoop();
    }

    initMapLibre() {
      const container = document.getElementById('maplibreContainer');
      if (!window.maplibregl || !container) return;

      const preset01 = this.staticGis.presets[0];
      const b = this.staticGis.bounds;
      const maxBounds = [
        [b.minLng - 0.015, b.minLat - 0.012],
        [b.maxLng + 0.015, b.maxLat + 0.012],
      ];

      this.map = new window.maplibregl.Map({
        container,
        style: this.theme === 'light' ? DAY_STYLE : NIGHT_STYLE,
        center: preset01.center,
        zoom: preset01.zoom,
        pitch: preset01.pitch,
        bearing: preset01.bearing,
        minZoom: 13.4,
        maxPitch: 72,
        maxBounds,
        antialias: window.innerWidth > 640,
        attributionControl: false,
      });

      this.map.on('style.load', () => {
        this.mapReady = true;
        this.addBase3DLayers();
        this.addRealtimeGpuLayers();
        this.renderLandmarks();
        this.bindGpuLayerClicks();
        if (this.snapshot) this.updateSnapshot(this.snapshot);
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

    /** Stage 1: Zoom 分級細節 (LOD) 3D 建物 + 四路核心邊界 + 真實 OSM 輕軌與捷運軌道 */
    addBase3DLayers() {
      const isLight = this.theme === 'light';
      const isMobile = window.innerWidth <= 640;
      const vis = this.layers.buildings ? 'visible' : 'none';

      try {
        // 0. TopoExport DXF 實測 3D 建物（0B4756 + 48503A，共 1,012 棟 Overture 2026 實測高度建物）與 Taiwan DTM 2024 地形等高線／綠地
        if (!this.map.getSource('topoexport-terrain')) {
          this.map.addSource('topoexport-terrain', { type: 'geojson', data: './data/topoexport-terrain.geojson' });
          this.map.addLayer({
            id: 'topoexport-green-fill',
            type: 'fill',
            source: 'topoexport-terrain',
            filter: ['==', ['get', 'kind'], 'green'],
            paint: { 'fill-color': isLight ? '#86efac' : '#065f46', 'fill-opacity': isLight ? 0.45 : 0.32 },
          });
          this.map.addLayer({
            id: 'topoexport-dtm-contours',
            type: 'line',
            source: 'topoexport-terrain',
            filter: ['==', ['get', 'kind'], 'contour'],
            paint: {
              'line-color': isLight ? '#0f766e' : '#38bdf8',
              'line-width': 1.2,
              'line-dasharray': [2, 2],
              'line-opacity': 0.55,
            },
          });
        }

        if (!this.map.getSource('topoexport-buildings')) {
          this.map.addSource('topoexport-buildings', { type: 'geojson', data: './data/topoexport-buildings.geojson' });
          const tpxH = ['coalesce', ['get', 'h'], 12];
          const tpxColor = isLight
            ? ['interpolate', ['linear'], tpxH, 6, '#cbd5e1', 30, '#94a3b8', 80, '#475569', 140, '#334155']
            : ['interpolate', ['linear'], tpxH, 6, '#172a45', 30, '#22446e', 80, '#2e6196', 140, '#38bdf8'];

          this.map.addLayer({
            id: 'topoexport-buildings-tall',
            type: 'fill-extrusion',
            source: 'topoexport-buildings',
            minzoom: 13.0,
            filter: ['>=', tpxH, 24],
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': tpxColor,
              'fill-extrusion-height': tpxH,
              'fill-extrusion-base': 0,
              'fill-extrusion-opacity': isLight ? 0.9 : 0.88,
            },
          });
          this.map.addLayer({
            id: 'topoexport-buildings-detail',
            type: 'fill-extrusion',
            source: 'topoexport-buildings',
            minzoom: isMobile ? 15.0 : 14.3,
            filter: isMobile ? ['all', ['>=', tpxH, 12], ['<', tpxH, 24]] : ['<', tpxH, 24],
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': tpxColor,
              'fill-extrusion-height': tpxH,
              'fill-extrusion-base': 0,
              'fill-extrusion-opacity': isLight ? 0.84 : 0.8,
            },
          });
        }

        if (!this.map.getSource('openmaptiles')) {
          this.map.addSource('openmaptiles', { type: 'vector', url: OPENFREEMAP_PLANET_URL });
        }

        const heightExpr = ['coalesce', ['get', 'render_height'], 14];
        const colorExpr = isLight
          ? ['interpolate', ['linear'], heightExpr, 0, '#cbd5e1', 30, '#94a3b8', 80, '#64748b']
          : ['interpolate', ['linear'], heightExpr, 0, '#132238', 30, '#1d385c', 80, '#2a5280'];

        // LOD Layer 1（遠景即顯示）：高樓與核心地標建物 (>= 24m)
        if (!this.map.getLayer('boai-3d-buildings-tall')) {
          this.map.addLayer({
            id: 'boai-3d-buildings-tall',
            source: 'openmaptiles',
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 13.0,
            filter: ['>=', heightExpr, 24],
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': colorExpr,
              'fill-extrusion-height': heightExpr,
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-opacity': isLight ? 0.86 : 0.82,
            },
          });
        }

        // LOD Layer 2（近景展開）：中低層街區建物（手機自動只顯示 >=14m 降低負擔）
        if (!this.map.getLayer('boai-3d-buildings-detail')) {
          this.map.addLayer({
            id: 'boai-3d-buildings-detail',
            source: 'openmaptiles',
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: isMobile ? 15.2 : 14.6,
            filter: isMobile
              ? ['all', ['>=', heightExpr, 14], ['<', heightExpr, 24]]
              : ['<', heightExpr, 24],
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': colorExpr,
              'fill-extrusion-height': heightExpr,
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-opacity': isLight ? 0.78 : 0.72,
            },
          });
        }
      } catch (err) {
        console.warn('[3D Buildings LOD skipped]', err.message);
      }

      // 四路核心邊界框（大順／新莊仔／中華／自由）
      this.map.addSource('boai-buffer', { type: 'geojson', data: this.staticGis.boundary });
      this.map.addLayer({
        id: 'boai-buffer-line',
        type: 'line',
        source: 'boai-buffer',
        paint: {
          'line-color': isLight ? '#0d9488' : '#2dd4bf',
          'line-width': 2.2,
          'line-dasharray': [5, 3],
          'line-opacity': 0.7,
        },
      });

      // 真實 OSM 高雄捷運紅線地下軌道（博愛二路下方虛線標示）
      if (this.staticGis.mrtTrack) {
        this.map.addSource('mrt-track', { type: 'geojson', data: this.staticGis.mrtTrack });
        this.map.addLayer({
          id: 'mrt-track-line',
          type: 'line',
          source: 'mrt-track',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#f43f5e', 'line-width': 3, 'line-dasharray': [3, 3], 'line-opacity': 0.65 },
        });
      }

      // 真實 OSM 高雄環狀輕軌軌道（大順一路／美術館路 C22–C24）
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

    /** Stage 2: GPU 路況色帶 + 車輛行進光尾 + 叢集標記 (VD / YouBike / Parking / ETA) */
    addRealtimeGpuLayers() {
      const emptyFC = { type: 'FeatureCollection', features: [] };

      // 1. 路段路況色帶（100% 真實 OSM 道路幾何）
      this.map.addSource('src-traffic', { type: 'geojson', data: emptyFC });
      this.map.addLayer({
        id: 'lyr-traffic',
        type: 'line',
        source: 'src-traffic',
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: this.layers.traffic ? 'visible' : 'none' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 3.5, 17, 7.5],
          'line-opacity': 0.72,
        },
      });

      // 2. 車輛沿路行進發光尾跡（仿影片中公車沿車道滑行的青色光軌）
      this.map.addSource('src-trails', { type: 'geojson', data: emptyFC });
      this.map.addLayer({
        id: 'lyr-trails',
        type: 'line',
        source: 'src-trails',
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: this.layers.transit ? 'visible' : 'none' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 4, 17, 7],
          'line-opacity': 0.9,
        },
      });

      // 3. VD 車流偵測點
      this.map.addSource('src-vd', { type: 'geojson', data: emptyFC });
      this.map.addLayer({
        id: 'lyr-vd',
        type: 'circle',
        source: 'src-vd',
        layout: { visibility: this.layers.vd ? 'visible' : 'none' },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 5.5, 17, 9],
          'circle-color': ['get', 'color'],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#06101e',
        },
      });

      // 4. YouBike（GPU Cluster 叢集）
      this.addClusteredPointLayer('src-bikes', 'lyr-bikes', '#84cc16', '#a3e635', this.layers.bikes);

      // 5. 停車場（GPU Cluster 叢集）
      this.addClusteredPointLayer('src-parking', 'lyr-parking', '#3b82f6', ['case', ['get', 'isFull'], '#f43f5e', '#60a5fa'], this.layers.parking);

      // 6. 到站預估站點（GPU Cluster 叢集）
      this.addClusteredPointLayer('src-eta', 'lyr-eta', '#9333ea', ['get', 'color'], this.layers.eta);
    }

    addClusteredPointLayer(sourceId, layerPrefix, clusterColor, pointColor, visible) {
      const vis = visible ? 'visible' : 'none';
      this.map.addSource(sourceId, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        cluster: true,
        clusterMaxZoom: 15.2,
        clusterRadius: 38,
      });
      this.map.addLayer({
        id: `${layerPrefix}-cluster`,
        type: 'circle',
        source: sourceId,
        filter: ['has', 'point_count'],
        layout: { visibility: vis },
        paint: {
          'circle-color': clusterColor,
          'circle-radius': ['step', ['get', 'point_count'], 14, 5, 18],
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
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 6.5, 17, 10.5],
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
      for (const cid of ['lyr-bikes-cluster', 'lyr-parking-cluster', 'lyr-eta-cluster']) {
        this.map.on('click', cid, (e) => {
          const f = e.features?.[0];
          if (f) this.flyTo(f.geometry.coordinates[0], f.geometry.coordinates[1], this.map.getZoom() + 1.5, 55);
        });
      }
    }

    renderLandmarks() {
      this.landmarkMarkers.forEach((m) => m.remove());
      this.landmarkMarkers = [];
      if (!this.map || !this.staticGis) return;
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

    /** 60fps 沿真實 OSM 道路／軌道滑行 + 光尾更新 */
    startAnimationLoop() {
      const tick = (ts) => {
        if (this.engine === 'maplibre' && this.map && this.mapReady) {
          const nowSec = Date.now() / 1000;
          const trailFeatures = [];

          for (const [key, entry] of this.vehicleMarkers.entries()) {
            const it = entry.item;
            if (entry.pathCoords && entry.pathCoords.length >= 2 && typeof it.cycleSec === 'number' && typeof it.phase === 'number') {
              // 100% 沿真實 OSM 道路／軌道折線連續推進，絕不跨街區捷徑！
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
              // TDX 真實回報座標平滑內插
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

          // 每 80ms 更新一次 GPU 車輛行進光尾（兼顧 60fps 效能與視覺流暢度）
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
      const opts = { center: [lng, lat], zoom, pitch, duration: 850, essential: true };
      if (typeof bearing === 'number') opts.bearing = bearing;
      this.map.flyTo(opts);
    }

    applyPreset(preset) {
      this.followingKey = null;
      this.flyTo(preset.center[0], preset.center[1], preset.zoom, preset.pitch, preset.bearing);
    }

    setTheme(theme) {
      this.theme = theme;
      if (this.engine === 'maplibre' && this.map) {
        this.mapReady = false;
        this.map.setStyle(theme === 'light' ? DAY_STYLE : NIGHT_STYLE);
      }
    }

    setLayerVisibility(key, visible) {
      this.layers[key] = visible;
      if (this.engine === 'maplibre' && this.map && this.mapReady) {
        const vis = visible ? 'visible' : 'none';
        const mapLayerMap = {
          vd: ['lyr-vd'],
          traffic: ['lyr-traffic'],
          transit: ['lyr-trails'],
          bikes: ['lyr-bikes', 'lyr-bikes-cluster'],
          parking: ['lyr-parking', 'lyr-parking-cluster'],
          eta: ['lyr-eta', 'lyr-eta-cluster'],
          buildings: [
            'topoexport-buildings-tall',
            'topoexport-buildings-detail',
            'boai-3d-buildings-tall',
            'boai-3d-buildings-detail',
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
