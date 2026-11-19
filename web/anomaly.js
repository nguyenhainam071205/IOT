// Phát hiện số liệu bất thường do cảm biến (nhiễu, đứt dây, chưa hiệu chuẩn) bằng quy tắc, không tốn AI.
// Không sửa / xoá dữ liệu gốc: chỉ đánh dấu khoảng thời gian nghi ngờ để dashboard, email và trợ lý AI biết
// một cảnh báo có thể là cảnh báo giả.
//   detect(recs, th)            -> [{ type, sensor, label, hint, start, end, count, detail }]  (cũ nhất trước)
//   summarize(anoms)            -> { muc_nuoc: {...}, luu_luong: {...}, do_am: {...}, cheo: {...} }
//   overlapping(anoms, s, e)    -> các bất thường chồng lên khoảng [s, e] (ms), nới 30 giây hai đầu
const TYPES = {
  gai_muc_nuoc: { sensor: 'muc_nuoc', label: 'Mực nước nhảy vọt rồi về lại ngay (gai nhiễu HC-SR04)',
    hint: 'Tay / vật lạ thoáng qua trước cảm biến, tiếng vọng dội từ thành hộp, dây ECHO lỏng. Firmware mới lấy trung vị 5 lần đo để lọc.' },
  ngoai_tam_hcsr04: { sensor: 'muc_nuoc', label: 'Khoảng cách đo ngoài tầm (xa hơn chiều cao lắp, hoặc dưới 2 cm)',
    hint: 'Cảm biến lệch góc nên mất echo, H_TRAM_CM hoặc OFFSET_CM sai, mặt nước quá sát cảm biến.' },
  gai_luu_luong: { sensor: 'luu_luong', label: 'Lưu lượng vọt lên rồi về 0 ngay',
    hint: 'Nhiễu xung trên dây tín hiệu YF-S201: kiểm tra mạch chia áp 1k/2k, dây tín hiệu đi xa dây nguồn, nối GND chung.' },
  luu_luong_lech_tong: { sensor: 'luu_luong', label: 'Lưu lượng cao nhưng tổng lít không tăng tương ứng',
    hint: 'Lưu lượng tức thời bị nhiễu xung ngắn, hoặc hệ số FLOW_K chưa đúng. Đo thử bằng ca đong để hiệu chuẩn.' },
  xung_luu_luong_ngan: { sensor: 'luu_luong', label: 'Lưu lượng vượt ngưỡng chỉ vài giây, tổng nước rất ít (dưới 3 L)',
    hint: 'Thường là đổ thử một ca nước, thổi vào cảm biến hoặc bọt khí; cảnh báo kiểu này không phải lũ. Nếu không ai tác động thì kiểm tra nhiễu xung trên dây tín hiệu.' },
  do_am_dung_yen: { sensor: 'do_am', label: 'Độ ẩm đất đứng yên ở 0 % hoặc 100 % quá 30 phút',
    hint: 'Đứt dây AO, cắm nhầm chân (phải là chân ADC1, ví dụ GPIO34), hoặc ADC_KHO / ADC_UOT chưa hiệu chuẩn: đọc ADC lúc đất khô và lúc nhúng nước rồi sửa config.h.' },
  gai_do_am: { sensor: 'do_am', label: 'Độ ẩm đất đổi hơn 30 % chỉ trong vài giây',
    hint: 'Tiếp xúc chập chờn ở đầu cắm, nguồn 3,3 V dao động khi còi / đèn bật.' },
  mau_thuan: { sensor: 'cheo', label: 'Mực nước ở mức đỏ nhưng không có dòng chảy',
    hint: 'Nếu nước được đổ thẳng vào hộp thì bình thường; nếu không, nghi HC-SR04 đo nhầm.' },
};
const SENSOR_VI = { muc_nuoc: 'Mực nước (HC-SR04)', luu_luong: 'Lưu lượng (YF-S201)', do_am: 'Độ ẩm đất (LM393)', cheo: 'Đối chiếu giữa các cảm biến' };
const MERGE_MS = 60 * 1000;   // cùng loại, cách nhau dưới 1 phút thì gộp thành một đợt

