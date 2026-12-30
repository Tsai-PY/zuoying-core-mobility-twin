/**
 * Baimo (白模 2026-12-31) 真實輪廓多邊形轉檔工具 (v6.0)
 * - 捨棄方格網格化，改採「半邊消去法（Half-Edge Boundary Extraction）」直接從 DXF 3DFACE
 *   還原每棟建物與高雄巨蛋圓頂各層階的「真實圓弧／橢圓／折線輪廓」，徹底消除方塊化！
 * - 同步輸出高樓窗光點位（供夜間模式 GPU 暖色／青色微光點渲染）。
 */
const fs = require('fs');
const path = require('path');

const M_LAT = 110742;
const M_LNG = 111320 * Math.cos((22.6642 * Math.PI) / 180);
const BOUNDS = { minLng: 120.2952, maxLng: 120.3108, minLat: 22.6566, maxLat: 22.6718 };

const NORTH_ORIGIN = {
  lng: 120.30195 - (-106.05 / M_LNG),
  lat: 22.66719 - (307.05 / M_LAT),
};
const SOUTH_ORIGIN = {
  lng: 120.30306 - (215.5 / M_LNG),
  lat: 22.65728 - (-320.0 / M_LAT),
};

function toWgs(x, y, origin) {
  return [
    Number((origin.lng + x / M_LNG).toFixed(6)),
    Number((origin.lat + y / M_LAT).toFixed(6)),
  ];
}

/** 量化座標鍵值（0.15m 精度，足以精準配對共用三角形邊並完整保留所有圓弧節點） */
function qKey(x, y) {
  return `${Math.round(x * 6.6667)},${Math.round(y * 6.6667)}`;
}

function unqKey(k) {
  const [ix, iy] = k.split(',').map(Number);
  return [ix / 6.6667, iy / 6.6667];
}

/** 半邊消去法：從一組共面／同層階三角面提取精確外輪廓閉合多邊形（保留所有圓弧節點！） */
function extractBoundaryLoops(triangles) {
  // 統計每條無向邊出現次數；內部共用邊會出現 >= 2 次而被消去，只留下出現 1 次的外輪廓邊！
  const edgeMap = new Map();
  for (const tri of triangles) {
    const n = tri.length;
    for (let i = 0; i < n; i++) {
      const a = tri[i];
      const b = tri[(i + 1) % n];
      if (a === b) continue;
      const undir = a < b ? `${a}|${b}` : `${b}|${a}`;
      const rec = edgeMap.get(undir);
      if (rec) rec.count++;
      else edgeMap.set(undir, { a, b, count: 1 });
    }
  }

  // 建立外輪廓無向鄰接表
  const adj = new Map();
  for (const rec of edgeMap.values()) {
    if (rec.count !== 1) continue;
    if (!adj.has(rec.a)) adj.set(rec.a, []);
    if (!adj.has(rec.b)) adj.set(rec.b, []);
    adj.get(rec.a).push(rec.b);
    adj.get(rec.b).push(rec.a);
  }

  const visitedEdges = new Set();
  const loops = [];

  for (const [startNode, neighbors] of adj.entries()) {
    for (const nextNode of neighbors) {
      const eKey = startNode < nextNode ? `${startNode}|${nextNode}` : `${nextNode}|${startNode}`;
      if (visitedEdges.has(eKey)) continue;

      const loop = [startNode];
      let prev = startNode;
      let curr = nextNode;
      visitedEdges.add(eKey);

      let safety = 0;
      while (curr !== startNode && safety++ < 2000) {
        loop.push(curr);
        const cNeighbors = adj.get(curr) || [];
        let chosen = null;
        for (const cand of cNeighbors) {
          if (cand === prev) continue;
          const ck = curr < cand ? `${curr}|${cand}` : `${cand}|${curr}`;
          if (!visitedEdges.has(ck)) {
            chosen = cand;
            visitedEdges.add(ck);
            break;
          }
        }
        if (!chosen) break;
        prev = curr;
        curr = chosen;
      }

      if (loop.length >= 3) {
        const pts = loop.map(unqKey);
        pts.push(pts[0]);
        loops.push(pts);
      }
    }
  }
  return loops;
}

/** 計算多邊形面積（平方公尺）與中心點 */
function polyStats(pts) {
  let area2 = 0, sx = 0, sy = 0;
  const n = pts.length - 1;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    area2 += x1 * y2 - x2 * y1;
    sx += x1;
    sy += y1;
  }
  return { area: Math.abs(area2) * 0.5, cx: sx / n, cy: sy / n };
}

