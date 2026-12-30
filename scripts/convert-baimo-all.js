/**
 * Baimo (白模 2026-12-31) 全區 3D 建物轉檔工具 (v5.5)
 * - 僅保留白模兩份 DXF 之 3D 建物資料（09_BLDG_LANDMARK + 10_BLDG），完全取代 TopoExport 與 OSM 建物：
 *   1) baimo_20261231-054848_site_3d.dxf（北段：高雄巨蛋／漢神巨蛋／瑞豐夜市／博愛二路北段）
 *   2) baimo_20261231-055153_site_3d.dxf（南段：凹子底公園／愛河之心／大順一路／博愛二路南段）
 * - 以 6m 網格高程 + 2m 高度級距 Run-Length 合併輸出精簡高效能 GeoJSON：public/data/baimo-buildings.geojson
 */
const fs = require('fs');
const path = require('path');

const M_LAT = 110742;
const M_LNG = 111320 * Math.cos((22.6642 * Math.PI) / 180);

// 博愛路 ±800m × 大順路—新莊仔路裁切框
const BOUNDS = { minLng: 120.2952, maxLng: 120.3108, minLat: 22.6566, maxLat: 22.6718 };

// 北段 054848 原點（以高雄巨蛋 09_BLDG_LANDMARK 精準對位）
const NORTH_ORIGIN = {
  lng: 120.30195 - (-106.05 / M_LNG),
  lat: 22.66719 - (307.05 / M_LAT),
};

// 南段 055153 原點（以 92_RAIL 捷運紅線與環狀輕軌於博愛一路／大順一路交會點 (215.5, -320.0) 對位）
const SOUTH_ORIGIN = {
  lng: 120.30306 - (215.5 / M_LNG),
  lat: 22.65728 - (-320.0 / M_LAT),
};

// 全域共用 6m 本地網格（以 SCENE_ORIGIN 為基準，自動合併南北兩份 DXF 並自然去重重疊區！）
const GRID_ORIGIN_LNG = 120.3030;
const GRID_ORIGIN_LAT = 22.6642;
const CELL_M = 6.0;

function accumulateDxfBuildings(filePath, tileOrigin, gridCells) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  let inEnt = false;
  let f = null;
  let faceCount = 0;

  // 該 tile 原點相對於全域 GRID_ORIGIN 的位移（公尺）
  const offX = (tileOrigin.lng - GRID_ORIGIN_LNG) * M_LNG;
  const offY = (tileOrigin.lat - GRID_ORIGIN_LAT) * M_LAT;

  const flushFace = () => {
    if (!f) return;
    const isLm = f.layer === '09_BLDG_LANDMARK';
    const isBl = f.layer === '10_BLDG';
    if (!isLm && !isBl) return;
    const xs = [f.x0, f.x1, f.x2, f.x3].filter((v) => v !== undefined);
    const ys = [f.y0, f.y1, f.y2, f.y3].filter((v) => v !== undefined);
    const zs = [f.z0, f.z1, f.z2, f.z3].filter((v) => v !== undefined);
    if (xs.length < 3 || zs.length < 3) return;
    const zMax = Math.max(...zs);
    if (zMax < 3) return;

    faceCount++;
    const minX = Math.min(...xs) + offX;
    const maxX = Math.max(...xs) + offX;
    const minY = Math.min(...ys) + offY;
    const maxY = Math.max(...ys) + offY;

    const gx0 = Math.floor(minX / CELL_M);
    const gx1 = Math.floor(maxX / CELL_M);
    const gy0 = Math.floor(minY / CELL_M);
    const gy1 = Math.floor(maxY / CELL_M);

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = `${gx},${gy}`;
        const prev = gridCells.get(key);
        if (!prev || zMax > prev.z || (isLm && !prev.lm)) {
          gridCells.set(key, {
            z: prev ? Math.max(prev.z, zMax) : zMax,
            lm: isLm || Boolean(prev?.lm),
          });
        }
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
  console.log(`Processed ${path.basename(filePath)}: ${faceCount} building 3DFACEs`);
}

function toWgs(x, y) {
  return [
    Number((GRID_ORIGIN_LNG + x / M_LNG).toFixed(5)),
    Number((GRID_ORIGIN_LAT + y / M_LAT).toFixed(5)),
  ];
}

function main() {
  const base = 'C:\\Users\\tsai_\\.gemini\\antigravity\\brain\\ad60d5b7-5849-4f86-a28f-2c6c035d9016\\scratch\\baimo';
  const gridCells = new Map();

  accumulateDxfBuildings(`${base}\\baimo_20261231-054848_site_3d.dxf`, NORTH_ORIGIN, gridCells);
  accumulateDxfBuildings(`${base}\\baimo_20261231-055153_site_3d.dxf`, SOUTH_ORIGIN, gridCells);

  // 依高度量化為 3m 級距（地標 2m 級距）並沿 X 軸 Run-Length 合併，壓縮多邊形數維持 60fps
  const byRow = new Map();
  for (const [key, cell] of gridCells.entries()) {
    const [gx, gy] = key.split(',').map(Number);
    const step = cell.lm ? 2 : 3;
    const hQ = Math.round(cell.z / step) * step;
    if (hQ < 4) continue;
    if (!byRow.has(gy)) byRow.set(gy, []);
    byRow.get(gy).push({ gx, hQ, lm: cell.lm ? 1 : 0 });
  }

  const features = [];
  for (const [gy, row] of byRow.entries()) {
    row.sort((a, b) => a.gx - b.gx);
    let i = 0;
    while (i < row.length) {
      const startGx = row[i].gx;
      const hQ = row[i].hQ;
      const lm = row[i].lm;
      let endGx = startGx;
      while (i + 1 < row.length && row[i + 1].gx === endGx + 1 && row[i + 1].hQ === hQ && row[i + 1].lm === lm) {
        endGx = row[i + 1].gx;
        i++;
      }
      const p0 = toWgs(startGx * CELL_M, gy * CELL_M);
      const p1 = toWgs((endGx + 1) * CELL_M, gy * CELL_M);
      const p2 = toWgs((endGx + 1) * CELL_M, (gy + 1) * CELL_M);
      const p3 = toWgs(startGx * CELL_M, (gy + 1) * CELL_M);

      // 僅保留博愛路 ±800m × 大順—新莊仔區塊內之白模建物
      const cLng = (p0[0] + p2[0]) / 2;
      const cLat = (p0[1] + p2[1]) / 2;
      if (cLng >= BOUNDS.minLng && cLng <= BOUNDS.maxLng && cLat >= BOUNDS.minLat && cLat <= BOUNDS.maxLat) {
        features.push({
          type: 'Feature',
          properties: { h: hQ, lm },
          geometry: { type: 'Polygon', coordinates: [[p0, p1, p2, p3, p0]] },
        });
      }
      i++;
    }
  }

  const outPath = path.join(__dirname, '..', 'public', 'data', 'baimo-buildings.geojson');
  fs.writeFileSync(outPath, JSON.stringify({ type: 'FeatureCollection', features }));
  console.log(`Saved ${features.length} Baimo-only 3D building polygons to ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
}

main();
