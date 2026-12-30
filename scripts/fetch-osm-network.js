/**
 * 從 OpenStreetMap Overpass API 擷取左營核心區（南大順、北新莊仔、西中華、東自由）
 * 真實道路中心線、環狀輕軌軌道與捷運紅線軌道幾何，儲存為 public/data/osm-network.json，
 * 讓所有路況色帶、公車與輕軌列車 100% 沿著真實地圖道路與軌道行駛。
 */
const fs = require('fs');
const path = require('path');

const BBOX = '22.6555,120.2905,22.6730,120.3110';

const OVERPASS_QUERY = `
[out:json][timeout:30];
(
  way["highway"~"^(primary|secondary|tertiary|trunk)$"](${BBOX});
  way["highway"]["name"~"^(新莊仔路|南屏路|富國路|至聖路|神農路|美術館路)$"](${BBOX});
  way["railway"~"^(tram|light_rail|subway)$"](${BBOX});
);
out body;
>;
out skel qt;
`;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

async function fetchOverpass() {
  for (const url of ENDPOINTS) {
    try {
      console.log('Fetching OSM geometry from:', url);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': 'ZuoyingCoreMobilityTwin/4.0 (OpenStreetMap road alignment)',
        },
        body: 'data=' + encodeURIComponent(OVERPASS_QUERY),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.warn('Endpoint failed:', url, err.message);
    }
  }
  throw new Error('All Overpass endpoints failed');
}

/** 將多段同名稱/同類型的零散 OSM way 依端點距離串接為連續長折線 */
function mergeConnectedWays(ways) {
  const remaining = ways.map((w) => ({
    coords: w.coords.map(([lng, lat]) => [Number(lng.toFixed(6)), Number(lat.toFixed(6))]),
    name: w.name,
    type: w.type,
  }));

  const distSq = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  const EPS = 1e-7; // ~30m 內自動接軌

  const chains = [];
  while (remaining.length > 0) {
    let chain = remaining.shift().coords;
    let extended = true;
    while (extended) {
      extended = false;
      for (let i = 0; i < remaining.length; i++) {
        const c = remaining[i].coords;
        const head = chain[0];
        const tail = chain[chain.length - 1];
        const cHead = c[0];
        const cTail = c[c.length - 1];

        if (distSq(tail, cHead) < EPS) {
          chain = chain.concat(c.slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        } else if (distSq(tail, cTail) < EPS) {
          chain = chain.concat([...c].reverse().slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        } else if (distSq(head, cTail) < EPS) {
          chain = c.concat(chain.slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        } else if (distSq(head, cHead) < EPS) {
          chain = [...c].reverse().concat(chain.slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        }
      }
    }
    if (chain.length >= 2) chains.push(chain);
  }
  chains.sort((a, b) => b.length - a.length);
  return chains;
}

async function main() {
  const data = await fetchOverpass();
  const nodes = new Map();
  for (const el of data.elements) {
    if (el.type === 'node') nodes.set(el.id, [el.lon, el.lat]);
  }

  const roadsByName = new Map();
  const lightRailWays = [];
  const subwayWays = [];

  for (const el of data.elements) {
    if (el.type !== 'way' || !el.nodes || el.nodes.length < 2) continue;
    const coords = el.nodes.map((nid) => nodes.get(nid)).filter(Boolean);
    if (coords.length < 2) continue;
    const tags = el.tags || {};

    if (tags.railway === 'tram' || tags.railway === 'light_rail') {
      lightRailWays.push({ coords, name: tags.name || '環狀輕軌', type: 'light_rail' });
    } else if (tags.railway === 'subway') {
      subwayWays.push({ coords, name: tags.name || '高雄捷運紅線', type: 'subway' });
    } else if (tags.highway && tags.name) {
      // 正規化路名（保留主要幹道）
      const name = tags.name;
      if (!roadsByName.has(name)) roadsByName.set(name, []);
      roadsByName.get(name).push({ coords, name, type: tags.highway });
    }
  }

  const targetRoads = [
    '博愛二路', '博愛三路', '博愛一路',
    '中華一路',
    '自由二路', '自由三路',
    '大順一路',
    '新莊仔路',
    '裕誠路',
    '明誠二路', '明誠三路',
    '南屏路',
    '富國路',
    '至聖路',
    '神農路',
    '美術館路',
  ];

  const roads = {};
  for (const rName of targetRoads) {
    const ways = roadsByName.get(rName);
    if (!ways || ways.length === 0) continue;
    const merged = mergeConnectedWays(ways);
    // 保留前 2 條最長雙向/主線幾何
    roads[rName] = merged.slice(0, 2);
  }

  const output = {
    fetchedAt: new Date().toISOString(),
    source: 'OpenStreetMap (Overpass API, ODbL)',
    bbox: BBOX,
    roads,
    lightRail: mergeConnectedWays(lightRailWays).slice(0, 2),
    subway: mergeConnectedWays(subwayWays).slice(0, 2),
    allRoadNamesFound: [...roadsByName.keys()].sort(),
  };

  const outPath = path.join(__dirname, '..', 'public', 'data', 'osm-network.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  console.log('Saved real OSM network to:', outPath);
  console.log('Roads matched:', Object.keys(roads));
  console.log('Light rail chains:', output.lightRail.map((c) => c.length));
  console.log('Subway chains:', output.subway.map((c) => c.length));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