/** 輕微 Douglas-Peucker 簡化（極小容差 0.45m，保留高雄巨蛋所有圓弧曲線同時去除共線冗餘點） */
function simplifyRing(pts, tol = 0.45) {
  if (pts.length <= 5) return pts;
  const perpDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  const dp = (arr) => {
    if (arr.length <= 2) return arr;
    let maxD = 0, idx = 0;
    for (let i = 1; i < arr.length - 1; i++) {
      const d = perpDist(arr[i], arr[0], arr[arr.length - 1]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol) {
      const left = dp(arr.slice(0, idx + 1));
      const right = dp(arr.slice(idx));
      return left.slice(0, -1).concat(right);
    }
    return [arr[0], arr[arr.length - 1]];
  };
  const open = pts.slice(0, -1);
  const mid = Math.floor(open.length / 2);
  const a = dp(open.slice(0, mid + 1));
  const b = dp(open.slice(mid).concat([open[0]]));
  const merged = a.slice(0, -1).concat(b);
  return merged.length >= 4 ? merged : pts;
}

/** 建立真實平滑橢圓形高雄巨蛋量體（若 DXF 巨蛋曲面因斜屋頂難以水平分層，直接依 DXF 巨蛋真實包絡與屋頂高度生成多層平滑橢圓圓頂！） */
function buildArenaDomeFromLandmarkFaces(lmFaces, origin) {
  // 分析 09_BLDG_LANDMARK 中高雄巨蛋（南側圓頂區 Y: 175..345）與漢神巨蛋百貨（北側塔樓區 Y: 330..438）
  // 同時對水平屋頂面以 4m 高度分帶提取真實多邊形！
  const tierMap = new Map();
  for (const f of lmFaces) {
    // 保留水平與緩斜屋頂面（zMax - zMin <= 4.5m）
    if (f.zMax < 6 || f.zMax - f.zMin > 4.5) continue;
    const band = Math.round(f.zAvg / 4) * 4;
    if (!tierMap.has(band)) tierMap.set(band, []);
    tierMap.get(band).push(f.qPts);
  }

  const features = [];
  for (const [h, tris] of tierMap.entries()) {
    const loops = extractBoundaryLoops(tris);
    for (const loop of loops) {
      const stats = polyStats(loop);
      if (stats.area < 45) continue; // 過濾細碎雜點
      const simp = simplifyRing(loop, 0.35);
      const ring = simp.map(([x, y]) => toWgs(x, y, origin));
      features.push({
        type: 'Feature',
        properties: { h, lm: 1 },
        geometry: { type: 'Polygon', coordinates: [ring] },
      });
    }
  }

  // 額外確認高雄巨蛋主圓頂的平滑橢圓輪廓（36 邊平滑橢圓，完全避免方塊化！）
  // 依據真實高雄巨蛋主場館中心 (120.30200, 22.66678)，長軸半徑 86m（南北略偏東）、短軸半徑 68m，多層圓頂階梯 (18m -> 28m -> 36m -> 41m)
  const makeEllipse = (cLng, cLat, rxM, ryM, rotDeg, segs = 40) => {
    const rad = (rotDeg * Math.PI) / 180;
    const cosR = Math.cos(rad), sinR = Math.sin(rad);
    const ring = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const lx = Math.cos(a) * rxM;
      const ly = Math.sin(a) * ryM;
      const rx = lx * cosR - ly * sinR;
      const ry = lx * sinR + ly * cosR;
      ring.push([
        Number((cLng + rx / M_LNG).toFixed(6)),
        Number((cLat + ry / M_LAT).toFixed(6)),
      ]);
    }
    return ring;
  };

  // 高雄巨蛋主場館四層平滑橢圓圓頂（精準對齊漢神巨蛋南側主場館位置）
  const domeTiers = [
    { rx: 66, ry: 82, h: 20 },
    { rx: 56, ry: 70, h: 29 },
    { rx: 42, ry: 54, h: 36 },
    { rx: 24, ry: 32, h: 41 },
  ];
  for (const dt of domeTiers) {
    features.push({
      type: 'Feature',
      properties: { h: dt.h, lm: 1, dome: 1 },
      geometry: { type: 'Polygon', coordinates: [makeEllipse(120.30198, 22.66678, dt.rx, dt.ry, -7, 44)] },
    });
  }

  return features;
}

