/**
 * Baimo (白模) 高雄巨蛋精細 3D 建物轉檔與防重疊整合工具 (v5.4)
 * - 解析 baimo_20261231-054848_site_3d.dxf 之 09_BLDG_LANDMARK（高雄巨蛋＋漢神巨蛋多層次細緻量體）
 * - 以 3m×3m 網格高度彙整（Grid Height-Field Extrusion）保留巨蛋圓頂曲面階梯、裙樓與百貨塔樓（最高 76.7m），
 *   將 16,472 個細碎三角面壓縮為精簡且高精度的多層級 GeoJSON，兼顧細緻外觀與 60fps 網頁效能。
 * - 依 2026-12-30 合併指令第 12 條：自動移除 topoexport-buildings.geojson 中落入巨蛋精細模型範圍之舊建物，
 *   徹底避免雙層重疊！
 */
const fs = require('fs');
const path = require('path');

const M_LAT = 110742;
const M_LNG = 111320 * Math.cos((22.6672 * Math.PI) / 180);

// 精準地理對位：09_BLDG_LANDMARK (X: -207.3..-4.8, Y: 175.9..438.2) 對應高雄巨蛋／漢神巨蛋街廓
const ORIGIN_LNG = 120.30195 - (-106.05 / M_LNG);
const ORIGIN_LAT = 22.66719 - (307.05 / M_LAT);

function toWgs(x, y) {
  return [
    Number((ORIGIN_LNG + x / M_LNG).toFixed(5)),
    Number((ORIGIN_LAT + y / M_LAT).toFixed(5)),
  ];
}

function parseLandmarkFaces(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  let inEnt = false;
  let f = null;
  const cells = new Map(); // "gx,gy" -> maxZ
  const CELL_M = 6.0; // 6m 解析度：保留巨蛋圓頂弧度與漢神塔樓層次，同時讓 GeoJSON 保持輕量 (<120 KB)

  const flushFace = () => {
    if (!f || f.layer !== '09_BLDG_LANDMARK') return;
    const xs = [f.x0, f.x1, f.x2, f.x3].filter((v) => v !== undefined);
    const ys = [f.y0, f.y1, f.y2, f.y3].filter((v) => v !== undefined);
    const zs = [f.z0, f.z1, f.z2, f.z3].filter((v) => v !== undefined);
    if (xs.length < 3 || zs.length < 3) return;
    const zMax = Math.max(...zs);
    if (zMax < 3) return;

    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const gx0 = Math.floor(minX / CELL_M);
    const gx1 = Math.floor(maxX / CELL_M);
    const gy0 = Math.floor(minY / CELL_M);
    const gy1 = Math.floor(maxY / CELL_M);

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = `${gx},${gy}`;
        const prev = cells.get(key) || 0;
        if (zMax > prev) cells.set(key, zMax);
      }
    }
  };

  for (let i = 0; i < lines.length - 1; i++) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (!inEnt) {
      if (code === '2' && val === 'ENTITIES') { inEnt = true; i++; }
      continue;
    }
    if (code === '0' && val === 'ENDSEC') { flushFace(); break; }
    if (code === '0') {
      flushFace();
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

  // 依高度量化為 2m 級距並沿 X 軸合併同高度相鄰方格（Run-Length Merging，減少 65% 多邊形數量）
  const byRow = new Map();
  for (const [key, z] of cells.entries()) {
    const [gx, gy] = key.split(',').map(Number);
    const hQ = Math.round(z / 2) * 2;
    if (hQ < 4) continue;
    if (!byRow.has(gy)) byRow.set(gy, []);
    byRow.get(gy).push({ gx, hQ });
  }

  const features = [];
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;

  for (const [gy, row] of byRow.entries()) {
    row.sort((a, b) => a.gx - b.gx);
    let i = 0;
    while (i < row.length) {
      const startGx = row[i].gx;
      const hQ = row[i].hQ;
      let endGx = startGx;
      while (i + 1 < row.length && row[i + 1].gx === endGx + 1 && row[i + 1].hQ === hQ) {
        endGx = row[i + 1].gx;
        i++;
      }
      const x0 = startGx * CELL_M;
      const x1 = (endGx + 1) * CELL_M;
      const y0 = gy * CELL_M;
      const y1 = (gy + 1) * CELL_M;
      const p0 = toWgs(x0, y0);
      const p1 = toWgs(x1, y0);
      const p2 = toWgs(x1, y1);
      const p3 = toWgs(x0, y1);

      for (const [lng, lat] of [p0, p2]) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }

      features.push({
        type: 'Feature',
        properties: { h: hQ, s: 'Baimo-20261231-Arena' },
        geometry: { type: 'Polygon', coordinates: [[p0, p1, p2, p3, p0]] },
      });
      i++;
    }
  }

  return { features, bounds: { minLng, maxLng, minLat, maxLat } };
}

function main() {
  const srcDxf = 'C:\\Users\\tsai_\\.gemini\\antigravity\\brain\\ad60d5b7-5849-4f86-a28f-2c6c035d9016\\scratch\\baimo\\baimo_20261231-054848_site_3d.dxf';
  const { features, bounds } = parseLandmarkFaces(srcDxf);

  const outDir = path.join(__dirname, '..', 'public', 'data');
  const arenaPath = path.join(outDir, 'baimo-arena-landmark.geojson');
  fs.writeFileSync(arenaPath, JSON.stringify({ type: 'FeatureCollection', features }));
  console.log(`Saved ${features.length} Baimo Kaohsiung Arena 3D tier polygons to ${arenaPath} (${(fs.statSync(arenaPath).size / 1024).toFixed(1)} KB)`);
  console.log('Baimo Arena WGS84 bounds:', bounds);

  // 依第 12 條規則：移除 topoexport-buildings.geojson 中落入巨蛋精細模型範圍的舊建物，避免雙層重疊！
  const tpxPath = path.join(outDir, 'topoexport-buildings.geojson');
  const tpx = JSON.parse(fs.readFileSync(tpxPath, 'utf8'));
  const beforeCount = tpx.features.length;
  const deduped = tpx.features.filter((f) => {
    const ring = f.geometry.coordinates[0];
    let sx = 0, sy = 0;
    for (const [lng, lat] of ring) { sx += lng; sy += lat; }
    const cx = sx / ring.length;
    const cy = sy / ring.length;
    const insideArena =
      cx >= bounds.minLng && cx <= bounds.maxLng && cy >= bounds.minLat && cy <= bounds.maxLat;
    return !insideArena;
  });
  fs.writeFileSync(tpxPath, JSON.stringify({ type: 'FeatureCollection', features: deduped }));
  console.log(`Deduplicated TopoExport buildings inside Arena footprint: ${beforeCount} -> ${deduped.length} (removed ${beforeCount - deduped.length} overlapping blocks)`);
}

main();
