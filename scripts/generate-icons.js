/**
 * 純 Node.js PNG 圖示產生器（無外部相依套件）
 * 產生符合 iOS / iPadOS PWA 與 Web App Manifest 規範的非透明底高解析度 PNG 圖示：
 * - icon-180.png (apple-touch-icon, 180x180, 非透明背景)
 * - icon-192.png (192x192)
 * - icon-512.png (512x512)
 * - icon-maskable-512.png (512x512, 安全區留白)
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const outDir = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const scale = maskable ? 0.72 : 0.88;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // 深海藍夜色背景漸層（非透明，確保 iOS 加入主畫面不會變黑）
      const t = (x * 0.35 + y * 0.65) / size;
      let r = Math.round(8 + t * 14);
      let g = Math.round(18 + t * 28);
      let b = Math.round(36 + t * 34);
      let a = 255;

      // 正規化座標 [-1, 1]
      const nx = (x - cx) / (size * 0.5 * scale);
      const ny = (y - cy) / (size * 0.5 * scale);
      const dist = Math.hypot(nx, ny);

      // 外圈雷達光環（青色 #2DD4BF）
      if (Math.abs(dist - 0.82) < 0.045) {
        r = 45; g = 212; b = 191;
      }
      // 內圈次環
      if (Math.abs(dist - 0.56) < 0.022) {
        r = 56; g = 189; b = 248;
      }

      // 輕軌綠色弧線（左下方至右上方）
      const trackDist = Math.abs((ny + 0.12) + 0.38 * Math.sin(nx * 2.1));
      if (dist < 0.76 && trackDist < 0.065) {
        r = 52; g = 211; b = 153;
      }

      // 公車青色立體方塊（中央偏上）
      if (nx > -0.34 && nx < 0.34 && ny > -0.44 && ny < 0.14) {
        const corner =
          Math.max(0, Math.abs(nx) - 0.24) ** 2 +
          Math.max(0, Math.abs(ny + 0.15) - 0.19) ** 2;
        if (corner < 0.012) {
          r = 15; g = 35; b = 60;
          // 車身外框
          if (Math.abs(nx) > 0.28 || ny < -0.38 || ny > 0.08) {
            r = 45; g = 212; b = 191;
          }
          // 車窗
          if (nx > -0.24 && nx < 0.24 && ny > -0.32 && ny < -0.06) {
            r = 56; g = 189; b = 248;
          }
          // 雙頭燈
          if (ny > -0.01 && ny < 0.06 && (Math.abs(nx + 0.16) < 0.05 || Math.abs(nx - 0.16) < 0.05)) {
            r = 250; g = 204; b = 21;
          }
        }
      }

      // 底部定位針三角形
      if (ny >= 0.2 && ny <= 0.62 && Math.abs(nx) <= (0.62 - ny) * 0.52) {
        r = 45; g = 212; b = 191;
      }

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
  return encodePNG(size, size, buf);
}

const targets = [
  { name: 'icon-180.png', size: 180, maskable: false },
  { name: 'icon-192.png', size: 192, maskable: false },
  { name: 'icon-512.png', size: 512, maskable: false },
  { name: 'icon-maskable-512.png', size: 512, maskable: true },
];

for (const t of targets) {
  const png = drawIcon(t.size, t.maskable);
  fs.writeFileSync(path.join(outDir, t.name), png);
  console.log(`Generated ${t.name} (${png.length} bytes)`);
}
