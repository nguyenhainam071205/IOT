// Trợ lý AI và trang Cài đặt AI của dashboard (server: ai.js). Nạp sau script gốc và extras-client.js.
// Dùng lại $ của script gốc. API key không bao giờ về tới trình duyệt: trang chỉ thấy 4 ký tự cuối.
(() => {
  'use strict';
  const CHAT_KEY = 'aiChat2', PASS_KEY = 'aiAdmin';
  // Câu hỏi gợi ý theo trang đang xem (khung trợ lý nổi ở góc phải dùng chung cho mọi trang)
  const QUICK_BY_VIEW = {
    overview: ['Tóm tắt tình hình trạm lúc này', 'Có nguy cơ lũ quét không?', 'Dự báo 10 phút tới có đáng tin không?'],
    weather: ['Mưa 5 ngày tới ảnh hưởng thế nào?', 'Ngày nào trong tuần có nguy cơ cao nhất?', 'Độ ẩm đất sẽ thay đổi ra sao?'],
    events: ['Tóm tắt các đợt cảnh báo tuần này', 'Các cảnh báo gần đây có phải do cảm biến nhiễu không?', 'Đợt cảnh báo nào kéo dài nhất?'],
    data: ['Phân tích dữ liệu 7 ngày qua', 'So sánh lưu lượng hôm qua với hôm kia', 'Ngày nào mực nước cao nhất?'],
    station: ['Trạm có hoạt động ổn định không?', 'Cảm biến nào có dấu hiệu bất thường?', 'ESP32 có khởi động lại không?'],
    settings: ['Bạn dùng số liệu nào để trả lời?', 'Tóm tắt tình hình trạm lúc này', 'Có nguy cơ lũ quét không?'],
  };
  const currentView = () => { const v = document.querySelector('.view:not([hidden])'); return v ? v.dataset.view : 'overview'; };
  const quickList = () => QUICK_BY_VIEW[currentView()] || QUICK_BY_VIEW.overview;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const store = {
    get(k, area = localStorage) { try { return area.getItem(k); } catch { return null; } },
    set(k, v, area = localStorage) { try { v === null ? area.removeItem(k) : area.setItem(k, v); } catch {} },
  };
  let cfg = null;

  async function api(url, body) {
    const headers = { 'Content-Type': 'application/json' };
    const pass = store.get(PASS_KEY, sessionStorage);
    if (pass) headers['X-Admin-Password'] = pass;
    const r = await fetch(url, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }

  // Markdown tối giản: **đậm**, `code`, tiêu đề, gạch đầu dòng, danh sách số. Luôn escape trước.
  function md(src) {
    const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    const out = [];
    let list = null;
    const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
    const open = t => { if (list !== t) { close(); out.push(`<${t}>`); list = t; } };
    for (const raw of String(src).split('\n')) {
      const line = raw.trimEnd();
      let m;
      if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { open('ul'); out.push(`<li>${inline(m[1])}</li>`); }
      else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { open('ol'); out.push(`<li>${inline(m[1])}</li>`); }
      else if ((m = line.match(/^#{1,6}\s+(.*)/))) { close(); out.push(`<h4>${inline(m[1])}</h4>`); }
      else if (!line.trim()) close();
      else { close(); out.push(`<p>${inline(line)}</p>`); }
    }
    close();
    return out.join('');
  }

  // =====================================================================
  // Trợ lý AI
  // =====================================================================
  // Mỗi lượt: { kind, msgs (tin nhắn gửi lại nguyên vẹn cho cùng loại API, kể cả các lần tra cứu), q, a, tools }
  let turns = [];
  try { turns = JSON.parse(store.get(CHAT_KEY) || '[]'); if (!Array.isArray(turns) || turns.some(t => !Array.isArray(t.msgs))) turns = []; } catch { turns = []; }
  const toolsHtml = list => list && list.length ? `<div class="ai-tools">${list.map(l => `<span>🔎 ${esc(l)}</span>`).join('')}</div>` : '';
  let busy = null;  // AbortController khi đang chờ trả lời

  const saveTurns = () => store.set(CHAT_KEY, turns.length ? JSON.stringify(turns) : null);

  function bubble(role, html, extra = '') {
    const el = document.createElement('div');
    el.className = `ai-msg ${role} ${extra}`.trim();
    el.innerHTML = `<div class="ai-body">${html}</div>`;
    $('aiLog').appendChild(el);
    return el;
  }
  function addCopy(el, text) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ai-copy'; b.textContent = 'Sao chép';
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(text); }
      catch {   // http trong mạng LAN không có clipboard API
        const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); } catch {} t.remove();
      }
      b.textContent = 'Đã chép'; setTimeout(() => { b.textContent = 'Sao chép'; }, 1500);
    };
    el.appendChild(b);
  }
  const scrollLog = () => { const l = $('aiLog'); l.scrollTop = l.scrollHeight; };

  function renderChat() {
    $('aiLog').innerHTML = '';
    if (!turns.length) {
      $('aiLog').innerHTML = `<div class="ai-hello"><b>Xin chào! Mình là trợ lý của trạm đo lũ.</b>
        Mỗi câu hỏi tự gửi kèm số liệu mới nhất: mực nước, lưu lượng, độ ẩm đất, dự báo, thời tiết và tình trạng cảm biến. Mình cũng tra được dữ liệu cũ, ví dụ "Lúc 3 giờ sáng ngày 15/11 mực nước bao nhiêu?"</div>`;
    }
    for (const t of turns) {
      bubble('user', esc(t.q));
      addCopy(bubble('assistant', toolsHtml(t.tools) + md(t.a)), t.a);
    }
    renderChips();
    scrollLog();
  }
  function renderChips() {
    $('aiChips').innerHTML = quickList().map(q => `<button type="button" class="ai-chip"${busy ? ' disabled' : ''}>${esc(q)}</button>`).join('');
  }
  // Khung trợ lý nổi gọi khi mở hoặc khi đổi trang: làm mới gợi ý và cuộn xuống tin mới nhất
  window.aiWidget = { refresh() { renderChips(); scrollLog(); }, focus() { if (!$('aiInput').disabled) $('aiInput').focus(); } };

  function setBusy(on) {
    $('aiSend').textContent = on ? 'Dừng' : 'Gửi';
    $('aiSend').classList.toggle('stop', on);
    $('aiInput').disabled = on;
    for (const c of $('aiChips').querySelectorAll('button')) c.disabled = on;
  }

  async function ask(question) {
    question = question.trim();
    if (!question || busy) return;
    if (!cfg || !cfg.ready) { location.hash = '#settings'; return; }
    if (!turns.length) $('aiLog').innerHTML = '';
    bubble('user', esc(question));
    const el = bubble('assistant', '<span class="ai-dots"><i></i><i></i><i></i></span>', 'pending');
    scrollLog();
    $('aiInput').value = '';
    busy = new AbortController();
    setBusy(true);

    // Lượt cũ cùng loại API thì gửi lại nguyên vẹn (Claude cần giữ nguyên các khối suy nghĩ); khác loại thì gửi chữ
    const history = turns.flatMap(t => t.kind === cfg.kind ? t.msgs : [{ role: 'user', content: t.q }, { role: 'assistant', content: t.a }]);
    let text = '', done = null, error = null, frame = 0;
    const used = [];   // các lần AI tra cứu dữ liệu trong lượt này
    const paint = () => { frame = 0; el.querySelector('.ai-body').innerHTML = toolsHtml(used) + (text ? md(text) : (used.length ? '<span class="ai-dots"><i></i><i></i><i></i></span>' : '')); scrollLog(); };
    try {
      const r = await fetch('/api/ai/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ history, question }), signal: busy.signal });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'HTTP ' + r.status); }
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.type === 'delta') { text += ev.text; el.classList.remove('pending'); if (!frame) frame = requestAnimationFrame(paint); }
          else if (ev.type === 'tool') { used.push(ev.label); el.classList.remove('pending'); if (!frame) frame = requestAnimationFrame(paint); }
          else if (ev.type === 'done') done = ev;
          else if (ev.type === 'error') error = ev.error;
        }
      }
    } catch (e) {
      error = e.name === 'AbortError' ? 'Đã dừng.' : e.message;
    } finally {
      busy = null;
      setBusy(false);
      if (frame) cancelAnimationFrame(frame);
    }
    el.classList.remove('pending');

    if (done && done.stop === 'refusal') error = 'Mô hình từ chối trả lời câu này. Hãy hỏi cách khác.';
    if (error || !done) {
      // Câu trả lời lỗi / bị dừng không đưa vào lịch sử, để lượt sau vẫn hợp lệ
      el.classList.add('err');
      el.querySelector('.ai-body').innerHTML = toolsHtml(used) + (text ? md(text) : '') + `<p class="ai-err">${esc(error || 'Mất kết nối giữa chừng.')}</p>`;
      scrollLog();
      return;
    }
    paint();
    if (['max_tokens', 'length'].includes(done.stop)) el.querySelector('.ai-body').insertAdjacentHTML('beforeend', '<p class="ai-err">Câu trả lời bị cắt vì quá dài.</p>');
    addCopy(el, text);
    turns.push({ kind: done.kind, msgs: done.messages, q: question, a: text, tools: used });
    saveTurns();
    document.dispatchEvent(new CustomEvent('ai:answer'));   // khung nổi đang đóng thì hiện chấm báo trên nút
  }

  $('aiForm').onsubmit = e => { e.preventDefault(); if (busy) busy.abort(); else ask($('aiInput').value); };
  $('aiInput').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('aiForm').requestSubmit(); } };
  $('aiChips').onclick = e => { const b = e.target.closest('button'); if (b) ask(b.textContent); };
  $('aiNew').onclick = () => { if (busy) busy.abort(); turns = []; saveTurns(); renderChat(); $('aiInput').focus(); };

  // =====================================================================
  // Cài đặt AI
  // =====================================================================
  const EFFORT_LABEL = { '': 'Mặc định của model', low: 'Thấp (nhanh, rẻ)', medium: 'Vừa', high: 'Cao', xhigh: 'Rất cao', max: 'Tối đa' };
  const effortsFor = id => id === 'anthropic' ? cfg.efforts : ['gemini', 'openai'].includes(id) ? ['', 'low', 'medium', 'high'] : null;

  function msg(text, kind) { $('cfgMsg').textContent = text; $('cfgMsg').dataset.kind = kind || ''; }

  function fillProvider(id) {
    const p = cfg.providers[id], prof = cfg.profiles[id];
    $('cfgModel').value = prof.model;
    $('cfgModels').innerHTML = (id === 'anthropic' ? cfg.claudeModels : prof.model ? [prof.model] : []).map(m => `<option value="${esc(m)}">`).join('');
    $('cfgBase').value = prof.baseUrl;
    $('cfgBase').placeholder = p.defaultBaseUrl || 'http://may-chu:cong/v1';
    $('cfgKey').value = '';
    $('cfgKey').placeholder = prof.hasKey ? `Đã lưu key ${prof.keyHint}. Để trống nếu giữ nguyên` : p.needsKey ? 'Dán API key vào đây' : 'Không bắt buộc';
    $('cfgClearKey').hidden = !prof.hasKey;
    $('cfgKeyLink').innerHTML = p.keyUrl ? `Lấy key tại <a href="${esc(p.keyUrl)}" target="_blank" rel="noopener">${esc(new URL(p.keyUrl).host)}</a>` : '';
    const eff = effortsFor(id);
    $('cfgEffortRow').hidden = !eff;
    if (eff) {
      $('cfgEffort').innerHTML = eff.map(v => `<option value="${v}">${EFFORT_LABEL[v]}</option>`).join('');
      $('cfgEffort').value = eff.includes(prof.effort) ? prof.effort : '';
    }
  }

  function renderSettings() {
    $('cfgProvider').innerHTML = Object.entries(cfg.providers).map(([id, p]) => `<option value="${id}">${esc(p.label)}</option>`).join('');
    $('cfgProvider').value = cfg.provider;
    fillProvider(cfg.provider);
    const st = $('aiCfgState');
    st.textContent = cfg.ready ? `Đang dùng: ${cfg.providers[cfg.provider].label} · ${cfg.model}` : 'Chưa gắn API key';
    st.style.color = cfg.ready ? 'var(--normal)' : 'var(--yellow)';
    // Máy khác trong LAN: cần mật khẩu quản trị mới sửa được
    $('cfgAdminRow').hidden = cfg.local;
    $('cfgAdminNote').textContent = cfg.local ? ''
      : cfg.passwordSet ? (cfg.canEdit ? 'Đã đúng mật khẩu quản trị.' : 'Nhập mật khẩu quản trị để sửa cấu hình.')
      : 'Chỉ sửa được trên máy chạy server. Muốn sửa từ máy khác, thêm "adminPassword" vào web/settings.json.';
    for (const el of $('aiCfg').querySelectorAll('input, select, button, textarea')) el.disabled = !cfg.local && !cfg.passwordSet;
    $('cfgPrompt').value = cfg.systemPrompt;
    promptInfo();
  }
  function promptInfo() {
    const v = $('cfgPrompt').value, custom = v.trim() !== cfg.defaultSystemPrompt.trim();
    $('cfgPromptInfo').textContent = `${v.length}/${cfg.maxPrompt} ký tự · ${custom ? 'đã tuỳ chỉnh' : 'mặc định'}`;
    $('cfgPromptInfo').style.color = v.length > cfg.maxPrompt ? 'var(--red)' : '';
  }
  $('cfgPrompt').oninput = promptInfo;
  $('cfgPromptMore').onclick = e => {   // điện thoại: ô system instruction thu gọn sẵn
    e.preventDefault();
    const open = $('cfgPrompt').classList.toggle('open');
    e.currentTarget.textContent = open ? 'Thu gọn' : 'Mở rộng';
  };
  $('cfgPromptReset').onclick = e => {
    e.preventDefault();
    if (!cfg) return;
    $('cfgPrompt').value = cfg.defaultSystemPrompt; promptInfo();
    msg('Đã điền lại bản mặc định, bấm Lưu để áp dụng.', 'warn');
  };

  function renderAiHeader() {
    $('aiModel').textContent = cfg && cfg.ready ? `${cfg.providers[cfg.provider].label.replace(/ \(.*\)$/, '')} · ${cfg.model}` : '';
    $('aiSetup').hidden = !cfg || cfg.ready;
    $('aiForm').hidden = $('aiChips').hidden = !cfg || !cfg.ready;
  }

  const formValues = () => ({
    provider: $('cfgProvider').value, model: $('cfgModel').value.trim(), baseUrl: $('cfgBase').value.trim(),
    apiKey: $('cfgKey').value.trim(), effort: $('cfgEffortRow').hidden ? '' : $('cfgEffort').value,
    systemPrompt: $('cfgPrompt').value,
  });
  function rememberPass() {
    if (!cfg.local && $('cfgAdmin').value) store.set(PASS_KEY, $('cfgAdmin').value, sessionStorage);
  }

  $('cfgProvider').onchange = () => { fillProvider($('cfgProvider').value); msg(''); };
  $('aiCfg').onsubmit = async e => {
    e.preventDefault();
    rememberPass();
    msg('Đang lưu...');
    try {
      cfg = await api('/api/ai/config', formValues());
      renderSettings(); renderAiHeader();
      msg(cfg.ready ? 'Đã lưu. Bấm "Kiểm tra kết nối" để thử key.' : 'Đã lưu, nhưng vẫn thiếu API key hoặc model.', cfg.ready ? 'ok' : 'warn');
    } catch (err) { msg(err.message, 'err'); }
  };
  $('cfgClearKey').onclick = async () => {
    if (!confirm('Xoá API key đã lưu của nhà cung cấp này?')) return;
    rememberPass();
    try { cfg = await api('/api/ai/config', { ...formValues(), apiKey: '', clearKey: true }); renderSettings(); renderAiHeader(); msg('Đã xoá key.', 'ok'); }
    catch (err) { msg(err.message, 'err'); }
  };
  $('cfgTest').onclick = async () => {
    rememberPass();
    msg('Đang kết nối...');
    try {
      const j = await api('/api/ai/models', formValues());
      const cur = $('cfgModel').value.trim();
      $('cfgModels').innerHTML = j.models.map(m => `<option value="${esc(m)}">`).join('');
      const found = !cur || j.models.includes(cur);
      msg(`Kết nối được. Có ${j.models.length} model, gõ vào ô Model để chọn.` + (found ? '' : ` Không thấy "${cur}" trong danh sách, kiểm tra lại tên model.`), found ? 'ok' : 'warn');
    } catch (err) { msg(err.message, 'err'); }
  };

  async function loadConfig() {
    try { cfg = await api('/api/ai/config'); } catch { return; }
    renderSettings(); renderAiHeader();
  }

  // =====================================================================
  // Đánh giá nguy cơ: AI trả JSON theo schemas/risk-assessment.schema.json, hiển thị thành thẻ
  // =====================================================================
  const RISK_TRUST = { thap: 'thấp', vua: 'vừa', cao: 'cao' };
  const riskTag = lv => `<span class="tag" style="--c:${LEVEL[lv].color}">${LEVEL[lv].text}</span>`;
  const list = a => a.length ? `<ul>${a.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : '<div class="meta">Không có</div>';

  function renderRisk(a) {
    const r = a.result;
    $('aiRisk').style.borderLeft = `4px solid ${LEVEL[r.muc_24h_toi].color}`;
    $('aiRiskAt').textContent = `${new Date(a.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })} · ${a.model}`;
    $('aiRiskBody').innerHTML = `
      <div class="risk-levels">
        <div><span class="label">Hiện tại</span>${riskTag(r.muc_hien_tai)}</div>
        <div><span class="label">24 giờ tới</span>${riskTag(r.muc_24h_toi)}</div>
        <div><span class="label">5 ngày tới (mô phỏng)</span>${riskTag(r.muc_5_ngay_toi)}</div>
        <div><span class="label">Lũ quét</span><b style="color:${r.nguy_co_lu_quet ? 'var(--red)' : 'var(--normal)'}">${r.nguy_co_lu_quet ? 'Có nguy cơ' : 'Không'}</b></div>
        <div><span class="label">Độ tin cậy</span><b>${RISK_TRUST[r.do_tin_cay]}</b></div>
      </div>
      <p class="risk-sum">${esc(r.tom_tat)}</p>
      ${r.ghi_chu_du_lieu ? `<div class="warn" style="--lv:var(--yellow);margin:0 0 16px">${esc(r.ghi_chu_du_lieu)}</div>` : ''}
      <div class="risk-cols">
        <div><h3>Lý do</h3>${list(r.ly_do)}</div>
        <div><h3>Khuyến nghị</h3>${list(r.khuyen_nghi)}</div>
        ${r.ngay_dang_chu_y.length ? `<div style="grid-column:1/-1"><h3>Ngày cần chú ý</h3><ul>${r.ngay_dang_chu_y.map(d =>
          `<li><b>${esc(d.ngay)}</b> ${riskTag(d.muc)} ${esc(d.ghi_chu)}</li>`).join('')}</ul></div>` : ''}
      </div>
      <details class="risk-json"><summary>Xem JSON gốc (đúng schema)</summary><pre>${esc(JSON.stringify(r, null, 2))}</pre></details>`;
  }

  let riskBusy = false;
  async function runAssess() {
    if (riskBusy) return;
    if (!cfg || !cfg.ready) { location.hash = '#settings'; return; }
    riskBusy = true;
    $('aiRiskBtn').disabled = true; $('aiRiskBtn').textContent = 'Đang đánh giá...';
    try { renderRisk(await api('/api/ai/assess', {})); }
    catch (e) { $('aiRiskBody').innerHTML = `<p class="ai-err">${esc(e.message)}</p>`; }
    finally { riskBusy = false; $('aiRiskBtn').disabled = false; $('aiRiskBtn').textContent = 'Đánh giá lại'; }
  }
  $('aiRiskBtn').onclick = runAssess;
  // (Nút "Đánh giá nguy cơ" nằm sẵn trên trang Tổng quan, không còn lối tắt từ trang Trợ lý AI riêng)

  async function loadLastRisk() {
    try { const a = await api('/api/ai/assess'); if (a.result) { renderRisk(a); $('aiRiskBtn').textContent = 'Đánh giá lại'; } } catch {}
  }
  // =====================================================================
  // Thẻ "Cảm biến" (trang Tình trạng trạm): kết quả anomaly.js + AI giải thích
  // =====================================================================
  const SENS_STATE = { binh_thuong: ['Bình thường', 'var(--normal)'], can_theo_doi: ['Cần theo dõi', 'var(--yellow)'], nghi_loi: ['Nghi lỗi', 'var(--red)'] };
  let sensHours = 24;
  async function loadSensors() {
    let j;
    try { j = await api('/api/ai/sensors?hours=' + sensHours); } catch { return; }
    const rows = Object.values(j.summary).map(s => {
      const [txt, color] = SENS_STATE[s.trang_thai];
      return `<div class="sens-row"><span>${esc(s.ten)}${s.loai.length ? `<small>${esc(s.loai.join(' · '))}</small>` : ''}</span>
        <b style="color:${color};white-space:nowrap">${txt}${s.so_lan ? ` · ${s.so_lan} lần` : ''}</b></div>`;
    }).join('');
    const fmt = t => new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
    const list = j.anomalies.slice(0, 12).map(a => `<li><b>${fmt(a.start)}</b> ${esc(a.label)}${a.count > 1 ? ` (${a.count} lần)` : ''}<br><span class="label">${esc(a.detail)}</span></li>`).join('');
    $('sensBody').innerHTML = rows + (list ? `<ul class="sens-list">${list}</ul>` : `<div class="empty">Không thấy dấu hiệu bất thường trong ${sensHours === 24 ? '24 giờ' : '7 ngày'} qua.</div>`);
  }
  $('sensSeg').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    for (const o of $('sensSeg').querySelectorAll('button')) o.classList.toggle('on', o === b);
    sensHours = Number(b.dataset.h); loadSensors();
  };
  $('sensAi').onclick = async () => {
    if (!cfg || !cfg.ready) { location.hash = '#settings'; return; }
    const btn = $('sensAi'); btn.disabled = true; btn.textContent = 'AI đang phân tích...';
    try { const r = await api('/api/ai/sensors/explain', {}); $('sensAiOut').innerHTML = `<div class="sens-ai">${md(r.text)}</div>`; }
    catch (err) { $('sensAiOut').innerHTML = `<p class="ai-err">${esc(err.message)}</p>`; }
    finally { btn.disabled = false; btn.textContent = 'AI giải thích'; }
  };

  renderChat();
  loadConfig();
  loadLastRisk();
  loadSensors();
  setInterval(loadSensors, 60000);
})();
