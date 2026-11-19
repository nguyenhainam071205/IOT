// Thông báo qua email: đổi mức cảnh báo, mất / có lại kết nối, báo cáo cuối ngày. Nội dung có đoạn giải thích do AI viết
// (nếu đã gắn API key), AI lỗi thì vẫn gửi phần số liệu. Cấu hình trong settings.json → "email":
//   { "host": "smtp.gmail.com", "port": 465, "user": "ban@gmail.com", "pass": "mat khau ung dung",
//     "to": ["nguoi.nhan@gmail.com"], "alerts": true, "offline": true, "daily": true, "dailyAt": "21:00", "useAi": true }
//   GET  /api/email/config    cấu hình (mật khẩu chỉ hiện 4 ký tự cuối) + nhật ký gửi gần đây
//   POST /api/email/config    lưu cấu hình                        (chỉ quản trị)
//   POST /api/email/test      gửi email thử                       (chỉ quản trị)
//   POST /api/email/report    gửi báo cáo hôm nay ngay            (chỉ quản trị)
//   GET  /api/email/preview?type=report|alert   xem trước nội dung email, không gửi   (chỉ quản trị)
//   GET  /email-client.js
const fs = require('fs');
const path = require('path');
const os = require('os');
const { sendMail, isEmail } = require('./mailer');
const { readSettings, writeSettings, isLocal, isAdmin, forbidden, readBody } = require('./settings-store');

const LEVELS = ['normal', 'yellow', 'red'];
const LEVEL_VI = { normal: 'BÌNH THƯỜNG', yellow: 'CẢNH BÁO VÀNG', red: 'CẢNH BÁO ĐỎ' };
const LEVEL_COLOR = { normal: '#15803d', yellow: '#b7791f', red: '#dc2626' };
const ICON = { normal: '🟢', yellow: '🟡', red: '🔴' };
const COOLDOWN_MS = 10 * 60 * 1000;       // mức nhảy lên xuống liên tục: tối đa 1 email / 10 phút (lên đỏ thì gửi ngay)
const OFFLINE_MS = 60 * 1000;             // mất bản tin quá 1 phút mới báo mất kết nối
const ALERT_DELAY_MS = 20 * 1000;         // chờ trước khi soạn email đổi mức (để kịp nhận ra gai nhiễu)
const DEFAULTS = { host: 'smtp.gmail.com', port: 465, user: '', pass: '', fromName: 'Trạm đo lũ', to: [], alerts: true, offline: true, daily: true, dailyAt: '21:00', useAi: true, dashboardUrl: '' };

const rank = lv => Math.max(LEVELS.indexOf(lv), 0);
const pad2 = n => String(n).padStart(2, '0');
const dayKey = v => { const d = new Date(v); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const hhmm = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const fmtTime = v => new Date(v).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (v, d = 1) => (typeof v === 'number' && isFinite(v) ? v.toFixed(d).replace('.', ',') : '–');

function emailConfig(s = readSettings()) {
  const e = { ...DEFAULTS, ...(s.email || {}) };
  e.to = (Array.isArray(e.to) ? e.to : []).filter(isEmail);
  if (!e.to.length && isEmail(e.user)) e.to = [e.user];   // chưa nhập người nhận thì gửi cho chính mình
  return e;
}
const isReady = e => !!(e.host && e.user && e.pass && e.to.length);

function lanUrl(port) {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return `http://${a.address}:${port}`;
  }
  return `http://localhost:${port}`;
}

// Đoạn văn AI viết (có thể có **đậm**, gạch đầu dòng) → HTML đơn giản / chữ thường
const aiHtml = t => esc(t).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/^\s*[-*•]\s+/gm, '• ').replace(/\n/g, '<br>');
const aiText = t => t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^\s*[-*•]\s+/gm, '• ');

