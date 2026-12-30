/**
 * Netlify Serverless Function — 博愛路廊立體都市模型與交通即時資訊系統 API (v3.0)
 * 支援路徑：
 * - GET /api/config
 * - GET /api/static-gis
 * - GET /api/snapshot?mode=auto|live|demo
 * - GET /api/health
 */
import geo from '../../lib/zuoying-geo.js';
import tdxModule from '../../lib/tdx-service.js';

const { getStaticGisData, SCENE_ORIGIN, CORRIDOR_BOUNDS } = geo;
const { TdxCoreMobilityService } = tdxModule;

let cachedService = null;

function getEnv(name) {
  if (typeof globalThis.Netlify !== 'undefined' && globalThis.Netlify?.env?.get) {
    return globalThis.Netlify.env.get(name) || '';
  }
  return process.env[name] || '';
}

function getService() {
  const clientId = getEnv('TDX_CLIENT_ID').trim();
  const clientSecret = getEnv('TDX_CLIENT_SECRET').trim();
  if (
    !cachedService ||
    cachedService.clientId !== clientId ||
    cachedService.clientSecret !== clientSecret
  ) {
    process.env.TDX_CLIENT_ID = clientId;
    process.env.TDX_CLIENT_SECRET = clientSecret;
    const ttl = getEnv('TDX_CACHE_TTL_MS');
    if (ttl) process.env.TDX_CACHE_TTL_MS = ttl;
    cachedService = new TdxCoreMobilityService();
  }
  return cachedService;
}

export default async (req) => {
  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, '');
  const service = getService();

  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  };

  try {
    if (pathname === '/api/config') {
      const gmapsKey = getEnv('GOOGLE_MAPS_API_KEY').trim();
      return new Response(
        JSON.stringify({
          appName: '博愛路廊｜左營都市立體核心交通即時觀測',
          version: '3.0.0',
          hasTdxCredentials: service.hasCredentials(),
          hasGoogleMapsKey: Boolean(gmapsKey),
          googleMapsApiKey: gmapsKey || null,
          refreshIntervalSec: Math.round(service.ttl.vehicles / 1000),
          origin: SCENE_ORIGIN,
          bounds: CORRIDOR_BOUNDS,
        }),
        { status: 200, headers }
      );
    }

    if (pathname === '/api/static-gis') {
      return new Response(JSON.stringify(getStaticGisData()), {
        status: 200,
        headers: {
          ...headers,
          'cache-control': 'public, max-age=300',
        },
      });
    }

    if (pathname === '/api/snapshot') {
      const modeParam = url.searchParams.get('mode') || 'auto';
      const mode = ['auto', 'live', 'demo'].includes(modeParam) ? modeParam : 'auto';
      const snapshot = await service.getSnapshot(mode);
      return new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: {
          ...headers,
          'cache-control': 'public, max-age=10',
        },
      });
    }

    if (pathname === '/api/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          version: '3.0.0',
          runtime: 'netlify-functions',
          timestamp: new Date().toISOString(),
          hasTdxCredentials: service.hasCredentials(),
        }),
        { status: 200, headers }
      );
    }

    return new Response(JSON.stringify({ error: 'Not Found', path: pathname }), {
      status: 404,
      headers,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: 'API 執行錯誤', detail: err?.message || String(err) }),
      { status: 500, headers }
    );
  }
};

export const config = {
  path: '/api/*',
};
