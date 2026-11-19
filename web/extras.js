// Tính năng bổ sung cho server.js, tách riêng để không đụng vào code nhận dữ liệu cũ:
//   /api/config, /api/series, /api/events, /api/health, /api/accuracy, /api/export.csv, /extras-client.js
//   gửi cảnh báo Telegram khi đổi mức / mất kết nối, và đo sai số dự báo so với thực tế.
// Mọi lỗi ở đây đều bị bắt lại, không làm hỏng việc nhận bản tin từ ESP32.
const fs = require('fs');
const path = require('path');

const LEVELS = ['normal', 'yellow', 'red'];
const LEVEL_VI = { normal: 'BÌNH THƯỜNG', yellow: 'CẢNH BÁO VÀNG', red: 'CẢNH BÁO ĐỎ' };
const GAP_MS = 20 * 1000;            // quá 20 giây không có bản tin coi là mất kết nối (khớp OFFLINE_MS của dashboard)
const OFFLINE_NOTIFY_MS = 60 * 1000; // mất kết nối quá 1 phút mới nhắn Telegram, tránh nhắn khi chỉ rớt 1-2 bản tin
const SERIES_MAX = 1200;             // số điểm tối đa trả cho biểu đồ
const ACC_KEEP = 2000;               // số lần so sánh dự báo gần nhất được giữ cho mỗi đại lượng × mốc
const ACC_EVERY_MS = 30 * 1000;      // ghi một dự báo mỗi 30 giây để đối chiếu sau
const ACC_TOL_MS = 15 * 1000;

