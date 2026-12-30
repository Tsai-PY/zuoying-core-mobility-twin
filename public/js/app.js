/**
 * 博愛路廊立體都市模型與交通即時資訊系統 (v3.0) — 六列儀表板主控台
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
    mode: 'auto',
    activePresetId: '01',
    activeTab: 'transit',
    searchQuery: '',
    selected: null,
    following: false,
    leftCollapsed: false,
    alertsCollapsed: false,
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
      'offlineBanner', 'clockDate', 'clockTime', 'btnModeToggle', 'statusDot', 'statusLabel',
      'btnRefreshNow', 'btnOpenInfo', 'btnFullscreen', 'leftDrawer', 'mobileDrawerHandle',
      'viewOverview', 'viewSearch', 'viewDetail', 'btnCollapseLeft', 'btnExpandLeft', 'collapsedSummary',
      'kpiVdCount', 'kpiVdSpeed', 'kpiVdVol', 'vdHistogram', 'kpiVdMin', 'kpiVdMax', 'kpiVdGround', 'tsVd',
      'kpiSecCount', 'tsTraffic', 'segSmooth', 'segModerate', 'segCongested', 'kpiSmooth', 'kpiModerate', 'kpiCongested',
      'kpiBusCount', 'tsBus', 'segBusMoving', 'kpiBusMoving', 'kpiBusStopped', 'kpiBusSpeed', 'kpiLrtCount',
      'kpiBikeCount', 'tsBike', 'segBikeRent', 'kpiBikeRent', 'kpiBikeReturn',
      'kpiParkCount', 'tsParking', 'segParkAvail', 'kpiParkAvail', 'kpiParkFull', 'kpiParkSpaces',
      'kpiEtaCount', 'tsEta', 'segEtaSoon', 'segEtaLater', 'kpiEtaSoon', 'kpiEtaLater', 'kpiEtaNone',
      'btnOpenSearch', 'btnBackOverviewFromSearch', 'btnCloseSearch', 'searchInput', 'searchResultList',
      'btnBackFromDetail', 'btnCloseDetail', 'detailContent', 'btnDetailAction',
      'alertsPanel', 'alertCount', 'btnToggleAlerts', 'alertsBody', 'alertsList', 'lastUpdatedText', 'latencyText',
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
      // 優先嘗試呼叫後端 TDX 代理（本機 Node / Netlify）；若為 GitHub Pages 純靜態託管則自動啟用 StaticOsmEngine
      let useStatic = false;
      try {
        const cfgRes = await fetch('./api/config');
        if (!cfgRes.ok) throw new Error('No backend API');
        const cfgJson = await cfgRes.json();
        const gisRes = await fetch('./api/static-gis');
        state.config = cfgJson;
        state.staticGis = await gisRes.json();
      } catch (_) {
        useStatic = true;
        const osmRes = await fetch('./data/osm-network.json');
        const osmNet = await osmRes.json();
        staticEngine = new window.StaticOsmEngine(osmNet);
        state.config = staticEngine.getConfig();
        state.staticGis = staticEngine.getStaticGis();
      }

      if (state.config.googleMapsApiKey) els.gmapsKeyInput.value = state.config.googleMapsApiKey;

      renderPresetButtons();

      mapEngine = new window.BoaiCoreMapEngine({
        onSelect: (type, item) => openDetail(type, item),
        onProgress: (pct, msg) => {
          if (els.loadingBarFill) els.loadingBarFill.style.width = `${pct}%`;
          if (els.loadingStageText && msg) els.loadingStageText.textContent = msg;
        },
        onReady: ({ mapReadyMs }) => {
          state.mapReady = true;
          state.mapReadyMs = mapReadyMs;
          window.__ZUOYING_LOAD_MS__ = mapReadyMs;
          if (els.overviewScope) {
            els.overviewScope.textContent = `2.0×1.5km · 地形 1.8× · 開圖 ${(mapReadyMs / 1000).toFixed(2)}s`;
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
      mapEngine.init(state.staticGis);

      await fetchSnapshot();
      const intervalMs = (state.config.refreshIntervalSec || 15) * 1000;
      setInterval(fetchSnapshot, intervalMs);
      if (useStatic) console.info('[Zuoying Core Twin v4.3] Running in GitHub Pages static OSM+TopoExport mode.');
    } catch (err) {
      console.error('[Bootstrap error]', err);
      els.statusLabel.textContent = '初始化失敗';
      els.statusDot.className = 'status-dot offline';
      document.body.classList.remove('map-booting');
      els.mapLoadingOverlay?.classList.add('ready');
    }
  }

  async function fetchSnapshot() {
    try {
      let data;
      if (staticEngine) {
        data = staticEngine.getSnapshot();
      } else {
        const res = await fetch(`./api/snapshot?mode=${encodeURIComponent(state.mode)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
      }
      if (data.offline) {
        els.offlineBanner.classList.remove('hidden');
        return;
      }
      els.offlineBanner.classList.add('hidden');
      state.snapshot = data;
      // P1：面板數據與地圖同步就緒後再呈現
      if (state.mapReady) {
        renderAll();
        mapEngine?.updateSnapshot(data);
      }
    } catch (err) {
      console.warn('[Snapshot error]', err.message);
      els.statusDot.className = 'status-dot offline';
      els.statusLabel.textContent = '連線異常';
    }
  }

  function renderAll() {
    const snap = state.snapshot;
    if (!snap) return;
    const { meta, summary, alerts } = snap;
    const ts = meta.timestamps || {};
    const isLive = meta.mode === 'live';

    els.statusDot.className = `status-dot ${isLive ? '' : 'demo'}`;
    els.statusLabel.textContent = isLive ? '即時連線 (TDX)' : '模擬展示';

    // Row 1: 車流偵測 VD
    els.kpiVdCount.textContent = summary.vdCount;
    els.kpiVdSpeed.textContent = summary.weightedAvgSpeed ?? '—';
    els.kpiVdVol.textContent = summary.totalVolume5Min.toLocaleString();
    els.kpiVdMin.textContent = summary.vdMinSpeed.toFixed(1);
    els.kpiVdMax.textContent = summary.vdMaxSpeed.toFixed(1);
    els.kpiVdGround.textContent = summary.vdGroundCount;
    els.tsVd.textContent = formatTimeOnly(ts.vd);

    const maxSpd = Math.max(50, summary.vdMaxSpeed || 50);
    els.vdHistogram.innerHTML = (summary.sortedVdSpeeds || [])
      .map((d) => {
        const hPct = Math.max(16, Math.round((d.speed / maxSpd) * 100));
        return `<button type="button" class="vd-bar ${d.level}" style="height:${hPct}%" data-vd-id="${d.id}" title="${escapeHtml(d.name)}：${d.speed} km/h" aria-label="${escapeHtml(d.name)} ${d.speed} km/h"></button>`;
      })
      .join('');

    // Row 2: 路段路況
    els.kpiSecCount.textContent = summary.roadSectionCount;
    els.tsTraffic.textContent = formatTimeOnly(ts.traffic);
    els.kpiSmooth.textContent = summary.smoothCount;
    els.kpiModerate.textContent = summary.moderateCount;
    els.kpiCongested.textContent = summary.congestedCount;
    const secTotal = summary.roadSectionCount || 1;
    els.segSmooth.style.width = `${(summary.smoothCount / secTotal) * 100}%`;
    els.segModerate.style.width = `${(summary.moderateCount / secTotal) * 100}%`;
    els.segCongested.style.width = `${(summary.congestedCount / secTotal) * 100}%`;

    // Row 3: 市區公車（0 輛時均速顯示 —，不報錯）
    els.kpiBusCount.textContent = summary.busCount;
    els.tsBus.textContent = formatTimeOnly(ts.bus);
    els.kpiBusMoving.textContent = summary.movingBuses;
    els.kpiBusStopped.textContent = summary.stoppedBuses;
    els.kpiBusSpeed.textContent = summary.avgBusSpeed !== null ? summary.avgBusSpeed : '—';
    els.segBusMoving.style.width = summary.busCount ? `${(summary.movingBuses / summary.busCount) * 100}%` : '0%';
    els.kpiLrtCount.textContent = summary.lrtTrainCount;

    // Row 4: YouBike
    els.kpiBikeCount.textContent = summary.bikeStationCount;
    els.tsBike.textContent = formatTimeOnly(ts.bike);
    els.kpiBikeRent.textContent = summary.totalRentBikes.toLocaleString();
    els.kpiBikeReturn.textContent = summary.totalReturnSpaces.toLocaleString();
    const bikeTotal = summary.totalRentBikes + summary.totalReturnSpaces || 1;
    els.segBikeRent.style.width = `${(summary.totalRentBikes / bikeTotal) * 100}%`;

    // Row 5: 停車場
    els.kpiParkCount.textContent = summary.parkingLotCount;
    els.tsParking.textContent = formatTimeOnly(ts.parking);
    els.kpiParkAvail.textContent = summary.availableLots;
    els.kpiParkFull.textContent = summary.fullLots;
    els.kpiParkSpaces.textContent = summary.totalParkingSpaces.toLocaleString();
    els.segParkAvail.style.width = `${(summary.availableLots / (summary.parkingLotCount || 1)) * 100}%`;

    // Row 6: 到站預估
    els.kpiEtaCount.textContent = summary.etaTotalCount;
    els.tsEta.textContent = formatTimeOnly(ts.eta);
    els.kpiEtaSoon.textContent = summary.etaSoon;
    els.kpiEtaLater.textContent = summary.etaLater;
    els.kpiEtaNone.textContent = summary.etaNone;
    const etaTotal = summary.etaTotalCount || 1;
    els.segEtaSoon.style.width = `${(summary.etaSoon / etaTotal) * 100}%`;
    els.segEtaLater.style.width = `${(summary.etaLater / etaTotal) * 100}%`;

    els.collapsedSummary.textContent = `均速 ${summary.weightedAvgSpeed ?? '—'} km/h · 公車 ${summary.busCount} 輛`;

    // Alerts
    els.alertCount.textContent = alerts.length;
    els.lastUpdatedText.textContent = formatTimeOnly(meta.updatedAt);
    els.latencyText.textContent = `${meta.latencySec} 秒`;
    els.alertsList.innerHTML =
      alerts.length === 0
        ? '<div class="meta-line">博愛路廊目前交通順暢，無異常提醒。</div>'
        : alerts
            .map(
              (a) => `
              <button type="button" class="alert-card" data-alert-type="${a.targetType}" data-alert-id="${a.targetId}">
                <div class="alert-card-title ${a.level === 'danger' ? 'danger' : ''}">${escapeHtml(a.title)}</div>
                <div class="alert-card-detail">${escapeHtml(a.detail)}</div>
              </button>`
            )
            .join('');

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
    els.modeBadgePill.textContent = `KHH-CORE — ${preset.id} · ${mapEngine?.engine === 'google' ? 'Google Maps' : 'TopoExport 3D'}`;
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

  function openSearch(tab = state.activeTab) {
    state.activeTab = tab;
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

    if (state.activeTab === 'transit') {
      const buses = s.buses.filter((b) => !q || b.routeName.toLowerCase().includes(q) || b.plateNumb.toLowerCase().includes(q) || b.nextStop.toLowerCase().includes(q));
      const lrts = s.lrtTrains.filter((t) => !q || t.trainNo.toLowerCase().includes(q) || t.currentStation.toLowerCase().includes(q));
      html =
        lrts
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
          .join('') +
        buses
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
    } else if (state.activeTab === 'bike') {
      html = s.bikes
        .filter((b) => !q || b.name.toLowerCase().includes(q) || b.road.toLowerCase().includes(q))
        .map(
          (b) => `
          <button type="button" class="result-item" data-pick-type="bike" data-pick-id="${b.id}">
            <div class="result-main">
              <div class="result-title">${escapeHtml(b.name)}</div>
              <div class="result-sub">一般 ${b.generalBikes} · 電輔 ${b.electricBikes} · 可還 ${b.availableReturn}</div>
            </div>
            <span class="result-badge bike">可借 ${b.availableRent}</span>
          </button>`
        )
        .join('');
    } else if (state.activeTab === 'parking') {
      html = s.parking
        .filter((p) => !q || p.name.toLowerCase().includes(q) || p.road.toLowerCase().includes(q))
        .map(
          (p) => `
          <button type="button" class="result-item" data-pick-type="parking" data-pick-id="${p.id}">
            <div class="result-main">
              <div class="result-title">${escapeHtml(p.name)}</div>
              <div class="result-sub">${escapeHtml(p.kind)} · ${escapeHtml(p.road)}</div>
            </div>
            <span class="result-badge ${p.isFull ? 'congested' : 'parking'}">${p.isFull ? '已滿位' : `空位 ${p.availableSpaces}`}</span>
          </button>`
        )
        .join('');
    } else if (state.activeTab === 'eta') {
      const mrtHtml = s.mrtStations
        .filter((m) => !q || m.name.toLowerCase().includes(q) || m.stationId.toLowerCase().includes(q))
        .map(
          (m) => `
          <button type="button" class="result-item" data-pick-type="mrt_station" data-pick-id="${m.stationId}">
            <div class="result-main">
              <div class="result-title">🚇 捷運 ${escapeHtml(m.stationId)} ${escapeHtml(m.name)}</div>
              <div class="result-sub">KRTC 雙向看板（無即時列車 GPS）</div>
            </div>
            <span class="result-badge eta">${Math.round((m.soonestSec || 120) / 60)} 分</span>
          </button>`
        )
        .join('');
      const lrtHtml = s.lrtStations
        .filter((st) => !q || st.name.toLowerCase().includes(q) || st.stationId.toLowerCase().includes(q))
        .map(
          (st) => `
          <button type="button" class="result-item" data-pick-type="lrt_station" data-pick-id="${st.stationId}">
            <div class="result-main">
              <div class="result-title">🚈 輕軌 ${escapeHtml(st.stationId)} ${escapeHtml(st.name)}</div>
              <div class="result-sub">順行 ${st.nextClockwiseMin} 分 · 逆行 ${st.nextCounterMin} 分</div>
            </div>
            <span class="result-badge">雙向</span>
          </button>`
        )
        .join('');
      const busHtml = s.busStops
        .filter((st) => !q || st.name.toLowerCase().includes(q) || st.routes.some((r) => r.toLowerCase().includes(q)))
        .map((st) => {
          const eta = st.soonestSec !== null ? (st.soonestSec <= 60 ? '進站中' : `${Math.round(st.soonestSec / 60)} 分`) : '無預估';
          return `
          <button type="button" class="result-item" data-pick-type="bus_stop" data-pick-id="${st.stopId}">
            <div class="result-main">
              <div class="result-title">🚏 ${escapeHtml(st.name)}</div>
              <div class="result-sub">${escapeHtml(st.routes.join(' / '))}</div>
            </div>
            <span class="result-badge eta">${eta}</span>
          </button>`;
        })
        .join('');
      html = mrtHtml + lrtHtml + busHtml;
    } else if (state.activeTab === 'vd') {
      html = s.vdDetectors
        .filter((d) => !q || d.name.toLowerCase().includes(q) || d.road.toLowerCase().includes(q))
        .map(
          (d) => `
          <button type="button" class="result-item" data-pick-type="vd" data-pick-id="${d.id}">
            <div class="result-main">
              <div class="result-title">${escapeHtml(d.name)}</div>
              <div class="result-sub">${escapeHtml(d.dir)} · 5 分鐘 ${d.volume5Min} 輛次</div>
            </div>
            <span class="result-badge ${d.level}">${d.speed} km/h</span>
          </button>`
        )
        .join('');
    } else if (state.activeTab === 'traffic') {
      html = s.roadSections
        .filter((r) => !q || r.name.toLowerCase().includes(q) || r.road.toLowerCase().includes(q))
        .map(
          (r) => `
          <button type="button" class="result-item" data-pick-type="traffic" data-pick-id="${r.id}">
            <div class="result-main">
              <div class="result-title">${escapeHtml(r.name)}</div>
              <div class="result-sub">均速 ${r.speed} km/h · 旅行時間約 ${r.travelTimeSec} 秒</div>
            </div>
            <span class="result-badge ${r.level}">${escapeHtml(r.levelLabel)}</span>
          </button>`
        )
        .join('');
    }

    els.searchResultList.innerHTML =
      html || '<div class="meta-line" style="padding:16px 4px;">博愛路廊 500m 範圍內查無符合項目。</div>';
  }

  function openDetail(type, item) {
    const id = item.id || item.stopId || item.stationId;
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
          <div class="telemetry-row"><span>行經道路</span><strong>${escapeHtml(item.road)}</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}（延遲 ${item.delaySec} 秒）</strong></div>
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
    } else if (type === 'bike') {
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-bike);background:rgba(163,230,53,0.16)">YouBike 2.0</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">可借車輛</div><div class="detail-kpi-val" style="color:var(--c-bike)">${item.availableRent} <span style="font-size:14px">輛</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">可還空位</div><div class="detail-kpi-val">${item.availableReturn} <span style="font-size:14px">格</span></div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>YouBike 2.0 一般車</span><strong>${item.generalBikes} 輛</strong></div>
          <div class="telemetry-row"><span>YouBike 2.0E 電輔車</span><strong>${item.electricBikes} 輛</strong></div>
          <div class="telemetry-row"><span>總車柱數</span><strong>${item.capacity} 格</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'parking') {
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-parking);background:rgba(96,165,250,0.18)">${escapeHtml(item.kind)}</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">剩餘空位</div><div class="detail-kpi-val" style="color:${item.isFull ? 'var(--c-congested)' : 'var(--c-parking)'}">${item.availableSpaces} <span style="font-size:14px">格</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">總格位數</div><div class="detail-kpi-val">${item.totalSpaces} <span style="font-size:14px">格</span></div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>收費標準</span><strong>${escapeHtml(item.fare)}</strong></div>
          <div class="telemetry-row"><span>目前狀態</span><strong>${item.isFull ? '已滿位' : '尚有車位'}</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'vd') {
      els.detailContent.innerHTML = `
        <span class="detail-badge">VD 車流偵測 · ${escapeHtml(item.levelLabel)}</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}（${escapeHtml(item.dir)}）</div>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">偵測均速</div><div class="detail-kpi-val">${item.speed} <span style="font-size:14px">km/h</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">5 分鐘流量</div><div class="detail-kpi-val">${item.volume5Min} <span style="font-size:14px">輛</span></div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>偵測點編號</span><strong>${escapeHtml(item.id)}</strong></div>
          <div class="telemetry-row"><span>資料時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'traffic') {
      els.detailContent.innerHTML = `
        <span class="detail-badge">路段路況 · ${escapeHtml(item.levelLabel)}</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-kpi-grid">
          <div class="detail-kpi-box"><div class="detail-kpi-label">路段均速</div><div class="detail-kpi-val">${item.speed} <span style="font-size:14px">km/h</span></div></div>
          <div class="detail-kpi-box"><div class="detail-kpi-label">預估旅行時間</div><div class="detail-kpi-val">${item.travelTimeSec} <span style="font-size:14px">秒</span></div></div>
        </div>
        <div class="telemetry-list">
          <div class="telemetry-row"><span>路段編號</span><strong>${escapeHtml(item.id)}</strong></div>
          <div class="telemetry-row"><span>更新時間</span><strong>${formatTimeOnly(item.dataTime)}</strong></div>
        </div>`;
    } else if (type === 'mrt_station' || type === 'lrt_station') {
      const isMrt = type === 'mrt_station';
      const rows = (item.arrivals || [])
        .map(
          (a) => `
          <div class="eta-row">
            <div><strong>${escapeHtml(a.direction)}</strong><div class="meta-line">${escapeHtml(a.status)}</div></div>
            <span class="eta-time">${a.estimateMin !== null ? `約 ${a.estimateMin} 分` : '進站中'}</span>
          </div>`
        )
        .join('');
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:${isMrt ? 'var(--c-congested)' : 'var(--c-lrt)'}">${isMrt ? '高雄捷運紅線看板' : '環狀輕軌車站看板'} · ${escapeHtml(item.stationId)}</span>
        <h2 class="detail-heading">${escapeHtml(item.stationId)} ${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.address)}</div>
        ${rows}
        ${isMrt ? `<div class="meta-line">${escapeHtml(item.note)}</div>` : `<div class="telemetry-list"><div class="telemetry-row"><span>首班／末班</span><strong>${escapeHtml(item.firstTrain)} — ${escapeHtml(item.lastTrain)}</strong></div></div>`}`;
    } else if (type === 'bus_stop') {
      const rows = (item.arrivals || [])
        .map((a) => {
          const label = a.stopStatus === 0 && typeof a.estimateSec === 'number' ? (a.estimateSec <= 60 ? '即將進站' : `約 ${Math.round(a.estimateSec / 60)} 分`) : a.statusLabel;
          return `<div class="eta-row"><div><strong>${escapeHtml(a.routeName)}</strong><div class="meta-line">${escapeHtml(a.direction)}</div></div><span class="eta-time">${escapeHtml(label)}</span></div>`;
        })
        .join('');
      els.detailContent.innerHTML = `
        <span class="detail-badge" style="color:var(--c-eta);background:rgba(192,132,252,0.18)">公車站牌預估 (N1)</span>
        <h2 class="detail-heading">${escapeHtml(item.name)}</h2>
        <div class="detail-sub">${escapeHtml(item.road)}</div>
        ${rows}`;
    }
  }

  function updateDetailActionButton() {
    if (!state.selected) return;
    const isVehicle = state.selected.type === 'bus' || state.selected.type === 'lrt';
    els.btnDetailAction.textContent = isVehicle
      ? state.following ? '停止跟隨車輛' : '鏡頭跟隨車輛'
      : '重新定位至目標';
  }

  function bindEvents() {
    els.btnModeToggle.addEventListener('click', () => {
      state.mode = state.mode === 'demo' ? (state.config?.hasTdxCredentials ? 'live' : 'auto') : 'demo';
      fetchSnapshot();
    });
    els.btnRefreshNow.addEventListener('click', () => fetchSnapshot());
    els.btnOpenInfo.addEventListener('click', () => els.infoDialog.showModal());
    els.btnCloseDialog.addEventListener('click', () => els.infoDialog.close());
    els.btnFullscreen.addEventListener('click', toggleFullscreen);

    els.btnCollapseLeft.addEventListener('click', () => (isMobile() ? closeMobileDrawer() : setLeftCollapsed(true)));
    els.btnExpandLeft.addEventListener('click', () => setLeftCollapsed(false));
    els.mobileDrawerHandle.addEventListener('click', closeMobileDrawer);

    // 點擊 6 列標題進入對應分類清單
    document.querySelectorAll('[data-open-tab]').forEach((btn) => {
      btn.addEventListener('click', () => openSearch(btn.dataset.openTab));
    });

    // 點擊 VD 長條圖直接飛往該偵測點
    els.vdHistogram.addEventListener('click', (e) => {
      const bar = e.target.closest('[data-vd-id]');
      if (bar) mapEngine?.selectEntity('vd', bar.dataset.vdId, true);
    });

    // 眼睛圖層開關
    document.querySelectorAll('[data-layer-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.layerToggle;
        const next = !btn.classList.contains('active');
        btn.classList.toggle('active', next);
        btn.innerHTML = next ? EYE_ON_SVG : EYE_OFF_SVG;
        mapEngine?.setLayerVisibility(key, next);
      });
    });

    // 搜尋與清單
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
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', String(b === btn));
        });
        renderSearchList();
      });
    });
    els.searchResultList.addEventListener('click', (e) => {
      const itemEl = e.target.closest('[data-pick-type]');
      if (itemEl) mapEngine?.selectEntity(itemEl.dataset.pickType, itemEl.dataset.pickId, true);
    });

    // 詳情操作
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

    // 右上提醒
    els.btnToggleAlerts.addEventListener('click', () => {
      state.alertsCollapsed = !state.alertsCollapsed;
      els.alertsBody.classList.toggle('hidden', state.alertsCollapsed);
      els.btnToggleAlerts.textContent = state.alertsCollapsed ? '+' : '−';
    });
    els.alertsList.addEventListener('click', (e) => {
      const card = e.target.closest('[data-alert-type]');
      if (!card) return;
      if (card.dataset.alertType === 'preset') activatePreset(card.dataset.alertId);
      else mapEngine?.selectEntity(card.dataset.alertType, card.dataset.alertId, true);
    });

    // 預設鏡位與工具列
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
      mapEngine?.setLayerVisibility('buildings', next);
    });
    els.btnResetHome.addEventListener('click', () => activatePreset('01'));
    els.btnZoomIn.addEventListener('click', () => mapEngine?.zoomBy(1));
    els.btnZoomOut.addEventListener('click', () => mapEngine?.zoomBy(-1));

    // 手機底部快捷列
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

    // 底圖切換
    els.btnEngineMaplibre.addEventListener('click', async () => {
      els.gmapsErrorMsg.classList.add('hidden');
      await mapEngine?.switchEngine('maplibre');
      els.btnEngineMaplibre.classList.add('active');
      els.btnEngineGoogle.classList.remove('active');
      els.modeBadgePill.textContent = `KHH-CORE — ${state.activePresetId} · TopoExport 3D`;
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
      els.modeBadgePill.textContent = `KHH-BOAI — ${state.activePresetId} · Google Maps`;
    };
    els.btnEngineGoogle.addEventListener('click', applyGoogle);
    els.btnApplyGmapsKey.addEventListener('click', applyGoogle);

    // 快捷鍵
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
