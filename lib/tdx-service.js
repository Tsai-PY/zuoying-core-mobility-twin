/**
 * 左營核心區立體都市模型與交通即時資訊系統 — TDX 多層級後端代理與快取服務 (v2.0)
 *
 * 遵循建議書 v2 第 2 節 & 第 5 節：
 * - 金鑰僅存於伺服器 .env，前端不得出現 Client Secret。
 * - 支援 6 大即時資料類別與分層快取頻率：
 *   1) 公車 A1 / 輕軌 LivePosition：15–30 秒
 *   2) 到站預估（公車 N1 + 輕軌 LiveBoard + 捷運 KRTC R14/R13 LiveBoard）：30 秒
 *   3) YouBike 2.0 即時車位（含一般車與電輔車）：60 秒
 *   4) 停車場剩餘車位（路外 OffStreet + 路邊 OnStreet）：60–300 秒
 *   5) 車流偵測 VD 與路段路況：60 秒
 * - 嚴格矩形框選（南至大順一路、北至新莊仔路、西至中華一路、東至自由路），落入範圍才回傳。
 * - 凌晨無公車（0 輛）時均速回傳 null（顯示 "— km/h"）不報錯。
 */

const {
  VD_DETECTORS,
  ROAD_SECTIONS,
  BUS_ROUTES,
  BUS_STOPS,
  KLRT_STATIONS,
  KLRT_TRACK_COORDS,
  MRT_STATIONS,
  YOUBIKE_STATIONS,
  PARKING_LOTS,
  isInCoreBounds,
  isInFourRoadPolygon,
  interpolatePolyline,
  distanceMeters,
} = require('./zuoying-geo');

const TDX_TOKEN_URL =
  'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const TDX_API_BASE = 'https://tdx.transportdata.tw/api/basic';

const STOP_STATUS_LABELS = {
  0: '正常',
  1: '尚未發車',
  2: '交管不停靠',
  3: '末班車已過',
  4: '今日未營運',
};

function classifyTrafficLevel(speed) {
  if (speed >= 28) return { level: 'smooth', label: '順暢' };
  if (speed >= 18) return { level: 'moderate', label: '車多' };
  return { level: 'congested', label: '壅塞' };
}

class TdxCoreMobilityService {
  constructor() {
    this.clientId = (process.env.TDX_CLIENT_ID || '').trim();
    this.clientSecret = (process.env.TDX_CLIENT_SECRET || '').trim();

    // 分層快取 TTL（毫秒）— 靜態站點清單快取 24 小時省流量，即時資料依指令分層更新
    this.ttl = {
      vehicles: Math.max(15000, parseInt(process.env.TDX_CACHE_TTL_MS || '25000', 10) || 25000),
      eta: 30_000,
      bike: 60_000,
      parking: 120_000,
      traffic: 60_000,
      staticList: 24 * 60 * 60 * 1000,
    };

    this.accessToken = null;
    this.tokenExpiresAt = 0;
    this.lastTdxCallAt = 0;
    this.fetchQueue = Promise.resolve();

    // 各類資料獨立快取桶（靜態清單與即時動態分離，大幅減少 TDX 呼叫次數）
    this.cache = {
      vehicles: { data: null, at: 0 },
      eta: { data: null, at: 0 },
      bike: { data: null, at: 0 },
      parking: { data: null, at: 0 },
      traffic: { data: null, at: 0 },
      bikeStatic: { data: null, at: 0 },
      parkingStatic: { data: null, at: 0 },
      vdStatic: { data: null, at: 0 },
    };
  }

  hasCredentials() {
    return Boolean(this.clientId && this.clientSecret);
  }