const pad2 = n => String(n).padStart(2, '0');
const dayKey = v => { const d = new Date(v); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const rank = lv => Math.max(LEVELS.indexOf(lv), 0);
const levelOfVal = (v, y, r) => v >= r ? 'red' : v >= y ? 'yellow' : 'normal';

// Ngưỡng cảnh báo đọc thẳng từ firmware/config.h (chỉ đọc), để dashboard không phải sửa tay cho khớp.
// Không đọc được thì dùng giá trị mặc định bên dưới.
function readThresholds() {
  const out = { yellow_cm: 4, red_cm: 7, soil_yellow_pct: 70, soil_red_pct: 90, flow_yellow_lpm: 10, flow_red_lpm: 20, report_ms: 5000 };
  const names = {
    yellow_cm: ['YELLOW_CM'], red_cm: ['RED_CM'],
    soil_yellow_pct: ['SOIL_VANG_PCT', 'SOIL_YELLOW_PCT'], soil_red_pct: ['SOIL_DO_PCT', 'SOIL_RED_PCT'],
    flow_yellow_lpm: ['FLOW_VANG_LPM', 'FLOW_YELLOW_LPM'], flow_red_lpm: ['FLOW_DO_LPM', 'FLOW_RED_LPM'],
    report_ms: ['REPORT_INTERVAL_MS'],
  };
  try {
    const src = fs.readFileSync(path.join(__dirname, '..', 'firmware', 'config.h'), 'utf8');
    for (const [key, list] of Object.entries(names)) {
      for (const name of list) {
        const m = src.match(new RegExp(`\\b${name}\\s*=\\s*(-?[\\d.]+)`));
        if (m && isFinite(Number(m[1]))) { out[key] = Number(m[1]); break; }
      }
    }
    out.source = 'config.h';
  } catch { out.source = 'mac dinh'; }
  return out;
}

module.exports = function createExtras({ getHistory, getModel, forecastLatest, HORIZONS_S, sendJson }) {
  // settings.json (không đưa lên git), mọi mục đều tuỳ chọn:
  //   { "telegram": { "botToken": "...", "chatId": "..." }, "apiKey": "..." }
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8')) || {}; }
  catch { console.log('Chua co settings.json, tat canh bao Telegram (xem settings.example.json)'); }
  const tg = settings.telegram && settings.telegram.botToken && settings.telegram.chatId ? settings.telegram : null;

  function telegram(text) {
    if (!tg) return;
    fetch(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: tg.chatId, text }), signal: AbortSignal.timeout(8000),
    }).then(r => { if (!r.ok) console.error('Telegram tra', r.status); })
      .catch(e => console.error('Loi gui Telegram:', e.message));
  }

  // ---------- Cảnh báo Telegram ----------
  const h0 = getHistory();
  let prevLevel = h0.length ? h0[h0.length - 1].level : null;
  let lastSeen = h0.length ? Date.parse(h0[h0.length - 1].received_at) : 0;
  let offlineSent = true;   // lúc mới khởi động chưa có bản tin nào thì không báo mất kết nối
  const describe = r => `Mực nước ${r.h_nuoc_cm.toFixed(1)} cm · lưu lượng ${r.flow_lpm.toFixed(2)} L/phút · độ ẩm đất ${r.soil_pct.toFixed(1)} %`;

  function notifyOnRecord(rec) {
    if (!offlineSent) { /* đang online bình thường */ }
    else if (lastSeen && Date.now() - lastSeen > OFFLINE_NOTIFY_MS) telegram(`✅ Trạm đo lũ đã có lại kết nối.\n${describe(rec)}`);
    offlineSent = false;
    lastSeen = Date.now();
    if (prevLevel !== null && rec.level !== prevLevel) {
      const up = rank(rec.level) > rank(prevLevel);
      const icon = rec.level === 'red' ? '🔴' : rec.level === 'yellow' ? '🟡' : '🟢';
      telegram(`${icon} Trạm đo lũ: ${up ? 'TĂNG' : 'hạ'} mức ${LEVEL_VI[prevLevel]} → ${LEVEL_VI[rec.level]}\n${describe(rec)}`);
    }
    prevLevel = rec.level;
  }
  if (tg) {
    setInterval(() => {
      if (!offlineSent && lastSeen && Date.now() - lastSeen > OFFLINE_NOTIFY_MS) {
        offlineSent = true;
        telegram(`⚠️ Trạm đo lũ mất kết nối từ ${new Date(lastSeen).toLocaleTimeString('vi-VN')}.`);
      }
    }, 10000).unref();
  }

  // ---------- Sai số dự báo so với thực tế (tính trong bộ nhớ, từ lúc bật server) ----------
  const TARGETS = ['h_nuoc_cm', 'flow_lpm', 'soil_pct'];
  const acc = {};   // 'target|k' -> { err: [], base: [] }
  let pending = [], lastPendingAt = 0, accSince = null;

  function trackAccuracy(rec) {
    if (rec.event !== 'report') return;
    const now = Date.parse(rec.received_at);
    // Đối chiếu các dự báo đã tới hạn với bản tin vừa nhận
    pending = pending.filter(p => {
      HORIZONS_S.forEach((s, k) => {
        if (p.done[k]) return;
        const due = p.at + s * 1000;
        if (now < due - 3000) return;
        p.done[k] = true;
        if (now > due + ACC_TOL_MS) return;   // mất dữ liệu đúng lúc cần đối chiếu, bỏ qua
        for (const t of TARGETS) {
          const a = acc[`${t}|${k}`] || (acc[`${t}|${k}`] = { err: [], base: [] });
          a.err.push(Math.abs(p.pred[t][k] - rec[t]));
          a.base.push(Math.abs(p.cur[t] - rec[t]));
          if (a.err.length > ACC_KEEP) { a.err.shift(); a.base.shift(); }
        }
      });
      return p.done.includes(false);
    });
    if (now - lastPendingAt < ACC_EVERY_MS) return;
    const pred = forecastLatest(getModel(), getHistory().slice(-200));
    if (!pred) return;
    lastPendingAt = now;
    accSince = accSince || now;
    pending.push({ at: now, pred, cur: { h_nuoc_cm: rec.h_nuoc_cm, flow_lpm: rec.flow_lpm, soil_pct: rec.soil_pct }, done: HORIZONS_S.map(() => false) });
  }

  // Gọi sau mỗi bản tin hợp lệ. Không bao giờ ném lỗi ra ngoài.
  function onRecord(rec) {
    try { notifyOnRecord(rec); } catch (e) { console.error('Loi extras (thong bao):', e.message); }
    try { trackAccuracy(rec); } catch (e) { console.error('Loi extras (sai so du bao):', e.message); }
  }

  // ---------- Nhật ký các đợt cảnh báo ----------
  function events(limit) {
    const th = readThresholds();
    const out = [];
    let ep = null, prevT = 0;
    const close = () => { if (ep) { out.push(ep); ep = null; } };
    for (const r of getHistory()) {
      const t = Date.parse(r.received_at);
      if (ep && t - prevT > 60000) close();   // mất dữ liệu quá 1 phút thì coi như đợt cũ đã hết
      prevT = t;
      if (r.level === 'normal') { close(); continue; }
      if (!ep) ep = { start: r.received_at, end: r.received_at, level: 'normal', water: 'normal', flow: 'normal', soil: 'normal', h_max: 0, flow_max: 0, soil_max: 0 };
      const src = {
        water: r.water_level || levelOfVal(r.h_nuoc_cm, th.yellow_cm, th.red_cm),
        flow: r.flow_level || levelOfVal(r.flow_lpm, th.flow_yellow_lpm, th.flow_red_lpm),
        soil: r.soil_level || levelOfVal(r.soil_pct, th.soil_yellow_pct, th.soil_red_pct),
      };
      ep.end = r.received_at;
      if (rank(r.level) > rank(ep.level)) ep.level = r.level;
      for (const k of ['water', 'flow', 'soil']) if (rank(src[k]) > rank(ep[k])) ep[k] = src[k];
      ep.h_max = Math.max(ep.h_max, r.h_nuoc_cm);
      ep.flow_max = Math.max(ep.flow_max, r.flow_lpm);
      ep.soil_max = Math.max(ep.soil_max, r.soil_pct);
    }
    if (ep) { ep.ongoing = Date.now() - Date.parse(ep.end) < GAP_MS; out.push(ep); }
    const res = out.reverse().slice(0, limit);
    // Đánh dấu đợt cảnh báo trùng với dấu hiệu cảm biến bất thường (anomaly.js), để biết đâu có thể là cảnh báo giả
    if (suspectFn) for (const e of res) { try { e.sensor_notes = suspectFn(Date.parse(e.start), Date.parse(e.end)); } catch {} }
    return res;
  }
  let suspectFn = null;   // (startMs, endMs) -> [mô tả bất thường]; server.js gắn vào

  // ---------- Tình trạng trạm trong 24 giờ gần nhất ----------
  function health() {
    const hist = getHistory(), now = Date.now(), from = now - 24 * 3600 * 1000;
    let i = hist.length;
    while (i > 0 && Date.parse(hist[i - 1].received_at) >= from) i--;
    const recs = hist.slice(i);
    if (!recs.length) return { count: 0 };
    const t = recs.map(r => Date.parse(r.received_at));
    let gaps = 0, downMs = 0, reboots = 0, reports = 0, sumStep = 0, steps = 0;
    for (let k = 0; k < recs.length; k++) {
      if (recs[k].event === 'report') reports++;
      if (k === 0) continue;
      const dt = t[k] - t[k - 1];
      if (dt > GAP_MS) { gaps++; downMs += dt; } else if (recs[k].event === 'report') { sumStep += dt; steps++; }
      if (recs[k].total_l < recs[k - 1].total_l) reboots++;   // total_l về 0 khi ESP32 khởi động lại
    }
    const tail = now - t[t.length - 1];
    const online = tail <= GAP_MS;
    if (!online) { gaps++; downMs += tail; }
    const span = now - t[0];
    return {
      count: recs.length, reports, online, first: recs[0].received_at, last: recs[recs.length - 1].received_at,
      span_min: span / 60000, uptime_pct: span > 0 ? Math.max(0, 1 - downMs / span) * 100 : 100,
      gaps, down_min: downMs / 60000, reboots, avg_step_s: steps ? sumStep / steps / 1000 : null,
    };
  }

  function accuracy() {
    const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
    const items = [];
    TARGETS.forEach(t => HORIZONS_S.forEach((s, k) => {
      const a = acc[`${t}|${k}`];
      items.push({ target: t, horizon_min: s / 60, n: a ? a.err.length : 0, mae: a ? mean(a.err) : null, base: a ? mean(a.base) : null });
    }));
    return { since: accSince, items };
  }

  // ---------- Dữ liệu cho biểu đồ theo khoảng thời gian, đã lấy thưa ----------
  function series(minutes) {
    const hist = getHistory();
    if (!hist.length) return [];
    const from = Date.parse(hist[hist.length - 1].received_at) - minutes * 60000;
    let i = hist.length;
    while (i > 0 && Date.parse(hist[i - 1].received_at) >= from) i--;
    const recs = hist.slice(i);
    const step = Math.ceil(recs.length / SERIES_MAX);
    if (step <= 1) return recs;
    // Mỗi nhóm `step` bản tin giữ lại bản tin có mực nước cao nhất, để không làm mất đỉnh lũ
    const out = [];
    for (let k = 0; k < recs.length; k += step) {
      let best = recs[k];
      for (let j = k + 1; j < Math.min(k + step, recs.length); j++) if (recs[j].h_nuoc_cm > best.h_nuoc_cm) best = recs[j];
      out.push(best);
    }
    if (out[out.length - 1] !== recs[recs.length - 1]) out.push(recs[recs.length - 1]);
    return out;
  }

  function csv(date) {
    const cols = ['received_at', 'event', 'level', 'water_level', 'flow_level', 'soil_level', 'h_nuoc_cm', 'd_loc_cm', 'h_tram_cm', 'flow_lpm', 'total_l', 'soil_pct'];
    const rows = getHistory().filter(r => !date || dayKey(Date.parse(r.received_at)) === date);
    const lines = [['gio_dia_phuong', ...cols].join(',')];
    for (const r of rows) {
      const d = new Date(r.received_at);
      const local = `${dayKey(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
      lines.push([local, ...cols.map(c => r[c] === undefined ? '' : r[c])].join(','));
    }
    return '﻿' + lines.join('\r\n') + '\r\n';   // BOM để Excel đọc đúng UTF-8
  }

  // Trả true nếu đã xử lý request. Lỗi bất ngờ thì trả false để server.js xử lý như cũ.
  function handle(req, res, url) {
    try {
      // Khoá tuỳ chọn cho POST /flood: chỉ bật khi settings.json có "apiKey" (ESP32 khi đó phải gửi header X-Api-Key)
      if (req.method === 'POST' && url.pathname === '/flood' && settings.apiKey) {
        if (req.headers['x-api-key'] === settings.apiKey) return false;
        sendJson(res, 401, { error: 'sai hoac thieu X-Api-Key' });
        return true;
      }
      if (req.method !== 'GET') return false;
      switch (url.pathname) {
        case '/api/config': sendJson(res, 200, readThresholds()); return true;
        case '/api/series': {
          const minutes = Math.min(Math.max(parseInt(url.searchParams.get('minutes')) || 60, 1), 7 * 1440);
          sendJson(res, 200, series(minutes)); return true;
        }
        case '/api/events': {
          const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 30, 1), 200);
          sendJson(res, 200, events(limit)); return true;
        }
        case '/api/health': sendJson(res, 200, health()); return true;
        case '/api/accuracy': sendJson(res, 200, accuracy()); return true;
        case '/api/export.csv': {
          const date = url.searchParams.get('date') || '';
          if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { sendJson(res, 400, { error: 'date phai co dang YYYY-MM-DD' }); return true; }
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="tram-do-lu-${date || '7-ngay'}.csv"` });
          res.end(csv(date)); return true;
        }
        case '/extras-client.js':
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
          fs.createReadStream(path.join(__dirname, 'extras-client.js')).pipe(res); return true;
      }
    } catch (e) { console.error('Loi extras:', e.message); }
    return false;
  }

  return { handle, onRecord, events, health, accuracy, setSuspect: fn => { suspectFn = fn; } };
};
module.exports.readThresholds = readThresholds;
