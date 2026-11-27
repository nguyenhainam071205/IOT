// Web server nhận dữ liệu từ trạm đo lũ ESP32 và hiển thị dashboard.
// Chạy: node server.js   (không cần npm install)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { HORIZONS_S, forecastLatest, isCompatible } = require('./lib/forecast');

const PORT = Number(process.env.PORT) || 3000;
const { DATA_FILE, MODEL_FILE, WEATHER_FILE, PUBLIC_DIR } = require('./lib/paths');   // xem lib/paths.js
const MAX_HISTORY = 2000;                               // số bản tin tối đa /api/history trả về
const KEEP_DAYS = 7;                                    // giữ 7 ngày gần nhất trong bộ nhớ cho bảng theo ngày
const LEVELS = ['normal', 'yellow', 'red'];
const NUM_FIELDS = ['h_nuoc_cm', 'd_loc_cm', 'h_tram_cm', 'flow_lpm', 'total_l', 'soil_pct'];
// Trường mới của firmware (có thể vắng ở bản tin cũ): mức từng nguồn và lưu lượng trung bình
const OPT_LEVEL_FIELDS = ['water_level', 'flow_level', 'soil_level', 'flash_level'];
const OPT_NUM_FIELDS = ['flow_avg_lpm'];

// Tổng hợp theo ngày cho bảng "1 tuần qua". Tính dần từng bản tin nên không phải giữ cả tuần trong bộ nhớ.
// Mỗi ngày còn giữ bản tin cuối ngày (last) và mực nước trung bình theo từng khối 2 phút (pts) để xem lại ngày đó.
const BUCKET_MS = 2 * 60 * 1000;
const daily = new Map();   // 'YYYY-MM-DD' (giờ của máy chạy server) -> { n, sumH, sumW, sumQ, litres, pts, last }
let prevTotal = null;      // total_l của bản tin trước, để cộng dồn lượng nước (total_l về 0 mỗi khi ESP32 khởi động lại)
const pad2 = n => String(n).padStart(2, '0');
const dayKey = v => { const d = new Date(v); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };  // nhận Date hoặc ms
function addDaily(rec) {
  const key = dayKey(new Date(rec.received_at));
  let s = daily.get(key);
  if (!s) daily.set(key, s = { n: 0, sumH: 0, sumW: 0, sumQ: 0, litres: 0, pts: new Map(), last: null });
  s.last = rec;
  // Lượng nước = tổng các phần tăng của total_l; total_l nhỏ hơn lần trước nghĩa là trạm vừa reset, lấy luôn giá trị mới
  if (prevTotal !== null) s.litres += rec.total_l >= prevTotal ? rec.total_l - prevTotal : rec.total_l;
  prevTotal = rec.total_l;
  // Trung bình chỉ tính bản tin định kỳ, vì alert trùng thời điểm với một bản tin report
  if (rec.event === 'report') {
    s.n++; s.sumH += rec.h_nuoc_cm; s.sumW += rec.soil_pct; s.sumQ += rec.flow_lpm;
    const b = Math.floor(Date.parse(rec.received_at) / BUCKET_MS);
    const p = s.pts.get(b) || s.pts.set(b, { sum: 0, n: 0 }).get(b);
    p.sum += rec.h_nuoc_cm; p.n++;
  }
}

// Ngày theo giờ máy chạy server, dạng YYYY-MM-DD
const keepFrom = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.setDate(d.getDate() - (KEEP_DAYS - 1)); };

// Lưu trữ (archive.js): bản tin cũ hơn 14 ngày chuyển sang data-archive/*.jsonl.gz, lúc bật server và 03:00 hằng ngày
const archive = require('./lib/archive');
try { archive.rotate(); } catch (e) { console.error('Loi luu tru data.jsonl:', e.message); }
setInterval(() => {
  const d = new Date();
  if (d.getHours() === 3 && d.getMinutes() === 0) { try { archive.rotate(); } catch (e) { console.error('Loi luu tru data.jsonl:', e.message); } }
}, 60000).unref();

