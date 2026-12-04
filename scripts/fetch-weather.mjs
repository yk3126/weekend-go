// 從中央氣象署開放資料平臺抓「鄉鎮天氣預報－未來一週」，整理成網頁用的 data/weather.json
// 執行：CWA_API_KEY=你的授權碼 node scripts/fetch-weather.mjs
// 金鑰只從環境變數讀取（GitHub Secrets），程式碼與輸出檔都不會出現金鑰。
import { writeFile } from 'node:fs/promises';

const KEY = process.env.CWA_API_KEY;
if (!KEY) { console.error('缺少環境變數 CWA_API_KEY'); process.exit(1); }

// 各縣市「未來1週」鄉鎮預報資料集代碼
const DATASETS = {
  '宜蘭縣': 'F-D0047-003', '桃園市': 'F-D0047-007', '新竹縣': 'F-D0047-011', '苗栗縣': 'F-D0047-015',
  '彰化縣': 'F-D0047-019', '南投縣': 'F-D0047-023', '雲林縣': 'F-D0047-027', '嘉義縣': 'F-D0047-031',
  '屏東縣': 'F-D0047-035', '台東縣': 'F-D0047-039', '花蓮縣': 'F-D0047-043', '基隆市': 'F-D0047-051',
  '新竹市': 'F-D0047-055', '嘉義市': 'F-D0047-059', '台北市': 'F-D0047-063', '高雄市': 'F-D0047-067',
  '新北市': 'F-D0047-071', '台中市': 'F-D0047-075', '台南市': 'F-D0047-079',
};
const norm = s => String(s || '').trim().replace(/^臺/, '台');
// 不分大小寫取欄位（相容新舊兩種 JSON 格式）
const pick = (o, ...keys) => { if (!o) return undefined; for (const k of Object.keys(o)) if (keys.some(x => x.toLowerCase() === k.toLowerCase())) return o[k]; };
const num = v => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== ' ' ? n : null; };

async function getCounty(county, id) {
  const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/${id}?Authorization=${encodeURIComponent(KEY)}&format=JSON`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${county} ${id} HTTP ${res.status}`);
  const j = await res.json();
  const recs = pick(j, 'records');
  const groups = [].concat(pick(recs, 'Locations', 'locations') || []);
  const out = {};
  for (const g of groups) {
    const cname = norm(pick(g, 'LocationsName', 'locationsName')) || county;
    for (const loc of [].concat(pick(g, 'Location', 'location') || [])) {
      const town = String(pick(loc, 'LocationName', 'locationName') || '').trim();
      if (!town) continue;
      const days = {};
      for (const el of [].concat(pick(loc, 'WeatherElement', 'weatherElement') || [])) {
        for (const t of [].concat(pick(el, 'Time', 'time') || [])) {
          const start = String(pick(t, 'StartTime', 'startTime', 'DataTime', 'dataTime') || '');
          const date = start.slice(0, 10), hour = Number(start.slice(11, 13));
          if (!/^\d{4}-\d\d-\d\d$/.test(date)) continue;
          const d = days[date] ??= { lo: null, hi: null, pop: null, wx: null, wxDay: false };
          for (const ev of [].concat(pick(t, 'ElementValue', 'elementValue') || [])) {
            const hi = num(pick(ev, 'MaxTemperature')), lo = num(pick(ev, 'MinTemperature'));
            const pop = num(pick(ev, 'ProbabilityOfPrecipitation'));
            const wx = pick(ev, 'Weather');
            if (hi != null) d.hi = d.hi == null ? hi : Math.max(d.hi, hi);
            if (lo != null) d.lo = d.lo == null ? lo : Math.min(d.lo, lo);
            if (pop != null) d.pop = d.pop == null ? pop : Math.max(d.pop, pop);
            // 天氣現象以白天時段（06–18 點開始）為主
            if (wx && (!d.wx || (!d.wxDay && hour >= 6 && hour < 18))) { d.wx = String(wx); d.wxDay = hour >= 6 && hour < 18; }
          }
        }
      }
      const compact = {};
      for (const [date, d] of Object.entries(days)) if (d.hi != null || d.lo != null || d.wx) compact[date] = [d.lo, d.hi, d.pop, d.wx];
      if (Object.keys(compact).length) (out[cname] ??= {})[town] = compact;
    }
  }
  return out;
}

const towns = {}; const failed = [];
for (const [county, id] of Object.entries(DATASETS)) {
  try {
    const part = await getCounty(county, id);
    const n = Object.values(part).reduce((a, b) => a + Object.keys(b).length, 0);
    if (!n) throw new Error(`${county} ${id} 沒有解析到資料，可能是資料格式改了`);
    for (const [c, t] of Object.entries(part)) Object.assign(towns[c] ??= {}, t);
    console.log(`OK  ${county} ${id}：${n} 個鄉鎮`);
  } catch (e) { failed.push(county); console.error(`ERR ${e.message}`); }
  await new Promise(r => setTimeout(r, 400));
}

const ok = Object.keys(towns).length;
if (!ok) { console.error('全部縣市都失敗，保留舊的 weather.json'); process.exit(1); }
const now = new Date(Date.now() + 8 * 3600e3); // 台灣時間
const updated = `${now.getUTCMonth() + 1}/${now.getUTCDate()} ${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
await writeFile('data/weather.json', JSON.stringify({ updated, source: '中央氣象署開放資料平臺 鄉鎮天氣預報', failed, towns }));
console.log(`完成：${ok} 個縣市，更新時間 ${updated}${failed.length ? `，失敗：${failed.join('、')}` : ''}`);
