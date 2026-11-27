// Tính năng bổ sung cho dashboard, nạp sau đoạn script gốc trong index.html và không sửa code gốc:
//   dự báo lưu lượng / độ ẩm đất, biểu đồ theo đại lượng và khoảng thời gian, cảnh báo mưa,
//   thông báo trình duyệt + âm thanh, nhật ký cảnh báo, tình trạng trạm, sai số dự báo, tải CSV.
// Dùng lại các biến/hàm của script gốc: $, LEVEL, RANK, levelOfVal, last, fmtTime, fmtClock, OFFLINE_MS, render, drawChart.
(() => {
  'use strict';
  const RAIN_NOTE_MM = 10, RAIN_HEAVY_MM = 50;   // mưa 24 giờ tới: từ 10 mm thì nhắc, từ 50 mm là mưa to
  const METRICS = {
    h: { field: 'h_nuoc_cm', fc: 'h_cm', name: 'Mực nước', unit: 'cm', dec: 1, y: () => YELLOW_CM, r: () => RED_CM, cap: null },
    q: { field: 'flow_lpm', fc: 'flow_lpm', name: 'Lưu lượng', unit: 'L/phút', dec: 2, y: () => FLOW_YELLOW_LPM, r: () => FLOW_RED_LPM, cap: null },
    w: { field: 'soil_pct', fc: 'soil_pct', name: 'Độ ẩm đất', unit: '%', dec: 1, y: () => SOIL_YELLOW_PCT, r: () => SOIL_RED_PCT, cap: 100 },
  };
  const RANGE_LABEL = { 15: '15 phút', 60: '1 giờ', 360: '6 giờ', 1440: '24 giờ' };
  let metric = 'h', range = 60, seriesData = null, weather = null;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const getJson = u => fetch(u).then(r => r.ok ? r.json() : Promise.reject(new Error(r.status)));

  // ---------- Ngưỡng lấy từ config.h qua server, khỏi phải sửa tay ở hai nơi ----------
  getJson('/api/config').then(c => {
    YELLOW_CM = c.yellow_cm; RED_CM = c.red_cm;
    SOIL_YELLOW_PCT = c.soil_yellow_pct; SOIL_RED_PCT = c.soil_red_pct;
    FLOW_YELLOW_LPM = c.flow_yellow_lpm; FLOW_RED_LPM = c.flow_red_lpm;
  }).catch(() => {});   // server cũ chưa có /api/config thì giữ ngưỡng ghi sẵn trong index.html

  // ---------- Biểu đồ theo đại lượng (mực nước / lưu lượng / độ ẩm) ----------
  function drawMetric(svg, data, fc, m) {
    const W = svg.clientWidth, H = svg.clientHeight, L = 44, R = 16, T = 12, B = 28;
    const val = d => d[m.field], yel = m.y(), red = m.r();
    const t = data.map(d => Date.parse(d.received_at));
    const tLast = t[t.length - 1];
    const fcVals = fc && Array.isArray(fc[m.fc]) ? fc[m.fc] : null;
    const t0 = t[0], t1 = Math.max(fcVals ? tLast + Math.max(...fc.horizons_min) * 60000 : tLast, t0 + 1);
    let maxV = Math.ceil(Math.max(red * 1.25, ...data.map(val), ...(fcVals || [])));
    if (m.cap !== null) maxV = Math.min(maxV, m.cap);
    const x = v => L + (v - t0) / (t1 - t0) * (W - L - R);
    const y = v => T + (1 - v / maxV) * (H - T - B);

    const step = maxV <= 12 ? 2 : maxV <= 30 ? 5 : maxV <= 60 ? 10 : 20;
    let grid = '';
    for (let v = 0; v <= maxV; v += step) {
      grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/>
        <text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="var(--muted)">${v}</text>`;
    }
    const ticks = W < 560 ? 3 : 5;
    for (let i = 0; i <= ticks; i++) {
      const tv = t0 + (t1 - t0) * i / ticks;
      grid += `<text x="${x(tv)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === ticks ? 'end' : 'middle'}" font-size="12" fill="var(--muted)">${fmtClock(tv)}</text>`;
    }
    const zone = (a, b, c) => b > a ? `<rect x="${L}" width="${W - L - R}" y="${y(b)}" height="${y(a) - y(b)}" fill="${c}" opacity=".07"/>` : '';
    const thr = (v, c) => v <= maxV ? `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${c}" stroke-dasharray="6 4"/>` : '';
    // Ngắt đường khi mất dữ liệu; với dữ liệu đã lấy thưa (6 giờ, 24 giờ) thì khoảng cách bình thường giữa hai điểm lớn hơn 1 phút
    const gap = Math.max(60000, 4 * (tLast - t0) / Math.max(data.length, 1));
    const segs = [];
    data.forEach((d, i) => {
      if (i === 0 || t[i] - t[i - 1] > gap) segs.push([]);
      segs[segs.length - 1].push([x(t[i]).toFixed(1), y(Math.min(val(d), maxV)).toFixed(1)]);
    });
    const line = segs.map(s => 'M' + s.map(p => p.join(',')).join(' L')).join(' ');
    const area = segs.map(s => `M${s[0][0]},${y(0)} L${s.map(p => p.join(',')).join(' L')} L${s[s.length - 1][0]},${y(0)} Z`).join(' ');
    const fy = v => y(Math.min(v, maxV));
    const fcPts = fcVals ? [`${x(tLast)},${fy(val(data[data.length - 1]))}`,
      ...fcVals.map((v, k) => `${x(tLast + fc.horizons_min[k] * 60000)},${fy(v)}`)].join(' ') : '';
    const fcDots = fcVals ? fcVals.map((v, k) => `<circle cx="${x(tLast + fc.horizons_min[k] * 60000)}" cy="${fy(v)}" r="4" fill="var(--surface)" stroke="var(--accent)" stroke-width="2"/>`).join('') : '';

    svg.innerHTML = `
      <defs><linearGradient id="gx" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="var(--accent)" stop-opacity=".22"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/>
      </linearGradient></defs>
      ${zone(yel, Math.min(red, maxV), 'var(--yellow)')}${zone(red, maxV, 'var(--red)')}
      ${grid}${thr(yel, 'var(--yellow)')}${thr(red, 'var(--red)')}
      <path d="${area}" fill="url(#gx)"/>
      <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
      ${fcVals ? `<line x1="${x(tLast)}" x2="${x(tLast)}" y1="${T}" y2="${H - B}" stroke="var(--line)"/>` : ''}
      <polyline points="${fcPts}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-dasharray="5 5"/>
      ${fcDots}
      <line class="cross" y1="${T}" y2="${H - B}" stroke="var(--muted)" stroke-width="1" opacity="0"/>
      <circle class="hot" r="5" fill="var(--accent)" stroke="var(--surface)" stroke-width="2" opacity="0"/>`;

    const cross = svg.querySelector('.cross'), hot = svg.querySelector('.hot'), tip = svg.parentNode.querySelector('.tip');
    svg.onmousemove = e => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      const tv = t0 + (px - L) / (W - L - R) * (t1 - t0);
      let lo = 0, hi = t.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (t[mid] < tv) lo = mid + 1; else hi = mid; }
      const i = lo > 0 && tv - t[lo - 1] < t[lo] - tv ? lo - 1 : lo;
      const d = data[i], cx = x(t[i]), cy = y(Math.min(val(d), maxV));
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('opacity', 1);
      hot.setAttribute('cx', cx); hot.setAttribute('cy', cy); hot.setAttribute('opacity', 1);
      tip.innerHTML = `${fmtTime(d.received_at)}<br><b>${m.name} ${val(d).toFixed(m.dec)} ${m.unit}</b><br>` +
        `H ${d.h_nuoc_cm.toFixed(1)} cm · Q ${d.flow_lpm.toFixed(2)} L/phút · W ${d.soil_pct.toFixed(1)} %`;
      tip.style.left = Math.min(Math.max(cx, 120), W - 120) + 'px'; tip.style.top = cy + 'px'; tip.style.opacity = 1;
    };
    svg.onmouseleave = () => { tip.style.opacity = 0; cross.setAttribute('opacity', 0); hot.setAttribute('opacity', 0); };
  }

  // Biểu đồ chính: lựa chọn mặc định (mực nước, 1 giờ) vẫn do drawChart gốc vẽ; lựa chọn khác thì vẽ bằng drawMetric
  const drawChartOrig = drawChart;
  drawChart = function (svg, data, fc) {
    if (!svg.clientWidth) return;   // biểu đồ đang nằm trong trang bị ẩn; sẽ được vẽ lại khi mở trang đó
    if (svg.id !== 'chart' || (metric === 'h' && range === 60)) return drawChartOrig(svg, data, fc);
    let d = data;
    if (range > 60 && seriesData && seriesData.length) d = seriesData;
    else if (range < 60 && data.length) {
      const from = Date.parse(data[data.length - 1].received_at) - range * 60000;
      d = data.filter(r => Date.parse(r.received_at) >= from);
    }
    if (d.length) drawMetric(svg, d, fc, METRICS[metric]);
  };
  const setChartTitle = () => { $('chartTitle').textContent = `${METRICS[metric].name} ${RANGE_LABEL[range]} gần nhất`; };
  const redrawMain = () => {
    setChartTitle();
    if (last.data && last.data.length) drawChart($('chart'), last.data, $('fc').querySelector('.fc-rows') ? last.fc : null);
  };
  async function loadSeries() {
    if (range <= 60) { seriesData = null; return; }
    const want = range;
    try { const d = await getJson('/api/series?minutes=' + want); if (want === range) { seriesData = d; redrawMain(); } } catch {}
  }
  const bindSeg = (id, attr, apply) => {
    $(id).onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      for (const o of $(id).querySelectorAll('button')) o.classList.toggle('on', o === b);
      apply(b.dataset[attr]);
      redrawMain(); loadSeries();
    };
  };
  bindSeg('metricSeg', 'm', v => { metric = v; });
  bindSeg('rangeSeg', 'r', v => { range = Number(v); seriesData = null; });
  setInterval(loadSeries, 30000);

  // ---------- Thông báo trình duyệt + âm thanh + tiêu đề tab ----------
  let notifyOn = false, audio = null, prev = null;
  try { notifyOn = localStorage.getItem('notify') === '1'; } catch {}
  const canNotify = () => 'Notification' in window && Notification.permission === 'granted';
  const paintBell = () => {
    $('notifyBtn').classList.toggle('on', notifyOn);
    $('notifyBtn').title = !notifyOn ? 'Bật thông báo và âm thanh khi có cảnh báo'
      : canNotify() ? 'Đang bật thông báo + âm thanh. Bấm để tắt'
      : 'Đang bật âm thanh (trình duyệt không cho hiện thông báo trên địa chỉ này). Bấm để tắt';
  };
  function beep(times) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      for (let i = 0; i < times; i++) {
        const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + i * 0.35;
        o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
        g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.3, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.25);
        o.start(at); o.stop(at + 0.3);
      }
    } catch {}
  }
  function notify(title, body, beeps) {
    if (!notifyOn) return;
    if (beeps) beep(beeps);
    if (canNotify()) { try { new Notification(title, { body, tag: 'tram-do-lu' }); } catch {} }
  }
  $('notifyBtn').onclick = async () => {
    notifyOn = !notifyOn;
    try { localStorage.setItem('notify', notifyOn ? '1' : '0'); } catch {}
    if (notifyOn) {
      beep(1);   // vừa thử loa, vừa mở khoá âm thanh (trình duyệt chỉ cho phát sau khi người dùng bấm)
      if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} }
    }
    paintBell();
  };
  paintBell();

  function checkNotify(cur, online, fcRise) {
    const state = { level: cur.level, online, fcRise };
    const icon = !online ? '⚠ Mất kết nối – ' : cur.level === 'red' ? '🔴 Cảnh báo đỏ – ' : cur.level === 'yellow' ? '🟡 Cảnh báo vàng – ' : '';
    document.title = icon + 'Trạm đo lũ';
    if (prev) {
      const sum = `Mực nước ${cur.h_nuoc_cm.toFixed(1)} cm · lưu lượng ${cur.flow_lpm.toFixed(2)} L/phút · độ ẩm đất ${cur.soil_pct.toFixed(1)} %`;
      if (prev.online && !online) notify('Mất kết nối với trạm đo lũ', 'Không nhận được bản tin từ ESP32.', 1);
      else if (online && state.level !== prev.level) {
        const up = RANK.indexOf(state.level) > RANK.indexOf(prev.level);
        notify(`${up ? 'Tăng' : 'Hạ'} mức: ${LEVEL[state.level].text}`, sum, up ? (state.level === 'red' ? 3 : 2) : 0);
      } else if (online && fcRise && !prev.fcRise) notify('Dự báo sắp tăng mức cảnh báo', fcRise, 1);
    }
    prev = state;
  }

  // ---------- Sau mỗi lần script gốc vẽ xong: dự báo Q/W, cảnh báo bổ sung, thông báo ----------
  const fcLine = (vals, mins, m) => 'Dự báo: ' + vals.map((v, k) => `+${mins[k]} phút <b class="num" style="color:${LEVEL[levelOfVal(v, m.y(), m.r())].color}">${v.toFixed(m.dec)}</b>`).join(' · ') + ` ${m.unit}`;

  function afterRender(data, fc) {
    const cur = data[data.length - 1];
    const online = Date.now() - Date.parse(cur.received_at) < OFFLINE_MS;
    const hasFc = online && fc && Array.isArray(fc.h_cm);
    const hasQ = hasFc && Array.isArray(fc.flow_lpm), hasW = hasFc && Array.isArray(fc.soil_pct);
    $('qFc').innerHTML = hasQ ? fcLine(fc.flow_lpm, fc.horizons_min, METRICS.q) : '';
    $('wFc').innerHTML = hasW ? fcLine(fc.soil_pct, fc.horizons_min, METRICS.w) : '';

    const msgs = [];
    let fcRise = '';
    const push = (lv, text) => msgs.push(`<div class="warn" style="--lv:${LEVEL[lv].color}">${text}</div>`);
    const curLv = { q: cur.flow_level || levelOfVal(cur.flow_lpm, FLOW_YELLOW_LPM, FLOW_RED_LPM),
                    w: cur.soil_level || levelOfVal(cur.soil_pct, SOIL_YELLOW_PCT, SOIL_RED_PCT) };
    for (const [key, has] of [['q', hasQ], ['w', hasW]]) {
      if (!has) continue;
      const m = METRICS[key], vals = fc[m.fc];
      const k = vals.findIndex(v => RANK.indexOf(levelOfVal(v, m.y(), m.r())) > RANK.indexOf(curLv[key]));
      if (k < 0) continue;
      const lv = levelOfVal(vals[k], m.y(), m.r());
      const text = `${m.name} có thể lên ${LEVEL[lv].text.toLowerCase()} trong khoảng ${fc.horizons_min[k]} phút nữa (dự báo ${vals[k].toFixed(m.dec)} ${m.unit})`;
      push(lv, text); fcRise = fcRise || text;
    }
    // Lũ quét: nước chảy mạnh trên nền đất đã ẩm (cả hai cùng từ mức vàng trở lên)
    if (hasQ && hasW && !(curLv.q !== 'normal' && curLv.w !== 'normal')) {
      const k = fc.flow_lpm.findIndex((v, i) => v >= FLOW_YELLOW_LPM && fc.soil_pct[i] >= SOIL_YELLOW_PCT);
      if (k >= 0) {
        const text = `Nguy cơ lũ quét trong khoảng ${fc.horizons_min[k]} phút nữa: dự báo nước chảy mạnh trên nền đất đã ẩm`;
        push('red', text); fcRise = fcRise || text;
      }
    }
    if (hasFc) {
      const k = fc.h_cm.findIndex(h => RANK.indexOf(levelOf(h)) > RANK.indexOf(cur.level));
      if (k >= 0) fcRise = fcRise || `Mực nước có thể lên ${LEVEL[levelOf(fc.h_cm[k])].text.toLowerCase()} trong khoảng ${fc.horizons_min[k]} phút nữa`;
    }
    // Mưa sắp tới làm tăng nguy cơ khi đất đã ẩm hoặc nước đang cao
    if (weather && weather.enabled && weather.rain_24h >= RAIN_NOTE_MM) {
      const wet = curLv.w !== 'normal', high = cur.level !== 'normal';
      const lv = weather.rain_24h >= RAIN_HEAVY_MM || (wet && high) ? 'red' : 'yellow';
      const why = wet && high ? `đất đã ẩm ${cur.soil_pct.toFixed(0)} % và nước đang ở mức ${LEVEL[cur.level].text.toLowerCase()}, nguy cơ lũ tăng`
        : wet ? `đất đã ẩm ${cur.soil_pct.toFixed(0)} % nên nước mưa khó thấm, nguy cơ lũ tăng`
        : high ? `nước đang ở mức ${LEVEL[cur.level].text.toLowerCase()}, nguy cơ lũ tăng`
        : weather.rain_24h >= RAIN_HEAVY_MM ? 'mưa to, cần theo dõi mực nước' : '';
      if (why) push(lv, `Dự báo mưa ${weather.rain_24h.toFixed(1)} mm trong 24 giờ tới tại ${esc(weather.city)}: ${why}`);
    }
    $('extraWarns').hidden = !msgs.length;
    $('extraWarns').innerHTML = msgs.join('');

    setChartTitle();
    checkNotify(cur, online, fcRise);
  }
  const renderOrig = render;
  render = function (data, fc) {
    renderOrig(data, fc);
    try { afterRender(data, fc); } catch (e) { console.error('extras:', e); }
  };

  async function loadWeatherExtra() {
    try { weather = await getJson('/api/weather'); } catch { return; }
    if (last.data && last.data.length) { try { afterRender(last.data, last.fc); } catch {} }
  }

  // ---------- Nhật ký cảnh báo, tình trạng trạm, sai số dự báo ----------
  const dur = ms => { const m = Math.round(ms / 60000); return m < 1 ? 'dưới 1 phút' : m < 60 ? `${m} phút` : `${Math.floor(m / 60)} giờ ${m % 60} phút`; };
  const tagOf = lv => `<span class="tag" style="--c:${LEVEL[lv].color}">${LEVEL[lv].text}</span>`;
  async function loadEvents() {
    let ev;
    try { ev = await getJson('/api/events?limit=30'); } catch { return; }
    $('evCount').textContent = ev.length ? `${ev.length} đợt gần nhất trong 7 ngày` : '';
    if (!ev.length) { $('events').innerHTML = '<tr><td colspan="6">' + emptyArt('calm', 'Không có đợt cảnh báo nào', 'Không ghi nhận lần vượt ngưỡng nào trong 7 ngày qua.') + '</td></tr>'; return; }
    $('events').innerHTML = ev.map(e => {
      const src = [['water', 'mực nước'], ['flow', 'lưu lượng'], ['soil', 'độ ẩm đất']].filter(([k]) => e[k] !== 'normal').map(([, n]) => n).join(', ') || '–';
      return `<tr><td class="num">${fmtTime(e.start)}</td><td>${tagOf(e.level)}</td>
        <td>${e.ongoing ? '<b>Đang diễn ra</b> · ' : ''}${dur(Date.parse(e.end) - Date.parse(e.start))}</td><td>${src}</td>
        <td class="n num" style="white-space:normal;min-width:220px">${e.h_max.toFixed(1)} cm · ${e.flow_max.toFixed(2)} L/phút · ${e.soil_max.toFixed(1)} %</td>
        <td style="white-space:normal;min-width:160px">${e.sensor_notes && e.sensor_notes.length
          ? `<span class="tag" style="--c:var(--yellow)" title="${esc(e.sensor_notes.join('\n'))}">Nghi do cảm biến</span>` : '<span class="label">Bình thường</span>'}</td></tr>`;
    }).join('');
  }
  async function loadHealth() {
    let h;
    try { h = await getJson('/api/health'); } catch { return; }
    if (!h.count) { $('health').innerHTML = emptyArt('nodata', 'Chưa có bản tin trong 24 giờ qua', 'Kiểm tra ESP32 đã bật, có WiFi và đúng địa chỉ server.'); return; }
    const row = (label, value, color) => `<div class="kv"><span class="label">${label}</span><b class="num"${color ? ` style="color:${color}"` : ''}>${value}</b></div>`;
    const upColor = h.uptime_pct >= 99 ? 'var(--normal)' : h.uptime_pct >= 90 ? 'var(--yellow)' : 'var(--red)';
    $('health').innerHTML =
      row('Trạng thái', h.online ? 'Đang hoạt động' : 'Mất kết nối', h.online ? 'var(--normal)' : 'var(--red)') +
      row(`Thời gian hoạt động (${dur(h.span_min * 60000)} qua)`, h.uptime_pct.toFixed(1) + ' %', upColor) +
      row('Số lần mất kết nối', h.gaps ? `${h.gaps} lần · tổng ${dur(h.down_min * 60000)}` : '0', h.gaps ? 'var(--yellow)' : '') +
      row('ESP32 khởi động lại', `${h.reboots} lần`, h.reboots ? 'var(--yellow)' : '') +
      row('Bản tin nhận được', `${h.count}` + (h.avg_step_s ? ` · mỗi ${h.avg_step_s.toFixed(1)} giây` : '')) +
      row('Bản tin gần nhất', fmtTime(h.last));
  }
  async function loadAccuracy() {
    let a;
    try { a = await getJson('/api/accuracy'); } catch { return; }
    const items = a.items.filter(i => i.target === 'h_nuoc_cm' && i.n > 0);
    $('fcAcc').textContent = items.length
      ? 'Sai số thực tế: ' + items.map(i => `+${i.horizon_min} phút ±${i.mae.toFixed(2)} cm`).join(' · ') + ` (${items[0].n} lần đối chiếu)`
      : '';
    $('fcAcc').title = a.items.filter(i => i.n > 0).map(i => `${i.target} +${i.horizon_min} phút: sai số ${i.mae.toFixed(3)}, nếu giữ nguyên giá trị hiện tại: ${i.base.toFixed(3)} (n=${i.n})`).join('\n');
  }

  // ---------- Tải CSV ----------
  $('csvDay').onclick = e => { if (selDay) e.currentTarget.href = '/api/export.csv?date=' + selDay; else e.preventDefault(); };

  const slow = () => { loadEvents(); loadHealth(); loadAccuracy(); };
  slow(); loadWeatherExtra();
  setInterval(slow, 30000);
  setInterval(loadWeatherExtra, 60000);
})();