// Nạp lại bản tin của 7 ngày gần nhất khi khởi động (data.jsonl giữ 14 ngày, cũ hơn nằm trong data-archive/)
let history = [];
if (fs.existsSync(DATA_FILE)) {
  const from = keepFrom();
  history = fs.readFileSync(DATA_FILE, 'utf8').split('\n').filter(Boolean)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(r => r && Date.parse(r.received_at) >= from);
}

// Tóm tắt từng ngày trong 7 ngày gần nhất, ngày mới nhất trước; ngày không có bản tin có count = 0
function daySummaries() {
  const days = new Map();
  for (let i = 0; i < KEEP_DAYS; i++) {
    const d = new Date(); d.setDate(d.getDate() - i);
    days.set(dayKey(d), { date: dayKey(d), count: 0, alerts: 0, max_level: 'normal', h_min: null, h_max: null, h_sum: 0, flow_max: 0, litres: 0, soil_sum: 0, prevTotal: null });
  }
  for (const r of history) {
    const s = days.get(dayKey(Date.parse(r.received_at)));
    if (!s) continue;
    s.count++;
    if (r.event === 'alert' && r.level !== 'normal') s.alerts++;
    if (LEVELS.indexOf(r.level) > LEVELS.indexOf(s.max_level)) s.max_level = r.level;
    s.h_min = s.h_min === null ? r.h_nuoc_cm : Math.min(s.h_min, r.h_nuoc_cm);
    s.h_max = s.h_max === null ? r.h_nuoc_cm : Math.max(s.h_max, r.h_nuoc_cm);
    s.h_sum += r.h_nuoc_cm; s.soil_sum += r.soil_pct;
    s.flow_max = Math.max(s.flow_max, r.flow_lpm);
    // total_l về 0 khi ESP32 khởi động lại: khi đó cộng luôn giá trị mới thay vì lấy hiệu
    if (s.prevTotal !== null) s.litres += r.total_l >= s.prevTotal ? r.total_l - s.prevTotal : r.total_l;
    s.prevTotal = r.total_l;
  }
  return [...days.values()].map(({ h_sum, soil_sum, prevTotal, ...s }) => ({
    ...s, h_avg: s.count ? h_sum / s.count : null, soil_avg: s.count ? soil_sum / s.count : null,
  }));
}