// Khung email HTML: thanh màu theo mức, bảng số liệu, đoạn AI, nút mở dashboard. Chỉ dùng style inline cho hợp mọi ứng dụng mail.
function page({ color, title, subtitle, rows = [], blocks = [], ai, link }) {
  const tr = rows.map(([k, v, c]) => `<tr><td style="padding:8px 0;color:#5b6573;border-bottom:1px solid #eef0f3">${esc(k)}</td>
    <td style="padding:8px 0;text-align:right;font-weight:600;border-bottom:1px solid #eef0f3;${c ? `color:${c}` : ''}">${v}</td></tr>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f0f2f5;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#111827">
<div style="max-width:600px;margin:0 auto;padding:16px">
<div style="background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e4e7ec">
<div style="background:${color};color:#fff;padding:20px 24px"><div style="font-size:13px;opacity:.9">Trạm đo lũ ESP32</div>
<div style="font-size:22px;font-weight:700;margin-top:4px">${esc(title)}</div>${subtitle ? `<div style="font-size:14px;margin-top:6px;opacity:.95">${esc(subtitle)}</div>` : ''}</div>
<div style="padding:20px 24px">
${ai ? `<div style="background:#f6f7f9;border-left:4px solid ${color};border-radius:8px;padding:12px 16px;margin-bottom:16px;line-height:1.6"><div style="font-size:12px;color:#5b6573;margin-bottom:4px">Nhận xét của trợ lý AI</div>${aiHtml(ai)}</div>` : ''}
${tr ? `<table style="width:100%;border-collapse:collapse;font-size:15px">${tr}</table>` : ''}
${blocks.join('')}
${link ? `<div style="margin-top:20px"><a href="${esc(link)}" style="display:inline-block;background:#1d6fe8;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Mở dashboard</a></div>` : ''}
</div></div>
<div style="font-size:12px;color:#5b6573;text-align:center;padding:12px">Email tự động từ server trạm đo lũ. Đây là mô hình thí nghiệm, không thay thế cảnh báo chính thức.</div>
</div></body></html>`;
}
const section = (title, inner) => `<div style="margin-top:20px"><div style="font-weight:700;margin-bottom:8px">${esc(title)}</div>${inner}</div>`;
const textRows = rows => rows.map(([k, v]) => `${k}: ${String(v).replace(/<[^>]+>/g, '')}`).join('\n');

const { overlapping, summarize } = require('./anomaly');

module.exports = function createEmail({ getHistory, readThresholds, getOutlook, getAnomalies, daySummaries, extras, ai, sendJson, port }) {
  const log = [];   // 20 lần gửi gần nhất, để xem trên trang Cài đặt
  const dashUrl = () => emailConfig().dashboardUrl || lanUrl(port);

  async function deliver(type, subject, text, html, cfg = emailConfig()) {
    const entry = { at: Date.now(), type, subject, ok: false };
    log.unshift(entry); log.length = Math.min(log.length, 20);
    try {
      await sendMail(cfg, { from: cfg.user, fromName: cfg.fromName, to: cfg.to, subject, text, html });
      entry.ok = true;
      console.log(`Da gui email (${type}) toi ${cfg.to.length} nguoi nhan`);
    } catch (e) {
      entry.error = e.message;
      console.error(`Loi gui email (${type}):`, e.message);
      throw e;
    }
  }
  const aiOrNull = (cfg, instruction) => (cfg.useAi && ai ? ai.complete(instruction) : Promise.resolve(null));

  // ---------- Email đổi mức cảnh báo ----------
  const srcRows = r => {
    const th = readThresholds();
    const lv = (v, y, red) => (v >= red ? 'red' : v >= y ? 'yellow' : 'normal');
    const water = r.water_level || lv(r.h_nuoc_cm, th.yellow_cm, th.red_cm);
    const flow = r.flow_level || lv(r.flow_lpm, th.flow_yellow_lpm, th.flow_red_lpm);
    const soil = r.soil_level || lv(r.soil_pct, th.soil_yellow_pct, th.soil_red_pct);
    const rows = [
      ['Mực nước', `${n(r.h_nuoc_cm)} cm (vàng ${th.yellow_cm}, đỏ ${th.red_cm})`, LEVEL_COLOR[water]],
      ['Lưu lượng', `${n(r.flow_lpm, 2)} L/phút (vàng ${th.flow_yellow_lpm}, đỏ ${th.flow_red_lpm})`, LEVEL_COLOR[flow]],
      ['Độ ẩm đất', `${n(r.soil_pct)} % (vàng ${th.soil_yellow_pct}, đỏ ${th.soil_red_pct})`, LEVEL_COLOR[soil]],
    ];
    if (r.flash_level && r.flash_level !== 'normal') rows.push(['Nguy cơ lũ quét', LEVEL_VI[r.flash_level], LEVEL_COLOR[r.flash_level]]);
    rows.push(['Thời điểm', fmtTime(r.received_at)]);
    return rows;
  };
  async function buildAlert(from, rec, cfg) {
    const up = rank(rec.level) > rank(from);
    // Dấu hiệu cảm biến bất thường trong 2 phút trước bản tin này: có thể là cảnh báo giả
    const t = Date.parse(rec.received_at);
    const sus = up && getAnomalies ? overlapping(getAnomalies(), t - 120000, Date.now()) : [];
    const subject = `${ICON[rec.level]} [Trạm đo lũ] ${up ? '' : 'Hạ mức: '}${LEVEL_VI[rec.level]} – mực nước ${n(rec.h_nuoc_cm)} cm${sus.length ? ' (nghi do cảm biến)' : ''}`;
    const ai = await aiOrNull(cfg, `Mức cảnh báo của trạm vừa ${up ? 'TĂNG' : 'giảm'} từ ${LEVEL_VI[from]} sang ${LEVEL_VI[rec.level]}. ` +
      'Viết 2 đến 4 câu tiếng Việt cho email gửi người vận hành: nguồn nào gây ra (mực nước, lưu lượng hay độ ẩm đất), xu hướng 30 phút gần nhất, việc nên làm ngay. ' +
      'Nếu số liệu có dấu hiệu nhiễu hoặc cảm biến lỗi (nhảy vọt rồi về ngay, mâu thuẫn giữa các cảm biến) thì nói rõ có thể là cảnh báo giả. Không tiêu đề, không markdown.');
    const rows = srcRows(rec);
    const sub = `${LEVEL_VI[from]} → ${LEVEL_VI[rec.level]}`;
    const susText = sus.length ? `Có thể là cảnh báo giả: ${sus.map(a => `${a.label} (${a.detail})`).join('; ')}. Gợi ý kiểm tra: ${[...new Set(sus.map(a => a.hint))].join(' ')}` : '';
    const susHtml = sus.length ? [`<div style="margin-top:16px;padding:12px 16px;border-radius:8px;background:#fff7e6;border:1px solid #f0c36d;line-height:1.6">
      <b>⚠ Có thể là cảnh báo giả do cảm biến</b><ul style="margin:6px 0 0;padding-left:20px">${sus.map(a => `<li>${esc(a.label)}: ${esc(a.detail)}</li>`).join('')}</ul>
      <div style="margin-top:6px;color:#5b6573">${esc([...new Set(sus.map(a => a.hint))].join(' '))}</div></div>`] : [];
    return {
      subject,
      html: page({ color: LEVEL_COLOR[rec.level], title: LEVEL_VI[rec.level], subtitle: sub, rows, ai, link: dashUrl(), blocks: susHtml }),
      text: `${sub}\n\n${susText ? susText + '\n\n' : ''}${ai ? aiText(ai) + '\n\n' : ''}${textRows(rows)}\n\nDashboard: ${dashUrl()}`,
    };
  }

  // ---------- Báo cáo cuối ngày ----------
  async function buildReport(date, cfg) {
    const d = (daySummaries().find(x => x.date === date)) || { count: 0 };
    const evs = extras.events(200).filter(e => dayKey(e.start) === date).reverse();
    const h = extras.health();
    const tomorrow = dayKey(new Date(new Date(date + 'T12:00:00').getTime() + 86400000));
    const o = getOutlook && getOutlook();
    const t = o && o.days.find(x => x.date === tomorrow);
    const ai = await aiOrNull(cfg, `Viết nhận xét cuối ngày ${date} cho người vận hành trạm, 3 đến 5 câu tiếng Việt: diễn biến chính trong ngày, ` +
      'các đợt cảnh báo và nguyên nhân có khả năng (kể cả khả năng cảm biến nhiễu), độ ổn định kết nối, điều cần chú ý ngày mai theo thời tiết và mô phỏng. Không tiêu đề, không markdown.');
    const rows = d.count ? [
      ['Mức cao nhất trong ngày', LEVEL_VI[d.max_level], LEVEL_COLOR[d.max_level]],
      ['Mực nước', `thấp nhất ${n(d.h_min)} · cao nhất ${n(d.h_max)} · TB ${n(d.h_avg)} cm`],
      ['Lưu lượng cao nhất', `${n(d.flow_max, 2)} L/phút`],
      ['Lượng nước chảy qua', `${n(d.litres, 2)} L`],
      ['Độ ẩm đất trung bình', `${n(d.soil_avg)} %`],
      ['Số bản tin', `${d.count} · ${d.alerts} bản tin cảnh báo`],
    ] : [['Số bản tin', 'Không nhận được bản tin nào trong ngày', LEVEL_COLOR.yellow]];
    if (h.count) rows.push(['Kết nối 24 giờ qua', `${h.online ? 'đang hoạt động' : 'MẤT KẾT NỐI'} · thời gian hoạt động ${n(h.uptime_pct)} % · ${h.gaps} lần mất kết nối · ${h.reboots} lần khởi động lại`, h.online ? null : LEVEL_COLOR.red]);
    // Cảm biến bất thường trong ngày
    const dayStart = new Date(date + 'T00:00:00').getTime();
    const dayAnoms = getAnomalies ? overlapping(getAnomalies(), dayStart, dayStart + 86400000 - 1) : [];
    const sens = summarize(dayAnoms);
    const sensBad = Object.values(sens).filter(s => s.trang_thai !== 'binh_thuong');
    const sensHtml = sensBad.length
      ? `<ul style="margin:0;padding-left:20px;line-height:1.6">${sensBad.map(s => `<li><b>${esc(s.ten)}</b> (${s.so_lan} lần): ${esc(s.loai.join('; '))}</li>`).join('')}</ul>`
      : '<div style="color:#5b6573">Không thấy dấu hiệu cảm biến bất thường.</div>';
    const evHtml = evs.length
      ? `<table style="width:100%;border-collapse:collapse;font-size:14px">${evs.map(e => `<tr>
          <td style="padding:6px 0;border-bottom:1px solid #eef0f3">${hhmm(new Date(e.start))}–${hhmm(new Date(e.end))}${e.sensor_notes && e.sensor_notes.length ? '<br><span style="color:#b7791f;font-size:12px">nghi do cảm biến</span>' : ''}</td>
          <td style="padding:6px 0;border-bottom:1px solid #eef0f3;color:${LEVEL_COLOR[e.level]};font-weight:600">${LEVEL_VI[e.level]}</td>
          <td style="padding:6px 0;border-bottom:1px solid #eef0f3;text-align:right">H ${n(e.h_max)} cm · Q ${n(e.flow_max, 1)} L/p · W ${n(e.soil_max, 0)} %</td></tr>`).join('')}</table>`
      : '<div style="color:#5b6573">Không có đợt cảnh báo nào.</div>';
    const tmHtml = t
      ? `<div style="line-height:1.6">Mưa dự báo <b>${n(t.rain_mm)} mm</b> (khả năng ${Math.round(t.pop_max * 100)} %). Nếu mưa như dự báo đổ vào mô hình: độ ẩm đất tới ${n(t.soil_max, 0)} %, mực nước tới ${n(t.h_max)} cm, mức <b style="color:${LEVEL_COLOR[t.level]}">${LEVEL_VI[t.level]}</b>.</div>`
      : '<div style="color:#5b6573">Chưa có dự báo thời tiết.</div>';
    const subject = `${ICON[d.max_level || 'normal']} [Trạm đo lũ] Báo cáo ngày ${date.split('-').reverse().join('/')}`;
    return {
      subject,
      html: page({ color: LEVEL_COLOR[d.max_level || 'normal'], title: `Báo cáo ngày ${date.split('-').reverse().join('/')}`,
        subtitle: d.count ? `Mức cao nhất: ${LEVEL_VI[d.max_level]} · ${evs.length} đợt cảnh báo` : 'Không có dữ liệu trong ngày',
        rows, ai, link: dashUrl(), blocks: [section(`Các đợt cảnh báo (${evs.length})`, evHtml), section('Cảm biến', sensHtml), section('Ngày mai (mô phỏng theo dự báo mưa)', tmHtml)] }),
      text: `${ai ? aiText(ai) + '\n\n' : ''}${textRows(rows)}\n\nCác đợt cảnh báo: ${evs.length}\n` +
        evs.map(e => `- ${hhmm(new Date(e.start))}-${hhmm(new Date(e.end))} ${LEVEL_VI[e.level]} H ${n(e.h_max)} cm Q ${n(e.flow_max)} L/p`).join('\n') +
        `\n\nDashboard: ${dashUrl()}`,
    };
  }

  // ---------- Theo dõi bản tin: đổi mức, mất / có lại kết nối ----------
  const h0 = getHistory();
  let lastLevel = h0.length ? h0[h0.length - 1].level : null;
  let lastAlertLevel = lastLevel, lastAlertAt = 0, pendingTimer = null;
  let lastSeen = h0.length ? Date.parse(h0[h0.length - 1].received_at) : 0;
  let offlineSent = true;   // lúc mới khởi động không báo mất kết nối

  function sendAlert(rec) {
    const cfg = emailConfig();
    if (!isReady(cfg) || !cfg.alerts) return;
    const from = lastAlertLevel;
    lastAlertAt = Date.now(); lastAlertLevel = rec.level;
    // Chờ 20 giây rồi mới soạn: gai nhiễu chỉ nhận ra được khi số đo đã về lại (anomaly.js), để email ghi đúng "nghi do cảm biến"
    setTimeout(() => {
      buildAlert(from, rec, cfg).then(m => deliver('canh-bao', m.subject, m.text, m.html, cfg)).catch(() => {});
    }, ALERT_DELAY_MS).unref();
  }
  function onLevelChange(rec) {
    const since = Date.now() - lastAlertAt;
    const upToRed = rec.level === 'red' && lastAlertLevel !== 'red';
    if (upToRed || since >= COOLDOWN_MS) { clearTimeout(pendingTimer); pendingTimer = null; sendAlert(rec); }
    else if (!pendingTimer) {
      // Hết thời gian chờ mà mức hiện tại vẫn khác mức đã báo thì báo một lần
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        const h = getHistory(), cur = h[h.length - 1];
        if (cur && cur.level !== lastAlertLevel) sendAlert(cur);
      }, COOLDOWN_MS - since);
      pendingTimer.unref();
    }
  }
  function onRecord(rec) {
    try {
      const cfg = emailConfig();
      if (offlineSent && lastSeen && Date.now() - lastSeen > OFFLINE_MS && isReady(cfg) && cfg.offline) {
        const rows = srcRows(rec);
        deliver('co-lai-ket-noi', '✅ [Trạm đo lũ] Đã có lại kết nối', `Trạm gửi lại dữ liệu sau khi mất kết nối từ ${fmtTime(lastSeen)}.\n\n${textRows(rows)}`,
          page({ color: LEVEL_COLOR.normal, title: 'Đã có lại kết nối', subtitle: `Mất kết nối từ ${fmtTime(lastSeen)}`, rows, link: dashUrl() }), cfg).catch(() => {});
      }
      offlineSent = false;
      lastSeen = Date.now();
      if (lastLevel !== null && rec.level !== lastLevel) onLevelChange(rec);
      lastLevel = rec.level;
    } catch (e) { console.error('Loi email (ban tin):', e.message); }
  }
  setInterval(() => {
    if (offlineSent || !lastSeen || Date.now() - lastSeen <= OFFLINE_MS) return;
    offlineSent = true;
    const cfg = emailConfig();
    if (!isReady(cfg) || !cfg.offline) return;
    const msg = `Không nhận được bản tin từ ESP32 kể từ ${fmtTime(lastSeen)}. Kiểm tra nguồn điện, WiFi và địa chỉ server của trạm.`;
    deliver('mat-ket-noi', '⚠️ [Trạm đo lũ] Mất kết nối với trạm', msg,
      page({ color: '#5b6573', title: 'Mất kết nối với trạm', subtitle: `Bản tin cuối lúc ${fmtTime(lastSeen)}`, blocks: [`<div style="line-height:1.6">${esc(msg)}</div>`], link: dashUrl() }), cfg).catch(() => {});
  }, 10000).unref();

  // ---------- Báo cáo cuối ngày theo giờ dailyAt ----------
  // Bật server sau giờ gửi thì không gửi bù báo cáo hôm đó
  let lastDaily = hhmm(new Date()) >= emailConfig().dailyAt ? dayKey(Date.now()) : null;
  setInterval(() => {
    const cfg = emailConfig(), now = new Date(), today = dayKey(now);
    if (!isReady(cfg) || !cfg.daily || lastDaily === today || hhmm(now) < cfg.dailyAt) return;
    lastDaily = today;
    buildReport(today, cfg).then(m => deliver('bao-cao-ngay', m.subject, m.text, m.html, cfg)).catch(() => {});
  }, 30000).unref();

  // ---------- API cho trang Cài đặt ----------
  function publicConfig(req) {
    const s = readSettings(), e = emailConfig(s);
    const saved = s.email || {};
    return {
      host: e.host, port: e.port, user: e.user, hasPass: !!e.pass, passHint: e.pass ? '…' + String(e.pass).replace(/\s+/g, '').slice(-4) : '',
      to: Array.isArray(saved.to) ? saved.to : [], alerts: e.alerts, offline: e.offline, daily: e.daily, dailyAt: e.dailyAt, useAi: e.useAi,
      dashboardUrl: saved.dashboardUrl || '', dashboardDefault: lanUrl(port),
      ready: isReady(e), canEdit: isAdmin(req, s), local: isLocal(req), passwordSet: !!s.adminPassword, log,
    };
  }
  function parse(b) {
    const host = String(b.host || '').trim(), user = String(b.user || '').trim(), pass = String(b.pass || '');
    const port = Number(b.port);
    if (!/^[a-z0-9.-]{1,253}$/i.test(host)) return { error: 'Máy chủ SMTP không hợp lệ' };
    if (![465, 587, 25, 2525].includes(port)) return { error: 'Cổng SMTP phải là 465 hoặc 587' };
    if (user && !isEmail(user)) return { error: 'Email gửi không hợp lệ' };
    if (pass.length > 200 || /[\r\n]/.test(pass)) return { error: 'Mật khẩu không hợp lệ' };
    const to = (Array.isArray(b.to) ? b.to : String(b.to || '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(Boolean);
    if (to.length > 20) return { error: 'Tối đa 20 người nhận' };
    const bad = to.find(x => !isEmail(x));
    if (bad) return { error: `Địa chỉ nhận không hợp lệ: ${bad}` };
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.dailyAt || '')) return { error: 'Giờ gửi báo cáo phải dạng HH:MM' };
    const dashboardUrl = String(b.dashboardUrl || '').trim();
    if (dashboardUrl && !/^https?:\/\/[^\s"<>]{1,200}$/.test(dashboardUrl)) return { error: 'Địa chỉ dashboard phải bắt đầu bằng http:// hoặc https://' };
    return { host, port, user, pass, to, dailyAt: b.dailyAt, dashboardUrl, alerts: !!b.alerts, offline: !!b.offline, daily: !!b.daily, useAi: !!b.useAi, clearPass: !!b.clearPass };
  }
  async function admin(req, res) {
    const s = readSettings();
    if (!isAdmin(req, s)) { sendJson(res, 403, { error: forbidden(s) }); return null; }
    try { return await readBody(req, 16 * 1024); } catch (e) { sendJson(res, e.code || 400, { error: e.message }); return null; }
  }
  async function saveConfig(req, res) {
    const b = await admin(req, res); if (!b) return;
    const c = parse(b);
    if (c.error) return sendJson(res, 400, { error: c.error });
    const s = readSettings(), old = s.email || {};
    const { clearPass, pass, ...rest } = c;
    s.email = { ...old, ...rest, pass: clearPass ? '' : pass.trim() ? pass.trim() : old.pass || '' };
    if (!s.email.dashboardUrl) delete s.email.dashboardUrl;
    try { writeSettings(s); } catch (e) { return sendJson(res, 500, { error: 'Không ghi được settings.json: ' + e.message }); }
    if (c.dailyAt <= hhmm(new Date())) lastDaily = dayKey(Date.now());   // đổi sang giờ đã qua thì từ mai mới gửi
    console.log('Da luu cau hinh email');
    sendJson(res, 200, publicConfig(req));
  }
  async function test(req, res) {
    if (!(await admin(req, res))) return;
    const cfg = emailConfig();
    if (!isReady(cfg)) return sendJson(res, 400, { error: 'Chưa đủ cấu hình: cần máy chủ, email gửi, mật khẩu ứng dụng' });
    const rows = [['Máy chủ', `${esc(cfg.host)}:${cfg.port}`], ['Người nhận', esc(cfg.to.join(', '))], ['Gửi lúc', fmtTime(Date.now())]];
    try {
      await deliver('thu', '✅ [Trạm đo lũ] Email thử', `Cấu hình email đã hoạt động.\n\n${textRows(rows)}`,
        page({ color: '#1d6fe8', title: 'Email thử thành công', subtitle: 'Cấu hình email của server trạm đo lũ đã hoạt động', rows, link: dashUrl() }), cfg);
      sendJson(res, 200, { ok: true, to: cfg.to });
    } catch (e) { sendJson(res, 502, { error: e.message }); }
  }
  async function reportNow(req, res) {
    if (!(await admin(req, res))) return;
    const cfg = emailConfig();
    if (!isReady(cfg)) return sendJson(res, 400, { error: 'Chưa đủ cấu hình email' });
    try {
      const m = await buildReport(dayKey(Date.now()), cfg);
      await deliver('bao-cao-ngay', m.subject, m.text, m.html, cfg);
      sendJson(res, 200, { ok: true, to: cfg.to });
    } catch (e) { sendJson(res, 502, { error: e.message }); }
  }
  async function preview(req, res, url) {
    const s = readSettings();
    if (!isAdmin(req, s)) return sendJson(res, 403, { error: forbidden(s) });
    const cfg = emailConfig(s), h = getHistory();
    let m;
    if (url.searchParams.get('type') === 'alert') {
      const cur = h[h.length - 1];
      if (!cur) return sendJson(res, 400, { error: 'Chưa có bản tin nào để làm mẫu' });
      m = await buildAlert(cur.level === 'red' ? 'yellow' : 'normal', { ...cur, level: cur.level === 'normal' ? 'yellow' : cur.level }, cfg);
    } else m = await buildReport(dayKey(Date.now()), cfg);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(m.html.replace('<body', `<body data-subject="${esc(m.subject)}"`).replace('<div style="max-width:600px;margin:0 auto;padding:16px">',
      `<div style="max-width:600px;margin:0 auto;padding:16px"><div style="font:14px Segoe UI,Arial;color:#5b6573;margin-bottom:8px">Xem trước (chưa gửi) · Tiêu đề: <b>${esc(m.subject)}</b></div>`));
  }

  function handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith('/api/email/') && p !== '/email-client.js') return false;
    const run = fn => fn(req, res, url).catch(e => { console.error('Loi email:', e.message); if (!res.headersSent) sendJson(res, 500, { error: 'Lỗi máy chủ' }); });
    if (req.method === 'GET' && p === '/email-client.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      fs.createReadStream(path.join(__dirname, 'email-client.js')).pipe(res);
    } else if (req.method === 'GET' && p === '/api/email/config') sendJson(res, 200, publicConfig(req));
    else if (req.method === 'POST' && p === '/api/email/config') run(saveConfig);
    else if (req.method === 'POST' && p === '/api/email/test') run(test);
    else if (req.method === 'POST' && p === '/api/email/report') run(reportNow);
    else if (req.method === 'GET' && p === '/api/email/preview') run(preview);
    else sendJson(res, 404, { error: 'khong tim thay' });
    return true;
  }

  const c = emailConfig();
  console.log(isReady(c) ? `Thong bao email: gui toi ${c.to.length} nguoi nhan, bao cao luc ${c.dailyAt}` : 'Chua cau hinh email, vao trang Cai dat tren dashboard de gan');
  return { handle, onRecord };
};
