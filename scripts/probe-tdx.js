/**
 * TDX 四路多邊形（大順路／新莊仔路／中華路／自由路）8 大類即時資料量探測腳本
 * 使用本機 .env 或系統環境變數（TDX_CLIENT_ID / TDX_CLIENT_SECRET），絕不印出金鑰。
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { TdxCoreMobilityService } = require('../lib/tdx-service');

async function main() {
  const svc = new TdxCoreMobilityService();
  if (!svc.hasCredentials()) {
    console.error('尚未偵測到 TDX_CLIENT_ID / TDX_CLIENT_SECRET。請先於 c:\\download\\zuoying-transit-twin\\.env 或系統環境變數設定。');
    process.exit(1);
  }
  const report = await svc.probeLiveCounts();
  console.log(`\n=== TDX 四路多邊形即時資料探測 (${report.probedAt}) ===`);
  console.log(`範圍：${report.polygon}\n`);
  for (const [key, c] of Object.entries(report.categories)) {
    const status = c.ok ? 'OK' : `ERR (${c.error})`;
    const liveNote = typeof c.inPolygonWithLive === 'number' ? `（含即時回報 ${c.inPolygonWithLive} 筆）` : '';
    console.log(
      `- ${c.label.padEnd(22, ' ')} | 範圍內: ${String(c.inPolygon).padStart(4, ' ')} 筆${liveNote} | 全市: ${c.cityTotal} | 時間戳: ${c.updatedAt || '—'} | ${status}`
    );
  }
}

main().catch((err) => {
  console.error('[TDX Probe Failed]', err.message);
  process.exit(1);
});
