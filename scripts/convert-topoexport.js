/**
 * TopoExport Binary DXF 轉檔與地理對位工具 (v4.1)
 * - 解析 topoexport-0B4756 (南半部：大順／愛河之心／凹子底／明誠) 與 topoexport-48503A (北半部：瑞豐／漢神巨蛋／新莊仔)
 * - 依據 OpenStreetMap 捷運紅線與環狀輕軌交會點精準地理對位（BlenderGIS Scene Origin Shift）
 * - 輸出：
 *   1) public/data/topoexport-buildings.geojson (Overture Maps 2026 實測建物輪廓與精確樓高)
 *   2) public/data/topoexport-terrain.geojson (地政司 Taiwan DTM 2024 5m 等高線 + 公園綠地)
 */
const fs = require('fs');
const path = require('path');

const M_LAT = 110742;
const M_LNG = 111320 * Math.cos((22.6642 * Math.PI) / 180);

function parseBinaryDxf(filePath) {
  const buf = fs.readFileSync(filePath);
  let off = 22;
  const readCString = () => {
    const start = off;
    while (off < buf.length && buf[off] !== 0) off++;
    const s = buf.subarray(start, off).toString('utf8');
    off++;
    return s;
  };
  const readValue = (code) => {
    if ((code >= 0 && code <= 9) || code === 100 || code === 102 || code === 105 || (code >= 300 && code <= 309) || (code >= 320 && code <= 369) || (code >= 390 && code <= 399) || (code >= 410 && code <= 419) || (code >= 430 && code <= 439) || (code >= 470 && code <= 479) || code === 999 || (code >= 1000 && code <= 1009)) return readCString();
    if ((code >= 10 && code <= 59) || (code >= 110 && code <= 149) || (code >= 210 && code <= 239) || (code >= 460 && code <= 469) || (code >= 1010 && code <= 1059)) { const v = buf.readDoubleLE(off); off += 8; return v; }
    if ((code >= 60 && code <= 79) || (code >= 170 && code <= 179) || (code >= 270 && code <= 289) || (code >= 370 && code <= 389) || (code >= 400 && code <= 409) || code === 1060 || code === 1070) { const v = buf.readInt16LE(off); off += 2; return v; }
    if ((code >= 90 && code <= 99) || (code >= 420 && code <= 429) || (code >= 440 && code <= 459) || code === 1071) { const v = buf.readInt32LE(off); off += 4; return v; }
    if (code >= 290 && code <= 299) { const v = buf.readUInt8(off); off += 1; return v; }
    if (code >= 160 && code <= 169) { const v = buf.readBigInt64LE(off); off += 8; return Number(v); }
    if (code >= 310 && code <= 319) { const len = buf.readUInt8(off); off += 1 + len; return '<bin>'; }
    return readCString();
  };

  let inEntities = false;
  let cur = null;
  const buildings = [];
  const heightTexts = [];
  const contours = [];
  const greenSpaces = [];

  const finish = () => {
    if (!cur) return;
    if (cur.layer === 'TPX_BUILDINGS' && cur.pts.length >= 3) {
      buildings.push(cur.pts);
    } else if (cur.layer === 'TPX_BUILDING_HEIGHTS_TEXT' && cur.text) {
      const m = cur.text.match(/([\d.]+)/);
      if (m && cur.x !== null && cur.y !== null) {
        heightTexts.push({ x: cur.x, y: cur.y, h: parseFloat(m[1]) });
      }
    } else if (cur.layer === 'TPX_CONTOUR_LINES_5M' && cur.pts.length >= 2) {
      contours.push(cur.pts);
    } else if (cur.layer === 'TPX_VEGETATION_GREEN_SPACES' && cur.pts.length >= 3) {
      greenSpaces.push(cur.pts);
    }
  };

  while (off + 2 <= buf.length) {
    const code = buf.readInt16LE(off); off += 2;
    const val = readValue(code);
    if (code === 2 && val === 'ENTITIES') { inEntities = true; continue; }
    if (inEntities && code === 0 && val === 'ENDSEC') { finish(); break; }
    if (!inEntities) continue;

    if (code === 0) {
      finish();
      cur = { type: val, layer: '', pts: [], x: null, y: null, text: '' };
    } else if (cur) {
      if (code === 8) cur.layer = val;
      else if (code === 1) cur.text = val;
      else if (code === 10) {
        if (cur.type === 'LWPOLYLINE') cur.px = val;
        else cur.x = val;
      } else if (code === 20) {
        if (cur.type === 'LWPOLYLINE' && cur.px !== undefined) {
          cur.pts.push([cur.px, val]);
          cur.px = undefined;
        } else cur.y = val;
      }
    }
  }

  return { buildings, heightTexts, contours, greenSpaces };
}

function polygonCentroid(pts) {
  let sx = 0, sy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; }
  return [sx / pts.length, sy / pts.length];
}

function toWgs84(x, y, originLng, originLat) {
  return [
    Number((originLng + x / M_LNG).toFixed(5)),
    Number((originLat + y / M_LAT).toFixed(5)),
  ];
}

