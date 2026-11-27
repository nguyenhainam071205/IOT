// Bảo vệ dashboard bằng mật khẩu (tuỳ chọn, mặc định tắt). Bật trên trang Cài đặt → "Bảo vệ dashboard".
// Khi bật: máy khác trong mạng LAN phải đăng nhập mới xem được dashboard / gọi API. Không áp dụng cho:
//   - máy chạy server (localhost)       - ESP32 gửi POST /flood (đã có X-Api-Key tuỳ chọn riêng)
// Mật khẩu lưu dạng băm scrypt trong settings.json → "auth"; phiên đăng nhập là cookie ký HMAC, hạn 30 ngày.
// Đổi mật khẩu thì mọi phiên cũ hết hiệu lực.
const crypto = require('crypto');
const { readSettings, writeSettings, isLocal, isAdmin, forbidden, readBody } = require('./settings-store');

const COOKIE = 'tdl_session';
const SESSION_MS = 30 * 86400000;
const FAIL_N = 10, FAIL_MS = 10 * 60 * 1000;   // sai quá 10 lần / 10 phút thì khoá tạm
// Logo, icon và manifest không chứa dữ liệu, để mở cho trang đăng nhập và màn hình chính điện thoại dùng được
const OPEN = new Set(['/login', '/api/login', '/api/logout', '/logo.svg', '/favicon.ico', '/manifest.webmanifest',
  '/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png']);

const hashPass = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const hmac = (secret, s) => crypto.createHmac('sha256', secret).update(s).digest('hex');
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookieOf = req => {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
};

