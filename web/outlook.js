// Mô phỏng độ ẩm đất, mực nước, lưu lượng trong 5 ngày tới theo dự báo mưa của OpenWeatherMap (mỗi 3 giờ một mốc).
// Trạm là mô hình đặt trong nhà nên mưa thật không rơi vào hộp: đây là kịch bản "nếu mưa như dự báo đổ vào mô hình",
// xuất phát từ số đo hiện tại. Không có số liệu mưa thật để huấn luyện, nên dùng mô hình cân bằng nước đơn giản
// (bucket model); các hệ số chỉnh được trong settings.json, mục "outlook".
const fs = require('fs');
const path = require('path');

// Hệ số mặc định, chọn cho hộp cao ~10 cm: mưa ~20 mm/ngày chỉ làm ẩm đất, ~50 mm/ngày đưa mực nước lên gần mức đỏ
const DEFAULTS = {
  infil_pct_per_mm: 2.0,   // độ ẩm đất tăng (%) cho mỗi mm mưa thấm, khi đất còn khô; đất càng ướt càng thấm ít
  dry_pct_per_mm: 2.0,     // độ ẩm đất giảm (%) cho mỗi mm bốc hơi, khi đất bão hoà
  et_factor: 0.012,        // bốc hơi (mm/giờ) = et_factor × (nhiệt độ + 5) × (1 − độ ẩm không khí) × (1 + 0,15 × gió m/s)
  runoff_min: 0.1,         // phần mưa chảy tràn khi đất khô hoàn toàn (0..1); đất bão hoà thì chảy tràn gần hết
  h_cm_per_mm: 0.3,        // mực nước dâng (cm) cho mỗi mm nước chảy tràn
  h_recession_h: 12,       // không mưa thì phần nước dâng thêm còn 37 % sau chừng ấy giờ
  q_lpm_per_mmh: 3.0,      // lưu lượng (L/phút) cho mỗi mm/giờ nước chảy tràn
  q_recession_h: 3,        // lưu lượng giảm còn 37 % sau chừng ấy giờ khi hết mưa
};
const LEVELS = ['normal', 'yellow', 'red'];
const rank = lv => LEVELS.indexOf(lv);
const maxLv = (...a) => a.reduce((m, l) => (rank(l) > rank(m) ? l : m), 'normal');
const minLv = (a, b) => (rank(a) < rank(b) ? a : b);
const levelOf = (v, y, r) => (v >= r ? 'red' : v >= y ? 'yellow' : 'normal');
const pad2 = n => String(n).padStart(2, '0');
const dayKey = v => { const d = new Date(v); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const r2 = v => Math.round(v * 100) / 100;

// Hệ số: mặc định, ghi đè bằng settings.json → "outlook": { "h_cm_per_mm": 0.4, ... }
function readParams() {
  const p = { ...DEFAULTS };
  try {
    const s = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8'));
    for (const [k, v] of Object.entries((s && s.outlook) || {})) if (k in DEFAULTS && typeof v === 'number' && isFinite(v) && v >= 0) p[k] = v;
  } catch {}
  return p;
}

// points: [{ time (ms), rain_mm (trong 3 giờ trước mốc), pop, temp, humidity, wind }], đã sắp theo thời gian
// latest: bản tin mới nhất của trạm (hoặc null); th: ngưỡng từ config.h
function simulate(points, latest, th, params = readParams()) {
  const hTram = latest && latest.h_tram_cm > 0 ? latest.h_tram_cm : 10;
  const start = latest
    ? { from: 'so_do', time: latest.received_at, h_nuoc_cm: latest.h_nuoc_cm, soil_pct: latest.soil_pct, flow_lpm: latest.flow_lpm }
    : { from: 'mac_dinh', time: null, h_nuoc_cm: 0, soil_pct: 30, flow_lpm: 0 };
  // Mực nước nền mà nước rút về khi không mưa: mực nước hiện tại, nhưng không cao hơn nửa ngưỡng vàng
  const base = Math.min(start.h_nuoc_cm, th.yellow_cm / 2);
  let W = start.soil_pct, H = start.h_nuoc_cm, Q = start.flow_lpm;
  let prevT = Date.now();

  const steps = points.filter(p => p.time > Date.now() - 3 * 3600e3).map(p => {
    const dt = Math.min(Math.max((p.time - prevT) / 3600e3, 0.5), 3);   // giờ; mốc đầu có thể ngắn hơn 3 giờ
    prevT = p.time;
    const rain = p.rain_mm * dt / 3;
    const et = params.et_factor * Math.max(p.temp + 5, 0) * (1 - p.humidity / 100) * (1 + 0.15 * p.wind) * dt;
    const wet = W / 100;
    const runoff = rain * (params.runoff_min + (1 - params.runoff_min) * wet * wet);
    W += params.infil_pct_per_mm * (rain - runoff) * (1 - wet);
    W -= params.dry_pct_per_mm * et * (W / 100);
    W = Math.min(Math.max(W, 0), 100);
    H = base + (H - base) * Math.exp(-dt / params.h_recession_h) + params.h_cm_per_mm * runoff;
    H = Math.min(Math.max(H, 0), hTram);
    Q = Q * Math.exp(-dt / params.q_recession_h) + params.q_lpm_per_mmh * runoff / dt;
    const lv = {
      water: levelOf(H, th.yellow_cm, th.red_cm),
      flow: levelOf(Q, th.flow_yellow_lpm, th.flow_red_lpm),
      soil: levelOf(W, th.soil_yellow_pct, th.soil_red_pct),
    };
    // Lũ quét: nước chảy mạnh trên nền đất đã ẩm, mức bằng mức thấp hơn trong hai nguồn (giống firmware)
    const flash = minLv(lv.flow, lv.soil);
    return {
      time: p.time, rain_mm: r2(p.rain_mm), pop: p.pop, temp: p.temp, desc: p.desc, icon: p.icon,
      soil_pct: r2(W), h_nuoc_cm: r2(H), flow_lpm: r2(Q),
      water_level: lv.water, flow_level: lv.flow, soil_level: lv.soil, flash_level: flash,
      level: maxLv(lv.water, lv.flow, lv.soil, flash),
    };
  });

  const days = new Map();
  for (const s of steps) {
    const k = dayKey(s.time);
    let d = days.get(k);
    if (!d) days.set(k, d = { date: k, rain_mm: 0, pop_max: 0, temp_min: Infinity, temp_max: -Infinity, soil_end: 0, soil_max: 0, h_max: 0, flow_max: 0, level: 'normal', flash_level: 'normal', sources: new Set() });
    d.rain_mm += s.rain_mm; d.pop_max = Math.max(d.pop_max, s.pop);
    d.temp_min = Math.min(d.temp_min, s.temp); d.temp_max = Math.max(d.temp_max, s.temp);
    d.soil_end = s.soil_pct; d.soil_max = Math.max(d.soil_max, s.soil_pct);
    d.h_max = Math.max(d.h_max, s.h_nuoc_cm); d.flow_max = Math.max(d.flow_max, s.flow_lpm);
    d.level = maxLv(d.level, s.level); d.flash_level = maxLv(d.flash_level, s.flash_level);
    if (s.water_level !== 'normal') d.sources.add('mực nước');
    if (s.flow_level !== 'normal') d.sources.add('lưu lượng');
    if (s.soil_level !== 'normal') d.sources.add('độ ẩm đất');
  }
  return {
    start, params, h_tram_cm: hTram, steps,
    days: [...days.values()].map(d => ({ ...d, rain_mm: r2(d.rain_mm), sources: [...d.sources] })),
  };
}

module.exports = { simulate, readParams, DEFAULTS };
