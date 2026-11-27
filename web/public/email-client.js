// Mục "Thông báo email" trên trang Cài đặt (server: notify-email.js). Mật khẩu ứng dụng không bao giờ về tới trình duyệt.
(() => {
  'use strict';
  const PASS_KEY = 'aiAdmin';   // dùng chung mật khẩu quản trị với phần Cài đặt AI
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TYPE = { 'canh-bao': 'Cảnh báo', 'mat-ket-noi': 'Mất kết nối', 'co-lai-ket-noi': 'Có lại kết nối', 'bao-cao-ngay': 'Báo cáo ngày', thu: 'Email thử' };
  let cfg = null;

  async function api(url, body) {
    const headers = { 'Content-Type': 'application/json' };
    try { const p = sessionStorage.getItem(PASS_KEY); if (p) headers['X-Admin-Password'] = p; } catch {}
    const r = await fetch(url, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  const msg = (text, kind) => { $('mailMsg').textContent = text; $('mailMsg').dataset.kind = kind || ''; };

  function render() {
    $('mailUser').value = cfg.user;
    $('mailPass').value = '';
    $('mailPass').placeholder = cfg.hasPass ? `Đã lưu ${cfg.passHint}. Để trống nếu giữ nguyên` : 'Dán mật khẩu ứng dụng 16 ký tự';
    $('mailClearPass').hidden = !cfg.hasPass;
    $('mailTo').value = cfg.to.join(', ');
    $('mailAlerts').checked = cfg.alerts; $('mailOffline').checked = cfg.offline;
    $('mailDaily').checked = cfg.daily; $('mailAt').value = cfg.dailyAt; $('mailAi').checked = cfg.useAi;
    $('mailHost').value = cfg.host; $('mailPort').value = String(cfg.port);
    $('mailDash').value = cfg.dashboardUrl; $('mailDash').placeholder = cfg.dashboardDefault;
    $('mailDashHint').textContent = `Để trống = ${cfg.dashboardDefault} (địa chỉ máy này trong mạng LAN).`;
    $('mailState').textContent = cfg.ready ? 'Đang bật' : 'Chưa cấu hình';
    $('mailState').style.color = cfg.ready ? 'var(--normal)' : 'var(--yellow)';
    const locked = !cfg.local && !cfg.passwordSet;
    for (const el of $('mailCfg').querySelectorAll('input, select, button')) el.disabled = locked;
    $('mailAdminNote').textContent = cfg.local ? '' : cfg.passwordSet ? 'Cần mật khẩu quản trị (nhập ở mục Mô hình AI phía trên).'
      : 'Chỉ sửa được trên máy chạy server.';
    $('mailLog').innerHTML = cfg.log.length ? `<div class="mail-log">${cfg.log.map(l => `<div>
        <span>${new Date(l.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })} · ${TYPE[l.type] || l.type}</span>
        <b style="color:${l.ok ? 'var(--normal)' : 'var(--red)'}" title="${esc(l.error || l.subject)}">${l.ok ? 'Đã gửi' : 'Lỗi'}</b></div>`).join('')}</div>`
      : '<div class="empty">Chưa gửi email nào từ lúc bật server.</div>';
  }

  const values = () => ({
    user: $('mailUser').value.trim(), pass: $('mailPass').value, to: $('mailTo').value,
    alerts: $('mailAlerts').checked, offline: $('mailOffline').checked, daily: $('mailDaily').checked, dailyAt: $('mailAt').value, useAi: $('mailAi').checked,
    host: $('mailHost').value.trim(), port: Number($('mailPort').value), dashboardUrl: $('mailDash').value.trim(),
  });
  const rememberPass = () => { try { const v = $('cfgAdmin').value; if (v) sessionStorage.setItem(PASS_KEY, v); } catch {} };
  async function save(extra = {}) {
    rememberPass();
    cfg = await api('/api/email/config', { ...values(), ...extra });
    render();
  }
  async function busy(btn, label, fn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = label;
    try { await fn(); } finally { btn.disabled = false; btn.textContent = old; }
  }

  $('mailCfg').onsubmit = async e => {
    e.preventDefault();
    msg('Đang lưu...');
    try { await save(); msg(cfg.ready ? 'Đã lưu. Bấm "Gửi email thử" để kiểm tra.' : 'Đã lưu, nhưng còn thiếu email gửi hoặc mật khẩu ứng dụng.', cfg.ready ? 'ok' : 'warn'); }
    catch (err) { msg(err.message, 'err'); }
  };
  // Gửi thử / báo cáo: lưu cấu hình đang nhập trước, rồi mới gửi
  $('mailTest').onclick = () => busy($('mailTest'), 'Đang gửi...', async () => {
    msg('Đang lưu và gửi email thử...');
    try { await save(); const r = await api('/api/email/test', {}); msg(`Đã gửi email thử tới ${r.to.join(', ')}. Kiểm tra hộp thư (cả mục Spam).`, 'ok'); }
    catch (err) { msg(err.message, 'err'); }
    loadConfig();
  });
  $('mailReport').onclick = () => busy($('mailReport'), 'Đang gửi...', async () => {
    msg('Đang tạo báo cáo (có nhận xét AI) và gửi...');
    try { await save(); const r = await api('/api/email/report', {}); msg(`Đã gửi báo cáo hôm nay tới ${r.to.join(', ')}.`, 'ok'); }
    catch (err) { msg(err.message, 'err'); }
    loadConfig();
  });
  $('mailClearPass').onclick = async () => {
    if (!confirm('Xoá mật khẩu ứng dụng đã lưu? Email sẽ ngừng gửi.')) return;
    try { await save({ pass: '', clearPass: true }); msg('Đã xoá mật khẩu.', 'ok'); } catch (err) { msg(err.message, 'err'); }
  };

  async function loadConfig() {
    try { cfg = await api('/api/email/config'); } catch { return; }
    render();
  }
  loadConfig();
  setInterval(() => { if (location.hash === '#settings' && !$('mailCfg').contains(document.activeElement)) loadConfig(); }, 30000);

  // ---------- Bảo vệ dashboard bằng mật khẩu (auth.js) ----------
  const authMsg = (t, ok) => { $('authMsg').textContent = t; $('authMsg').style.color = ok === false ? 'var(--red)' : ok ? 'var(--normal)' : ''; };
  function renderAuth(a) {
    $('authState').textContent = a.enabled ? 'Đang bật' : 'Đang tắt (ai trong mạng LAN cũng xem được)';
    $('authState').style.color = a.enabled ? 'var(--normal)' : 'var(--yellow)';
    $('authOff').hidden = !a.enabled;
    $('authLogout').hidden = !a.enabled || a.local;
    for (const el of $('authForm').querySelectorAll('input, button')) if (el.id !== 'authLogout') el.disabled = !a.canEdit;
    if (!a.canEdit) authMsg(a.passwordSet ? 'Cần mật khẩu quản trị (nhập ở mục Mô hình AI phía trên).' : 'Chỉ đổi được trên máy chạy server.');
  }
  async function loadAuth() { try { renderAuth(await api('/api/auth/config')); } catch {} }
  $('authForm').onsubmit = async e => {
    e.preventDefault();
    rememberPass();
    try { renderAuth(await api('/api/auth/config', { password: $('authPass').value })); $('authPass').value = ''; authMsg('Đã bật bảo vệ. Máy khác cần đăng nhập bằng mật khẩu này.', true); }
    catch (err) { authMsg(err.message, false); }
  };
  $('authOff').onclick = async () => {
    if (!confirm('Tắt bảo vệ? Ai trong mạng LAN cũng xem được dashboard.')) return;
    rememberPass();
    try { renderAuth(await api('/api/auth/config', { disable: true })); authMsg('Đã tắt bảo vệ.', true); } catch (err) { authMsg(err.message, false); }
  };
  $('authLogout').onclick = async () => { await fetch('/api/logout'); location.href = '/login'; };
  loadAuth();
})();
