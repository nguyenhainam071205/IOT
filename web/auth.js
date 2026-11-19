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
const OPEN = new Set(['/login', '/api/login', '/api/logout']);

const hashPass = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const hmac = (secret, s) => crypto.createHmac('sha256', secret).update(s).digest('hex');
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookieOf = req => {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
};

const LOGIN_HTML = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Đăng nhập · Trạm đo lũ</title><style>
:root{--bg:#f0f2f5;--card:#fff;--ink:#111827;--muted:#5b6573;--line:#e4e7ec;--accent:#1d6fe8;--red:#dc2626}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f14;--card:#121821;--ink:#e6edf3;--muted:#97a3b0;--line:#223040;--accent:#4c8dff;--red:#f05252}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px "Segoe UI",Roboto,Arial,sans-serif;padding:16px;box-sizing:border-box}
form{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px;width:100%;max-width:360px;display:grid;gap:14px;box-sizing:border-box}
h1{font-size:20px;margin:0}p{margin:0;color:var(--muted);font-size:14px}
input{font:inherit;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
button{font:inherit;font-weight:600;padding:12px;border:0;border-radius:10px;background:var(--accent);color:#fff;cursor:pointer}
#err{color:var(--red);font-weight:600;min-height:20px;font-size:14px}</style></head><body>
<form id="f"><h1>Trạm đo lũ</h1><p>Dashboard đang được bảo vệ. Nhập mật khẩu để tiếp tục.</p>
<input id="pw" type="password" placeholder="Mật khẩu" autocomplete="current-password" autofocus required>
<button>Đăng nhập</button><div id="err" role="alert"></div></form>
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