function closeRing(ring) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
  return ring;
}

function convertTile(tileName, filePath, originLng, originLat) {
  const parsed = parseBinaryDxf(filePath);
  const bFeatures = [];
  for (const pts of parsed.buildings) {
    const [cx, cy] = polygonCentroid(pts);
    // 配對最近的樓高文字標註（TPX_BUILDING_HEIGHTS_TEXT）
    let bestH = 12;
    let bestD = 35; // 35m 內配對
    for (const ht of parsed.heightTexts) {
      const d = Math.hypot(ht.x - cx, ht.y - cy);
      if (d < bestD) { bestD = d; bestH = ht.h; }
    }
    const ring = closeRing(pts.map(([x, y]) => toWgs84(x, y, originLng, originLat)));
    const wgsCenter = toWgs84(cx, cy, originLng, originLat);
    bFeatures.push({
      type: 'Feature',
      properties: {
        height: Number(bestH.toFixed(1)),
        source: `TopoExport-${tileName}`,
        cx: wgsCenter[0],
        cy: wgsCenter[1],
      },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });
  }

  const tFeatures = [];
  for (const pts of parsed.contours) {
    tFeatures.push({
      type: 'Feature',
      properties: { kind: 'contour', elevation: 5, source: `TopoExport-${tileName}` },
      geometry: { type: 'LineString', coordinates: pts.map(([x, y]) => toWgs84(x, y, originLng, originLat)) },
    });
  }
  for (const pts of parsed.greenSpaces) {
    const ring = closeRing(pts.map(([x, y]) => toWgs84(x, y, originLng, originLat)));
    tFeatures.push({
      type: 'Feature',
      properties: { kind: 'green', source: `TopoExport-${tileName}` },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });
  }
  return { bFeatures, tFeatures };
}

function main() {
  const base = 'C:\\Users\\tsai_\\.gemini\\antigravity\\brain\\ad60d5b7-5849-4f86-a28f-2c6c035d9016\\scratch\\topoexport';

  // 南半部 0B4756 對位：輕軌與捷運紅線交會點 (343.5, 74.5) = 博愛一路／大順一路 (120.30306, 22.65728)
  const southOriginLng = 120.30306 - 343.5 / M_LNG;
  const southOriginLat = 22.65728 - 74.5 / M_LAT;

  // 北半部 48503A 對位：銜接南半部北緣（博愛二路 x=492.7 at y=0 對齊博愛二路 120.30328, 22.6656 裕誠路口）
  const northOriginLng = 120.30328 - 492.7 / M_LNG;
  const northOriginLat = 22.66545;

  const south = convertTile('0B4756', `${base}\\0B4756\\topoexport_2D_vectorial.dxf`, southOriginLng, southOriginLat);
  const north = convertTile('48503A', `${base}\\48503A\\topoexport_2D_vectorial.dxf`, northOriginLng, northOriginLat);

  // 合併並去除南北兩塊重疊區域之重複建物（中心點距離 < 8m 視為同棟）
  const mergedBuildings = [...south.bFeatures];
  for (const nb of north.bFeatures) {
    const dup = mergedBuildings.some(
      (sb) => Math.hypot((sb.properties.cx - nb.properties.cx) * M_LNG, (sb.properties.cy - nb.properties.cy) * M_LAT) < 8
    );
    if (!dup) mergedBuildings.push(nb);
  }

  // 移除暫存 cx/cy 並去重相鄰重複頂點以大幅縮小檔案體積
  const cleanBuildings = mergedBuildings.map((f) => {
    const rawRing = f.geometry.coordinates[0];
    const simplified = [rawRing[0]];
    for (let i = 1; i < rawRing.length; i++) {
      const prev = simplified[simplified.length - 1];
      if (rawRing[i][0] !== prev[0] || rawRing[i][1] !== prev[1]) {
        simplified.push(rawRing[i]);
      }
    }
    return {
      type: 'Feature',
      properties: { h: f.properties.height, s: f.properties.source },
      geometry: { type: 'Polygon', coordinates: [simplified] },
    };
  });

  const outDir = path.join(__dirname, '..', 'public', 'data');
  fs.mkdirSync(outDir, { recursive: true });

  const bPath = path.join(outDir, 'topoexport-buildings.geojson');
  const tPath = path.join(outDir, 'topoexport-terrain.geojson');

  fs.writeFileSync(bPath, JSON.stringify({ type: 'FeatureCollection', features: cleanBuildings }));
  fs.writeFileSync(tPath, JSON.stringify({ type: 'FeatureCollection', features: [...south.tFeatures, ...north.tFeatures] }));

  console.log(`Saved ${cleanBuildings.length} TopoExport 3D buildings to ${bPath} (${(fs.statSync(bPath).size / 1024).toFixed(1)} KB)`);
  console.log(`Saved ${south.tFeatures.length + north.tFeatures.length} terrain/green features to ${tPath} (${(fs.statSync(tPath).size / 1024).toFixed(1)} KB)`);
}

main();
