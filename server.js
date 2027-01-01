/**
 * 左營核心區立體都市模型與交通即時資訊系統 (v2.0) — 後端代理伺服器
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const compression = require('compression');
const { getStaticGisData, SCENE_ORIGIN, CORRIDOR_BOUNDS } = require('./lib/zuoying-geo');
const { TdxCoreMobilityService } = require('./lib/tdx-service');

const app = express();
const PORT = parseInt(process.env.PORT || '3080', 10);
const mobilityService = new TdxCoreMobilityService();

app.use(compression());
app.use(express.json());

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  next();
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.endsWith('manifest.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      }
    },
  })
);

app.get('/api/config', (req, res) => {
  const gmapsKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  res.json({
    appName: '左營核心｜公車・輕軌・捷運・YouBike 即時定位',
    version: '6.4.0',
    hasTdxCredentials: mobilityService.hasCredentials(),
    hasGoogleMapsKey: Boolean(gmapsKey),
    googleMapsApiKey: gmapsKey || null,
    refreshIntervalSec: Math.round(mobilityService.ttl.vehicles / 1000),
    origin: SCENE_ORIGIN,
    bounds: CORRIDOR_BOUNDS,
  });
});

app.get('/api/static-gis', (req, res) => {
  res.json(getStaticGisData());
});

app.get('/api/snapshot', async (req, res) => {
  try {
    // 預設嚴格以模擬資料回應（零 TDX 流量），僅在使用者主動切換 ?mode=live 時才呼叫 TDX
    const mode = req.query.mode === 'live' ? 'live' : 'demo';
    const forceRefresh = req.query.refresh === '1';
    res.setHeader('Cache-Control', 'no-store');
    const snapshot = await mobilityService.getSnapshot(mode, forceRefresh);
    res.json(snapshot);
  } catch (err) {
    console.error('[API /api/snapshot error]', err);
    res.status(500).json({ error: '取得左營核心區即時交通資料失敗', detail: err.message });
  }
});

app.get('/api/tdx-probe', async (req, res) => {
  if (!mobilityService.hasCredentials()) {
    return res.status(400).json({
      ok: false,
      error: '尚未於本機環境變數或 .env 設定 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET',
    });
  }
  try {
    const report = await mobilityService.probeLiveCounts();
    res.json({ ok: true, ...report });
  } catch (err) {
    console.error('[API /api/tdx-probe error]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    version: '2.0.0',
    timestamp: new Date().toISOString(),
    hasTdxCredentials: mobilityService.hasCredentials(),
  });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`[Zuoying Core Mobility Twin v2.0] Server running at http://localhost:${PORT}`);
  console.log(
    `[Zuoying Core Mobility Twin v2.0] TDX mode: ${
      mobilityService.hasCredentials()
        ? 'LIVE (Credentials detected)'
        : 'DEMO (Set TDX_CLIENT_ID & TDX_CLIENT_SECRET in .env for live TDX)'
    }`
  );
});
