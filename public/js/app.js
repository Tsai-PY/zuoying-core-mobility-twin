/**
 * 左營核心區三運具即時定位系統 (v5.0) — 公車 / 輕軌 / 捷運主控台
 */
(function () {
  const EYE_ON_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  const state = {
    config: null,
    staticGis: null,
    snapshot: null,
    // 預設以「模擬連線（省流量）」啟動，避免開頁自動消耗 TDX 額度；可隨時點選「TDX 即時」切換
    mode: 'demo',
    proxyBaseUrl: '',
    fetchSeq: 0,
    activePresetId: '05',
    activeTab: 'bus',
    searchQuery: '',
    selected: null,
    following: false,
    leftCollapsed: false,
    mobileDrawerOpen: false,
    mobilePresetOpen: false,
    mapReady: false,
    mapReadyMs: null,
  };

  const els = {};
  let mapEngine = null;
  let staticEngine = null;

  document.addEventListener('DOMContentLoaded', () => {
    document.body.classList.add('map-booting');
    cacheDom();
    initEyeIcons();
    bindEvents();
    setupDialogLightDismissFallback();
    registerServiceWorker();
    startClock();
    bootstrap();
  });

  function cacheDom() {
    const ids = [
      'offlineBanner', 'clockDate', 'clockTime', 'btnModeDemo', 'btnModeLive', 'tdxProxyInput', 'btnApplyTdxProxy', 'tdxProxyMsg',
      'btnRefreshNow', 'btnOpenInfo', 'btnFullscreen', 'leftDrawer', 'mobileDrawerHandle',
      'viewOverview', 'viewSearch', 'viewDetail', 'btnCollapseLeft', 'btnExpandLeft', 'collapsedSummary',
      'kpiBusCount', 'tsBus', 'segBusMoving', 'kpiBusMoving', 'kpiBusStopped', 'kpiBusSpeed', 'provBus',
      'kpiLrtCount', 'tsLrt', 'provLrt', 'kpiMrtCount', 'tsMrt', 'mrtBoardSummary', 'provMrt',
      'kpiBikeCount', 'tsBike', 'segBikeRent', 'kpiBikeRent', 'kpiBikeReturn', 'provBike',
      'kpiParkCount', 'tsPark', 'kpiParkSpaces', 'provPark', 'kpiVdCount', 'tsVd', 'kpiVdSpeed', 'provVd',
      'btnOpenSearch', 'btnBackOverviewFromSearch', 'btnCloseSearch', 'searchInput', 'searchResultList',
      'btnBackFromDetail', 'btnCloseDetail', 'detailContent', 'btnDetailAction',
      'presetDock', 'presetButtons', 'btnOrbit', 'modeBadgePill',
      'btnCompass', 'btnThemeToggle', 'btnBuildingsToggle', 'btnResetHome', 'btnZoomIn', 'btnZoomOut',
      'coordReadout', 'mobBtnOverview', 'mobBtnSearch', 'mobBtnPresets', 'mobBtnTheme',
      'infoDialog', 'btnCloseDialog', 'btnEngineMaplibre', 'btnEngineGoogle', 'gmapsKeyInput', 'btnApplyGmapsKey',
      'gmapsErrorMsg', 'themeColorMeta', 'mapLoadingOverlay', 'loadingStageText', 'loadingBarFill', 'overviewScope',
    ];
    for (const id of ids) els[id] = document.getElementById(id);
  }

  function initEyeIcons() {
    document.querySelectorAll('.eye-btn').forEach((btn) => {
      btn.innerHTML = btn.classList.contains('active') ? EYE_ON_SVG : EYE_OFF_SVG;
    });
  }

  async function bootstrap() {
    try {
      const isStaticHost =
        location.hostname.endsWith('github.io') || location.protocol === 'file:';

      // 平行預載 OSM 路網與白模 3D 建物，並於 GitHub Pages 直接跳過 /api/config 省去一次 404 來回延遲
      const buildingsPromise = fetch('./data/baimo-buildings.geojson')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

      if (isStaticHost) {
        const osmRes = await fetch('./data/osm-network.json');
        const osmNet = await osmRes.json();
        staticEngine = new window.StaticOsmEngine(osmNet);
        state.config = staticEngine.getConfig();
        state.staticGis = staticEngine.getStaticGis();
      } else {
        try {
          const cfgRes = await fetch('./api/config');
          if (!cfgRes.ok) throw new Error('No backend API');
          state.config = await cfgRes.json();
          const gisRes = await fetch('./api/static-gis');
          state.staticGis = await gisRes.json();
        } catch (_) {
          const osmRes = await fetch('./data/osm-network.json');
          const osmNet = await osmRes.json();
          staticEngine = new window.StaticOsmEngine(osmNet);
          state.config = staticEngine.getConfig();
          state.staticGis = staticEngine.getStaticGis();
        }
      }

      const savedProxy = (() => {
        try { return (localStorage.getItem('zuoying-tdx-proxy-url') || '').trim().replace(/\/+$/, ''); } catch (_) { return ''; }
      })();
      if (savedProxy) {
        state.proxyBaseUrl = savedProxy;
        if (els.tdxProxyInput) els.tdxProxyInput.value = savedProxy;
      }

      if (state.config.googleMapsApiKey) els.gmapsKeyInput.value = state.config.googleMapsApiKey;
      updateModeButtonsUI();

      renderPresetButtons();

      // 立即先計算首筆快照（純本地同步演算 < 1ms），不等網路即可與地圖同步渲染
      if (staticEngine) {
        state.snapshot = staticEngine.getSnapshot();
        renderAll();
      }

      mapEngine = new window.BoaiCoreMapEngine({
        onSelect: (type, item) => openDetail(type, item),
        onProgress: (pct, msg) => {
          if (els.loadingBarFill) els.loadingBarFill.style.width = `${pct}%`;
          if (els.loadingStageText && msg) els.loadingStageText.textContent = msg;
        },
        onReady: ({ mapReadyMs }) => {
          state.mapReady = true;
          state.mapReadyMs = mapReadyMs;
          if (els.overviewScope) {
            els.overviewScope.textContent = `三運具 · ${(mapReadyMs / 1000).toFixed(2)}s`;
          }
          if (state.snapshot) {
            renderAll();
            mapEngine.updateSnapshot(state.snapshot);
          }
          document.body.classList.remove('map-booting');
          els.mapLoadingOverlay?.classList.add('ready');
        },
        onCameraChange: (cam) => {
          if (cam.followStopped) {
            state.following = false;
            updateDetailActionButton();
            return;
          }
          if (typeof cam.lat === 'number' && typeof cam.lng === 'number') {
            els.coordReadout.textContent = `中心 ${cam.lat.toFixed(4)}°N, ${cam.lng.toFixed(4)}°E`;
          }
        },
      });
      mapEngine.init(state.staticGis, buildingsPromise);

      if (!staticEngine) await fetchSnapshot();
      const intervalMs = (state.config.refreshIntervalSec || 15) * 1000;
      setInterval(fetchSnapshot, intervalMs);
    } catch (err) {
      console.error('[Bootstrap error]', err);
      document.body.classList.remove('map-booting');
      els.mapLoadingOverlay?.classList.add('ready');
    }
  }

  function updateModeButtonsUI(loadingLive = false) {
    const isLive = state.mode === 'live';
    els.btnModeDemo?.classList.toggle('active', !isLive);
    els.btnModeDemo?.setAttribute('aria-pressed', String(!isLive));
    els.btnModeLive?.classList.toggle('active', isLive);
    els.btnModeLive?.setAttribute('aria-pressed', String(isLive));
    const liveLabel = els.btnModeLive?.querySelector('span:last-child');
    if (liveLabel) liveLabel.textContent = loadingLive ? 'TDX 載入中…' : 'TDX 即時';
  }

  async function fetchSnapshot({ force = false } = {}) {
    const seq = ++state.fetchSeq;
    const reqMode = state.mode;
    if (reqMode === 'live' && force) updateModeButtonsUI(true);
    try {
      let data;
      const qs = `mode=${encodeURIComponent(reqMode)}${force ? '&refresh=1' : ''}`;
      if (reqMode === 'live' && state.proxyBaseUrl) {
        const res = await fetch(`${state.proxyBaseUrl}/api/snapshot?${qs}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`代理伺服器 HTTP ${res.status}`);
        data = await res.json();
      } else if (staticEngine && reqMode !== 'live') {
        data = staticEngine.getSnapshot();
      } else {
        const res = await fetch(`./api/snapshot?${qs}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
      }
      // 丟棄已過期的舊請求回應（防止切到 TDX 即時後被先前模擬請求覆寫）
      if (seq !== state.fetchSeq) return;
      if (data.offline) {
        els.offlineBanner.classList.remove('hidden');
        return;
      }
      els.offlineBanner.classList.add('hidden');
      state.snapshot = data;
      updateModeButtonsUI(false);
      if (state.mapReady) {
        renderAll();
        mapEngine?.updateSnapshot(data);
      }
    } catch (err) {
      if (seq !== state.fetchSeq) return;
      console.warn('[Snapshot error]', err.message);
      if (state.mode === 'live') {
        state.mode = 'demo';
        updateModeButtonsUI(false);
      }
    }
  }

  function renderAll() {
    const snap = state.snapshot;
    if (!snap) return;
    const { meta, summary, mrtStations } = snap;
    const ts = meta.timestamps || {};
    const isLive = meta.mode === 'live';

    updateModeButtonsUI();
    const modeTag = isLive ? '真即時' : '模擬';
    const setProv = (el, t, src, cycle) => {
      if (!el) return;
      el.textContent = `${modeTag} · ${formatTimeOnly(t)} · ${src} · ${cycle}`;
      el.classList.toggle('live', isLive);
    };

    // 1. 市區公車
    els.kpiBusCount.textContent = summary.busCount;
    els.tsBus.textContent = formatTimeOnly(ts.bus || meta.updatedAt);
    setProv(els.provBus, ts.bus || meta.updatedAt, isLive ? 'TDX 公車 A1' : '模擬/OSM', '25s');
    els.kpiBusMoving.textContent = summary.movingBuses;
    els.kpiBusStopped.textContent = summary.stoppedBuses;
    els.kpiBusSpeed.textContent = summary.avgBusSpeed !== null ? summary.avgBusSpeed : '—';
    els.segBusMoving.style.width = summary.busCount ? `${(summary.movingBuses / summary.busCount) * 100}%` : '0%';

    // 2. 環狀輕軌（TDX 真即時無列車 GPS 時顯示 C22–C24 看板站數）
    const lrtCount = summary.lrtTrainCount > 0 ? summary.lrtTrainCount : (snap.lrtStations || []).length;
    els.kpiLrtCount.textContent = lrtCount;
    els.tsLrt.textContent = formatTimeOnly(ts.eta || ts.bus || meta.updatedAt);
    setProv(els.provLrt, ts.eta || ts.bus || meta.updatedAt, isLive ? 'TDX KLRT 看板' : '模擬/OSM', '30s');

    // 3. 高雄捷運紅線（R14 / R13 到站看板，非列車位置）
    els.kpiMrtCount.textContent = (mrtStations || []).length;
    els.tsMrt.textContent = formatTimeOnly(ts.eta || meta.updatedAt);
    setProv(els.provMrt, ts.eta || meta.updatedAt, isLive ? 'TDX KRTC 看板' : '模擬看板', '30s');
    els.mrtBoardSummary.innerHTML = (mrtStations || [])
      .map((st) => {
        const n = st.arrivals?.[0]?.estimateMin ?? '--';
        const s = st.arrivals?.[1]?.estimateMin ?? '--';
        return `
          <button type="button" class="mrt-mini-row" data-pick-mrt="${st.stationId}">
            <strong>${escapeHtml(st.stationId)}</strong>
            <span>北${n}分 / 南${s}分</span>
          </button>`;
      })
      .join('');

    // 4. YouBike 2.0 租借站點與可借／可還數
    if (els.kpiBikeCount) {
      const bikes = snap.bikes || [];
      const rent = summary.totalRentBikes ?? bikes.reduce((a, b) => a + b.availableRent, 0);
      const ret = summary.totalReturnSpaces ?? bikes.reduce((a, b) => a + b.availableReturn, 0);
      const totalSlots = rent + ret;
      els.kpiBikeCount.textContent = bikes.length;
      if (els.tsBike) els.tsBike.textContent = formatTimeOnly(ts.bike || meta.updatedAt);
      setProv(els.provBike, ts.bike || meta.updatedAt, isLive ? 'TDX YouBike' : '模擬站位', '60s');
      if (els.kpiBikeRent) els.kpiBikeRent.textContent = rent;
      if (els.kpiBikeReturn) els.kpiBikeReturn.textContent = ret;
      if (els.segBikeRent) els.segBikeRent.style.width = totalSlots ? `${(rent / totalSlots) * 100}%` : '0%';
    }

    // 5. 路外停車場空位
    if (els.kpiParkCount) {
      const lots = snap.parking || [];
      els.kpiParkCount.textContent = lots.length;
      if (els.tsPark) els.tsPark.textContent = formatTimeOnly(ts.parking || meta.updatedAt);
      setProv(els.provPark, ts.parking || meta.updatedAt, isLive ? 'TDX 路外停車' : '模擬場站', '120s');
      if (els.kpiParkSpaces) els.kpiParkSpaces.textContent = summary.totalParkingSpaces ?? lots.reduce((a, p) => a + (p.availableSpaces || 0), 0);
    }

    // 6. VD 車流偵測
    if (els.kpiVdCount) {
      const vds = snap.vdDetectors || [];
      els.kpiVdCount.textContent = vds.length;
      if (els.tsVd) els.tsVd.textContent = formatTimeOnly(ts.vd || meta.updatedAt);
      setProv(els.provVd, ts.vd || meta.updatedAt, isLive ? 'TDX VD 偵測' : '模擬路段', '60s');
      if (els.kpiVdSpeed) els.kpiVdSpeed.textContent = summary.weightedAvgSpeed > 0 ? summary.weightedAvgSpeed : '—';
    }

    els.collapsedSummary.textContent = `${isLive ? 'TDX' : '模擬'} · 公車 ${summary.busCount} · 單車 ${(snap.bikes || []).length} 站`;

    if (!els.viewSearch.classList.contains('hidden')) renderSearchList();
    if (!els.viewDetail.classList.contains('hidden') && state.selected) {
      const updated = mapEngine?.findItem(state.selected.type, state.selected.id);
      if (updated) renderDetailContent(state.selected.type, updated);
    }
  }

  function renderPresetButtons() {
    if (!state.staticGis) return;
    els.presetButtons.innerHTML = state.staticGis.presets
      .map(
        (p) => `
        <button type="button" class="preset-btn ${p.id === state.activePresetId ? 'active' : ''}" data-preset-id="${p.id}">
          <span class="preset-num">${p.id}</span>${escapeHtml(p.name)}
        </button>`
      )
      .join('');
  }

  function activatePreset(presetId) {
    const preset = state.staticGis?.presets.find((p) => p.id === presetId);
    if (!preset) return;
    state.activePresetId = preset.id;
    renderPresetButtons();
    mapEngine?.applyPreset(preset);
    if (isMobile()) {
      state.mobilePresetOpen = false;
      els.presetDock.classList.remove('mobile-open');
    }
  }

  function showDrawerView(viewName) {
    els.viewOverview.classList.toggle('hidden', viewName !== 'overview');
    els.viewSearch.classList.toggle('hidden', viewName !== 'search');
    els.viewDetail.classList.toggle('hidden', viewName !== 'detail');
    if (isMobile()) {
      state.mobileDrawerOpen = true;
      els.leftDrawer.classList.add('mobile-open');
      state.mobilePresetOpen = false;
      els.presetDock.classList.remove('mobile-open');
    } else if (state.leftCollapsed) {
      setLeftCollapsed(false);
    }
  }

  /** P1：面板分頁與地圖圖層自動連動（切到哪個運具分頁即自動開啟對應圖層與眼睛按鈕） */
  function syncLayerForTab(tab) {
    const mapKey = { bus: 'buses', lrt: 'lrt', mrt: 'mrt', bike: 'bikes', parking: 'parking', vd: 'vd' }[tab];
    if (!mapKey || !mapEngine) return;
    if (!mapEngine.layers[mapKey]) {
      const eyeBtn = document.querySelector(`[data-layer-toggle="${mapKey}"]`);
      if (eyeBtn) {
        eyeBtn.classList.add('active');
        eyeBtn.innerHTML = EYE_ON_SVG;
      }
      mapEngine.setLayerVisibility(mapKey, true);
    }
  }

  function openSearch(tab = state.activeTab) {
    state.activeTab = tab;
    syncLayerForTab(tab);
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    showDrawerView('search');
    renderSearchList();
    setTimeout(() => els.searchInput.focus(), 60);
  }

  function renderSearchList() {
    const s = state.snapshot;
    if (!s) return;
    const q = state.searchQuery.trim().toLowerCase();
    let html = '';

    if (state.activeTab === 'bus') {
      html = s.buses
        .filter((b) => !q || b.routeName.toLowerCase().includes(q) || b.plateNumb.toLowerCase().includes(q) || b.nextStop.toLowerCase().includes(q))
        .map(
          (b) => `
          <button type="button" class="result-item" data-pick-type="bus" data-pick-id="${b.id}">
            <div class="result-main">
              <div class="result-title">🚌 ${escapeHtml(b.routeName)} · ${escapeHtml(b.plateNumb)}</div>
              <div class="result-sub">${escapeHtml(b.direction)} · 鄰近 ${escapeHtml(b.nextStop)}</div>
            </div>
            <span class="result-badge">${b.speed} km/h</span>
          </button>`
        )
        .join('');
    } else if (state.activeTab === 'lrt') {
      if (s.lrtTrains && s.lrtTrains.length > 0) {
        html = s.lrtTrains
          .filter((t) => !q || t.trainNo.toLowerCase().includes(q) || t.currentStation.toLowerCase().includes(q))
          .map(
            (t) => `
            <button type="button" class="result-item" data-pick-type="lrt" data-pick-id="${t.id}">
              <div class="result-main">
                <div class="result-title">🚈 ${escapeHtml(t.trainNo)} · ${escapeHtml(t.status)}</div>
                <div class="result-sub">${escapeHtml(t.direction)}</div>
              </div>
              <span class="result-badge">${t.speed} km/h</span>
            </button>`
          )
          .join('');
      } else {
        html = (s.lrtStations || [])
          .filter((st) => !q || st.name.toLowerCase().includes(q) || st.stationId.toLowerCase().includes(q))
          .map((st) => {
            const mins = (st.arrivals || []).map((a) => (a.estimateMin !== null ? `${a.estimateMin}分` : '進站')).slice(0, 2).join(' / ');
            return `
            <button type="button" class="result-item" data-pick-type="lrt_station" data-pick-id="${st.stationId}">
              <div class="result-main">
                <div class="result-title">🚈 ${escapeHtml(st.stationId)} ${escapeHtml(st.name)}</div>
                <div class="result-sub">TDX 輕軌到站看板</div>
              </div>
              <span class="result-badge">${mins || '看板'}</span>
            </button>`;
          })
          .join('');
      }
    } else if (state.activeTab === 'mrt') {
      html = (s.mrtStations || [])
        .filter((m) => !q || m.name.toLowerCase().includes(q) || m.stationId.toLowerCase().includes(q))
        .map((m) => {
          const n = m.arrivals?.[0]?.estimateMin ?? '--';
          const so = m.arrivals?.[1]?.estimateMin ?? '--';
          return `
          <button type="button" class="result-item" data-pick-type="mrt_station" data-pick-id="${m.stationId}">
            <div class="result-main">
              <div class="result-title">🚇 ${escapeHtml(m.stationId)} ${escapeHtml(m.name)}</div>
              <div class="result-sub">到站看板（非列車位置）· 北${n}分 / 南${so}分</div>
            </div>
            <span class="result-badge congested">看板</span>
          </button>`;
        })
        .join('');
    } else if (state.activeTab === 'bike') {
      html = (s.bikes || [])
        .filter((b) => !q || b.name.toLowerCase().includes(q) || b.road.toLowerCase().includes(q))
        .map(
          (b) => `
          <button type="button" class="result-item" data-pick-type="bike" data-pick-id="${b.id}">
            <div class="result-main">
              <div class="result-title">🚲 ${escapeHtml(b.name)}</div>
              <div class="result-sub">${escapeHtml(b.road)}</div>
            </div>
            <span class="result-badge bike">借 ${b.availableRent} / 還 ${b.availableReturn}</span>
          </button>`
        )
        .join('');
    } else if (state.activeTab === 'parking') {
      html = (s.parking || [])
        .filter((p) => !q || p.name.toLowerCase().includes(q) || p.road.toLowerCase().includes(q))
        .map(
          (p) => `
          <button type="button" class="result-item" data-pick-type="parking" data-pick-id="${p.id}">
            <div class="result-main">
              <div class="result-title">🅿 ${escapeHtml(p.name)}</div>
              <div class="result-sub">${escapeHtml(p.road)}</div>
            </div>
            <span class="result-badge ${p.isFull ? 'congested' : 'parking'}">${p.isFull ? '滿位' : `空 ${p.availableSpaces} 格`}</span>
          </button>`
        )
        .join('');
    } else if (state.activeTab === 'vd') {
      html = (s.vdDetectors || [])
        .filter((v) => !q || v.name.toLowerCase().includes(q) || v.road.toLowerCase().includes(q))
        .map(
          (v) => `
          <button type="button" class="result-item" data-pick-type="vd" data-pick-id="${v.id}">
            <div class="result-main">
              <div class="result-title">📡 ${escapeHtml(v.name)}</div>
              <div class="result-sub">5分鐘 ${v.volume5Min} 輛 · ${escapeHtml(v.levelLabel)}</div>
            </div>
            <span class="result-badge">${v.speed > 0 ? `${v.speed} km/h` : '—'}</span>
          </button>`
        )
        .join('');
    }

    // P2：清單重繪保留捲動位置且內容未變時不重寫 DOM，徹底避免跳動
    const nextHtml = html || '<div class="meta-line" style="padding:16px 4px;">查無符合的交通資料項目。</div>';
    if (els.searchResultList.dataset.lastHtml !== nextHtml) {
      const prevScroll = els.searchResultList.scrollTop;
      els.searchResultList.innerHTML = nextHtml;
      els.searchResultList.dataset.lastHtml = nextHtml;
      els.searchResultList.scrollTop = prevScroll;
    }
  }

  /** P2：詳情卡標準資料溯源列（資料模式、資料時間、延遲、WGS84 座標、來源） */
  function buildProvenanceHtml(item) {
    const isLive = state.snapshot?.meta?.mode === 'live';
    const modeLabel = isLive ? 'TDX 真即時' : '模擬展示（省流量）';
    const lat = typeof item.lat === 'number' ? item.lat.toFixed(5) : '--';
    const lng = typeof item.lng === 'number' ? item.lng.toFixed(5) : '--';
    const delay = typeof item.delaySec === 'number' ? `約 ${item.delaySec} 秒` : (isLive ? '約 5–30 秒' : '即時合成');
    const src = item.source || (isLive ? '交通部 TDX Open API' : '本機模擬引擎 / OSM 路網');
    return `
      <div class="telemetry-list" style="margin-top:8px">
        <div class="telemetry-row"><span>資料模式</span><strong>${modeLabel}</strong></div>
        <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime || state.snapshot?.meta?.updatedAt)}</strong></div>
        <div class="telemetry-row"><span>預估延遲</span><strong>${delay}</strong></div>
        <div class="telemetry-row"><span>WGS84 座標</span><strong>${lat}°N, ${lng}°E</strong></div>
        <div class="telemetry-row"><span>資料來源</span><strong>${escapeHtml(src)}</strong></div>
      </div>`;
  }

  function openDetail(type, item) {
    const id = item.id || item.stationId;
    state.selected = { type, id };
    state.following = false;
    renderDetailContent(type, item);
    updateDetailActionButton();
    showDrawerView('detail');
  }

  function renderDetailContent(type, item) {
    if (type === 'bus') {
      els.detailContent.innerHTML = `
        <span class="detail-badge">市區公車 · ${escapeHtml(item.plateNumb)}</span>
        <h2 class="detail-heading">${escapeHtml(item.routeName)}（${escapeHtml(item.direction)}）</h2>
        <div class="detail-sub">${escapeHtml(item.endpoints)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">回報車速</div><div class="detail-kpi-val">${item.speed} <span style="font-size:14px">km/h</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">車機方位</div><div class="detail-kpi-val">${item.heading}°</div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>行駛狀態</span><strong>${escapeHtml(item.status)}</strong></div>
          <div class="telemetry-row"><span>鄰近站牌</span><strong>${escapeHtml(item.nextStop)}</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'lrt') {
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-lrt)">高雄環狀輕軌 · ${escapeHtml(item.trainNo)}</span>
        <h2 class="detail-heading">${escapeHtml(item.lineName)}</h2>
        <div class="detail-sub">${escapeHtml(item.direction)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">列車速率</div><div class="detail-kpi-val">${item.speed} <span style="font-size:14px">km/h</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">營運狀態</div><div class="detail-kpi-val" style="font-size:18px">${escapeHtml(item.status)}</div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>目前區段</span><strong>${escapeHtml(item.currentStation)}</strong></div>
          <div class="telemetry-row"><span>下一車站</span><strong>${escapeHtml(item.nextStation)}</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'mrt_station') {
      const rows = (item.arrivals || [])
        .map(
          (a) => `
          <div class="eta-row">
            <div><strong>${escapeHtml(a.direction)}</strong><div class="meta-line">KRTC 到站看板</div></div>
            <span class="eta-time">${a.estimateMin !== null ? `約 ${a.estimateMin} 分` : '進站中'}</span>
          </div>`
        )
        .join('');
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-congested);background:rgba(244,63,94,0.16)">到站看板，非列車位置 · ${escapeHtml(item.stationId)}</span>
        <h2 class="detail-heading">捷運 ${escapeHtml(item.stationId)} ${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.address)}</div>
        ${rows}
        <div class="mrt-honest-note">※ TDX 未提供高雄捷運即時列車 GPS，此處僅顯示固定車站雙向到站分鐘數，不模擬移動列車。</div>`;
    } else if (type === 'lrt_station') {
      const rows = (item.arrivals || [])
        .map(
          (a) => `
          <div class="eta-row">
            <div><strong>${escapeHtml(a.direction)}</strong><div class="meta-line">${escapeHtml(a.status || 'KLRT 到站看板')}</div></div>
            <span class="eta-time">${a.estimateMin !== null ? `約 ${a.estimateMin} 分` : '進站中'}</span>
          </div>`
        )
        .join('');
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-lrt)">輕軌到站看板 · ${escapeHtml(item.stationId)}</span>
        <h2 class="detail-heading">輕軌 ${escapeHtml(item.stationId)} ${escapeHtml(item.name)}</h2>
        ${rows}
        <div class="telemetry-list"><div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div></div>`;
    } else if (type === 'parking') {
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-parking);background:rgba(96,165,250,0.18)">${escapeHtml(item.kind || '路外停車場')}</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">剩餘空位</div><div class="detail-kpi-val" style="color:${item.isFull ? 'var(--c-congested)' : 'var(--c-parking)'}">${item.availableSpaces}</div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">總車位</div><div class="detail-kpi-val">${item.totalSpaces}</div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>費率說明</span><strong>${escapeHtml(item.fare || '依現場公告')}</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'vd') {
      els.detailContent.innerHTML = `
        <span class="detail-badge">VD 車流偵測器（路段化）</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">車道均速</div><div class="detail-kpi-val">${item.speed} <span style="font-size:13px">km/h</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">5分鐘車流</div><div class="detail-kpi-val">${item.volume5Min}</div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>路況狀態</span><strong>${escapeHtml(item.levelLabel)}</strong></div>
          <div class="telemetry-row"><span>估算壅塞長度</span><strong>${item.congestionLengthM ? `${item.congestionLengthM} m` : '0 m（順暢）'}</strong></div>
        </div>`;
    } else if (type === 'bike') {
      const lowNote = item.availableRent <= 3 || item.availableReturn <= 3 ? ' · ⚠ 低量警示' : '';
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-bike);background:rgba(245,158,11,0.18)">YouBike 2.0 租借站${lowNote}</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">可借車輛</div><div class="detail-kpi-val" style="color:${item.availableRent <= 3 ? '#ef4444' : 'var(--c-bike)'}">${item.availableRent}</div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">可還空位</div><div class="detail-kpi-val" style="color:${item.availableReturn <= 3 ? '#ef4444' : 'inherit'}">${item.availableReturn}</div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>一般車 2.0</span><strong>${item.generalBikes ?? item.availableRent} 輛</strong></div>
          <div class="telemetry-row"><span>電輔車 2.0E</span><strong>${item.electricBikes ?? 0} 輛</strong></div>
          <div class="telemetry-row"><span>總停車柱</span><strong>${item.capacity ?? (item.availableRent + item.availableReturn)} 柱</strong></div>
        </div>`;
    }
    els.detailContent.insertAdjacentHTML('beforeend', buildProvenanceHtml(item));
  }

  function updateDetailActionButton() {
    if (!state.selected) return;
    const isVehicle = state.selected.type === 'bus' || state.selected.type === 'lrt';
    els.btnDetailAction.textContent = isVehicle
      ? state.following ? '停止跟隨車輛' : '鏡頭跟隨車輛'
      : '重新定位至車站';
  }

  function bindEvents() {
    els.btnModeDemo?.addEventListener('click', () => {
      state.mode = 'demo';
      updateModeButtonsUI(false);
      fetchSnapshot({ force: true });
    });
    els.btnModeLive?.addEventListener('click', async () => {
      const hasBackendLive = Boolean(state.config?.hasTdxCredentials) || Boolean(state.proxyBaseUrl);
      if (!hasBackendLive) {
        if (els.tdxProxyMsg) {
          els.tdxProxyMsg.textContent = '目前為純靜態網頁，尚無 TDX 後端代理。請於本機啟動 server.js 開啟 http://localhost:3080，或在上方輸入代理網址後套用。';
          els.tdxProxyMsg.classList.remove('hidden');
        }
        els.infoDialog?.showModal();
        return;
      }
      state.mode = 'live';
      updateModeButtonsUI(true);
      await fetchSnapshot({ force: true });
    });
    els.btnApplyTdxProxy?.addEventListener('click', async () => {
      const url = (els.tdxProxyInput?.value || '').trim().replace(/\/+$/, '');
      if (!url) {
        state.proxyBaseUrl = '';
        try { localStorage.removeItem('zuoying-tdx-proxy-url'); } catch (_) {}
        if (els.tdxProxyMsg) { els.tdxProxyMsg.textContent = '已清除自訂代理網址，切回模擬連線。'; els.tdxProxyMsg.classList.remove('hidden'); }
        state.mode = 'demo';
        updateModeButtonsUI(false);
        fetchSnapshot({ force: true });
        return;
      }
      try {
        const res = await fetch(`${url}/api/config`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const cfg = await res.json();
        if (!cfg.hasTdxCredentials) throw new Error('此代理伺服器尚未設定 TDX 金鑰');
        state.proxyBaseUrl = url;
        try { localStorage.setItem('zuoying-tdx-proxy-url', url); } catch (_) {}
        state.mode = 'live';
        updateModeButtonsUI(true);
        els.tdxProxyMsg?.classList.add('hidden');
        els.infoDialog?.close();
        await fetchSnapshot({ force: true });
      } catch (err) {
        if (els.tdxProxyMsg) {
          els.tdxProxyMsg.textContent = `連線代理失敗：${err.message}`;
          els.tdxProxyMsg.classList.remove('hidden');
        }
      }
    });
    els.btnRefreshNow.addEventListener('click', () => fetchSnapshot({ force: true }));
    els.btnOpenInfo.addEventListener('click', () => els.infoDialog.showModal());
    els.btnCloseDialog.addEventListener('click', () => els.infoDialog.close());
    els.btnFullscreen.addEventListener('click', toggleFullscreen);

    els.btnCollapseLeft.addEventListener('click', () => (isMobile() ? closeMobileDrawer() : setLeftCollapsed(true)));
    els.btnExpandLeft.addEventListener('click', () => setLeftCollapsed(false));
    els.mobileDrawerHandle.addEventListener('click', closeMobileDrawer);

    document.querySelectorAll('[data-open-tab]').forEach((btn) => {
      btn.addEventListener('click', () => openSearch(btn.dataset.openTab));
    });

    els.mrtBoardSummary.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-mrt]');
      if (btn) mapEngine?.selectEntity('mrt_station', btn.dataset.pickMrt, true);
    });

    document.querySelectorAll('[data-layer-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.layerToggle;
        const next = !btn.classList.contains('active');
        btn.classList.toggle('active', next);
        btn.innerHTML = next ? EYE_ON_SVG : EYE_OFF_SVG;
        mapEngine?.setLayerVisibility(key, next);
      });
    });

    els.btnOpenSearch.addEventListener('click', () => openSearch(state.activeTab));
    els.btnBackOverviewFromSearch.addEventListener('click', () => showDrawerView('overview'));
    els.btnCloseSearch.addEventListener('click', () => (isMobile() ? closeMobileDrawer() : showDrawerView('overview')));
    els.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderSearchList();
    });
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab;
        syncLayerForTab(state.activeTab);
        document.querySelectorAll('.tab-btn').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        renderSearchList();
      });
    });
    els.searchResultList.addEventListener('click', (e) => {
      const itemEl = e.target.closest('[data-pick-type]');
      if (itemEl) mapEngine?.selectEntity(itemEl.dataset.pickType, itemEl.dataset.pickId, true);
    });

    els.btnBackFromDetail.addEventListener('click', () => {
      state.following = false;
      mapEngine?.clearSelection();
      openSearch(state.activeTab);
    });
    els.btnCloseDetail.addEventListener('click', () => {
      state.following = false;
      mapEngine?.clearSelection();
      if (isMobile()) closeMobileDrawer();
      else showDrawerView('overview');
    });
    els.btnDetailAction.addEventListener('click', () => {
      if (!state.selected) return;
      const { type, id } = state.selected;
      if (type === 'bus' || type === 'lrt') {
        state.following = mapEngine?.toggleFollow(type, id) || false;
        updateDetailActionButton();
      } else {
        mapEngine?.selectEntity(type, id, true);
      }
    });

    els.presetButtons.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-preset-id]');
      if (btn) activatePreset(btn.dataset.presetId);
    });
    els.btnOrbit.addEventListener('click', () => {
      const active = mapEngine?.toggleOrbit();
      els.btnOrbit.style.color = active ? 'var(--c-smooth)' : '';
    });
    els.btnCompass.addEventListener('click', () => mapEngine?.resetNorth());
    els.btnThemeToggle.addEventListener('click', toggleTheme);
    els.btnBuildingsToggle.addEventListener('click', () => {
      const next = !els.btnBuildingsToggle.classList.contains('active');
      els.btnBuildingsToggle.classList.toggle('active', next);
      document.getElementById('chipBuildings')?.classList.toggle('active', next);
      mapEngine?.setLayerVisibility('buildings', next);
    });
    document.querySelectorAll('[data-opt-layer]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const key = chip.dataset.optLayer;
        const next = !chip.classList.contains('active');
        chip.classList.toggle('active', next);
        if (key === 'buildings') els.btnBuildingsToggle.classList.toggle('active', next);
        mapEngine?.setLayerVisibility(key, next);
      });
    });
    els.btnResetHome.addEventListener('click', () => activatePreset('05'));
    els.btnZoomIn.addEventListener('click', () => mapEngine?.zoomBy(1));
    els.btnZoomOut.addEventListener('click', () => mapEngine?.zoomBy(-1));

    els.mobBtnOverview.addEventListener('click', () => {
      if (state.mobileDrawerOpen && !els.viewOverview.classList.contains('hidden')) closeMobileDrawer();
      else showDrawerView('overview');
    });
    els.mobBtnSearch.addEventListener('click', () => openSearch(state.activeTab));
    els.mobBtnPresets.addEventListener('click', () => {
      closeMobileDrawer();
      state.mobilePresetOpen = !state.mobilePresetOpen;
      els.presetDock.classList.toggle('mobile-open', state.mobilePresetOpen);
    });
    els.mobBtnTheme.addEventListener('click', toggleTheme);

    els.btnEngineMaplibre.addEventListener('click', async () => {
      els.gmapsErrorMsg.classList.add('hidden');
      await mapEngine?.switchEngine('maplibre');
      els.btnEngineMaplibre.classList.add('active');
      els.btnEngineGoogle.classList.remove('active');
      els.modeBadgePill.textContent = 'KHH-CORE · 白模 3D · 僅三運具';
    });
    const applyGoogle = async () => {
      els.gmapsErrorMsg.classList.add('hidden');
      const res = await mapEngine?.switchEngine('google', els.gmapsKeyInput.value.trim());
      if (!res?.ok) {
        els.gmapsErrorMsg.textContent = res?.error || '無法切換 Google Maps';
        els.gmapsErrorMsg.classList.remove('hidden');
        return;
      }
      els.btnEngineGoogle.classList.add('active');
      els.btnEngineMaplibre.classList.remove('active');
      els.modeBadgePill.textContent = 'KHH-CORE · Google Maps';
    };
    els.btnEngineGoogle.addEventListener('click', applyGoogle);
    els.btnApplyGmapsKey.addEventListener('click', applyGoogle);

    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea')) return;
      if (e.key === '/') { e.preventDefault(); openSearch(state.activeTab); }
      else if (e.key.toLowerCase() === 'd') toggleTheme();
      else if (e.key.toLowerCase() === 'r') { const a = mapEngine?.toggleOrbit(); els.btnOrbit.style.color = a ? 'var(--c-smooth)' : ''; }
      else if (e.key.toLowerCase() === 'h' && !isMobile()) setLeftCollapsed(!state.leftCollapsed);
      else if (e.key.toLowerCase() === 'f') toggleFullscreen();
      else if (['1', '2', '3', '4', '5'].includes(e.key)) activatePreset(`0${e.key}`);
    });

    window.addEventListener('online', () => { els.offlineBanner.classList.add('hidden'); fetchSnapshot(); });
    window.addEventListener('offline', () => { els.offlineBanner.classList.remove('hidden'); });
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = next;
    if (els.themeColorMeta) els.themeColorMeta.content = next === 'light' ? '#f8fafc' : '#081222';
    els.btnThemeToggle.textContent = next === 'light' ? '☾' : '☀';
    try { localStorage.setItem('zuoying-color-scheme', next); } catch (_) {}
    mapEngine?.setTheme(next);
  }

  function setLeftCollapsed(collapsed) {
    state.leftCollapsed = collapsed;
    els.leftDrawer.classList.toggle('hidden', collapsed);
    els.btnExpandLeft.classList.toggle('hidden', !collapsed);
  }

  function closeMobileDrawer() {
    state.mobileDrawerOpen = false;
    els.leftDrawer.classList.remove('mobile-open');
  }

  function isMobile() { return window.innerWidth <= 640; }

  function toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  }

  function setupDialogLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const dialog = els.infoDialog;
    if (!dialog) return;
    let pressedOutside = false;
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e); });
    dialog.addEventListener('pointerup', (e) => { if (pressedOutside && isOutside(e)) dialog.close(); });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  function startClock() {
    const update = () => {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      els.clockDate.textContent = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())}`;
      els.clockTime.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    };
    update();
    setInterval(update, 1000);
  }

  function formatTimeOnly(iso) {
    if (!iso) return '--:--:--';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '--:--:--';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
})();
