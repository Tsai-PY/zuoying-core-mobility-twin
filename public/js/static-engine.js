/**
 * GitHub Pages 純靜態模式資料引擎（v4.0）
 * 當部署於 GitHub Pages（無 Node / Netlify 後端代理）時，自動載入 ./data/osm-network.json
 * 真實 OpenStreetMap 道路與輕軌軌道幾何，於瀏覽器端即時演算與後端完全一致之六大交通資料。
 */
(function () {
  const ORIGIN = { lng: 120.3030, lat: 22.6642 };
  // 博愛二路（大順路—新莊仔路）東西兩側各 800 公尺
  const BOUNDS = { minLng: 120.2952, maxLng: 120.3108, minLat: 22.6566, maxLat: 22.6718 };
  const M_LAT = 110742;
  const M_LNG = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

  function distM(aLng, aLat, bLng, bLat) {
    return Math.hypot((bLng - aLng) * M_LNG, (bLat - aLat) * M_LAT);
  }

  function bearing(aLng, aLat, bLng, bLat) {
    return ((Math.atan2((bLng - aLng) * M_LNG, (bLat - aLat) * M_LAT) * 180) / Math.PI + 360) % 360;
  }

  function inCore(lng, lat) {
    return lng >= BOUNDS.minLng && lng <= BOUNDS.maxLng && lat >= BOUNDS.minLat && lat <= BOUNDS.maxLat;
  }

  function clipRoad(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return [];
    const f = coords.filter(([lng, lat]) => inCore(lng, lat));
    return f.length >= 2 ? f : coords;
  }

  function interp(coords, t) {
    if (!coords || coords.length < 2) return { lng: ORIGIN.lng, lat: ORIGIN.lat, heading: 0 };
    const clamped = Math.max(0, Math.min(1, t));
    const lens = [];
    let total = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const d = distM(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
      lens.push(d);
      total += d;
    }
    if (!total) return { lng: coords[0][0], lat: coords[0][1], heading: 0 };
    let target = clamped * total;
    for (let i = 0; i < lens.length; i++) {
      if (target <= lens[i] || i === lens.length - 1) {
        const r = lens[i] > 0 ? target / lens[i] : 0;
        return {
          lng: coords[i][0] + (coords[i + 1][0] - coords[i][0]) * r,
          lat: coords[i][1] + (coords[i + 1][1] - coords[i][1]) * r,
          heading: bearing(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]),
        };
      }
      target -= lens[i];
    }
    const last = coords[coords.length - 1];
    return { lng: last[0], lat: last[1], heading: 0 };
  }

  function pt(coords, t) {
    const p = interp(coords, t);
    return [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))];
  }

  function classify(speed) {
    if (speed >= 28) return { level: 'smooth', label: '順暢' };
    if (speed >= 18) return { level: 'moderate', label: '車多' };
    return { level: 'congested', label: '壅塞' };
  }

  class StaticOsmEngine {
    constructor(osmNet) {
      const road = (name, idx = 0) => {
        const c = osmNet.roads?.[name];
        return c && c.length ? clipRoad(c[Math.min(idx, c.length - 1)]) : [];
      };
      this.rBoai = road('博愛二路', 0);
      this.rBoaiAlt = road('博愛二路', 1);
      this.rFree = road('自由二路', 0);
      this.rZhong = road('中華一路', 0);
      this.rYuch = road('裕誠路', 0);
      this.rMing2 = road('明誠二路', 0);
      this.rMing3 = road('明誠三路', 0);
      this.rDashun = road('大順一路', 0);
      this.rNanp = road('南屏路', 0);
      this.rFuguo = road('富國路', 0);
      this.rZhisheng = road('至聖路', 0);
      this.rShennong = road('神農路', 0);
      this.klrtTrack = clipRoad(osmNet.lightRail?.[0] || this.rDashun);
      this.mrtTrack = clipRoad(osmNet.subway?.[0] || this.rBoai);

      this.roadSections = [
        { id: 'SEC-BOAI-1', name: '博愛二路（主幹道北向）', road: '博愛二路', baseSpeed: 27, coords: this.rBoai },
        { id: 'SEC-BOAI-2', name: '博愛二路（主幹道南向）', road: '博愛二路', baseSpeed: 24, coords: this.rBoaiAlt },
        { id: 'SEC-FREE', name: '自由二路（大順—新莊仔）', road: '自由二路', baseSpeed: 31, coords: this.rFree },
        { id: 'SEC-ZHONGHUA', name: '中華一路（大順—新莊仔）', road: '中華一路', baseSpeed: 39, coords: this.rZhong },
        { id: 'SEC-YUCHENG', name: '裕誠路（瑞豐商圈—自由）', road: '裕誠路', baseSpeed: 18, coords: this.rYuch },
        { id: 'SEC-MINGCHENG2', name: '明誠二路（博愛—自由）', road: '明誠二路', baseSpeed: 30, coords: this.rMing2 },
        { id: 'SEC-MINGCHENG3', name: '明誠三路（中華—博愛）', road: '明誠三路', baseSpeed: 34, coords: this.rMing3 },
        { id: 'SEC-DASHUN', name: '大順一路（輕軌廊道段）', road: '大順一路', baseSpeed: 21, coords: this.rDashun },
        { id: 'SEC-NANPING', name: '南屏路（瑞豐夜市廊道）', road: '南屏路', baseSpeed: 20, coords: this.rNanp },
        { id: 'SEC-FUGUO', name: '富國路（裕誠—大順）', road: '富國路', baseSpeed: 28, coords: this.rFuguo },
        { id: 'SEC-ZHISHENG', name: '至聖路（凹子底北側）', road: '至聖路', baseSpeed: 29, coords: this.rZhisheng },
        { id: 'SEC-SHENNONG', name: '神農路（凹子底南側）', road: '神農路', baseSpeed: 32, coords: this.rShennong },
      ].filter((s) => s.coords.length >= 2);

      this.busRoutes = [
        { routeId: 'R35', routeName: '紅35', endpoints: '金獅湖站 ⇄ 捷運凹子底站', road: '博愛二路', coords: this.rBoai },
        { routeId: '301', routeName: '301', endpoints: '加昌站 ⇄ 高雄車站（博愛幹線）', road: '博愛二路', coords: this.rBoaiAlt.length >= 2 ? this.rBoaiAlt : this.rBoai },
        { routeId: '92', routeName: '92自由幹線', endpoints: '高鐵左營站 ⇄ 高雄車站', road: '自由二路', coords: this.rFree },
        { routeId: 'R36', routeName: '紅36', endpoints: '先勝路口 ⇄ 文藻外語大學', road: '裕誠路', coords: this.rYuch },
        { routeId: '168W', routeName: '168西', endpoints: '金獅湖站 ⇄ 明誠路環狀', road: '明誠二路', coords: this.rMing2 },
      ].filter((r) => r.coords.length >= 2);

      this.vdBase = [
        { id: 'VD-BOAI-N', name: '博愛二路／漢神巨蛋北', road: '博愛二路', dir: '南下', pos: pt(this.rBoai, 0.15), baseSpeed: 31 },
        { id: 'VD-BOAI-M', name: '博愛二路／裕誠路口', road: '博愛二路', dir: '北上', pos: pt(this.rBoai, 0.45), baseSpeed: 23 },
        { id: 'VD-BOAI-S', name: '博愛二路／明誠—大順段', road: '博愛二路', dir: '南下', pos: pt(this.rBoai, 0.78), baseSpeed: 29 },
        { id: 'VD-FREE-N', name: '自由二路／裕誠北段', road: '自由二路', dir: '南下', pos: pt(this.rFree, 0.25), baseSpeed: 34 },
        { id: 'VD-FREE-S', name: '自由二路／明誠南段', road: '自由二路', dir: '北上', pos: pt(this.rFree, 0.72), baseSpeed: 28 },
        { id: 'VD-ZHONG-N', name: '中華一路／北段', road: '中華一路', dir: '南下', pos: pt(this.rZhong, 0.25), baseSpeed: 42 },
        { id: 'VD-ZHONG-S', name: '中華一路／聯合醫院段', road: '中華一路', dir: '北上', pos: pt(this.rZhong, 0.75), baseSpeed: 36 },
        { id: 'VD-YUCH-W', name: '裕誠路／瑞豐夜市段', road: '裕誠路', dir: '東向', pos: pt(this.rYuch, 0.32), baseSpeed: 17 },
        { id: 'VD-YUCH-E', name: '裕誠路／富國路口', road: '裕誠路', dir: '西向', pos: pt(this.rYuch, 0.74), baseSpeed: 26 },
        { id: 'VD-MING2', name: '明誠二路／博愛東側', road: '明誠二路', dir: '東向', pos: pt(this.rMing2, 0.5), baseSpeed: 30 },
        { id: 'VD-MING3', name: '明誠三路／南屏段', road: '明誠三路', dir: '西向', pos: pt(this.rMing3, 0.5), baseSpeed: 34 },
        { id: 'VD-DASH-W', name: '大順一路／龍華國小(C23)', road: '大順一路', dir: '東向', pos: pt(this.rDashun, 0.35), baseSpeed: 20 },
        { id: 'VD-DASH-E', name: '大順一路／愛河之心(C24)', road: '大順一路', dir: '西向', pos: pt(this.rDashun, 0.75), baseSpeed: 24 },
        { id: 'VD-NANP', name: '南屏路／瑞豐核心', road: '南屏路', dir: '南下', pos: pt(this.rNanp, 0.45), baseSpeed: 19 },
        { id: 'VD-FUGUO', name: '富國路／明誠段', road: '富國路', dir: '北上', pos: pt(this.rFuguo, 0.52), baseSpeed: 28 },
        { id: 'VD-SHENNONG', name: '神農路／凹子底公園', road: '神農路', dir: '東向', pos: pt(this.rShennong, 0.5), baseSpeed: 33 },
      ].map((d) => ({ ...d, lng: d.pos[0], lat: d.pos[1], ground: true }));

      this.klrtStations = [
        { stationId: 'C23', name: '龍華國小', lng: 120.2979, lat: 22.6579, address: '大順一路／龍德路口', firstTrain: '06:40', lastTrain: '22:40', corridor: '環狀輕軌大順一路段' },
        { stationId: 'C24', name: '愛河之心', lng: 120.3029, lat: 22.6576, address: '大順一路／博愛一路口', firstTrain: '06:42', lastTrain: '22:42', corridor: '環狀輕軌・轉乘捷運紅線 R13' },
      ];
      this.mrtStations = [
        { stationId: 'R14', name: '巨蛋站', line: '高雄捷運紅線', lng: 120.3026, lat: 22.6665, address: '博愛二路／裕誠路口（漢神巨蛋旁）', note: 'TDX 僅提供高雄捷運到站看板（LiveBoard），無即時列車 GPS 位置' },
        { stationId: 'R13', name: '凹子底站', line: '高雄捷運紅線', lng: 120.3030, lat: 22.6572, address: '博愛二路／大順一路口（轉乘輕軌 C24）', note: 'TDX 僅提供高雄捷運到站看板（LiveBoard），無即時列車 GPS 位置' },
      ];
      this.busStops = [
        { stopId: 'ZC01', name: '漢神巨蛋（博愛二路）', road: '博愛二路', lng: 120.3026, lat: 22.6672, routes: ['紅35', '301'] },
        { stopId: 'ZC02', name: '捷運巨蛋站（裕誠路）', road: '裕誠路', lng: 120.3027, lat: 22.6656, routes: ['紅36', '301'] },
        { stopId: 'ZC03', name: '瑞豐夜市（南屏路）', road: '裕誠路／南屏路', lng: 120.2995, lat: 22.6656, routes: ['紅36'] },
        { stopId: 'ZC04', name: '明誠博愛路口', road: '博愛二路／明誠二路', lng: 120.3028, lat: 22.6626, routes: ['紅35', '301', '168西'] },
        { stopId: 'ZC05', name: '凹子底森林公園', road: '神農路／南屏路', lng: 120.2998, lat: 22.6602, routes: ['紅35', '168東'] },
        { stopId: 'ZC06', name: '捷運凹子底站（博愛二路）', road: '博愛二路／大順一路', lng: 120.3030, lat: 22.6576, routes: ['紅35', '301'] },
        { stopId: 'ZC07', name: '自由新莊仔路口', road: '自由二路／新莊仔路', lng: 120.3088, lat: 22.6710, routes: ['92自由幹線'] },
        { stopId: 'ZC08', name: '自由裕誠路口', road: '自由二路／裕誠路', lng: 120.3089, lat: 22.6657, routes: ['92自由幹線', '紅36'] },
        { stopId: 'ZC09', name: '自由明誠路口', road: '自由二路／明誠二路', lng: 120.3089, lat: 22.6626, routes: ['92自由幹線', '168西'] },
        { stopId: 'ZC10', name: '自由大順路口', road: '自由二路／大順一路', lng: 120.3087, lat: 22.6574, routes: ['92自由幹線'] },
        { stopId: 'ZC11', name: '中華明誠路口', road: '中華一路／明誠三路', lng: 120.2925, lat: 22.6632, routes: ['217', '168東'] },
        { stopId: 'ZC12', name: '聯合醫院（中華一路）', road: '中華一路／美術館路', lng: 120.2932, lat: 22.6594, routes: ['217'] },
      ];
      this.bikeBase = [
        { stationUid: 'KHH501201001', name: '捷運巨蛋站(2號出口)', road: '博愛二路／文信路', lng: 120.3025, lat: 22.6662, capacity: 42 },
        { stationUid: 'KHH501201002', name: '捷運巨蛋站(5號出口)', road: '博愛二路／漢神巨蛋', lng: 120.3031, lat: 22.6682, capacity: 48 },
        { stationUid: 'KHH501201003', name: '瑞豐夜市(裕誠南屏)', road: '裕誠路／南屏路', lng: 120.2994, lat: 22.6658, capacity: 36 },
        { stationUid: 'KHH501201004', name: '三民家商(裕誠路)', road: '裕誠路／南屏路北', lng: 120.2992, lat: 22.6674, capacity: 30 },
        { stationUid: 'KHH501201005', name: '凹子底森林公園(至聖路)', road: '至聖路／南屏路', lng: 120.3002, lat: 22.6606, capacity: 34 },
        { stationUid: 'KHH501201006', name: '凹子底森林公園(神農路)', road: '神農路／博愛二路', lng: 120.3020, lat: 22.6588, capacity: 32 },
        { stationUid: 'KHH501201007', name: '捷運凹子底站(4號出口)', road: '博愛二路／大順一路', lng: 120.3033, lat: 22.6578, capacity: 44 },
        { stationUid: 'KHH501201008', name: '輕軌龍華國小站(C23)', road: '大順一路／龍德路', lng: 120.2977, lat: 22.6582, capacity: 28 },
        { stationUid: 'KHH501201010', name: '明誠富國路口', road: '明誠二路／富國路', lng: 120.3062, lat: 22.6625, capacity: 24 },
        { stationUid: 'KHH501201011', name: '自由裕誠路口', road: '自由二路／裕誠路', lng: 120.3086, lat: 22.6659, capacity: 26 },
        { stationUid: 'KHH501201012', name: '自由明誠路口', road: '自由二路／明誠二路', lng: 120.3086, lat: 22.6627, capacity: 24 },
        { stationUid: 'KHH501201014', name: '新莊仔博愛路口', road: '新莊仔路／博愛二路', lng: 120.3034, lat: 22.6711, capacity: 26 },
      ].filter((s) => inCore(s.lng, s.lat));
      this.parkBase = [
        { id: 'PK-ARENA', name: '漢神巨蛋地下停車場', kind: '路外立體', road: '博愛二路 777 號', lng: 120.3019, lat: 22.6675, totalSpaces: 1450, fare: '汽車 50 元/時（消費折抵）' },
        { id: 'PK-RUIFENG', name: '瑞豐夜市南屏平面停車場', kind: '路外平面', road: '南屏路／裕誠路口', lng: 120.2988, lat: 22.6654, totalSpaces: 180, fare: '汽車 40 元/半時' },
        { id: 'PK-AOZIDI', name: '凹子底森林公園地下停車場', kind: '路外地下', road: '神農路／南屏路', lng: 120.3005, lat: 22.6597, totalSpaces: 420, fare: '汽車 30 元/時' },
        { id: 'PK-LONGHUA', name: '龍華國小地下停車場', kind: '路外地下', road: '大順一路／龍德路', lng: 120.2975, lat: 22.6588, totalSpaces: 360, fare: '汽車 30 元/時' },
        { id: 'PK-MINGCHENG', name: '明誠二路富國平面停車場', kind: '路外平面', road: '明誠二路／富國路', lng: 120.3065, lat: 22.6629, totalSpaces: 95, fare: '汽車 40 元/時' },
        { id: 'PK-FREE2', name: '自由二路立體停車場', kind: '路外立體', road: '自由二路／安吉街', lng: 120.3084, lat: 22.6644, totalSpaces: 240, fare: '汽車 30 元/時' },
        { id: 'PK-XINZHUANG', name: '新莊仔路北側平面停車場', kind: '路外平面', road: '新莊仔路／立文路', lng: 120.3052, lat: 22.6708, totalSpaces: 110, fare: '汽車 30 元/時' },
        { id: 'PK-ZHONGHUA', name: '聯合醫院中華路停車場', kind: '路外平面', road: '中華一路 976 號', lng: 120.2934, lat: 22.6606, totalSpaces: 210, fare: '汽車 30 元/時' },
        { id: 'PK-ON-BOAI', name: '博愛二路路邊智慧停車格', kind: '路邊停車', road: '博愛二路（明誠—至聖）', lng: 120.3033, lat: 22.6612, totalSpaces: 46, fare: '公有 30 元/時' },
        { id: 'PK-ON-YUCHENG', name: '裕誠路路邊智慧停車格', kind: '路邊停車', road: '裕誠路（博愛—自由）', lng: 120.3052, lat: 22.6656, totalSpaces: 38, fare: '公有 30 元/時' },
        { id: 'PK-ON-MINGCHENG', name: '明誠三路路邊智慧停車格', kind: '路邊停車', road: '明誠三路（中華—南屏）', lng: 120.2956, lat: 22.6629, totalSpaces: 52, fare: '公有 30 元/時' },
        { id: 'PK-ON-ZHISHENG', name: '至聖路路邊智慧停車格', kind: '路邊停車', road: '至聖路（博愛—自由）', lng: 120.3058, lat: 22.6603, totalSpaces: 44, fare: '公有 30 元/時' },
      ];
    }

    getConfig() {
      return {
        appName: '左營核心區｜都市立體交通即時觀測',
        version: '4.0.0',
        hasTdxCredentials: false,
        hasGoogleMapsKey: false,
        googleMapsApiKey: null,
        refreshIntervalSec: 15,
        origin: ORIGIN,
        bounds: BOUNDS,
        staticMode: true,
      };
    }

    getStaticGis() {
      const poly = [
        [BOUNDS.minLng, BOUNDS.minLat], [BOUNDS.maxLng, BOUNDS.minLat],
        [BOUNDS.maxLng, BOUNDS.maxLat], [BOUNDS.minLng, BOUNDS.maxLat],
        [BOUNDS.minLng, BOUNDS.minLat],
      ];
      return {
        origin: ORIGIN,
        bounds: BOUNDS,
        scopeLabel: '南大順一路・北新莊仔路・西中華一路・東自由路（2.0 × 1.5 km · 真實 OSM 路網）',
        boundary: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [poly] } }] },
        klrtTrack: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: this.klrtTrack } }] },
        mrtTrack: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: this.mrtTrack } }] },
        busRoutes: this.busRoutes.map((r) => ({ routeId: r.routeId, routeName: r.routeName, coords: r.coords })),
        landmarks: [
          { id: 'lm-arena', name: '漢神巨蛋・高雄巨蛋', lng: 120.3022, lat: 22.6690 },
          { id: 'lm-ruifeng', name: '瑞豐夜市', lng: 120.2995, lat: 22.6656 },
          { id: 'lm-aozidi', name: '凹子底森林公園', lng: 120.3005, lat: 22.6596 },
          { id: 'lm-c24', name: 'C24 愛河之心 / R13', lng: 120.3029, lat: 22.6576 },
          { id: 'lm-c22', name: 'C22 聯合醫院', lng: 120.2932, lat: 22.6594 },
        ],
        presets: [
          { id: '01', name: '漢神巨蛋', center: [120.3024, 22.6690], zoom: 16.0, pitch: 52, bearing: -14 },
          { id: '02', name: '瑞豐夜市', center: [120.2995, 22.6656], zoom: 16.1, pitch: 52, bearing: 18 },
          { id: '03', name: '凹子底公園', center: [120.3012, 22.6602], zoom: 15.8, pitch: 50, bearing: -20 },
          { id: '04', name: '輕軌大順段', center: [120.3012, 22.6579], zoom: 15.8, pitch: 50, bearing: 6 },
          { id: '05', name: '博愛±800m', center: [120.3030, 22.6642], zoom: 14.5, pitch: 32, bearing: 0 },
        ],
      };
    }

    getSnapshot() {
      const nowMs = Date.now();
      const nowSec = nowMs / 1000;
      const nowIso = new Date(nowMs).toISOString();

      const vdDetectors = this.vdBase.map((d, idx) => {
        // 平滑低頻波動（週期 240s），避免合成數值劇烈跳動
        const speed = Number(Math.max(11.0, Math.min(52, d.baseSpeed + Math.sin(nowSec / 120 + idx * 0.85) * 4.5)).toFixed(1));
        const volume5Min = Math.max(24, Math.round(52 + (idx % 6) * 14 + Math.sin(nowSec / 150 + idx) * 9));
        const st = classify(speed);
        const congLenM = st.level === 'congested' ? 420 : st.level === 'moderate' ? 240 : 0;
        return { ...d, type: 'vd', speed, volume5Min, level: st.level, levelLabel: st.label, congestionLengthM: congLenM, source: '模擬合成（OSM 路網）', delaySec: 3, dataTime: nowIso };
      });

      const roadSections = this.roadSections.map((sec, idx) => {
        const speed = Number(Math.max(12, sec.baseSpeed + Math.sin(nowSec / 130 + idx * 0.7) * 4.0).toFixed(1));
        const st = classify(speed);
        const mid = sec.coords[Math.floor(sec.coords.length / 2)];
        return { ...sec, type: 'traffic', lng: mid[0], lat: mid[1], speed, level: st.level, levelLabel: st.label, travelTimeSec: Math.round((600 / Math.max(5, speed)) * 3.6), dataTime: nowIso };
      });

      const busSpecs = [
        { plate: 'EAL-0812', rIdx: 0, dir: 0, phase: 0.12, base: 25 },
        { plate: 'EAL-0835', rIdx: 0, dir: 1, phase: 0.58, base: 22 },
        { plate: 'KKB-3018', rIdx: 1, dir: 0, phase: 0.26, base: 29 },
        { plate: 'KKB-3025', rIdx: 1, dir: 1, phase: 0.76, base: 0 },
        { plate: 'EAL-0921', rIdx: 2, dir: 0, phase: 0.22, base: 28 },
        { plate: 'EAL-0928', rIdx: 2, dir: 1, phase: 0.72, base: 24 },
        { plate: 'EAL-3605', rIdx: 3, dir: 0, phase: 0.30, base: 19 },
        { plate: 'EAL-3612', rIdx: 3, dir: 1, phase: 0.80, base: 22 },
        { plate: 'EAL-1682', rIdx: 4, dir: 0, phase: 0.42, base: 26 },
        { plate: 'EAL-1689', rIdx: 4, dir: 1, phase: 0.84, base: 25 },
      ];

      const buses = busSpecs.map((spec, idx) => {
        const route = this.busRoutes[spec.rIdx % this.busRoutes.length];
        const coords = spec.dir === 1 ? [...route.coords].reverse() : route.coords;
        const cycleSec = 220 + idx * 19;
        const t = ((nowSec / cycleSec) + spec.phase) % 1;
        const pos = interp(coords, t);
        const speed = spec.base === 0 ? 0 : Math.max(0, Math.round(spec.base + Math.sin(nowSec / 15 + idx) * 6));
        return {
          id: `bus-${spec.plate}`, type: 'bus', plateNumb: spec.plate, routeId: route.routeId, routeName: route.routeName,
          direction: spec.dir === 1 ? '返程' : '去程', dirNum: spec.dir, cycleSec, phase: spec.phase, progress: t,
          lng: Number(pos.lng.toFixed(6)), lat: Number(pos.lat.toFixed(6)), speed, heading: Math.round(pos.heading),
          status: speed > 2 ? '行進中' : '靜止停等', nextStop: this.busStops[idx % this.busStops.length].name,
          road: route.road, endpoints: route.endpoints, dataTime: nowIso, delaySec: 2,
        };
      });

      const lrtTrains = [
        { trainNo: 'KLRT-105', dir: 0, phase: 0.14 },
        { trainNo: 'KLRT-112', dir: 0, phase: 0.66 },
        { trainNo: 'KLRT-208', dir: 1, phase: 0.38 },
      ].map((spec, idx) => {
        const coords = spec.dir === 1 ? [...this.klrtTrack].reverse() : this.klrtTrack;
        const cycleSec = 170;
        const t = ((nowSec / cycleSec) + spec.phase) % 1;
        const pos = interp(coords, t);
        return {
          id: `lrt-${spec.trainNo}`, type: 'lrt', trainNo: spec.trainNo, lineName: '環狀輕軌 C 線',
          direction: spec.dir === 0 ? '順行（往 C24 愛河之心）' : '逆行（往 C22 聯合醫院）',
          dirNum: spec.dir, cycleSec, phase: spec.phase, progress: t,
          lng: Number(pos.lng.toFixed(6)), lat: Number(pos.lat.toFixed(6)),
          speed: Math.round(23 + Math.sin(nowSec / 12 + idx) * 5), heading: Math.round(pos.heading),
          currentStation: this.klrtStations[idx % this.klrtStations.length].name,
          nextStation: spec.dir === 0 ? 'C24 愛河之心' : 'C22 聯合醫院',
          status: '行駛中', dataTime: nowIso, delaySec: 2,
        };
      });

      const bikes = this.bikeBase.map((s, idx) => {
        // 平滑緩慢潮汐變化（週期 600s），避免可借／可還數值跳動；保留 1–2 站低量警示供視覺辨識
        const ratio = idx === 2 ? 0.08 : idx === 6 ? 0.92 : 0.32 + ((Math.sin(nowSec / 300 + idx * 0.9) + 1) * 0.22);
        const availableRent = Math.min(s.capacity, Math.max(0, Math.round(s.capacity * ratio)));
        const availableReturn = Math.max(0, s.capacity - availableRent);
        const electricBikes = Math.floor(availableRent * 0.28);
        return {
          id: s.stationUid, type: 'bike', name: s.name, road: s.road, lng: s.lng, lat: s.lat, capacity: s.capacity,
          availableRent, availableReturn, generalBikes: availableRent - electricBikes, electricBikes,
          lowAlert: availableRent <= 3 || availableReturn <= 3,
          source: '模擬合成（YouBike 2.0 站位）', delaySec: 2, dataTime: nowIso,
        };
      });

      const parking = this.parkBase.map((p, idx) => {
        const ratio = idx === 1 ? 0 : idx === 4 ? 0.09 : 0.44 - Math.sin(nowSec / 360 + idx) * 0.12;
        const availableSpaces = Math.max(0, Math.round(p.totalSpaces * ratio));
        const lowWarning = availableSpaces > 0 && (availableSpaces <= 15 || availableSpaces / (p.totalSpaces || 1) < 0.15);
        return { ...p, type: 'parking', availableSpaces, isFull: availableSpaces === 0, lowWarning, source: '模擬合成（路外停車場）', delaySec: 4, dataTime: nowIso };
      });

      const busStops = this.busStops.map((s, sIdx) => {
        const arrivals = s.routes.map((routeName, rIdx) => ({
          routeName, direction: rIdx % 2 ? '返程' : '去程', estimateSec: 60 + ((sIdx * 45 + rIdx * 75) % 420), stopStatus: 0, statusLabel: '正常',
        }));
        return { ...s, type: 'bus_stop', arrivals, soonestSec: arrivals[0]?.estimateSec ?? null, dataTime: nowIso };
      });

      const lrtStations = this.klrtStations.map((s, idx) => {
        const cw = Math.max(1, Math.round(((idx * 3 + 9 - ((nowSec / 60) % 9)) + 9) % 9));
        const ccw = Math.max(1, Math.round((((2 - idx) * 3 + 8 - ((nowSec / 60) % 9)) + 9) % 9));
        return {
          ...s, type: 'lrt_station', nextClockwiseMin: cw, nextCounterMin: ccw,
          arrivals: [{ direction: '順行（往 C24 愛河之心）', estimateMin: cw, status: '正常營運' }, { direction: '逆行（往 C22 聯合醫院）', estimateMin: ccw, status: '正常營運' }],
          dataTime: nowIso,
        };
      });

      const mrtStations = this.mrtStations.map((s, idx) => {
        const n = Math.max(1, Math.round(((idx * 2 + 5 - ((nowSec / 60) % 6)) + 6) % 6));
        const so = Math.max(1, Math.round(((idx * 2 + 4 - ((nowSec / 60) % 6)) + 6) % 6));
        return {
          ...s, type: 'mrt_station', soonestSec: Math.min(n, so) * 60,
          arrivals: [{ direction: '北上（往岡山車站）', estimateMin: n, status: 'KRTC 到站看板' }, { direction: '南下（往小港）', estimateMin: so, status: 'KRTC 到站看板' }],
          dataTime: nowIso,
        };
      });

      const totalVol = vdDetectors.reduce((a, d) => a + d.volume5Min, 0);
      const weightedAvgSpeed = Number((vdDetectors.reduce((a, d) => a + d.speed * d.volume5Min, 0) / (totalVol || 1)).toFixed(1));
      const sortedVdSpeeds = [...vdDetectors].sort((a, b) => a.speed - b.speed).map((d) => ({ id: d.id, name: d.name, speed: d.speed, level: d.level }));
      const movingBuses = buses.filter((b) => b.speed > 2).length;
      const allEta = [...busStops.map((s) => s.soonestSec), ...lrtStations.map((s) => Math.min(s.nextClockwiseMin, s.nextCounterMin) * 60), ...mrtStations.map((s) => s.soonestSec)];

      return {
        meta: {
          mode: 'demo', sourceLabel: 'GitHub Pages 靜態展示模式（真實 OSM 路網貼合）', updatedAt: nowIso, latencySec: 1, refreshIntervalSec: 15,
          hasTdxCredentials: false, timestamps: { vd: nowIso, traffic: nowIso, bus: nowIso, bike: nowIso, parking: nowIso, eta: nowIso },
        },
        summary: {
          vdCount: vdDetectors.length, vdGroundCount: vdDetectors.length, weightedAvgSpeed, totalVolume5Min: totalVol,
          vdMinSpeed: sortedVdSpeeds[0].speed, vdMaxSpeed: sortedVdSpeeds[sortedVdSpeeds.length - 1].speed, sortedVdSpeeds,
          roadSectionCount: roadSections.length,
          smoothCount: roadSections.filter((r) => r.level === 'smooth').length,
          moderateCount: roadSections.filter((r) => r.level === 'moderate').length,
          congestedCount: roadSections.filter((r) => r.level === 'congested').length,
          busCount: buses.length, movingBuses, stoppedBuses: buses.length - movingBuses,
          avgBusSpeed: Number((buses.reduce((a, b) => a + b.speed, 0) / buses.length).toFixed(1)),
          lrtTrainCount: lrtTrains.length,
          bikeStationCount: bikes.length, totalRentBikes: bikes.reduce((a, b) => a + b.availableRent, 0), totalReturnSpaces: bikes.reduce((a, b) => a + b.availableReturn, 0),
          parkingLotCount: parking.length, availableLots: parking.filter((p) => !p.isFull).length, fullLots: parking.filter((p) => p.isFull).length, totalParkingSpaces: parking.reduce((a, p) => a + p.availableSpaces, 0),
          etaTotalCount: allEta.length, etaSoon: allEta.filter((x) => x !== null && x <= 180).length, etaLater: allEta.filter((x) => x !== null && x > 180).length, etaNone: allEta.filter((x) => x === null).length,
        },
        vdDetectors, roadSections, buses, lrtTrains, bikes, parking, busStops, lrtStations, mrtStations,
        alerts: [
          { id: 'al-pk', level: 'warning', title: '瑞豐夜市南屏平面停車場 滿位', detail: '剩餘 0 格，可改停凹子底森林公園或漢神巨蛋地下停車場。', targetType: 'parking', targetId: 'PK-RUIFENG' },
          { id: 'al-gh', level: 'info', title: 'GitHub Pages 靜態展示模式', detail: '車輛與路況已 100% 貼合 OpenStreetMap 真實道路與輕軌軌道行駛。', targetType: 'preset', targetId: '05' },
        ],
      };
    }
  }

  window.StaticOsmEngine = StaticOsmEngine;
})();