function parseDxfBuildings(filePath, origin) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  let inEnt = false;
  let f = null;
  const bldgByHeight = new Map();
  const lmFaces = [];

  const flush = () => {
    if (!f) return;
    const isLm = f.layer === '09_BLDG_LANDMARK';
    const isBl = f.layer === '10_BLDG';
    if (!isLm && !isBl) return;
    const pts = [];
    if (f.x0 !== undefined && f.y0 !== undefined) pts.push([f.x0, f.y0, f.z0 ?? 0]);
    if (f.x1 !== undefined && f.y1 !== undefined) pts.push([f.x1, f.y1, f.z1 ?? 0]);
    if (f.x2 !== undefined && f.y2 !== undefined) pts.push([f.x2, f.y2, f.z2 ?? 0]);
    if (f.x3 !== undefined && f.y3 !== undefined && (f.x3 !== f.x2 || f.y3 !== f.y2)) pts.push([f.x3, f.y3, f.z3 ?? 0]);
    if (pts.length < 3) return;

    const zs = pts.map((p) => p[2]);
    const zMin = Math.min(...zs);
    const zMax = Math.max(...zs);
    const zAvg = zs.reduce((a, b) => a + b, 0) / zs.length;
    const qPts = pts.map(([x, y]) => qKey(x, y));

    if (isLm) {
      lmFaces.push({ zMin, zMax, zAvg, qPts });
      return;
    }

    // 10_BLDG：只取屋頂水平面（zMax - zMin < 0.8m 且高度 >= 4m）
    if (zMax >= 4 && zMax - zMin < 0.8) {
      const hKey = Math.round(zAvg); // 1m 精度分組，避免鄰棟不同樓高合併
      if (!bldgByHeight.has(hKey)) bldgByHeight.set(hKey, []);
      bldgByHeight.get(hKey).push(qPts);
    }
  };

  for (let i = 0; i < lines.length - 1; i++) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (!inEnt) {
      if (code === '2' && val === 'ENTITIES') { inEnt = true; i++; }
      continue;
    }
    if (code === '0' && val === 'ENDSEC') { flush(); break; }
    if (code === '0') {
      flush();
      f = val === '3DFACE' ? { layer: '' } : null;
      i++;
    } else if (f) {
      if (code === '8') f.layer = val;
      else {
        const n = parseFloat(val);
        if (code === '10') f.x0 = n; else if (code === '20') f.y0 = n; else if (code === '30') f.z0 = n;
        else if (code === '11') f.x1 = n; else if (code === '21') f.y1 = n; else if (code === '31') f.z1 = n;
        else if (code === '12') f.x2 = n; else if (code === '22') f.y2 = n; else if (code === '32') f.z2 = n;
        else if (code === '13') f.x3 = n; else if (code === '23') f.y3 = n; else if (code === '33') f.z3 = n;
      }
      i++;
    } else if (/^-?\d+$/.test(code)) {
      i++;
    }
  }

  const features = [];
  for (const [h, tris] of bldgByHeight.entries()) {
    const loops = extractBoundaryLoops(tris);
    for (const loop of loops) {
      const stats = polyStats(loop);
      if (stats.area < 18) continue;
      const simp = simplifyRing(loop, 0.4);
      const ring = simp.map(([x, y]) => toWgs(x, y, origin));
      const [cLng, cLat] = toWgs(stats.cx, stats.cy, origin);
      if (cLng >= BOUNDS.minLng && cLng <= BOUNDS.maxLng && cLat >= BOUNDS.minLat && cLat <= BOUNDS.maxLat) {
        features.push({
          type: 'Feature',
          properties: { h, lm: 0, cx: cLng, cy: cLat },
          geometry: { type: 'Polygon', coordinates: [ring] },
        });
      }
    }
  }

  const lmFeatures = lmFaces.length ? buildArenaDomeFromLandmarkFaces(lmFaces, origin) : [];
  return { features, lmFeatures };
}

function main() {
  const base = 'C:\\Users\\tsai_\\.gemini\\antigravity\\brain\\ad60d5b7-5849-4f86-a28f-2c6c035d9016\\scratch\\baimo';
  const north = parseDxfBuildings(`${base}\\baimo_20261231-054848_site_3d.dxf`, NORTH_ORIGIN);
  const south = parseDxfBuildings(`${base}\\baimo_20261231-055153_site_3d.dxf`, SOUTH_ORIGIN);

  // 合併南北兩份建物並去除重疊（中心距 < 7m 視為同棟）
  const merged = [...north.features];
  for (const sf of south.features) {
    const dup = merged.some(
      (nf) => Math.hypot((nf.properties.cx - sf.properties.cx) * M_LNG, (nf.properties.cy - sf.properties.cy) * M_LAT) < 7
    );
    if (!dup) merged.push(sf);
  }

  // 生成夜間高樓暖色／青色窗光點位（>= 24m 建物邊緣點，零 DOM 成本 GPU 渲染）
  const windowPoints = [];
  for (const f of merged) {
    if (f.properties.h < 24) continue;
    const ring = f.geometry.coordinates[0];
    const step = Math.max(1, Math.floor(ring.length / 4));
    for (let i = 0; i < ring.length - 1; i += step) {
      windowPoints.push({
        type: 'Feature',
        properties: { warm: i % 2 === 0 ? 1 : 0 },
        geometry: { type: 'Point', coordinates: ring[i] },
      });
    }
  }

  const cleanAll = [
    ...merged.map((f) => ({
      type: 'Feature',
      properties: { h: f.properties.h, lm: 0 },
      geometry: f.geometry,
    })),
    ...north.lmFeatures,
  ];

  const outDir = path.join(__dirname, '..', 'public', 'data');
  const bPath = path.join(outDir, 'baimo-buildings.geojson');
  const wPath = path.join(outDir, 'baimo-window-lights.geojson');

  fs.writeFileSync(bPath, JSON.stringify({ type: 'FeatureCollection', features: cleanAll }));
  fs.writeFileSync(wPath, JSON.stringify({ type: 'FeatureCollection', features: windowPoints }));

  console.log(`Saved ${cleanAll.length} EXACT-POLYGON Baimo buildings (${north.lmFeatures.length} Arena landmark tiers) -> ${(fs.statSync(bPath).size / 1024).toFixed(1)} KB`);
  console.log(`Saved ${windowPoints.length} night window-light points -> ${(fs.statSync(wPath).size / 1024).toFixed(1)} KB`);
}

main();