// Mô hình dự báo mực nước, lưu lượng, độ ẩm đất (tạo bằng scripts/train.js). Không có file thì dashboard chỉ không hiện dự báo.
let model = null;
try { model = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8')); }
catch { console.log('Chua co model.json, tat du bao. Chay: node scripts/train.js'); }

// Thời tiết từ OpenWeatherMap. API key để trong data/weather.json (không đưa lên git):
//   { "apiKey": "...", "city": "Hanoi,VN" }
// Không có file thì dashboard ẩn phần thời tiết.
const WEATHER_TTL_MS = 10 * 60 * 1000;   // gọi API tối đa 10 phút/lần, dashboard hỏi mỗi phút
let weatherCfg = null;
try { weatherCfg = JSON.parse(fs.readFileSync(WEATHER_FILE, 'utf8')); }
catch { console.log('Chua co weather.json, tat phan thoi tiet'); }
let weatherCache = { at: 0, data: null }, weatherPending = null;

async function fetchWeather() {
  const q = `q=${encodeURIComponent(weatherCfg.city)}&units=metric&lang=vi&appid=${encodeURIComponent(weatherCfg.apiKey)}`;
  const get = p => fetch(`https://api.openweathermap.org/data/2.5/${p}?${q}`, { signal: AbortSignal.timeout(8000) })
    .then(r => r.ok ? r.json() : Promise.reject(new Error(`OpenWeatherMap tra ${r.status}`)));
  const [cur, fc] = await Promise.all([get('weather'), get('forecast')]);
  // 8 mốc 3 giờ = 24 giờ tới
  const next = fc.list.slice(0, 8).map(f => ({
    time: f.dt * 1000, temp: f.main.temp, rain_mm: (f.rain && f.rain['3h']) || 0, pop: f.pop,
    icon: f.weather[0].icon, desc: f.weather[0].description,
  }));
  // Toàn bộ 40 mốc 3 giờ = 5 ngày tới, cho phần mô phỏng nhiều ngày (outlook.js)
  const all = fc.list.map(f => ({
    time: f.dt * 1000, temp: f.main.temp, humidity: f.main.humidity, wind: (f.wind && f.wind.speed) || 0,
    rain_mm: (f.rain && f.rain['3h']) || 0, pop: f.pop || 0, icon: f.weather[0].icon, desc: f.weather[0].description,
  }));
  return {
    city: cur.name, temp: cur.main.temp, feels: cur.main.feels_like, humidity: cur.main.humidity, wind: cur.wind.speed,
    desc: cur.weather[0].description, icon: cur.weather[0].icon, rain_1h: (cur.rain && cur.rain['1h']) || 0,
    rain_24h: next.reduce((s, f) => s + f.rain_mm, 0), next, all, updated: Date.now(),
  };
}

async function getWeather() {
  if (weatherCache.data && Date.now() - weatherCache.at < WEATHER_TTL_MS) return weatherCache.data;
  weatherPending = weatherPending || fetchWeather()
    .then(data => { weatherCache = { at: Date.now(), data }; return data; })
    .finally(() => { weatherPending = null; });
  return weatherPending;
}

// Kiểm tra body theo đúng hợp đồng trong README mục 4.1
function validate(d) {
  if (!d || typeof d !== 'object') return 'body phai la JSON object';
  if (d.event !== 'alert' && d.event !== 'report') return 'event phai la "alert" hoac "report"';
  if (!LEVELS.includes(d.level)) return 'level phai la normal/yellow/red';
  for (const f of NUM_FIELDS) if (typeof d[f] !== 'number') return `${f} phai la so`;
  for (const f of OPT_LEVEL_FIELDS) if (d[f] !== undefined && !LEVELS.includes(d[f])) return `${f} phai la normal/yellow/red`;
  for (const f of OPT_NUM_FIELDS) if (d[f] !== undefined && typeof d[f] !== 'number') return `${f} phai la so`;
  return null;
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// Tính năng bổ sung (extras.js): thêm API mới, Telegram, sai số dự báo. Không thay đổi các đường dẫn cũ.
const extras = require('./lib/extras')({ getHistory: () => history, getModel: () => model, forecastLatest, HORIZONS_S, sendJson });

// Mô phỏng 5 ngày tới theo dự báo mưa (outlook.js); null khi chưa bật thời tiết hoặc chưa lấy được
const outlook = require('./lib/outlook');
const { readThresholds } = require('./lib/extras');

// Phát hiện cảm biến bất thường (anomaly.js): gắn vào nhật ký cảnh báo để đánh dấu cảnh báo có thể là giả
const anomaly = require('./lib/anomaly');
const getAnomalies = () => anomaly.detectCached(history, readThresholds());
extras.setSuspect((s, e) => anomaly.overlapping(getAnomalies(), s, e).map(a => a.label));
function getOutlook() {
  const w = weatherCache.data;
  if (!w || !Array.isArray(w.all)) return null;
  return { city: w.city, weather_updated: w.updated, ...outlook.simulate(w.all, history[history.length - 1] || null, readThresholds()) };
}

// Trợ lý AI (ai.js): gắn API key của mô hình ngôn ngữ để hỏi đáp về dữ liệu trạm. Cấu hình trong data/settings.json.
const ai = require('./lib/ai')({
  getHistory: () => history, getModel: () => model, forecastLatest, HORIZONS_S, daySummaries,
  getWeather: () => weatherCache.data, getOutlook, getAnomalies, extras, readThresholds, sendJson,
});

// Thông báo email (notify-email.js): đổi mức cảnh báo, mất kết nối, báo cáo cuối ngày. Cấu hình trong data/settings.json → "email".
const email = require('./lib/notify-email')({
  getHistory: () => history, readThresholds, getOutlook, getAnomalies, daySummaries, extras, ai, sendJson, port: PORT,
});

// Bảo vệ dashboard bằng mật khẩu (auth.js), mặc định tắt; bật trên trang Cài đặt
const auth = require('./lib/auth')({ sendJson });

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (auth.handle(req, res, url)) return;
  if (extras.handle(req, res, url)) return;
  if (ai.handle(req, res, url)) return;
  if (email.handle(req, res, url)) return;

  // ESP32 gửi dữ liệu lên đây
  if (req.method === 'POST' && url.pathname === '/flood') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 10000) req.destroy();   // chặn body quá lớn
    });
    req.on('end', () => {
      let d;
      try { d = JSON.parse(body); } catch { return sendJson(res, 400, { error: 'JSON khong hop le' }); }
      const err = validate(d);
      if (err) return sendJson(res, 400, { error: err });

      const rec = { received_at: new Date().toISOString() };   // ESP32 không có đồng hồ, server gắn giờ
      for (const k of ['event', 'level', ...OPT_LEVEL_FIELDS, ...NUM_FIELDS, ...OPT_NUM_FIELDS]) {
        if (d[k] !== undefined) rec[k] = d[k];
      }
      history.push(rec);
      extras.onRecord(rec);
      email.onRecord(rec);
      const from = keepFrom();
      while (history.length && Date.parse(history[0].received_at) < from) history.shift();
      // Ghi đồng bộ (vài trăm byte) để không chen ngang lúc archive.rotate() đang cắt data.jsonl
      try { archive.append(rec); } catch (e) { console.error('Loi ghi file:', e.message); }
      console.log(rec.received_at, rec.event, rec.level, `H=${rec.h_nuoc_cm}cm Q=${rec.flow_lpm}L/p W=${rec.soil_pct}%` +
        (rec.flash_level && rec.flash_level !== 'normal' ? ` LU QUET=${rec.flash_level}` : ''));
      sendJson(res, 200, { ok: true });
    });
    return;
  }

  // Dashboard lấy dữ liệu
  if (req.method === 'GET' && url.pathname === '/api/history') {
    const limit = Math.min(parseInt(url.searchParams.get('limit')) || 300, MAX_HISTORY);
    return sendJson(res, 200, history.slice(-limit));
  }

  // Trung bình theo ngày của N ngày gần nhất (mặc định 7, cũ nhất trước), kể cả ngày không có dữ liệu (các số = null):
  // độ ẩm đất, mực nước, lưu lượng trung bình và tổng lượng nước (lít) chảy qua trong ngày
  if (req.method === 'GET' && url.pathname === '/api/daily') {
    const days = Math.min(Math.max(parseInt(url.searchParams.get('days')) || 7, 1), 31);
    const now = new Date();
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
      const s = daily.get(date);
      out.push(s && s.n
        ? { date, n: s.n, soil_pct: s.sumW / s.n, h_nuoc_cm: s.sumH / s.n, flow_lpm: s.sumQ / s.n, total_l: s.litres }
        : { date, n: 0, soil_pct: null, h_nuoc_cm: null, flow_lpm: null, total_l: null });
    }
    return sendJson(res, 200, out);
  }

  // Dự báo mực nước (h_cm), lưu lượng (flow_lpm), độ ẩm đất (soil_pct) theo từng mốc horizons_min;
  // cả ba = null khi chưa có model hoặc chưa đủ 5 phút dữ liệu liên tục
  if (req.method === 'GET' && url.pathname === '/api/forecast') {
    // Chỉ cần 5 phút cuối; 200 bản tin là đủ dư
    const f = forecastLatest(model, history.slice(-200));
    return sendJson(res, 200, {
      horizons_min: HORIZONS_S.map(s => s / 60),
      h_cm: f ? f.h_nuoc_cm : null,
      flow_lpm: f ? f.flow_lpm : null,
      soil_pct: f ? f.soil_pct : null,
    });
  }

  // Thời tiết hiện tại và lượng mưa 24 giờ tới; lỗi mạng thì trả bản cũ trong bộ nhớ nếu có
  if (req.method === 'GET' && url.pathname === '/api/weather') {
    if (!weatherCfg) return sendJson(res, 200, { enabled: false });
    getWeather().then(
      data => sendJson(res, 200, { enabled: true, ...data }),
      e => {
        console.error('Loi lay thoi tiet:', e.message);
        if (weatherCache.data) sendJson(res, 200, { enabled: true, stale: true, ...weatherCache.data });
        else sendJson(res, 502, { enabled: true, error: 'Khong lay duoc thoi tiet' });
      });
    return;
  }

  // Mô phỏng 5 ngày tới theo dự báo mưa: từng mốc 3 giờ (steps) và tóm tắt theo ngày (days)
  if (req.method === 'GET' && url.pathname === '/api/outlook') {
    if (!weatherCfg) return sendJson(res, 200, { enabled: false });
    getWeather().catch(() => null).then(() => {
      try {
        const o = getOutlook();
        sendJson(res, o ? 200 : 502, o ? { enabled: true, ...o } : { enabled: true, error: 'Chua lay duoc du bao thoi tiet' });
      } catch (e) { console.error('Loi mo phong:', e.message); sendJson(res, 500, { error: 'Loi mo phong' }); }
    });
    return;
  }
  // Tóm tắt 7 ngày gần nhất
  if (req.method === 'GET' && url.pathname === '/api/days') {
    return sendJson(res, 200, daySummaries());
  }

  // Toàn bộ bản tin của một ngày, ?date=YYYY-MM-DD
  if (req.method === 'GET' && url.pathname === '/api/day') {
    const date = url.searchParams.get('date') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return sendJson(res, 400, { error: 'date phai co dang YYYY-MM-DD' });
    return sendJson(res, 200, history.filter(r => dayKey(Date.parse(r.received_at)) === date));
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, url.pathname)) return;

  sendJson(res, 404, { error: 'khong tim thay' });
});