const LOGIN_HTML = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Đăng nhập · Trạm đo lũ</title><link rel="icon" href="/logo.svg?v=2" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=2"><meta name="theme-color" content="#2563eb">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Lexend:wght@300;400;500;600&display=swap" rel="stylesheet"><style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#0f172a;--muted:#64748b;--line:#e5e7eb;--accent:#2563eb;--red:#dc2626;
--sky:#eaf1fe;--hill:#cfe0fb;--hill2:#b6cff7;--water:#3b82f6;--water2:#93c5fd;--pole:#334155;--pale:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f15;--card:#111722;--ink:#e5e9f0;--muted:#8b95a7;--line:#1f2733;--accent:#4f8cff;--red:#f05252;
--sky:#131c2b;--hill:#1a2638;--hill2:#22324a;--water:#3b82f6;--water2:#1e40af;--pole:#cbd5e1;--pale:#0f172a}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;grid-template-columns:1.1fr 1fr;background:var(--card);color:var(--ink);font:15px/1.55 Lexend,system-ui,"Segoe UI",Roboto,sans-serif}
.art{position:relative;background:var(--sky);display:flex;flex-direction:column;padding:40px;overflow:hidden;min-height:100vh}
.art svg{position:absolute;left:0;right:0;bottom:0;width:100%;height:auto;z-index:0}
.art .brand{position:relative;z-index:1;display:flex;align-items:center;gap:12px;font-weight:600;font-size:17px}
.art .brand img{width:36px;height:36px}
.art .pitch{position:relative;z-index:1;max-width:420px;margin-top:64px}
.art h2{font-size:28px;line-height:1.25;font-weight:600;letter-spacing:-.01em;margin:0 0 10px}
.art p{margin:0;color:var(--muted);font-weight:300}
main{display:grid;place-items:center;padding:32px}
form{width:100%;max-width:360px;display:grid;gap:14px}
h1{font-size:22px;font-weight:600;margin:0}form p{margin:0 0 8px;color:var(--muted);font-size:14px;font-weight:300}
label{font-size:13.5px;font-weight:500;display:grid;gap:6px}
input{font:inherit;padding:11px 12px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
input:focus{outline:2px solid var(--accent);outline-offset:-1px;border-color:transparent}
button{font:inherit;font-weight:500;padding:11px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer}
#err{color:var(--red);font-weight:500;min-height:20px;font-size:13.5px}
.foot{font-size:12.5px;color:var(--muted);font-weight:300;margin-top:8px}
@media (max-width:820px){body{grid-template-columns:1fr}.art{min-height:0;height:240px;padding:20px}.art .pitch{display:none}.art svg{height:auto}body{align-content:start}main{padding:28px 20px 40px;place-items:start center}}
</style></head><body>
<aside class="art" aria-hidden="true">
<div class="brand"><img src="/logo.svg?v=2" alt="">Trạm đo lũ</div>
<div class="pitch"><h2>Theo dõi mực nước, lưu lượng và độ ẩm đất theo thời gian thực</h2><p>Cảnh báo sớm khi nước dâng, dự báo 10 phút tới và mô phỏng theo dự báo mưa 5 ngày.</p></div>
<svg viewBox="0 0 480 220" preserveAspectRatio="xMidYMax meet">
<g stroke="var(--water2)" stroke-width="1.8" stroke-linecap="round"><path d="M60 10l-5 12M120 26l-5 12M180 6l-5 12M240 30l-5 12M300 12l-5 12M360 28l-5 12M420 8l-5 12M90 52l-5 12M210 60l-5 12M330 56l-5 12M450 48l-5 12"/></g>
<path d="M0 140c50-30 110-40 170-26s110 6 170-14 100-20 140 2v118H0z" fill="var(--hill)"/>
<path d="M40 160c60-26 130-30 200-14s140 2 240-14v88H40z" fill="var(--hill2)"/>
<path d="M0 172c20-6 40-6 60 0s40 6 60 0 40-6 60 0 40 6 60 0 40-6 60 0 40 6 60 0 40-6 60 0 40 6 60 0V220H0z" fill="var(--water2)"/>
<path d="M0 182c20-6 40-6 60 0s40 6 60 0 40-6 60 0 40 6 60 0 40-6 60 0 40 6 60 0 40-6 60 0 40 6 60 0" fill="none" stroke="var(--water)" stroke-width="2.6" stroke-linecap="round"/>
<rect x="290" y="96" width="14" height="96" rx="2" fill="var(--pale)" stroke="var(--pole)" stroke-width="2"/>
<path d="M290 108h8M290 120h5M290 132h8M290 144h5M290 156h8M290 168h5" stroke="var(--pole)" stroke-width="2"/>
<path d="M290 128h14" stroke="#dc2626" stroke-width="2.6"/><path d="M290 146h14" stroke="#ca8a04" stroke-width="2.6"/>
<path d="M386 196V70M386 78h-38" stroke="var(--pole)" stroke-width="4" stroke-linecap="round"/>
<rect x="336" y="78" width="22" height="11" rx="2.5" fill="var(--pole)"/>
<path d="M342 98q5 5 10 0M339 107q8 8 16 0" fill="none" stroke="var(--water)" stroke-width="2" stroke-linecap="round"/>
<rect x="372" y="104" width="28" height="22" rx="3" fill="#2563eb"/><circle cx="393" cy="111" r="2.2" fill="#4ade80"/>
<path d="M420 112l15 26h-30z" fill="#ffd400" stroke="#ffd400" stroke-width="3" stroke-linejoin="round"/>
<path d="M420 117l11 19h-22z" fill="none" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/>
<path d="M415 131q1.2-1 2.5 0t2.5 0 2.5 0 2.5 0" fill="none" stroke="#111" stroke-width="1.2"/>
<path d="M420 138v54" stroke="var(--pole)" stroke-width="2.6" stroke-linecap="round"/>
<path d="M386 58a12 12 0 0 1 12 12M386 48a22 22 0 0 1 22 22" fill="none" stroke="var(--water)" stroke-width="2" stroke-linecap="round"/>
</svg>
</aside>
<main><form id="f"><h1>Đăng nhập</h1><p>Dashboard đang được bảo vệ. Nhập mật khẩu để tiếp tục.</p>
<label>Mật khẩu<input id="pw" type="password" autocomplete="current-password" autofocus required></label>
<button>Đăng nhập</button><div id="err" role="alert"></div>
<div class="foot">Máy chạy server không cần đăng nhập. Quên mật khẩu? Đổi trong Cài đặt → Bảo mật trên máy chạy server.</div></form></main>
<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const err=document.getElementById('err');err.textContent='';
try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('pw').value})});
const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Lỗi '+r.status);location.href='/'+(location.hash||'')}catch(x){err.textContent=x.message}}</script></body></html>`;