function detect(recs, th) {
  const out = [];
  const t = recs.map(r => Date.parse(r.received_at));
  const add = (type, i, j, detail) => out.push({ type, i, j: j ?? i, detail });
  const n = recs.length;

  for (let i = 1; i < n; i++) {
    const a = recs[i - 1], b = recs[i], dt = (t[i] - t[i - 1]) / 1000;
    // Gai mực nước: nhảy > 2 cm trong <= 10 s rồi về lại gần giá trị cũ (lệch <= 1 cm) trong 30 s
    if (dt <= 10 && Math.abs(b.h_nuoc_cm - a.h_nuoc_cm) > 2) {
      let j = i + 1;
      while (j < n && t[j] - t[i] <= 30000 && Math.abs(recs[j].h_nuoc_cm - a.h_nuoc_cm) > 1) j++;
      if (j < n && t[j] - t[i] <= 30000) {
        let peak = b.h_nuoc_cm;
        for (let k = i; k < j; k++) if (Math.abs(recs[k].h_nuoc_cm - a.h_nuoc_cm) > Math.abs(peak - a.h_nuoc_cm)) peak = recs[k].h_nuoc_cm;
        add('gai_muc_nuoc', i, j - 1, `${a.h_nuoc_cm} → ${peak} → ${recs[j].h_nuoc_cm} cm`);
        i = j - 1;
        continue;
      }
    }
    // Gai lưu lượng: từ < 1 lên > 30 L/phút rồi về < 1 ở bản tin kế tiếp (trong 15 s)
    if (a.flow_lpm < 1 && b.flow_lpm > 30 && i + 1 < n && recs[i + 1].flow_lpm < 1 && t[i + 1] - t[i] <= 15000) {
      add('gai_luu_luong', i, i, `0 → ${b.flow_lpm} → ${recs[i + 1].flow_lpm} L/phút`);
    }
    // Lưu lượng không khớp tổng lít: lượng nước tính từ lưu lượng >= 1 L mà total_l tăng chưa tới 30 %
    if (dt > 0 && dt <= 15 && b.total_l >= a.total_l) {
      const expected = (a.flow_lpm + b.flow_lpm) / 2 * dt / 60, actual = b.total_l - a.total_l;
      if (expected >= 1 && actual < 0.3 * expected) add('luu_luong_lech_tong', i, i, `Q ${b.flow_lpm} L/phút trong ${dt.toFixed(0)} s lẽ ra ~${expected.toFixed(1)} L, tổng lít chỉ tăng ${actual.toFixed(2)} L`);
    }
    // Gai độ ẩm đất
    if (dt <= 10 && Math.abs(b.soil_pct - a.soil_pct) > 30) add('gai_do_am', i, i, `${a.soil_pct} → ${b.soil_pct} % trong ${dt.toFixed(0)} s`);
  }

  // Khoảng cách ngoài tầm đo của HC-SR04
  for (let i = 0; i < n; i++) {
    const r = recs[i], d = r.d_loc_cm, h = r.h_tram_cm || 10;
    if (typeof d === 'number' && d > 0 && (d > h + 1 || d < 2)) add('ngoai_tam_hcsr04', i, i, `d_loc ${d} cm (lắp cao ${h} cm)`);
  }

  // Độ ẩm đứng yên ở 0 % hoặc 100 % liên tục >= 30 phút (bỏ qua nếu mất dữ liệu > 1 phút giữa chừng)
  for (let i = 0; i < n;) {
    const stuck = v => v <= 0.5 || v >= 99.5;
    if (!stuck(recs[i].soil_pct)) { i++; continue; }
    let j = i;
    while (j + 1 < n && stuck(recs[j + 1].soil_pct) && Math.abs(recs[j + 1].soil_pct - recs[i].soil_pct) < 1 && t[j + 1] - t[j] <= 60000) j++;
    if (t[j] - t[i] >= 30 * 60000) add('do_am_dung_yen', i, j, `${recs[i].soil_pct} % suốt ${Math.round((t[j] - t[i]) / 60000)} phút`);
    i = j + 1;
  }

  // Xung lưu lượng ngắn: lưu lượng >= ngưỡng vàng kéo dài <= 15 s, lượng nước cả đợt < 3 L
  if (th) {
    for (let i = 0; i < n; i++) {
      if (recs[i].flow_lpm < th.flow_yellow_lpm) continue;
      let j = i;
      while (j + 1 < n && recs[j + 1].flow_lpm > 0 && t[j + 1] - t[j] <= 15000) j++;
      const before = i > 0 ? recs[i - 1].total_l : 0, after = j + 1 < n ? recs[j + 1].total_l : recs[j].total_l;
      const litres = after >= before ? after - before : after;
      if (t[j] - t[i] <= 15000 && litres < 3) {
        add('xung_luu_luong_ngan', i, j, `đỉnh ${Math.max(...recs.slice(i, j + 1).map(r => r.flow_lpm))} L/phút trong ${Math.round((t[j] - t[i]) / 1000) + 1} s, tổng ${litres.toFixed(2)} L`);
      }
      i = j;
    }
  }

  // Mâu thuẫn: mực nước >= ngưỡng đỏ nhưng trong ±60 s lưu lượng luôn < 0,5 L/phút
  if (th) {
    for (let i = 0; i < n; i++) {
      if (recs[i].h_nuoc_cm < th.red_cm) continue;
      let j = i;
      while (j + 1 < n && recs[j + 1].h_nuoc_cm >= th.red_cm) j++;
      let lo = i, hi = j, maxQ = 0;
      while (lo > 0 && t[i] - t[lo - 1] <= 60000) lo--;
      while (hi + 1 < n && t[hi + 1] - t[j] <= 60000) hi++;
      for (let k = lo; k <= hi; k++) maxQ = Math.max(maxQ, recs[k].flow_lpm);
      if (maxQ < 0.5) add('mau_thuan', i, j, `mực nước tới ${Math.max(...recs.slice(i, j + 1).map(r => r.h_nuoc_cm))} cm, lưu lượng ≈ 0`);
      i = j;
    }
  }

  // Gộp cùng loại gần nhau, đổi chỉ số ra thời gian
  out.sort((x, y) => t[x.i] - t[y.i]);
  const merged = [], last = {};
  for (const a of out) {
    const m = last[a.type];
    if (m && t[a.i] - m.end <= MERGE_MS) { m.end = Math.max(m.end, t[a.j]); m.count++; if (m.samples.length < 3) m.samples.push(a.detail); continue; }
    const x = { type: a.type, ...TYPES[a.type], start: t[a.i], end: t[a.j], count: 1, samples: [a.detail] };
    merged.push(x); last[a.type] = x;
  }
  return merged.map(({ samples, ...m }) => ({ ...m, detail: samples.join('; ') }));
}