// File tĩnh trong public/ (dashboard, script trình duyệt, logo, icon, three.js). Chỉ đọc được file nằm trong public/.
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const STATIC_ALIAS = { '/': '/index.html', '/favicon.ico': '/logo.svg', '/apple-touch-icon.png': '/icons/apple-touch-icon.png' };
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(STATIC_ALIAS[pathname] || pathname); } catch { return false; }
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  const type = STATIC_TYPES[path.extname(file).toLowerCase()];
  if (!type || !file.startsWith(PUBLIC_DIR + path.sep) || rel.includes('\0')) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  // three.js trong vendor/ ít đổi nên cho trình duyệt giữ 7 ngày. File khác (kể cả logo, icon) luôn hỏi lại:
  // chưa đổi thì trả 304 rỗng (nhanh), vừa sửa thì trình duyệt thấy bản mới ngay mà không cần xoá bộ nhớ đệm.
  const cache = rel.startsWith('/vendor/') ? 'public, max-age=604800' : 'no-cache';
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': cache }); res.end(); return true; }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': cache, ETag: etag });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

// Lắng nghe 0.0.0.0 để ESP32 trong mạng LAN gửi tới được
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Dang nghe cong ${PORT}. Dashboard: http://localhost:${PORT}`);
  console.log(`Da nap ${history.length} ban tin cua ${KEEP_DAYS} ngay gan nhat tu ${path.basename(DATA_FILE)}`);
});