  async getAccessToken() {
    const now = Date.now();
    if (this.accessToken && now < this.tokenExpiresAt - 60_000) {
      return this.accessToken;
    }
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    const res = await fetch(TDX_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(`TDX Token 取得失敗 (HTTP ${res.status})`);
    const json = await res.json();
    this.accessToken = json.access_token;
    this.tokenExpiresAt = now + (json.expires_in || 86400) * 1000;
    return this.accessToken;
  }

  async fetchTdxJson(endpointPath) {
    const token = await this.getAccessToken();
    const res = await fetch(`${TDX_API_BASE}${endpointPath}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) throw new Error(`TDX ${endpointPath} 失敗 (HTTP ${res.status})`);
    return res.json();
  }

  /** 序列化節流呼叫 TDX（間隔 >= 420ms，遇到 HTTP 429 自動退避重試，避免觸發免費額度限流） */
  fetchTdxPaced(endpointPath) {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const waitMs = Math.max(0, 420 - (Date.now() - this.lastTdxCallAt));
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        this.lastTdxCallAt = Date.now();
        try {
          return await this.fetchTdxJson(endpointPath);
        } catch (err) {
          if (attempt === 0 && String(err.message).includes('429')) {
            await new Promise((r) => setTimeout(r, 3200));
            continue;
          }
          throw err;
        }
      }
    };
    const next = this.fetchQueue.then(run, run);
    this.fetchQueue = next.catch(() => {});
    return next;
  }

  async getCachedBucket(bucketName, fetcher, customTtlMs = null) {
    const now = Date.now();
    const bucket = this.cache[bucketName];
    const ttlMs = customTtlMs ?? this.ttl[bucketName] ?? 60_000;
    if (bucket.data && now - bucket.at < ttlMs) {
      return bucket.data;
    }
    const fresh = await fetcher();
    bucket.data = fresh;
    bucket.at = Date.now();
    return fresh;
  }

  /** 取得左營核心區全六類即時交通快照（預設嚴格採用模擬資料省流量，唯有明確 mode=live 才呼叫 TDX API） */
  async getSnapshot(mode = 'demo', forceRefresh = false) {
    const wantLive = mode === 'live' && this.hasCredentials();
    if (!wantLive) {
      return this.buildSimulatedSnapshot(
        this.hasCredentials()
          ? '預設模擬即時模式（零 TDX 流量，有需要可點右上角切換 TDX 真即時）'
          : '未設定 TDX 金鑰（啟用左營核心區模擬資料流）'
      );
    }

    if (forceRefresh) {
      // 切換或手動重整時僅清掉動態快取桶（保留 24h 靜態站點清單），立即拉取最新即時資料
      for (const k of ['vehicles', 'eta', 'bike', 'parking', 'traffic']) {
        this.cache[k].at = 0;
      }
    }

    try {
      return await this.fetchLiveFromTdx();
    } catch (err) {
      console.warn('[TDX Live Fallback]', err.message);
      return this.buildSimulatedSnapshot(`TDX 連線異常，已自動切換模擬備援（${err.message}）`);
    }
  }

  /** 串接真實 TDX 6 大可用端點並依「大順／新莊仔／中華／自由」四路多邊形篩選（靜態清單 24h 快取 + 節流防 429） */
  async fetchLiveFromTdx() {
    const startedAt = Date.now();
    const simFallback = this.buildSimulatedSnapshot(null);

    // 1. 靜態清單（24h 快取，不重複消耗 TDX 額度）
    const bikeStatic = await this.getCachedBucket(
      'bikeStatic',
      () => this.fetchTdxPaced('/v2/Bike/Station/City/Kaohsiung?$format=JSON').catch(() => []),
      this.ttl.staticList
    );
    const parkingStatic = await this.getCachedBucket(
      'parkingStatic',
      () => this.fetchTdxPaced('/v1/Parking/OffStreet/CarPark/City/Kaohsiung?$format=JSON').catch(() => ({ CarParks: [] })),
      this.ttl.staticList
    );
    const vdStatic = await this.getCachedBucket(
      'vdStatic',
      () => this.fetchTdxPaced('/v2/Road/Traffic/VD/City/Kaohsiung?$format=JSON').catch(() => ({ VDs: [] })),
      this.ttl.staticList
    );

    // 2. 分層快取即時動態資料（公車 25s、看板 30s、YouBike 60s、停車 120s、VD 60s）
    const vehiclesRes = await this.getCachedBucket('vehicles', async () => {
      const busRaw = await this.fetchTdxPaced('/v2/Bus/RealTimeByFrequency/City/Kaohsiung?$format=JSON').catch(() => []);
      return { busRaw, ts: new Date().toISOString() };
    });
    const etaRes = await this.getCachedBucket('eta', async () => {
      const lrtBoardRaw = await this.fetchTdxPaced('/v2/Rail/Metro/LiveBoard/KLRT?$format=JSON').catch(() => []);
      const krtcBoardRaw = await this.fetchTdxPaced('/v2/Rail/Metro/LiveBoard/KRTC?$format=JSON').catch(() => []);
      return { lrtBoardRaw, krtcBoardRaw, ts: new Date().toISOString() };
    });
    const bikeRes = await this.getCachedBucket('bike', async () => {
      const avRaw = await this.fetchTdxPaced('/v2/Bike/Availability/City/Kaohsiung?$format=JSON').catch(() => []);
      return { avRaw, ts: new Date().toISOString() };
    });
    const parkingRes = await this.getCachedBucket('parking', async () => {
      const avRaw = await this.fetchTdxPaced('/v1/Parking/OffStreet/ParkingAvailability/City/Kaohsiung?$format=JSON').catch(() => ({ ParkingAvailabilities: [] }));
      return { avRaw, ts: new Date().toISOString() };
    });
    const trafficRes = await this.getCachedBucket('traffic', async () => {
      const vdLiveRaw = await this.fetchTdxPaced('/v2/Road/Traffic/Live/VD/City/Kaohsiung?$format=JSON').catch(() => ({ VDLives: [] }));
      return { vdLiveRaw, ts: new Date().toISOString() };
    });

    const nowIso = new Date().toISOString();

    // 1. 四路多邊形內真實公車位置（允許 0 輛不報錯）
    const buses = (Array.isArray(vehiclesRes.busRaw) ? vehiclesRes.busRaw : [])
      .filter((b) => isInFourRoadPolygon(b.BusPosition?.PositionLon, b.BusPosition?.PositionLat))
      .map((b) => {
        const lng = b.BusPosition.PositionLon;
        const lat = b.BusPosition.PositionLat;
        const dataTime = b.GPSTime || b.SrcUpdateTime || nowIso;
        const speed = Number(b.Speed || 0);
        const nearest = this.findNearest(BUS_STOPS, lng, lat);
        return {
          id: `bus-${b.PlateNumb || b.RouteUID}`,
          type: 'bus',
          plateNumb: b.PlateNumb || '未知車號',
          routeName: b.RouteName?.Zh_tw || b.RouteUID || '市區公車',
          direction: b.Direction === 1 ? '返程' : '去程',
          lng,
          lat,
          speed,
          heading: Number(b.Azimuth || 0),
          status: speed > 2 ? '行進中' : '靜止停等',
          nextStop: nearest?.name || '左營核心區',
          road: nearest?.road || '左營核心區幹道',
          endpoints: `${b.RouteName?.Zh_tw || '公車'}（TDX 即時公車）`,
          dataTime,
          delaySec: Math.max(0, Math.round((Date.now() - Date.parse(dataTime)) / 1000) || 0),
        };
      });

    // 2. 輕軌：TDX 未提供高雄輕軌列車即時 GPS，誠實保留 lrtTrains=[] 並解析真實 C22–C24 到站看板
    const lrtTrains = [];
    const lrtBoardArr = Array.isArray(etaRes.lrtBoardRaw) ? etaRes.lrtBoardRaw : [];
    const lrtStations = KLRT_STATIONS.map((st) => {
      const rows = lrtBoardArr.filter((b) => b.StationID === st.stationId);
      const arrivals = rows.map((r) => ({
        direction: `往 ${r.DestinationStationName?.Zh_tw || (r.TripHeadSign || '環狀線')}`,
        estimateMin: typeof r.EstimateTime === 'number' ? r.EstimateTime : null,
        status: r.ServiceStatus === 0 ? '正常營運' : 'TDX 輕軌看板',
      }));
      const ts = rows[0]?.SrcUpdateTime || rows[0]?.UpdateTime || etaRes.ts;
      return {
        ...st,
        type: 'lrt_station',
        arrivals: arrivals.length ? arrivals : [{ direction: '目前無列車進站資訊', estimateMin: null, status: 'TDX 看板' }],
        dataTime: ts,
      };
    });

    // 3. 高雄捷運紅線 R14/R13 真實到站看板（非列車位置）
    const krtcArr = Array.isArray(etaRes.krtcBoardRaw) ? etaRes.krtcBoardRaw : [];
    const mrtStations = MRT_STATIONS.map((st) => {
      const rows = krtcArr.filter((b) => b.StationID === st.stationId);
      const arrivals = rows.map((r) => ({
        direction: `往 ${r.DestinationStationName?.Zh_tw || '紅線'}`,
        estimateMin: typeof r.EstimateTime === 'number' ? r.EstimateTime : null,
        status: 'KRTC 真實到站看板',
      }));
      const ts = rows[0]?.SrcUpdateTime || rows[0]?.UpdateTime || etaRes.ts;
      return {
        ...st,
        type: 'mrt_station',
        arrivals: arrivals.length ? arrivals : [{ direction: '暫無進站班次', estimateMin: null, status: 'KRTC 看板' }],
        dataTime: ts,
      };
    });

    // 4. YouBike 2.0（四路多邊形內真實 49 站）
    const avBikeMap = new Map((Array.isArray(bikeRes.avRaw) ? bikeRes.avRaw : []).map((a) => [a.StationUID, a]));
    const liveBikes = (Array.isArray(bikeStatic) ? bikeStatic : [])
      .filter((s) => isInFourRoadPolygon(s.StationPosition?.PositionLon, s.StationPosition?.PositionLat))
      .map((s) => {
        const av = avBikeMap.get(s.StationUID) || {};
        const availableRent = Number(av.AvailableRentBikes ?? 0);
        const availableReturn = Number(av.AvailableReturnBikes ?? 0);
        const ebike = Number(av.AvailableRentBikesDetail?.ElectricBikes ?? 0);
        const general = Number(av.AvailableRentBikesDetail?.GeneralBikes ?? Math.max(0, availableRent - ebike));
        return {
          id: s.StationUID,
          type: 'bike',
          name: (s.StationName?.Zh_tw || s.StationUID).replace(/^YouBike2\.0_/, ''),
          road: s.StationAddress?.Zh_tw || '左營核心區',
          lng: s.StationPosition.PositionLon,
          lat: s.StationPosition.PositionLat,
          availableRent,
          availableReturn,
          generalBikes: general,
          electricBikes: ebike,
          capacity: s.BikesCapacity || availableRent + availableReturn,
          serviceStatus: av.ServiceStatus === 1 ? '正常營運' : '暫停營運',
          dataTime: av.SrcUpdateTime || bikeRes.ts,
        };
      });

    // 5. 路外停車場（四路多邊形內真實 50+ 場）
    const lotArr = Array.isArray(parkingStatic?.CarParks) ? parkingStatic.CarParks : [];
    const lotAvArr = Array.isArray(parkingRes.avRaw?.ParkingAvailabilities) ? parkingRes.avRaw.ParkingAvailabilities : [];
    const lotAvMap = new Map(lotAvArr.map((a) => [a.CarParkID, a]));
    const liveParking = lotArr
      .filter((p) => isInFourRoadPolygon(p.CarParkPosition?.PositionLon, p.CarParkPosition?.PositionLat))
      .map((p) => {
        const av = lotAvMap.get(p.CarParkID);
        const total = Number(av?.TotalSpaces ?? p.TotalSpaces ?? 0);
        const avail = av ? Math.max(0, Number(av.AvailableSpaces ?? 0)) : null;
        return {
          id: p.CarParkID,
          type: 'parking',
          name: p.CarParkName?.Zh_tw || p.CarParkID,
          kind: p.CarParkType === 2 ? '路外立體' : '路外平面',
          road: p.Address || '左營核心區',
          lng: p.CarParkPosition.PositionLon,
          lat: p.CarParkPosition.PositionLat,
          totalSpaces: total,
          availableSpaces: avail !== null ? avail : 0,
          hasLive: avail !== null,
          isFull: avail === 0,
          fare: p.FareDescription || '依現場公告費率計費',
          dataTime: av?.DataCollectTime || parkingRes.ts,
        };
      });

    // 6. VD 車流偵測（四路多邊形內真實 4 處）
    const vdListArr = Array.isArray(vdStatic?.VDs) ? vdStatic.VDs : [];
    const vdLiveMap = new Map((Array.isArray(trafficRes.vdLiveRaw?.VDLives) ? trafficRes.vdLiveRaw.VDLives : []).map((v) => [v.VDID, v]));
    const liveVds = vdListArr
      .filter((v) => isInFourRoadPolygon(v.PositionLon, v.PositionLat))
      .map((v) => {
        const lv = vdLiveMap.get(v.VDID);
        let sumSpeedVol = 0;
        let totalVol = 0;
        for (const lf of lv?.LinkFlows || []) {
          for (const lane of lf.Lanes || []) {
            const sp = Number(lane.Speed || 0);
            const vol = (lane.Vehicles || []).reduce((s, vh) => s + Math.max(0, Number(vh.Volume || 0)), 0);
            if (sp > 0 && vol > 0) {
              sumSpeedVol += sp * vol;
              totalVol += vol;
            }
          }
        }
        const speed = totalVol > 0 ? Number((sumSpeedVol / totalVol).toFixed(1)) : 0;
        const status = classifyTrafficLevel(speed || 30);
        return {
          id: v.VDID,
          type: 'vd',
          name: v.RoadName || v.VDID,
          road: v.LocationMile || v.RoadName || '左營核心區',
          lng: v.PositionLon,
          lat: v.PositionLat,
          speed,
          volume5Min: totalVol,
          level: status.level,
          levelLabel: totalVol > 0 ? status.label : '無車流回報',
          dataTime: lv?.DataCollectTime || trafficRes.ts,
        };
      });

    const busTs = buses[0]?.dataTime || vehiclesRes.ts;
    const bikeTs = liveBikes[0]?.dataTime || bikeRes.ts;
    const parkTs = liveParking.find((p) => p.hasLive)?.dataTime || parkingRes.ts;
    const vdTs = liveVds[0]?.dataTime || trafficRes.ts;
    const etaTs = mrtStations[0]?.dataTime || lrtStations[0]?.dataTime || etaRes.ts;

    return this.assembleSnapshot({
      mode: 'live',
      sourceLabel: '交通部 TDX 真即時（大順／新莊仔／中華／自由四路多邊形）',
      notice: null,
      vdDetectors: liveVds,
      roadSections: [],
      buses,
      lrtTrains,
      bikes: liveBikes,
      parking: liveParking,
      busStops: simFallback.busStops,
      lrtStations,
      mrtStations,
      timestamps: {
        vd: vdTs,
        traffic: vdTs,
        bus: busTs,
        bike: bikeTs,
        parking: parkTs,
        eta: etaTs,
      },
      latencySec: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
    });
  }

  /** 高擬真左營核心區 6 大即時資料模擬引擎（時間連續演算） */
  buildSimulatedSnapshot(notice) {
    const nowMs = Date.now();
    const nowSec = nowMs / 1000;
    const nowIso = new Date(nowMs).toISOString();

    // 1. 車流偵測 VD (18 處)
    const vdDetectors = VD_DETECTORS.map((d, idx) => {
      const wave = Math.sin(nowSec / 40 + idx * 1.1) * 9 + Math.cos(nowSec / 90 + idx) * 4;
      const speed = Number(Math.max(8.5, Math.min(54, d.baseSpeed + wave)).toFixed(1));
      const volume5Min = Math.max(18, Math.round(45 + (idx % 6) * 18 + Math.sin(nowSec / 55 + idx) * 20));
      const status = classifyTrafficLevel(speed);
      return {
        ...d,
        type: 'vd',
        speed,
        volume5Min,
        level: status.level,
        levelLabel: status.label,
        dataTime: new Date(nowMs - 8000).toISOString(),
      };
    });

    // 2. 路段路況 (16 段)
    const roadSections = ROAD_SECTIONS.map((sec, idx) => {
      const speed = Number(Math.max(10, sec.baseSpeed + Math.sin(nowSec / 45 + idx * 0.9) * 8).toFixed(1));
      const status = classifyTrafficLevel(speed);
      const mid = sec.coords[Math.floor(sec.coords.length / 2)];
      return {
        ...sec,
        type: 'traffic',
        lng: mid[0],
        lat: mid[1],
        speed,
        level: status.level,
        levelLabel: status.label,
        travelTimeSec: Math.round(600 / Math.max(5, speed) * 3.6),
        dataTime: new Date(nowMs - 8000).toISOString(),
      };
    });

    // 3. 核心區內公車（12 輛，全部沿真實 OSM 道路中心線行駛，並附帶 polyline 進度供前端 60fps 沿路滑行）
    const busSpecs = [
      { plate: 'EAL-0812', rIdx: 0, dir: 0, phase: 0.10, base: 25 },
      { plate: 'EAL-0835', rIdx: 0, dir: 1, phase: 0.56, base: 22 },
      { plate: 'KKB-3018', rIdx: 1, dir: 0, phase: 0.24, base: 29 },
      { plate: 'KKB-3025', rIdx: 1, dir: 1, phase: 0.76, base: 0 },
      { plate: 'EAL-0921', rIdx: 2, dir: 0, phase: 0.18, base: 28 },
      { plate: 'EAL-0928', rIdx: 2, dir: 1, phase: 0.68, base: 24 },
      { plate: 'KKB-2171', rIdx: 3, dir: 0, phase: 0.28, base: 34 },
      { plate: 'KKB-2178', rIdx: 3, dir: 1, phase: 0.74, base: 31 },
      { plate: 'EAL-3605', rIdx: 4, dir: 0, phase: 0.30, base: 19 },
      { plate: 'EAL-3612', rIdx: 4, dir: 1, phase: 0.80, base: 22 },
      { plate: 'EAL-1682', rIdx: 5, dir: 0, phase: 0.42, base: 26 },
      { plate: 'EAL-1689', rIdx: 6, dir: 1, phase: 0.62, base: 27 },
    ];

    const buses = busSpecs.map((spec, idx) => {
      const route = BUS_ROUTES[spec.rIdx % BUS_ROUTES.length];
      const coords = spec.dir === 1 ? [...route.coords].reverse() : route.coords;
      const cycleSec = 220 + idx * 19;
      const t = ((nowSec / cycleSec) + spec.phase) % 1;
      const pos = interpolatePolyline(coords, t);
      const speed = spec.base === 0 ? 0 : Math.max(0, Math.round(spec.base + Math.sin(nowSec / 15 + idx) * 6));
      const nearest = this.findNearest(BUS_STOPS, pos.lng, pos.lat);
      const delaySec = 1 + (idx % 3);
      return {
        id: `bus-${spec.plate}`,
        type: 'bus',
        plateNumb: spec.plate,
        routeId: route.routeId,
        routeName: route.routeName,
        direction: spec.dir === 1 ? '返程' : '去程',
        dirNum: spec.dir,
        cycleSec,
        phase: spec.phase,
        progress: t,
        lng: Number(pos.lng.toFixed(6)),
        lat: Number(pos.lat.toFixed(6)),
        speed,
        heading: Math.round(pos.heading),
        status: speed > 2 ? '行進中' : '靜止停等',
        nextStop: nearest?.name || '漢神巨蛋',
        road: route.road,
        endpoints: route.endpoints,
        dataTime: new Date(nowMs - delaySec * 1000).toISOString(),
        delaySec,
      };
    });

    // 4. 核心區內輕軌列車（C22–C24 雙向 3 列，100% 沿真實 OSM 輕軌軌道行駛）
    const lrtTrains = [
      { trainNo: 'KLRT-105', dir: 0, phase: 0.14 },
      { trainNo: 'KLRT-112', dir: 0, phase: 0.66 },
      { trainNo: 'KLRT-208', dir: 1, phase: 0.38 },
    ].map((spec, idx) => {
      const coords = spec.dir === 1 ? [...KLRT_TRACK_COORDS].reverse() : KLRT_TRACK_COORDS;
      const cycleSec = 170;
      const t = ((nowSec / cycleSec) + spec.phase) % 1;
      const pos = interpolatePolyline(coords, t);
      const near = this.findNearest(KLRT_STATIONS, pos.lng, pos.lat) || KLRT_STATIONS[0];
      const dist = distanceMeters(pos.lng, pos.lat, near.lng, near.lat);
      const isDocked = dist < 55;
      return {
        id: `lrt-${spec.trainNo}`,
        type: 'lrt',
        trainNo: spec.trainNo,
        lineName: '環狀輕軌 C 線',
        direction: spec.dir === 0 ? '順行（往 C24 愛河之心）' : '逆行（往 C22 聯合醫院）',
        dirNum: spec.dir,
        cycleSec,
        phase: spec.phase,
        progress: t,
        lng: Number(pos.lng.toFixed(6)),
        lat: Number(pos.lat.toFixed(6)),
        speed: isDocked ? 0 : Math.round(23 + Math.sin(nowSec / 12 + idx) * 5),
        heading: Math.round(pos.heading),
        currentStation: `${near.stationId} ${near.name}`,
        nextStation: spec.dir === 0 ? 'C24 愛河之心' : 'C22 聯合醫院',
        status: isDocked ? '進站停靠' : '行駛中',
        dataTime: new Date(nowMs - 2000).toISOString(),
        delaySec: 2,
      };
    });

    // 5. YouBike 2.0 站點（含一般車與 2.0E 電輔車明細）
    const bikes = YOUBIKE_STATIONS.map((s, idx) => {
      const ratio = 0.22 + ((Math.sin(nowSec / 120 + idx * 1.4) + 1) * 0.34);
      const availableRent = Math.min(s.capacity - 2, Math.max(0, Math.round(s.capacity * ratio)));
      const availableReturn = Math.max(0, s.capacity - availableRent);
      const electricBikes = Math.min(availableRent, Math.floor(availableRent * 0.28));
      const generalBikes = availableRent - electricBikes;
      return {
        id: s.stationUid,
        type: 'bike',
        name: s.name.replace('YouBike2.0_', ''),
        fullName: s.name,
        road: s.road,
        lng: s.lng,
        lat: s.lat,
        capacity: s.capacity,
        availableRent,
        availableReturn,
        generalBikes,
        electricBikes,
        serviceStatus: '正常營運',
        dataTime: new Date(nowMs - 14000).toISOString(),
      };
    });

    // 6. 停車場（路外 + 路邊，12 場）
    const parking = PARKING_LOTS.map((p, idx) => {
      const occ = idx === 1 ? 1.0 : 0.48 + ((Math.sin(nowSec / 180 + idx * 1.2) + 1) * 0.24);
      const availableSpaces = idx === 1 ? 0 : Math.max(0, Math.round(p.totalSpaces * (1 - occ)));
      return {
        ...p,
        type: 'parking',
        availableSpaces,
        isFull: availableSpaces === 0,
        dataTime: new Date(nowMs - 25000).toISOString(),
      };
    });

    // 7. 到站預估（公車站牌 N1 + 輕軌 C22–C24 + 捷運 R14/R13）
    const busStops = BUS_STOPS.map((stop, sIdx) => {
      const arrivals = stop.routes.map((routeName, rIdx) => {
        const mod = (Math.floor(nowSec / 15) + sIdx * 3 + rIdx * 4) % 14;
        if (mod === 13) {
          return { routeName, direction: rIdx % 2 === 0 ? '去程' : '返程', estimateSec: null, stopStatus: 1, statusLabel: STOP_STATUS_LABELS[1] };
        }
        const estimateSec = Math.max(30, ((mod + 1) * 65) - (Math.floor(nowSec) % 55));
        return { routeName, direction: rIdx % 2 === 0 ? '去程' : '返程', estimateSec, stopStatus: 0, statusLabel: STOP_STATUS_LABELS[0] };
      });
      arrivals.sort((a, b) => (a.estimateSec ?? 9999) - (b.estimateSec ?? 9999));
      const soonestSec = arrivals.find((a) => typeof a.estimateSec === 'number')?.estimateSec ?? null;
      return { ...stop, type: 'bus_stop', arrivals, soonestSec, dataTime: new Date(nowMs - 6000).toISOString() };
    });

    const lrtStations = KLRT_STATIONS.map((s, idx) => {
      const cw = Math.max(1, Math.round(((idx * 3 + 9 - (nowSec / 60) % 9) + 9) % 9));
      const ccw = Math.max(1, Math.round((((2 - idx) * 3 + 8 - (nowSec / 60) % 9) + 9) % 9));
      return {
        ...s,
        type: 'lrt_station',
        nextClockwiseMin: cw,
        nextCounterMin: ccw,
        arrivals: [
          { direction: '順行（往 C24 愛河之心）', estimateMin: cw, status: '正常營運' },
          { direction: '逆行（往 C22 聯合醫院）', estimateMin: ccw, status: '正常營運' },
        ],
        dataTime: new Date(nowMs - 5000).toISOString(),
      };
    });

    const mrtStations = MRT_STATIONS.map((s, idx) => {
      const northMin = Math.max(1, Math.round(((idx * 2 + 5 - (nowSec / 60) % 6) + 6) % 6));
      const southMin = Math.max(1, Math.round(((idx * 2 + 4 - (nowSec / 60) % 6) + 6) % 6));
      return {
        ...s,
        type: 'mrt_station',
        arrivals: [
          { direction: '北上（往岡山車站）', estimateMin: northMin, status: 'KRTC 到站看板' },
          { direction: '南下（往小港）', estimateMin: southMin, status: 'KRTC 到站看板' },
        ],
        soonestSec: Math.min(northMin, southMin) * 60,
        dataTime: new Date(nowMs - 7000).toISOString(),
      };
    });

    return this.assembleSnapshot({
      mode: 'demo',
      sourceLabel: '左營核心區模擬資料流（填入 TDX 金鑰自動切換即時）',
      notice,
      vdDetectors,
      roadSections,
      buses,
      lrtTrains,
      bikes,
      parking,
      busStops,
      lrtStations,
      mrtStations,
      timestamps: {
        vd: new Date(nowMs - 8000).toISOString(),
        traffic: new Date(nowMs - 8000).toISOString(),
        bus: new Date(nowMs - 2000).toISOString(),
        bike: new Date(nowMs - 14000).toISOString(),
        parking: new Date(nowMs - 25000).toISOString(),
        eta: new Date(nowMs - 6000).toISOString(),
      },
      latencySec: 2,
    });
  }

  assembleSnapshot({
    mode,
    sourceLabel,
    notice,
    vdDetectors,
    roadSections,
    buses,
    lrtTrains,
    bikes,
    parking,
    busStops,
    lrtStations,
    mrtStations,
    timestamps,
    latencySec,
  }) {
    // 1. VD 車流統計（加權均速 + 5分鐘總輛次 + 排序長條圖）
    const totalVolume5Min = vdDetectors.reduce((s, d) => s + d.volume5Min, 0);
    const weightedAvgSpeed =
      totalVolume5Min > 0
        ? Number((vdDetectors.reduce((s, d) => s + d.speed * d.volume5Min, 0) / totalVolume5Min).toFixed(1))
        : null;
    const sortedVdSpeeds = [...vdDetectors]
      .sort((a, b) => a.speed - b.speed)
      .map((d) => ({ id: d.id, name: d.name, speed: d.speed, level: d.level }));
    const vdMinSpeed = sortedVdSpeeds.length ? sortedVdSpeeds[0].speed : 0;
    const vdMaxSpeed = sortedVdSpeeds.length ? sortedVdSpeeds[sortedVdSpeeds.length - 1].speed : 0;

    // 2. 路段路況統計
    const smoothCount = roadSections.filter((r) => r.level === 'smooth').length;
    const moderateCount = roadSections.filter((r) => r.level === 'moderate').length;
    const congestedCount = roadSections.filter((r) => r.level === 'congested').length;

    // 3. 公車統計（凌晨 0 輛時 avgBusSpeed 為 null，顯示 — km/h 不報錯）
    const movingBuses = buses.filter((b) => b.speed > 2).length;
    const stoppedBuses = buses.length - movingBuses;
    const avgBusSpeed =
      buses.length > 0
        ? Number((buses.reduce((s, b) => s + (b.speed || 0), 0) / buses.length).toFixed(1))
        : null;

    // 4. YouBike 統計
    const totalRentBikes = bikes.reduce((s, b) => s + b.availableRent, 0);
    const totalReturnSpaces = bikes.reduce((s, b) => s + b.availableReturn, 0);
    const totalEBikes = bikes.reduce((s, b) => s + (b.electricBikes || 0), 0);

    // 5. 停車場統計
    const availableLots = parking.filter((p) => !p.isFull).length;
    const fullLots = parking.length - availableLots;
    const totalParkingSpaces = parking.reduce((s, p) => s + p.availableSpaces, 0);

    // 6. 到站預估統計（公車站牌 + 輕軌站 + 捷運站）
    const allEtaStops = [
      ...busStops.map((s) => ({ soonestSec: s.soonestSec })),
      ...lrtStations.map((s) => ({ soonestSec: Math.min(s.nextClockwiseMin ?? 99, s.nextCounterMin ?? 99) * 60 })),
      ...mrtStations.map((s) => ({ soonestSec: s.soonestSec })),
    ];
    const etaSoon = allEtaStops.filter((s) => s.soonestSec !== null && s.soonestSec <= 180).length;
    const etaLater = allEtaStops.filter((s) => s.soonestSec !== null && s.soonestSec > 180).length;
    const etaNone = allEtaStops.length - etaSoon - etaLater;

    // 即時異常研判提醒
    const alerts = [];
    const congestedSec = roadSections.find((r) => r.level === 'congested');
    if (congestedSec) {
      alerts.push({
        id: `alert-sec-${congestedSec.id}`,
        level: 'danger',
        title: `${congestedSec.name} 車流壅塞`,
        detail: `目前路段均速約 ${congestedSec.speed} km/h，建議改道明誠路或自由二路。`,
        targetType: 'traffic',
        targetId: congestedSec.id,
      });
    }
    const fullLot = parking.find((p) => p.isFull);
    if (fullLot) {
      alerts.push({
        id: `alert-pk-${fullLot.id}`,
        level: 'warning',
        title: `${fullLot.name} 目前滿位`,
        detail: `剩餘 0 格，可改停凹子底森林公園或漢神巨蛋地下停車場。`,
        targetType: 'parking',
        targetId: fullLot.id,
      });
    }
    if (mode === 'demo') {
      alerts.push({
        id: 'alert-demo',
        level: 'info',
        title: '展示模擬模式（未設 TDX 金鑰）',
        detail: '已套用南大順・北新莊仔・西中華・東自由矩形框選；於 .env 填入 TDX 金鑰即可無縫切換真實資料。',
        targetType: 'preset',
        targetId: '05',
      });
    }

    return {
      meta: {
        mode,
        sourceLabel,
        notice,
        updatedAt: new Date().toISOString(),
        latencySec,
        refreshIntervalSec: Math.round(this.ttl.vehicles / 1000),
        hasTdxCredentials: this.hasCredentials(),
        timestamps,
      },
      summary: {
        vdCount: vdDetectors.length,
        vdGroundCount: vdDetectors.filter((d) => d.ground).length,
        weightedAvgSpeed,
        totalVolume5Min,
        vdMinSpeed,
        vdMaxSpeed,
        sortedVdSpeeds,
        roadSectionCount: roadSections.length,
        smoothCount,
        moderateCount,
        congestedCount,
        busCount: buses.length,
        movingBuses,
        stoppedBuses,
        avgBusSpeed,
        lrtTrainCount: lrtTrains.length,
        bikeStationCount: bikes.length,
        totalRentBikes,
        totalReturnSpaces,
        totalEBikes,
        parkingLotCount: parking.length,
        availableLots,
        fullLots,
        totalParkingSpaces,
        etaTotalCount: allEtaStops.length,
        etaSoon,
        etaLater,
        etaNone,
      },
      vdDetectors,
      roadSections,
      buses,
      lrtTrains,
      bikes,
      parking,
      busStops,
      lrtStations,
      mrtStations,
      alerts,
    };
  }

  /** 探測大順路／新莊仔路／中華路／自由路四路多邊形內 8 大類 TDX 即時實際資料筆數與更新時間戳（節流防 429） */
  async probeLiveCounts() {
    if (!this.hasCredentials()) {
      throw new Error('未設定 TDX_CLIENT_ID 或 TDX_CLIENT_SECRET 環境變數');
    }
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const safeFetch = async (endpointPath) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        await sleep(attempt === 0 ? 1100 : 3500);
        try {
          const data = await this.fetchTdxJson(endpointPath);
          return { ok: true, data };
        } catch (err) {
          if (attempt === 0 && String(err.message).includes('429')) continue;
          return { ok: false, error: err.message, data: null };
        }
      }
    };

    // 依序節流呼叫（間隔 320ms），避免觸發 TDX 免費會員每秒 5 次的 HTTP 429 限流
    const busPos = await safeFetch('/v2/Bus/RealTimeByFrequency/City/Kaohsiung?$format=JSON');
    const klrtPos = await safeFetch('/v2/Rail/Metro/LivePosition/KLRT?$format=JSON');
    const klrtBoard = await safeFetch('/v2/Rail/Metro/LiveBoard/KLRT?$format=JSON');
    const krtcBoard = await safeFetch('/v2/Rail/Metro/LiveBoard/KRTC?$format=JSON');
    const bikeSt = await safeFetch('/v2/Bike/Station/City/Kaohsiung?$format=JSON');
    const bikeAv = await safeFetch('/v2/Bike/Availability/City/Kaohsiung?$format=JSON');
    const parkLots = await safeFetch('/v1/Parking/OffStreet/CarPark/City/Kaohsiung?$format=JSON');
    const parkAv = await safeFetch('/v1/Parking/OffStreet/ParkingAvailability/City/Kaohsiung?$format=JSON');
    const vdList = await safeFetch('/v2/Road/Traffic/VD/City/Kaohsiung?$format=JSON');
    const vdLive = await safeFetch('/v2/Road/Traffic/Live/VD/City/Kaohsiung?$format=JSON');
    const secList = await safeFetch('/v2/Road/Traffic/Section/City/Kaohsiung?$format=JSON');
    const secLive = await safeFetch('/v2/Road/Traffic/Live/Section/City/Kaohsiung?$format=JSON');
    const events = await safeFetch('/v2/Road/Traffic/Live/Event/City/Kaohsiung?$format=JSON');

    const arr = (r, key) => {
      if (!r?.ok || !r.data) return [];
      if (Array.isArray(r.data)) return r.data;
      if (key && Array.isArray(r.data[key])) return r.data[key];
      return [];
    };

    // 1. 公車位置
    const busArr = arr(busPos);
    const busIn = busArr.filter((b) => isInFourRoadPolygon(b.BusPosition?.PositionLon, b.BusPosition?.PositionLat));

    // 2. 輕軌位置／到站（C22–C24 或四路多邊形內）
    const klrtSet = new Set(['C22', 'C23', 'C24']);
    const klrtPosArr = arr(klrtPos);
    const klrtPosIn = klrtPosArr.filter((t) =>
      typeof t.TrainPosition?.PositionLon === 'number'
        ? isInFourRoadPolygon(t.TrainPosition.PositionLon, t.TrainPosition.PositionLat)
        : klrtSet.has(t.StationID)
    );
    const klrtBoardArr = arr(klrtBoard);
    const klrtBoardIn = klrtBoardArr.filter((b) => klrtSet.has(b.StationID));

    // 3. 捷運到站看板（R14 巨蛋 / R13 凹子底）
    const mrtSet = new Set(['R13', 'R14']);
    const krtcArr = arr(krtcBoard);
    const krtcIn = krtcArr.filter((b) => mrtSet.has(b.StationID));

    // 4. YouBike 2.0
    const bikeStArr = arr(bikeSt);
    const bikeAvMap = new Map(arr(bikeAv).map((a) => [a.StationUID, a]));
    const bikeIn = bikeStArr.filter((s) => isInFourRoadPolygon(s.StationPosition?.PositionLon, s.StationPosition?.PositionLat));
    const bikeInWithAv = bikeIn.filter((s) => bikeAvMap.has(s.StationUID));

    // 5. 停車空位
    const parkLotsArr = arr(parkLots, 'CarParks');
    const parkAvMap = new Map(arr(parkAv, 'ParkingAvailabilities').map((a) => [a.CarParkID, a]));
    const parkIn = parkLotsArr.filter((p) => isInFourRoadPolygon(p.CarParkPosition?.PositionLon, p.CarParkPosition?.PositionLat));
    const parkInWithAv = parkIn.filter((p) => parkAvMap.has(p.CarParkID));

    // 6. VD 車流
    const vdListArr = arr(vdList, 'VDs');
    const vdInIds = new Set(
      vdListArr
        .filter((v) => isInFourRoadPolygon(v.PositionLon, v.PositionLat))
        .map((v) => v.VDID)
    );
    const vdLiveArr = arr(vdLive, 'VDLives');
    const vdLiveIn = vdLiveArr.filter((v) => vdInIds.has(v.VDID));

    // 7. 路段路況
    const secListArr = arr(secList, 'Sections');
    const secInIds = new Set(
      secListArr
        .filter((s) => {
          const p1 = s.SectionShape?.Geometry;
          const lon = s.SectionStart?.PositionLon ?? s.PositionLon;
          const lat = s.SectionStart?.PositionLat ?? s.PositionLat;
          if (typeof lon === 'number' && typeof lat === 'number') return isInFourRoadPolygon(lon, lat);
          if (typeof p1 === 'string') {
            const m = p1.match(/(\d+\.\d+)\s+(\d+\.\d+)/);
            if (m) return isInFourRoadPolygon(parseFloat(m[1]), parseFloat(m[2]));
          }
          return false;
        })
        .map((s) => s.SectionID)
    );
    const secLiveArr = arr(secLive, 'LiveTraffics');
    const secLiveIn = secLiveArr.filter((s) => secInIds.has(s.SectionID));

    // 8. 事件通報
    const evArr = arr(events, 'Events');
    const evIn = evArr.filter((e) => {
      const lon = e.PositionLon ?? e.Geometry?.PositionLon;
      const lat = e.PositionLat ?? e.Geometry?.PositionLat;
      return isInFourRoadPolygon(lon, lat);
    });

    const latestTs = (list, fields) => {
      for (const item of list) {
        for (const f of fields) if (item?.[f]) return item[f];
      }
      return null;
    };

    return {
      probedAt: new Date().toISOString(),
      polygon: '大順路／新莊仔路／中華路／自由路（四路多邊形）',
      categories: {
        busPosition: {
          label: '公車位置',
          ok: busPos.ok,
          error: busPos.error || null,
          cityTotal: busArr.length,
          inPolygon: busIn.length,
          updatedAt: latestTs(busIn, ['GPSTime', 'SrcUpdateTime', 'UpdateTime']),
        },
        klrtPosition: {
          label: '輕軌位置',
          ok: klrtPos.ok,
          error: klrtPos.error || null,
          cityTotal: klrtPosArr.length,
          inPolygon: klrtPosIn.length,
          updatedAt: latestTs(klrtPosIn, ['SrcUpdateTime', 'UpdateTime']),
        },
        klrtLiveBoard: {
          label: '輕軌到站看板',
          ok: klrtBoard.ok,
          error: klrtBoard.error || null,
          cityTotal: klrtBoardArr.length,
          inPolygon: klrtBoardIn.length,
          updatedAt: latestTs(klrtBoardIn, ['SrcUpdateTime', 'UpdateTime']),
        },
        mrtLiveBoard: {
          label: '捷運到站看板（R14/R13，非列車位置）',
          ok: krtcBoard.ok,
          error: krtcBoard.error || null,
          cityTotal: krtcArr.length,
          inPolygon: krtcIn.length,
          updatedAt: latestTs(krtcIn, ['SrcUpdateTime', 'UpdateTime']),
        },
        youbike: {
          label: 'YouBike 2.0',
          ok: bikeSt.ok && bikeAv.ok,
          error: bikeSt.error || bikeAv.error || null,
          cityTotal: bikeStArr.length,
          inPolygon: bikeIn.length,
          inPolygonWithLive: bikeInWithAv.length,
          updatedAt: latestTs(arr(bikeAv), ['SrcUpdateTime', 'UpdateTime']),
        },
        parking: {
          label: '停車空位（路外）',
          ok: parkLots.ok && parkAv.ok,
          error: parkLots.error || parkAv.error || null,
          cityTotal: parkLotsArr.length,
          inPolygon: parkIn.length,
          inPolygonWithLive: parkInWithAv.length,
          updatedAt: latestTs(arr(parkAv, 'ParkingAvailabilities'), ['DataCollectTime', 'SrcUpdateTime']),
        },
        vdTraffic: {
          label: 'VD 車流偵測',
          ok: vdList.ok && vdLive.ok,
          error: vdList.error || vdLive.error || null,
          cityTotal: vdListArr.length,
          inPolygon: vdInIds.size,
          inPolygonWithLive: vdLiveIn.length,
          updatedAt: latestTs(vdLiveIn, ['DataCollectTime', 'SrcUpdateTime']),
        },
        roadSection: {
          label: '路段路況',
          ok: secList.ok && secLive.ok,
          error: secList.error || secLive.error || null,
          cityTotal: secListArr.length,
          inPolygon: secInIds.size,
          inPolygonWithLive: secLiveIn.length,
          updatedAt: latestTs(secLiveIn, ['DataCollectTime', 'SrcUpdateTime']),
        },
        trafficEvents: {
          label: '交通事件通報',
          ok: events.ok,
          error: events.error || null,
          cityTotal: evArr.length,
          inPolygon: evIn.length,
          updatedAt: latestTs(evIn, ['UpdateTime', 'SrcUpdateTime', 'PublishTime']),
        },
      },
    };
  }

  findNearest(list, lng, lat) {
    let best = null;
    let minD = Infinity;
    for (const item of list) {
      const d = distanceMeters(lng, lat, item.lng, item.lat);
      if (d < minD) {
        minD = d;
        best = item;
      }
    }
    return best;
  }
}

module.exports = { TdxCoreMobilityService };