// Tình trạng từng cảm biến trong danh sách bất thường đã lọc theo khoảng thời gian
function summarize(anoms) {
  const out = {};
  for (const [k, name] of Object.entries(SENSOR_VI)) {
    const list = anoms.filter(a => a.sensor === k);
    const times = list.reduce((s, a) => s + a.count, 0);
    out[k] = {
      ten: name, so_lan: times,
      trang_thai: list.some(a => a.type === 'do_am_dung_yen') || times >= 3 ? 'nghi_loi' : times ? 'can_theo_doi' : 'binh_thuong',
      loai: [...new Set(list.map(a => a.label))],
      goi_y: [...new Set(list.map(a => a.hint))],
    };
  }
  return out;
}

const overlapping = (anoms, s, e) => anoms.filter(a => a.end >= s - 30000 && a.start <= e + 30000);

// Kết quả theo lịch sử hiện tại, tính lại khi có bản tin mới (tối đa 1 lần / 5 giây)
let cache = { key: '', at: 0, anoms: [] };
function detectCached(recs, th) {
  const key = recs.length + '|' + (recs.length ? recs[recs.length - 1].received_at : '');
  if (key !== cache.key && Date.now() - cache.at > 5000) cache = { key, at: Date.now(), anoms: detect(recs, th) };
  return cache.anoms;
}

module.exports = { detect, detectCached, summarize, overlapping, TYPES, SENSOR_VI };
