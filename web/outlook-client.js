// Mô phỏng 5 ngày tới theo dự báo mưa (server: outlook.js, /api/outlook). Hiện ở trang Thời tiết,
// kèm một dòng cảnh báo sớm phía trên mọi trang khi có ngày được mô phỏng lên mức vàng / đỏ.
// Dùng lại của script gốc: $, LEVEL, fmtClock và các ngưỡng YELLOW_CM, SOIL_*_PCT, FLOW_*_LPM.
(() => {
  'use strict';
  const METRIC = {
    soil_pct:  { name: 'Độ ẩm đất', unit: '%', dec: 0, y: () => SOIL_YELLOW_PCT, r: () => SOIL_RED_PCT, cap: () => 100 },
    h_nuoc_cm: { name: 'Mực nước', unit: 'cm', dec: 1, y: () => YELLOW_CM, r: () => RED_CM, cap: () => data.h_tram_cm },
    flow_lpm:  { name: 'Lưu lượng', unit: 'L/phút', dec: 1, y: () => FLOW_YELLOW_LPM, r: () => FLOW_RED_LPM, cap: () => Infinity },
  };
  const WD = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  let data = null, metric = 'soil_pct', selDay = null;

  const tag = lv => `<span class="tag" style="--c:${LEVEL[lv].color}">${LEVEL[lv].text}</span>`;
  function dayName(key) {
    const [y, m, d] = key.split('-').map(Number), dt = new Date(y, m - 1, d);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((dt - today) / 86400000);
    const dm = `${d}/${m}`;
    return diff === 0 ? `Hôm nay ${dm}` : diff === 1 ? `Ngày mai ${dm}` : `${WD[dt.getDay()]} ${dm}`;
  }
  const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  function renderTable() {
    $('olDays').innerHTML = data.days.map(d => `
      <tr data-day="${d.date}" class="${d.date === selDay ? 'on' : ''}">
        <td><b>${dayName(d.date)}</b><br><span class="label">${Math.round(d.temp_min)}–${Math.round(d.temp_max)} °C</span></td>
        <td class="n num">${d.rain_mm.toFixed(1)} mm<br><span class="label">khả năng ${Math.round(d.pop_max * 100)} %</span></td>
        <td class="n num">${d.soil_max.toFixed(0)} %<br><span class="label">cuối ngày ${d.soil_end.toFixed(0)} %</span></td>
        <td class="n num">${d.h_max.toFixed(1)} cm</td>
        <td class="n num">${d.flow_max.toFixed(1)} L/phút</td>
        <td>${tag(d.level)}${d.flash_level !== 'normal' ? '<br><span class="label" style="color:var(--red)">nguy cơ lũ quét</span>' : d.sources.length ? `<br><span class="label">${d.sources.join(', ')}</span>` : ''}</td>
      </tr>`).join('');
  }

  function drawChart() {
    const svg = $('olChart');
    if (!svg.clientWidth || !data) return;   // đang ở trang khác; vẽ lại khi mở trang Thời tiết
    const steps = selDay ? data.steps.filter(s => dayOf(s.time) === selDay) : data.steps;
    if (!steps.length) { svg.innerHTML = ''; return; }
    const m = METRIC[metric];
    const W = svg.clientWidth, H = svg.clientHeight, L = 44, R = 44, T = 12, B = 28;
    const t0 = steps[0].time - 3 * 3600e3, t1 = steps[steps.length - 1].time;
    const x = t => L + (t - t0) / (t1 - t0) * (W - L - R);
    let maxV = Math.max(m.r() * 1.2, ...steps.map(s => s[metric]));
    maxV = Math.ceil(Math.min(maxV, m.cap()));
    const y = v => T + (1 - Math.min(v, maxV) / maxV) * (H - T - B);
    const maxRain = Math.max(5, ...steps.map(s => s.rain_mm));
    const yr = v => H - B - v / maxRain * (H - T - B) * 0.45;   // cột mưa chiếm tối đa gần nửa chiều cao, trục bên phải

    const step = maxV <= 12 ? 2 : maxV <= 30 ? 5 : maxV <= 60 ? 10 : 20;
    let g = '';
    for (let v = 0; v <= maxV; v += step) {
      g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/>
        <text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="var(--muted)">${v}</text>`;
    }
    g += `<text x="${W - R + 6}" y="${yr(maxRain) + 4}" font-size="12" fill="var(--muted)">${Math.round(maxRain)} mm</text>`;
    // Mốc chia ngày (hoặc mốc giờ khi đang xem một ngày)
    if (selDay) {
      for (const s of steps) if (new Date(s.time).getHours() % 6 === 0) g += `<text x="${x(s.time)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--muted)">${fmtClock(s.time)}</text>`;
    } else {
      for (const d of data.days) {
        const [yy, mm, dd] = d.date.split('-').map(Number), t = new Date(yy, mm - 1, dd).getTime();
        if (t > t0 && t < t1) g += `<line x1="${x(t)}" x2="${x(t)}" y1="${T}" y2="${H - B}" stroke="var(--line)" stroke-dasharray="3 3"/>`;
        const mid = Math.min(Math.max(t + 12 * 3600e3, t0), t1);
        g += `<text x="${x(mid)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--muted)">${dayName(d.date).replace(/ \d+\/\d+$/, '')}</text>`;
      }
    }
    const bw = Math.max(2, (W - L - R) / steps.length * 0.6);
    const bars = steps.map(s => s.rain_mm > 0 ? `<rect x="${x(s.time - 1.5 * 3600e3) - bw / 2}" y="${yr(s.rain_mm)}" width="${bw}" height="${H - B - yr(s.rain_mm)}" rx="2" fill="var(--accent)" opacity=".18"/>` : '').join('');
    const thr = (v, c) => v <= maxV ? `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${c}" stroke-dasharray="6 4"/>` : '';
    const pts = steps.map(s => `${x(s.time).toFixed(1)},${y(s[metric]).toFixed(1)}`).join(' ');
    const dots = steps.map(s => s.level !== 'normal' ? `<circle cx="${x(s.time)}" cy="${y(s[metric])}" r="3.5" fill="${LEVEL[s.level].color}"/>` : '').join('');
    svg.innerHTML = `${g}${bars}${thr(m.y(), 'var(--yellow)')}${thr(m.r(), 'var(--red)')}
      <polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-dasharray="6 3"/>${dots}
      <line class="cross" y1="${T}" y2="${H - B}" stroke="var(--muted)" opacity="0"/>`;
    $('olChartTitle').textContent = `${m.name} mô phỏng ${selDay ? dayName(selDay) : '5 ngày tới'} (cột: mưa mỗi 3 giờ)`;

    const tip = svg.parentNode.querySelector('.tip'), cross = svg.querySelector('.cross');
    svg.onmousemove = e => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      let best = steps[0];
      for (const s of steps) if (Math.abs(x(s.time) - px) < Math.abs(x(best.time) - px)) best = s;
      const cx = x(best.time);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('opacity', 1);
      tip.innerHTML = `${dayName(dayOf(best.time))} ${fmtClock(best.time)} · ${best.desc}<br>Mưa ${best.rain_mm.toFixed(1)} mm (${Math.round(best.pop * 100)} %)<br>` +
        `<b>Độ ẩm ${best.soil_pct.toFixed(0)} % · H ${best.h_nuoc_cm.toFixed(1)} cm · Q ${best.flow_lpm.toFixed(1)} L/phút</b><br>${LEVEL[best.level].text}`;
      tip.style.left = Math.min(Math.max(cx, 130), W - 130) + 'px'; tip.style.top = y(best[metric]) + 'px'; tip.style.opacity = 1;
    };
    svg.onmouseleave = () => { tip.style.opacity = 0; cross.setAttribute('opacity', 0); };
  }

  // Cảnh báo sớm phía trên trang: ngày gần nhất có mức cao nhất trong 5 ngày
  function renderWarn() {
    const worst = data.days.reduce((w, d) => (!w || LEVEL_RANK(d.level) > LEVEL_RANK(w.level) ? d : w), null);
    if (!worst || worst.level === 'normal') { $('olWarns').hidden = true; return; }
    const why = worst.flash_level !== 'normal' ? 'nguy cơ lũ quét (nước chảy mạnh trên nền đất đã ẩm)' : worst.sources.join(', ');
    $('olWarns').innerHTML = `<div class="warn" style="--lv:${LEVEL[worst.level].color}">Mô phỏng theo dự báo mưa: ${dayName(worst.date)} mưa ${worst.rain_mm.toFixed(0)} mm, mô hình có thể lên ${LEVEL[worst.level].text.toLowerCase()} (${why}). <a href="#weather" style="color:inherit">Xem chi tiết</a></div>`;
    $('olWarns').hidden = false;
  }
  const LEVEL_RANK = lv => ['normal', 'yellow', 'red'].indexOf(lv);

  async function load() {
    let j;
    try { const r = await fetch('/api/outlook'); j = await r.json(); } catch { return; }
    if (!j.enabled || !j.days || !j.days.length) { $('outlook').hidden = true; $('olWarns').hidden = true; return; }
    data = j;
    if (selDay && !data.days.some(d => d.date === selDay)) selDay = null;
    $('outlook').hidden = false;
    $('olNote').textContent = `${data.city} · cập nhật ${fmtClock(data.weather_updated)}` +
      (data.start.from === 'so_do' ? ` · xuất phát từ số đo lúc ${fmtClock(Date.parse(data.start.time))}` : ' · chưa có số đo, xuất phát từ giá trị mặc định');
    renderTable(); renderWarn(); drawChart();
  }

  $('olDays').onclick = e => {
    const tr = e.target.closest('tr'); if (!tr) return;
    selDay = selDay === tr.dataset.day ? null : tr.dataset.day;
    renderTable(); drawChart();
  };
  $('olSeg').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    for (const o of $('olSeg').querySelectorAll('button')) o.classList.toggle('on', o === b);
    metric = b.dataset.m; drawChart();
  };
  addEventListener('resize', drawChart);   // chuyển sang trang Thời tiết cũng phát resize (xem script thanh bên)
  load();
  setInterval(load, 10 * 60 * 1000);
})();
