// 從中央氣象署開放資料平臺抓「鄉鎮天氣預報－未來一週」，整理成網頁用的 data/weather.json
// 執行：CWA_API_KEY=你的授權碼 node scripts/fetch-weather.mjs
// 金鑰只從環境變數讀取（GitHub Secrets），程式碼、log 與輸出檔都不會出現金鑰。
import { readFile, writeFile } from 'node:fs/promises';

const KEY = process.env.CWA_API_KEY;
if (!KEY) { console.error('缺少環境變數 CWA_API_KEY'); process.exit(1); }
const OUT = 'data/weather.json';

// 各縣市「未來1週」鄉鎮預報資料集代碼
const DATASETS = {
  '宜蘭縣': 'F-D0047-003', '桃園市': 'F-D0047-007', '新竹縣': 'F-D0047-011', '苗栗縣': 'F-D0047-015',
  '彰化縣': 'F-D0047-019', '南投縣': 'F-D0047-023', '雲林縣': 'F-D0047-027', '嘉義縣': 'F-D0047-031',
  '屏東縣': 'F-D0047-035', '台東縣': 'F-D0047-039', '花蓮縣': 'F-D0047-043', '基隆市': 'F-D0047-051',
  '新竹市': 'F-D0047-055', '嘉義市': 'F-D0047-059', '台北市': 'F-D0047-063', '高雄市': 'F-D0047-067',
  '新北市': 'F-D0047-071', '台中市': 'F-D0047-075', '台南市': 'F-D0047-079',
};
const norm = s => String(s ?? '').trim().replace(/^臺/, '台');
// 不分大小寫取欄位（相容新舊兩種 JSON 格式）
const pick = (o, ...keys) => { if (!o || typeof o !== 'object') return undefined; for (const k of Object.keys(o)) if (keys.some(x => x.toLowerCase() === k.toLowerCase())) return o[k]; };
// 數值檢查：null、空白、"-" 一律視為沒有資料，並檢查合理範圍
const num = (v, lo, hi) => { if (v == null || String(v).trim() === '' || String(v).trim() === '-') return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchJson(url, tries = 2) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) { last = e; if (i < tries - 1) await sleep(3000); }
  }
  // 錯誤訊息不含網址，避免金鑰出現在 log
  throw new Error(last?.name === 'TimeoutError' ? '逾時' : (last?.message || '連線失敗'));
}

async function getCounty(county, id) {
  const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/${id}?Authorization=${encodeURIComponent(KEY)}&format=JSON`;
  let j;
  try { j = await fetchJson(url); } catch (e) { throw new Error(`${county} ${id} ${e.message}`); }
  const groups = [].concat(pick(pick(j, 'records'), 'Locations', 'locations') || []);
  const out = {};
  for (const g of groups) {
    const cname = norm(pick(g, 'LocationsName', 'locationsName'));
    if (cname && cname !== county) throw new Error(`${county} ${id} 回傳的是「${cname}」，資料集代碼可能對錯縣市`);
    for (const loc of [].concat(pick(g, 'Location', 'location') || [])) {
      const town = String(pick(loc, 'LocationName', 'locationName') ?? '').trim();
      if (!town) continue;
      // 依日期分成白天（06–18 點開始）與夜間時段；出遊看白天，所以白天優先
      const days = {};
      for (const el of [].concat(pick(loc, 'WeatherElement', 'weatherElement') || [])) {
        for (const t of [].concat(pick(el, 'Time', 'time') || [])) {
          const start = String(pick(t, 'StartTime', 'startTime', 'DataTime', 'dataTime') ?? '');
          const date = start.slice(0, 10), hour = Number(start.slice(11, 13));
          if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(hour)) continue;
          const slot = (days[date] ??= { day: {}, night: {} })[hour >= 6 && hour < 18 ? 'day' : 'night'];
          for (const ev of [].concat(pick(t, 'ElementValue', 'elementValue') || [])) {
            const hi = num(pick(ev, 'MaxTemperature'), -10, 45), lo = num(pick(ev, 'MinTemperature'), -10, 45);
            const pop = num(pick(ev, 'ProbabilityOfPrecipitation'), 0, 100), wx = pick(ev, 'Weather');
            if (hi != null) slot.hi = Math.max(slot.hi ?? -99, hi);
            if (lo != null) slot.lo = Math.min(slot.lo ?? 99, lo);
            if (pop != null) slot.pop = Math.max(slot.pop ?? 0, pop);
            if (wx && String(wx).trim()) slot.wx = String(wx).trim();
          }
        }
      }
      const compact = {};
      for (const [date, { day, night }] of Object.entries(days)) {
        const s = Object.keys(day).length ? day : night; // 沒有白天時段（例如晚上發布的當天）才用夜間
        if (s.hi == null && s.lo == null && !s.wx) continue;
        compact[date] = [s.lo ?? null, s.hi ?? null, s.pop ?? null, s.wx ?? null];
      }
      if (Object.keys(compact).length) out[town] = compact;
    }
  }
  return out;
}

let old = null;
try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* 第一次執行沒有舊檔 */ }

const towns = {}, failed = [], kept = {};
for (const [county, id] of Object.entries(DATASETS)) {
  try {
    const part = await getCounty(county, id);
    const n = Object.keys(part).length;
    if (!n) throw new Error(`${county} ${id} 沒有解析到資料，可能是資料格式改了`);
    towns[county] = part;
    console.log(`OK  ${county} ${id}：${n} 個鄉鎮`);
  } catch (e) {
    failed.push(county);
    console.log(`::warning::${e.message}`);
    // 失敗的縣市沿用上一份資料，並記下那份資料的時間
    if (old?.towns?.[county]) { towns[county] = old.towns[county]; kept[county] = old.countyAt?.[county] ?? old.generatedAt ?? null; }
  }
  await sleep(400);
}

if (failed.length === Object.keys(DATASETS).length) { console.log('::error::全部縣市都失敗，保留舊的 weather.json'); process.exit(1); }

const now = new Date();
const tw = new Date(now.getTime() + 8 * 3600e3);
const updated = `${tw.getUTCMonth() + 1}/${tw.getUTCDate()} ${String(tw.getUTCHours()).padStart(2, '0')}:${String(tw.getUTCMinutes()).padStart(2, '0')}`;
const countyAt = {};
for (const c of Object.keys(towns)) countyAt[c] = kept[c] !== undefined ? kept[c] : now.toISOString();
await writeFile(OUT, JSON.stringify({ updated, generatedAt: now.toISOString(), source: '中央氣象署開放資料平臺 鄉鎮天氣預報', failed, countyAt, towns }));
console.log(`完成：${Object.keys(towns).length} 個縣市，更新時間 ${updated}${failed.length ? `，這次失敗並沿用舊資料：${failed.join('、')}` : ''}`);
