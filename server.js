/**
 * 左營核心區立體都市模型與交通即時資訊系統 (v2.0) — 後端代理伺服器
 */
require('dotenv').config();
const path = require('path');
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
    appName: '博愛路廊｜左營都市立體核心交通即時觀測',
    version: '3.0.0',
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
    const mode = ['auto', 'live', 'demo'].includes(req.query.mode) ? req.query.mode : 'auto';
    const snapshot = await mobilityService.getSnapshot(mode);
    res.json(snapshot);
  } catch (err) {
    console.error('[API /api/snapshot error]', err);
    res.status(500).json({ error: '取得左營核心區即時交通資料失敗', detail: err.message });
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