module.exports = function createAuth({ sendJson }) {
  const fails = new Map();
  const conf = (s = readSettings()) => (s.auth && s.auth.passHash && s.auth.salt && s.auth.secret ? s.auth : null);

  function validSession(req, a) {
    const v = cookieOf(req), i = v.indexOf('.');
    if (i < 0) return false;
    const exp = v.slice(0, i), sig = v.slice(i + 1);
    return /^\d+$/.test(exp) && Number(exp) > Date.now() && safeEq(sig, hmac(a.secret, exp));
  }
  function setCookie(res, a) {
    const exp = String(Date.now() + SESSION_MS);
    res.setHeader('Set-Cookie', `${COOKIE}=${exp}.${hmac(a.secret, exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`);
  }

  async function login(req, res) {
    const a = conf();
    if (!a) return sendJson(res, 200, { ok: true });
    const ip = req.socket.remoteAddress, now = Date.now();
    const list = (fails.get(ip) || []).filter(t => now - t < FAIL_MS);
    if (list.length >= FAIL_N) return sendJson(res, 429, { error: 'Sai quá nhiều lần, thử lại sau 10 phút' });
    let b;
    try { b = await readBody(req, 4096); } catch (e) { return sendJson(res, e.code || 400, { error: e.message }); }
    if (typeof b.password !== 'string' || !safeEq(hashPass(b.password, a.salt), a.passHash)) {
      list.push(now); fails.set(ip, list);
      return sendJson(res, 401, { error: 'Sai mật khẩu' });
    }
    fails.delete(ip);
    setCookie(res, a);
    sendJson(res, 200, { ok: true });
  }

  async function saveConfig(req, res) {
    const s = readSettings();
    if (!isAdmin(req, s)) return sendJson(res, 403, { error: forbidden(s) });
    let b;
    try { b = await readBody(req, 4096); } catch (e) { return sendJson(res, e.code || 400, { error: e.message }); }
    if (b.disable) delete s.auth;
    else {
      if (typeof b.password !== 'string' || b.password.length < 6 || b.password.length > 100) return sendJson(res, 400, { error: 'Mật khẩu dài từ 6 đến 100 ký tự' });
      const salt = crypto.randomBytes(16).toString('hex');
      s.auth = { salt, passHash: hashPass(b.password, salt), secret: crypto.randomBytes(32).toString('hex') };   // secret mới: mọi phiên cũ hết hạn
    }
    try { writeSettings(s); } catch (e) { return sendJson(res, 500, { error: 'Không ghi được settings.json: ' + e.message }); }
    if (s.auth) setCookie(res, s.auth);   // người vừa đặt mật khẩu vẫn đăng nhập
    console.log(s.auth ? 'Da bat mat khau dashboard' : 'Da tat mat khau dashboard');
    sendJson(res, 200, { enabled: !!s.auth, local: isLocal(req), canEdit: true });
  }

  // Gọi đầu tiên cho mọi request. Trả true nếu đã trả lời (trang đăng nhập, 401...), false để xử lý tiếp như bình thường.
  function handle(req, res, url) {
    const p = url.pathname;
    if (p === '/login' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(LOGIN_HTML); return true;
    }
    if (p === '/api/login' && req.method === 'POST') { login(req, res).catch(() => sendJson(res, 500, { error: 'Lỗi máy chủ' })); return true; }
    if (p === '/api/logout') {
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      sendJson(res, 200, { ok: true }); return true;
    }
    if (p === '/api/auth/config') {
      if (req.method === 'POST') { saveConfig(req, res).catch(() => sendJson(res, 500, { error: 'Lỗi máy chủ' })); return true; }
      const s = readSettings();
      sendJson(res, 200, { enabled: !!conf(s), local: isLocal(req), canEdit: isAdmin(req, s), passwordSet: !!s.adminPassword }); return true;
    }
    const a = conf();
    if (!a || isLocal(req) || OPEN.has(p) || (req.method === 'POST' && p === '/flood') || validSession(req, a)) return false;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) { res.writeHead(302, { Location: '/login' }); res.end(); return true; }
    sendJson(res, 401, { error: 'Cần đăng nhập' });
    return true;
  }

  return { handle };
};
