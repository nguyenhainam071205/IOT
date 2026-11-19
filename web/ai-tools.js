// Công cụ tra cứu cho trợ lý AI (function calling). AI tự quyết định gọi công cụ nào; server chạy và trả kết quả JSON.
// Tất cả chỉ ĐỌC dữ liệu, không sửa gì. Thời gian theo giờ máy chạy server, dạng "YYYY-MM-DD HH:MM".
const archive = require('./archive');
const anomaly = require('./anomaly');

const MAX_RANGE_DAYS = 31;
const MAX_POINTS = 200;
const LEVELS = ['normal', 'yellow', 'red'];
const pad2 = n => String(n).padStart(2, '0');
const local = v => { const d = new Date(v); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const r2 = v => Math.round(v * 100) / 100;
const maxLv = (a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a);

const RANGE = {
  tu: { type: 'string', description: 'Thời điểm bắt đầu, giờ máy chủ, dạng "YYYY-MM-DD HH:MM" (hoặc "YYYY-MM-DD" = từ 00:00)' },
  den: { type: 'string', description: 'Thời điểm kết thúc, dạng "YYYY-MM-DD HH:MM" (hoặc "YYYY-MM-DD" = đến hết ngày). Khoảng tối đa 31 ngày.' },
};
const DEFS = [
  { name: 'lay_ban_tin', label: 'Lấy bản tin',
    description: 'Lấy các bản tin đo (mực nước h cm, lưu lượng q L/phút, độ ẩm đất w %, mức cảnh báo) trong một khoảng thời gian. Dùng để biết giá trị tại một thời điểm cụ thể hoặc xem diễn biến. Khoảng dài sẽ được gộp thành tối đa 200 điểm (mỗi điểm có trung bình và giá trị lớn nhất).',
    schema: { type: 'object', properties: { ...RANGE }, required: ['tu', 'den'], additionalProperties: false } },
  { name: 'thong_ke', label: 'Thống kê',
    description: 'Thống kê một khoảng thời gian: thấp nhất / cao nhất / trung bình và lúc đạt đỉnh của mực nước, lưu lượng, độ ẩm đất; tổng lít nước chảy qua; tỉ lệ thời gian ở từng mức cảnh báo; số lần mất kết nối. Dùng để so sánh các khoảng thời gian (ví dụ tối qua với hôm kia).',
    schema: { type: 'object', properties: { ...RANGE }, required: ['tu', 'den'], additionalProperties: false } },
  { name: 'dot_canh_bao', label: 'Đợt cảnh báo',
    description: 'Danh sách các đợt cảnh báo (vàng / đỏ) trong khoảng thời gian: bắt đầu, kết thúc, nguồn gây cảnh báo, giá trị lớn nhất, và có trùng với dấu hiệu cảm biến bất thường không (có thể là cảnh báo giả).',
    schema: { type: 'object', properties: { ...RANGE }, required: ['tu', 'den'], additionalProperties: false } },
  { name: 'kiem_tra_cam_bien', label: 'Kiểm tra cảm biến',
    description: 'Tự kiểm tra cảm biến trong khoảng thời gian: gai nhiễu mực nước, khoảng cách ngoài tầm HC-SR04, xung lưu lượng ngắn, độ ẩm đứng yên ở 0/100 %, mâu thuẫn giữa các cảm biến; kèm gợi ý cách kiểm tra phần cứng.',
    schema: { type: 'object', properties: { ...RANGE }, required: ['tu', 'den'], additionalProperties: false } },
  { name: 'mo_phong_5_ngay', label: 'Mô phỏng 5 ngày',
    description: 'Mô phỏng 5 ngày tới theo dự báo mưa, từng mốc 3 giờ (lượng mưa, độ ẩm đất, mực nước, lưu lượng, mức cảnh báo). Đây là kịch bản nếu mưa như dự báo đổ vào mô hình, không phải số đo.',
    schema: { type: 'object', properties: {}, additionalProperties: false } },
];

// "YYYY-MM-DD HH:MM" | "YYYY-MM-DD" -> ms theo giờ máy chủ
function parseTime(s, endOfDay) {
  const m = typeof s === 'string' && s.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  if (m[4] === undefined) return endOfDay ? new Date(y, mo - 1, d, 23, 59, 59, 999).getTime() : new Date(y, mo - 1, d).getTime();
  return new Date(y, mo - 1, d, h, mi, se || 0).getTime();
}

module.exports = function createTools({ getHistory, readThresholds, getOutlook }) {
  // Bản tin trong khoảng: trong 7 ngày gần nhất thì lấy từ bộ nhớ, cũ hơn thì đọc file (data.jsonl + data-archive)
  function records(from, to) {
    const h = getHistory();
    if (h.length && from >= Date.parse(h[0].received_at)) return h.filter(r => { const t = Date.parse(r.received_at); return t >= from && t <= to; });
    return archive.readRecords(from, to);
  }
  function range(args) {
    const from = parseTime(args && args.tu, false), to = parseTime(args && args.den, true);
    if (!isFinite(from) || !isFinite(to)) return { error: 'tu / den phải có dạng "YYYY-MM-DD HH:MM" hoặc "YYYY-MM-DD"' };
    if (to <= from) return { error: 'den phải sau tu' };
    if (to - from > MAX_RANGE_DAYS * 86400000) return { error: `Khoảng thời gian tối đa ${MAX_RANGE_DAYS} ngày` };
    return { from, to, recs: records(from, to) };
  }
  const empty = (from, to) => ({ so_ban_tin: 0, ghi_chu: `Không có bản tin nào từ ${local(from)} đến ${local(to)} (trạm tắt hoặc mất kết nối).` });

  function layBanTin(a) {
    const g = range(a); if (g.error) return g;
    const recs = g.recs.filter(r => r.event === 'report' || r.level !== 'normal');
    if (!recs.length) return empty(g.from, g.to);
    const row = r => ({ luc: local(r.received_at), h: r.h_nuoc_cm, q: r.flow_lpm, w: r.soil_pct, muc: r.level });
    if (recs.length <= MAX_POINTS) return { so_ban_tin: recs.length, diem: recs.map(row) };
    // Gộp đều theo thời gian, mỗi điểm giữ trung bình và giá trị lớn nhất để không mất đỉnh
    const t0 = Date.parse(recs[0].received_at), span = Date.parse(recs[recs.length - 1].received_at) - t0 + 1;
    const buckets = Array.from({ length: MAX_POINTS }, () => null);
    for (const r of recs) {
      const k = Math.min(MAX_POINTS - 1, Math.floor((Date.parse(r.received_at) - t0) / span * MAX_POINTS));
      const b = buckets[k] || (buckets[k] = { luc: local(r.received_at), n: 0, h: 0, q: 0, w: 0, h_max: -Infinity, q_max: -Infinity, muc: 'normal' });
      b.n++; b.h += r.h_nuoc_cm; b.q += r.flow_lpm; b.w += r.soil_pct;
      b.h_max = Math.max(b.h_max, r.h_nuoc_cm); b.q_max = Math.max(b.q_max, r.flow_lpm); b.muc = maxLv(b.muc, r.level);
    }
    return {
      so_ban_tin: recs.length, da_gop: `gộp thành ${buckets.filter(Boolean).length} điểm, mỗi điểm khoảng ${Math.round(span / MAX_POINTS / 60000)} phút; h/q/w là trung bình`,
      diem: buckets.filter(Boolean).map(b => ({ luc: b.luc, h: r2(b.h / b.n), q: r2(b.q / b.n), w: r2(b.w / b.n), h_max: b.h_max, q_max: b.q_max, muc: b.muc })),
    };
  }

  function thongKe(a) {
    const g = range(a); if (g.error) return g;
    const recs = g.recs;
    if (!recs.length) return empty(g.from, g.to);
    const stat = f => {
      let min = Infinity, max = -Infinity, sum = 0, at = null;
      for (const r of recs) { const v = r[f]; sum += v; if (v < min) min = v; if (v > max) { max = v; at = r.received_at; } }
      return { thap_nhat: min, cao_nhat: max, trung_binh: r2(sum / recs.length), luc_cao_nhat: local(at) };
    };
    let litres = 0, gaps = 0, gapMs = 0;
    const lvMs = { normal: 0, yellow: 0, red: 0 };
    for (let i = 1; i < recs.length; i++) {
      const a0 = recs[i - 1], b = recs[i], dt = Date.parse(b.received_at) - Date.parse(a0.received_at);
      litres += b.total_l >= a0.total_l ? b.total_l - a0.total_l : b.total_l;   // total_l về 0 khi ESP32 khởi động lại
      if (dt > 20000) { gaps++; gapMs += dt; } else lvMs[a0.level] = (lvMs[a0.level] || 0) + dt;
    }
    const covered = Object.values(lvMs).reduce((s, v) => s + v, 0) || 1;
    return {
      tu: local(recs[0].received_at), den: local(recs[recs.length - 1].received_at), so_ban_tin: recs.length,
      muc_nuoc_cm: stat('h_nuoc_cm'), luu_luong_lpm: stat('flow_lpm'), do_am_dat_pct: stat('soil_pct'),
      tong_lit: r2(litres),
      ty_le_thoi_gian_theo_muc_pct: Object.fromEntries(Object.entries(lvMs).map(([k, v]) => [k, r2(v / covered * 100)])),
      so_ban_tin_canh_bao: recs.filter(r => r.event === 'alert' && r.level !== 'normal').length,
      mat_ket_noi: { so_lan: gaps, tong_phut: r2(gapMs / 60000) },
    };
  }

  function dotCanhBao(a) {
    const g = range(a); if (g.error) return g;
    const recs = g.recs;
    if (!recs.length) return empty(g.from, g.to);
    const anoms = anomaly.detect(recs, readThresholds());
    const out = [];
    let ep = null, prevT = 0;
    for (const r of recs) {
      const t = Date.parse(r.received_at);
      if (ep && t - prevT > 60000) { out.push(ep); ep = null; }
      prevT = t;
      if (r.level === 'normal') { if (ep) { out.push(ep); ep = null; } continue; }
      if (!ep) ep = { s: t, e: t, muc: 'normal', nguon: new Set(), h_max: 0, q_max: 0, w_max: 0 };
      ep.e = t; ep.muc = maxLv(ep.muc, r.level);
      if (r.water_level && r.water_level !== 'normal') ep.nguon.add('mực nước');
      if (r.flow_level && r.flow_level !== 'normal') ep.nguon.add('lưu lượng');
      if (r.soil_level && r.soil_level !== 'normal') ep.nguon.add('độ ẩm đất');
      ep.h_max = Math.max(ep.h_max, r.h_nuoc_cm); ep.q_max = Math.max(ep.q_max, r.flow_lpm); ep.w_max = Math.max(ep.w_max, r.soil_pct);
    }
    if (ep) out.push(ep);
    const list = out.map(e => {
      const sus = anomaly.overlapping(anoms, e.s, e.e);
      return { bat_dau: local(e.s), ket_thuc: local(e.e), giay: Math.round((e.e - e.s) / 1000), muc: e.muc, nguon: [...e.nguon],
        h_max: e.h_max, q_max: e.q_max, w_max: e.w_max, nghi_do_cam_bien: sus.map(x => x.label) };
    });
    return { so_dot: list.length, dot: list.slice(-50), ...(list.length > 50 ? { ghi_chu: `Chỉ hiện 50 đợt cuối trong ${list.length} đợt` } : {}) };
  }

  function kiemTraCamBien(a) {
    const g = range(a); if (g.error) return g;
    if (!g.recs.length) return empty(g.from, g.to);
    const anoms = anomaly.detect(g.recs, readThresholds());
    return {
      so_ban_tin: g.recs.length,
      tinh_trang: anomaly.summarize(anoms),
      bat_thuong: anoms.slice(-30).map(x => ({ loai: x.label, cam_bien: anomaly.SENSOR_VI[x.sensor], tu: local(x.start), den: local(x.end), so_lan: x.count, chi_tiet: x.detail })),
    };
  }

  function moPhong() {
    const o = getOutlook && getOutlook();
    if (!o) return { ghi_chu: 'Chưa có dự báo thời tiết nên chưa mô phỏng được' };
    return {
      ghi_chu: 'Mô phỏng nếu mưa như dự báo đổ vào mô hình, không phải số đo',
      moc_3_gio: o.steps.map(s => ({ luc: local(s.time).slice(0, 16), mua_mm: s.rain_mm, xac_suat: s.pop, w: s.soil_pct, h: s.h_nuoc_cm, q: s.flow_lpm, muc: s.level })),
    };
  }

  const RUN = { lay_ban_tin: layBanTin, thong_ke: thongKe, dot_canh_bao: dotCanhBao, kiem_tra_cam_bien: kiemTraCamBien, mo_phong_5_ngay: moPhong };

  // Chạy một công cụ; lỗi (tên lạ, tham số sai) trả { error } để AI tự sửa lời gọi
  function run(name, args) {
    const fn = RUN[name];
    if (!fn) return { error: `Không có công cụ ${name}` };
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return { error: 'Tham số phải là một đối tượng JSON' };
    try { return fn(args); } catch (e) { return { error: 'Lỗi khi tra cứu: ' + e.message }; }
  }
  // Mô tả ngắn cho giao diện: "Thống kê 2026-11-15 00:00 → 2026-11-15 23:59"
  function describe(name, args) {
    const d = DEFS.find(x => x.name === name);
    const span = args && args.tu ? ` ${args.tu} → ${args.den || ''}` : '';
    return (d ? d.label : name) + span;
  }

  return { defs: DEFS, run, describe };
};
