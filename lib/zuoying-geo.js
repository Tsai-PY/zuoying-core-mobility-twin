/**
 * 左營核心區立體都市模型與交通即時資訊系統 — 真實 OSM 路網幾何與地理參考 (v4.0)
 *
 * 空間範圍（建議書 v4.0 大範圍，東西約 2.0 km × 南北約 1.5 km）：
 * - 南至大順一路：lat >= 22.6562
 * - 北至新莊仔路：lat <= 22.6720
 * - 西至中華一路：lng >= 120.2912
 * - 東至自由二／三路：lng <= 120.3098
 *
 * 核心改進（對齊真實地圖道路）：
 * - 所有道路路況色帶、公車行駛路徑、環狀輕軌軌道與捷運紅線軌道皆直接採用
 *   OpenStreetMap Overpass API 擷取之真實道路／軌道節點（public/data/osm-network.json），
 *   確保所有車輛與路況 100% 貼合底圖真實道路行駛，不再跨街區漂移。
 */

const osmNet = require('../public/data/osm-network.json');

const SCENE_ORIGIN = {
  lng: 120.3030,
  lat: 22.6642,
  twd97X: 178432,
  twd97Y: 2507480,
  crs: 'EPSG:4326 / TWD97 TM2 (EPSG:3826)',
};

// 博愛二路（大順路—新莊仔路）東西兩側各 800 公尺範圍（800m ≈ 0.0078° 經度）
const CORE_BOUNDS = {
  minLng: 120.2952, // 博愛路西側 800m
  maxLng: 120.3108, // 博愛路東側 800m
  minLat: 22.6566,  // 南：大順一路
  maxLat: 22.6718,  // 北：新莊仔路
};

// 四路多邊形（南：大順一路 / 西：中華一路 / 北：新莊仔路 / 東：自由二路）
const FOUR_ROAD_POLYGON = [
  [120.2916, 22.6562], // SW: 中華一路 × 大順一路
  [120.3095, 22.6566], // SE: 自由二路 × 大順一路
  [120.3096, 22.6720], // NE: 自由二路 × 新莊仔路
  [120.2928, 22.6716], // NW: 中華一路 × 新莊仔路
  [120.2916, 22.6562],
];

const CORE_POLYGON = [
  [CORE_BOUNDS.minLng, CORE_BOUNDS.minLat],
  [CORE_BOUNDS.maxLng, CORE_BOUNDS.minLat],
  [CORE_BOUNDS.maxLng, CORE_BOUNDS.maxLat],
  [CORE_BOUNDS.minLng, CORE_BOUNDS.maxLat],
  [CORE_BOUNDS.minLng, CORE_BOUNDS.minLat],
];

/** Ray-casting 點在多邊形內判斷（大順路／新莊仔路／中華路／自由路四路多邊形） */
function isInFourRoadPolygon(lng, lat) {
  if (typeof lng !== 'number' || typeof lat !== 'number' || Number.isNaN(lng) || Number.isNaN(lat)) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = FOUR_ROAD_POLYGON.length - 1; i < FOUR_ROAD_POLYGON.length; j = i++) {
    const xi = FOUR_ROAD_POLYGON[i][0], yi = FOUR_ROAD_POLYGON[i][1];
    const xj = FOUR_ROAD_POLYGON[j][0], yj = FOUR_ROAD_POLYGON[j][1];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_DEG_LAT = 110742;
const METERS_PER_DEG_LNG = 111320 * Math.cos(SCENE_ORIGIN.lat * DEG_TO_RAD);

function wgs84ToLocal(lng, lat) {
  return {
    x: (lng - SCENE_ORIGIN.lng) * METERS_PER_DEG_LNG,
    y: (lat - SCENE_ORIGIN.lat) * METERS_PER_DEG_LAT,
  };
}

function distanceMeters(lng1, lat1, lng2, lat2) {
  const p1 = wgs84ToLocal(lng1, lat1);
  const p2 = wgs84ToLocal(lng2, lat2);
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

function bearingDegrees(lng1, lat1, lng2, lat2) {
  const p1 = wgs84ToLocal(lng1, lat1);
  const p2 = wgs84ToLocal(lng2, lat2);
  const rad = Math.atan2(p2.x - p1.x, p2.y - p1.y);
  return ((rad * 180) / Math.PI + 360) % 360;
}

function isInCoreBounds(lng, lat) {
  if (typeof lng !== 'number' || typeof lat !== 'number' || Number.isNaN(lng) || Number.isNaN(lat)) {
    return false;
  }
  return (
    lng >= CORE_BOUNDS.minLng &&
    lng <= CORE_BOUNDS.maxLng &&
    lat >= CORE_BOUNDS.minLat &&
    lat <= CORE_BOUNDS.maxLat
  );
}

/** 依核心範圍裁切真實 OSM 折線，保留範圍內的連續線段 */
function clipRoadToCore(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return [];
  const filtered = coords.filter(([lng, lat]) => isInCoreBounds(lng, lat));
  return filtered.length >= 2 ? filtered : coords;
}

function getOsmRoad(roadName, chainIdx = 0) {
  const chains = osmNet.roads?.[roadName];
  if (!chains || chains.length === 0) return [];
  const chosen = chains[Math.min(chainIdx, chains.length - 1)];
  return clipRoadToCore(chosen);
}

function interpolatePolyline(coords, t) {
  if (!coords || coords.length < 2) {
    return { lng: SCENE_ORIGIN.lng, lat: SCENE_ORIGIN.lat, heading: 0 };
  }
  const clamped = Math.max(0, Math.min(1, t));
  const segLengths = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const d = distanceMeters(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
    segLengths.push(d);
    total += d;
  }
  if (total === 0) return { lng: coords[0][0], lat: coords[0][1], heading: 0 };
  let target = clamped * total;
  for (let i = 0; i < segLengths.length; i++) {
    if (target <= segLengths[i] || i === segLengths.length - 1) {
      const ratio = segLengths[i] > 0 ? target / segLengths[i] : 0;
      const lng = coords[i][0] + (coords[i + 1][0] - coords[i][0]) * ratio;
      const lat = coords[i][1] + (coords[i + 1][1] - coords[i][1]) * ratio;
      const heading = bearingDegrees(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
      return { lng, lat, heading };
    }
    target -= segLengths[i];
  }
  const last = coords[coords.length - 1];
  return { lng: last[0], lat: last[1], heading: 0 };
}

/** 取得真實 OSM 道路上指定進度點 */
function pointOnRoad(coords, t) {
  const p = interpolatePolyline(coords, t);
  return [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))];
}

// 擷取真實 OSM 道路幾何（100% 貼合底圖）
const ROAD_BOAI = getOsmRoad('博愛二路', 0);
const ROAD_BOAI_ALT = getOsmRoad('博愛二路', 1);
const ROAD_FREE = getOsmRoad('自由二路', 0);
const ROAD_ZHONGHUA = getOsmRoad('中華一路', 0);
const ROAD_YUCHENG = getOsmRoad('裕誠路', 0);
const ROAD_MINGCHENG2 = getOsmRoad('明誠二路', 0);
const ROAD_MINGCHENG3 = getOsmRoad('明誠三路', 0);
const ROAD_DASHUN = getOsmRoad('大順一路', 0);
const ROAD_NANPING = getOsmRoad('南屏路', 0);
const ROAD_FUGUO = getOsmRoad('富國路', 0);
const ROAD_ZHISHENG = getOsmRoad('至聖路', 0);
const ROAD_SHENNONG = getOsmRoad('神農路', 0);

const KLRT_TRACK_COORDS = clipRoadToCore(osmNet.lightRail?.[0] || ROAD_DASHUN);
const MRT_RED_COORDS = clipRoadToCore(osmNet.subway?.[0] || ROAD_BOAI);

// ============================================================================
// 1. 路段路況（全部使用真實 OSM 道路折線，絕不自畫斜線！）
// ============================================================================
const ROAD_SECTIONS = [
  { id: 'SEC-BOAI-1', name: '博愛二路（主幹道北向）', road: '博愛二路', baseSpeed: 27, coords: ROAD_BOAI },
  { id: 'SEC-BOAI-2', name: '博愛二路（主幹道南向）', road: '博愛二路', baseSpeed: 24, coords: ROAD_BOAI_ALT },
  { id: 'SEC-FREE', name: '自由二路（大順—新莊仔）', road: '自由二路', baseSpeed: 31, coords: ROAD_FREE },
  { id: 'SEC-ZHONGHUA', name: '中華一路（大順—新莊仔）', road: '中華一路', baseSpeed: 39, coords: ROAD_ZHONGHUA },
  { id: 'SEC-YUCHENG', name: '裕誠路（瑞豐商圈—自由）', road: '裕誠路', baseSpeed: 18, coords: ROAD_YUCHENG },
  { id: 'SEC-MINGCHENG2', name: '明誠二路（博愛—自由）', road: '明誠二路', baseSpeed: 30, coords: ROAD_MINGCHENG2 },
  { id: 'SEC-MINGCHENG3', name: '明誠三路（中華—博愛）', road: '明誠三路', baseSpeed: 34, coords: ROAD_MINGCHENG3 },
  { id: 'SEC-DASHUN', name: '大順一路（輕軌廊道段）', road: '大順一路', baseSpeed: 21, coords: ROAD_DASHUN },
  { id: 'SEC-NANPING', name: '南屏路（瑞豐夜市廊道）', road: '南屏路', baseSpeed: 20, coords: ROAD_NANPING },
  { id: 'SEC-FUGUO', name: '富國路（裕誠—大順）', road: '富國路', baseSpeed: 28, coords: ROAD_FUGUO },
  { id: 'SEC-ZHISHENG', name: '至聖路（凹子底北側）', road: '至聖路', baseSpeed: 29, coords: ROAD_ZHISHENG },
  { id: 'SEC-SHENNONG', name: '神農路（凹子底南側）', road: '神農路', baseSpeed: 32, coords: ROAD_SHENNONG },
].filter((s) => s.coords && s.coords.length >= 2);

// ============================================================================
// 2. 車流偵測點 VD（精準落點於真實 OSM 道路折線上）
// ============================================================================
const VD_DETECTORS = [
  { id: 'VD-BOAI-N', name: '博愛二路／漢神巨蛋北', road: '博愛二路', dir: '南下', pos: pointOnRoad(ROAD_BOAI, 0.15), ground: true, baseSpeed: 31 },
  { id: 'VD-BOAI-M', name: '博愛二路／裕誠路口', road: '博愛二路', dir: '北上', pos: pointOnRoad(ROAD_BOAI, 0.45), ground: true, baseSpeed: 23 },
  { id: 'VD-BOAI-S', name: '博愛二路／明誠—大順段', road: '博愛二路', dir: '南下', pos: pointOnRoad(ROAD_BOAI, 0.78), ground: true, baseSpeed: 29 },
  { id: 'VD-FREE-N', name: '自由二路／裕誠北段', road: '自由二路', dir: '南下', pos: pointOnRoad(ROAD_FREE, 0.25), ground: true, baseSpeed: 34 },
  { id: 'VD-FREE-S', name: '自由二路／明誠南段', road: '自由二路', dir: '北上', pos: pointOnRoad(ROAD_FREE, 0.72), ground: true, baseSpeed: 28 },
  { id: 'VD-ZHONG-N', name: '中華一路／北段', road: '中華一路', dir: '南下', pos: pointOnRoad(ROAD_ZHONGHUA, 0.25), ground: true, baseSpeed: 42 },
  { id: 'VD-ZHONG-S', name: '中華一路／聯合醫院段', road: '中華一路', dir: '北上', pos: pointOnRoad(ROAD_ZHONGHUA, 0.75), ground: true, baseSpeed: 36 },
  { id: 'VD-YUCH-W', name: '裕誠路／瑞豐夜市段', road: '裕誠路', dir: '東向', pos: pointOnRoad(ROAD_YUCHENG, 0.32), ground: true, baseSpeed: 17 },
  { id: 'VD-YUCH-E', name: '裕誠路／富國路口', road: '裕誠路', dir: '西向', pos: pointOnRoad(ROAD_YUCHENG, 0.74), ground: true, baseSpeed: 26 },
  { id: 'VD-MING2', name: '明誠二路／博愛東側', road: '明誠二路', dir: '東向', pos: pointOnRoad(ROAD_MINGCHENG2, 0.5), ground: true, baseSpeed: 30 },
  { id: 'VD-MING3', name: '明誠三路／南屏段', road: '明誠三路', dir: '西向', pos: pointOnRoad(ROAD_MINGCHENG3, 0.5), ground: true, baseSpeed: 34 },
  { id: 'VD-DASH-W', name: '大順一路／龍華國小(C23)', road: '大順一路', dir: '東向', pos: pointOnRoad(ROAD_DASHUN, 0.35), ground: true, baseSpeed: 20 },
  { id: 'VD-DASH-E', name: '大順一路／愛河之心(C24)', road: '大順一路', dir: '西向', pos: pointOnRoad(ROAD_DASHUN, 0.75), ground: true, baseSpeed: 24 },
  { id: 'VD-NANP', name: '南屏路／瑞豐核心', road: '南屏路', dir: '南下', pos: pointOnRoad(ROAD_NANPING, 0.45), ground: true, baseSpeed: 19 },
  { id: 'VD-FUGUO', name: '富國路／明誠段', road: '富國路', dir: '北上', pos: pointOnRoad(ROAD_FUGUO, 0.52), ground: true, baseSpeed: 28 },
  { id: 'VD-SHENNONG', name: '神農路／凹子底公園', road: '神農路', dir: '東向', pos: pointOnRoad(ROAD_SHENNONG, 0.5), ground: true, baseSpeed: 33 },
].map((d) => ({ ...d, lng: d.pos[0], lat: d.pos[1] }));

// ============================================================================
// 3. 公車路線（100% 沿真實 OSM 道路中心線行駛！）
// ============================================================================
const BUS_ROUTES = [
  { routeId: 'R35', routeName: '紅35', endpoints: '金獅湖站 ⇄ 捷運凹子底站', road: '博愛二路', color: '#2dd4bf', coords: ROAD_BOAI },
  { routeId: '301', routeName: '301', endpoints: '加昌站 ⇄ 高雄車站（博愛幹線）', road: '博愛二路', color: '#22d3ee', coords: ROAD_BOAI_ALT.length >= 2 ? ROAD_BOAI_ALT : ROAD_BOAI },
  { routeId: '92', routeName: '92自由幹線', endpoints: '高鐵左營站 ⇄ 高雄車站', road: '自由二路', color: '#34d399', coords: ROAD_FREE },
  { routeId: '217', routeName: '217', endpoints: '加昌站 ⇄ 鳥松區公所（中華幹線）', road: '中華一路', color: '#60a5fa', coords: ROAD_ZHONGHUA },
  { routeId: 'R36', routeName: '紅36', endpoints: '先勝路口 ⇄ 文藻外語大學', road: '裕誠路', color: '#38bdf8', coords: ROAD_YUCHENG },
  { routeId: '168W', routeName: '168西', endpoints: '金獅湖站 ⇄ 美術館・明誠路環狀', road: '明誠二路', color: '#a78bfa', coords: ROAD_MINGCHENG2 },
  { routeId: '168E', routeName: '168東', endpoints: '美術館 ⇄ 明誠三路・博愛路', road: '明誠三路', color: '#818cf8', coords: ROAD_MINGCHENG3 },
].filter((r) => r.coords && r.coords.length >= 2);

// 核心區輕軌車站（大順路博愛 ±800m 範圍內：C23 龍華國小、C24 愛河之心）
const KLRT_STATIONS = [
  { stationId: 'C23', name: '龍華國小', lng: 120.2979, lat: 22.6579, address: '大順一路／龍德路口', firstTrain: '06:40', lastTrain: '22:40', corridor: '環狀輕軌大順一路段' },
  { stationId: 'C24', name: '愛河之心', lng: 120.3029, lat: 22.6576, address: '大順一路／博愛一路口', firstTrain: '06:42', lastTrain: '22:42', corridor: '環狀輕軌・轉乘捷運紅線 R13' },
];

// 核心區高雄捷運紅線（誠實標示：TDX 僅提供到站看板，無即時列車 GPS）
const MRT_STATIONS = [
  { stationId: 'R14', name: '巨蛋站', line: '高雄捷運紅線', lng: 120.3026, lat: 22.6665, address: '博愛二路／裕誠路口（漢神巨蛋旁）', note: 'TDX 僅提供高雄捷運到站看板（LiveBoard），無即時列車 GPS 位置' },
  { stationId: 'R13', name: '凹子底站', line: '高雄捷運紅線', lng: 120.3030, lat: 22.6572, address: '博愛二路／大順一路口（轉乘輕軌 C24）', note: 'TDX 僅提供高雄捷運到站看板（LiveBoard），無即時列車 GPS 位置' },
];

const BUS_STOPS = [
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

const YOUBIKE_STATIONS = [
  { stationUid: 'KHH501201001', name: '捷運巨蛋站(2號出口)', road: '博愛二路／文信路', lng: 120.3022, lat: 22.6662, capacity: 42 },
  { stationUid: 'KHH501201002', name: '捷運巨蛋站(5號出口)', road: '博愛二路／漢神巨蛋', lng: 120.3027, lat: 22.6675, capacity: 48 },
  { stationUid: 'KHH501201003', name: '瑞豐夜市(裕誠南屏)', road: '裕誠路／南屏路', lng: 120.2994, lat: 22.6658, capacity: 36 },
  { stationUid: 'KHH501201004', name: '三民家商(裕誠路)', road: '裕誠路／南屏路北', lng: 120.2992, lat: 22.6671, capacity: 30 },
  { stationUid: 'KHH501201005', name: '凹子底森林公園(至聖路)', road: '至聖路／南屏路', lng: 120.3002, lat: 22.6606, capacity: 34 },
  { stationUid: 'KHH501201006', name: '凹子底森林公園(神農路)', road: '神農路／博愛二路', lng: 120.3020, lat: 22.6588, capacity: 32 },
  { stationUid: 'KHH501201007', name: '捷運凹子底站(4號出口)', road: '博愛二路／大順一路', lng: 120.3033, lat: 22.6578, capacity: 44 },
  { stationUid: 'KHH501201008', name: '輕軌龍華國小站(C23)', road: '大順一路／龍德路', lng: 120.2977, lat: 22.6582, capacity: 28 },
  { stationUid: 'KHH501201009', name: '輕軌聯合醫院站(C22)', road: '中華一路／美術館路', lng: 120.2935, lat: 22.6596, capacity: 26 },
  { stationUid: 'KHH501201010', name: '明誠富國路口', road: '明誠二路／富國路', lng: 120.3062, lat: 22.6625, capacity: 24 },
  { stationUid: 'KHH501201011', name: '自由裕誠路口', road: '自由二路／裕誠路', lng: 120.3086, lat: 22.6659, capacity: 26 },
  { stationUid: 'KHH501201012', name: '自由明誠路口', road: '自由二路／明誠二路', lng: 120.3086, lat: 22.6627, capacity: 24 },
  { stationUid: 'KHH501201013', name: '明誠中華路口', road: '中華一路／明誠三路', lng: 120.2928, lat: 22.6634, capacity: 22 },
  { stationUid: 'KHH501201014', name: '新莊仔博愛路口', road: '新莊仔路／博愛二路', lng: 120.3032, lat: 22.6711, capacity: 26 },
];

const PARKING_LOTS = [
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

const SCENE_PRESETS = [
  { id: '01', name: '漢神巨蛋', enName: 'KAOHSIUNG ARENA', center: [120.3026, 22.6665], zoom: 16.0, pitch: 52, bearing: -14, description: '高雄巨蛋、漢神巨蛋與捷運紅線 R14' },
  { id: '02', name: '瑞豐夜市', enName: 'RUIFENG MARKET', center: [120.2995, 22.6656], zoom: 16.1, pitch: 52, bearing: 18, description: '裕誠路／南屏路商圈' },
  { id: '03', name: '凹子底公園', enName: 'AOZIDI PARK', center: [120.3012, 22.6602], zoom: 15.8, pitch: 50, bearing: -20, description: '凹子底森林公園與博愛明誠段' },
  { id: '04', name: '輕軌大順段', enName: 'KLRT C23–C24', center: [120.3012, 22.6579], zoom: 15.8, pitch: 50, bearing: 6, description: '環狀輕軌 C23 龍華國小 — C24 愛河之心' },
  { id: '05', name: '博愛±800m', enName: 'BOAI ±800M', center: [120.3030, 22.6642], zoom: 14.5, pitch: 32, bearing: 0, description: '博愛路東西各 800m × 大順路至新莊仔路全幅' },
];

const LANDMARKS = [
  { id: 'lm-arena', name: '漢神巨蛋・高雄巨蛋', sub: 'R14 巨蛋站', lng: 120.3021, lat: 22.6673 },
  { id: 'lm-ruifeng', name: '瑞豐夜市', sub: '裕誠／南屏商圈', lng: 120.2995, lat: 22.6656 },
  { id: 'lm-aozidi', name: '凹子底森林公園', sub: '核心綠帶', lng: 120.3005, lat: 22.6596 },
  { id: 'lm-c24', name: 'C24 愛河之心 / R13', sub: '雙軌轉乘樞紐', lng: 120.3029, lat: 22.6576 },
  { id: 'lm-c22', name: 'C22 聯合醫院', sub: '中華一路西界', lng: 120.2932, lat: 22.6594 },
];

function getStaticGisData() {
  return {
    origin: SCENE_ORIGIN,
    bounds: CORE_BOUNDS,
    scopeLabel: '南大順一路・北新莊仔路・西中華一路・東自由路（2.0 × 1.5 km · 真實 OSM 路網）',
    boundary: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { name: '左營核心區範圍（大順／新莊仔／中華／自由）' }, geometry: { type: 'Polygon', coordinates: [CORE_POLYGON] } }],
    },
    klrtTrack: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { name: '高雄環狀輕軌真實軌道（OSM）' }, geometry: { type: 'LineString', coordinates: KLRT_TRACK_COORDS } }],
    },
    mrtTrack: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { name: '高雄捷運紅線地下軌道（OSM）' }, geometry: { type: 'LineString', coordinates: MRT_RED_COORDS } }],
    },
    busRoutes: BUS_ROUTES.map((r) => ({ routeId: r.routeId, routeName: r.routeName, coords: r.coords })),
    landmarks: LANDMARKS,
    presets: SCENE_PRESETS,
  };
}

module.exports = {
  SCENE_ORIGIN,
  CORE_BOUNDS,
  FOUR_ROAD_POLYGON,
  CORRIDOR_BOUNDS: CORE_BOUNDS,
  VD_DETECTORS,
  ROAD_SECTIONS,
  BUS_ROUTES,
  BUS_STOPS,
  KLRT_STATIONS,
  KLRT_TRACK_COORDS,
  MRT_STATIONS,
  MRT_RED_COORDS,
  YOUBIKE_STATIONS,
  PARKING_LOTS,
  SCENE_PRESETS,
  LANDMARKS,
  wgs84ToLocal,
  distanceMeters,
  bearingDegrees,
  isInCoreBounds,
  isInFourRoadPolygon,
  interpolatePolyline,
  getStaticGisData,
};
