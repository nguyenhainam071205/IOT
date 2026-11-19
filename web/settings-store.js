// Dùng chung cho ai.js và notify-email.js: đọc / ghi settings.json, quyền quản trị, đọc body JSON.
// settings.json không đưa lên git; mỗi máy tự tạo (xem settings.example.json).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SETTINGS_FILE = path.join(__dirname, 'settings.json');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {}; } catch { return {}; }
}
function writeSettings(s) {
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, SETTINGS_FILE);   // ghi file tạm rồi đổi tên, tránh hỏng settings.json nếu tắt máy giữa chừng
}

// Quản trị = máy đang chạy server, hoặc gửi đúng mật khẩu adminPassword trong header X-Admin-Password
const isLocal = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
function sameSecret(a, b) {
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}
function isAdmin(req, settings = readSettings()) {
  if (isLocal(req)) return true;
  const given = req.headers['x-admin-password'];
  return !!settings.adminPassword && typeof given === 'string' && sameSecret(given, settings.adminPassword);
}
const forbidden = settings => (settings.adminPassword ? 'Sai mật khẩu quản trị'
  : 'Chỉ sửa được trên máy chạy server (hoặc đặt "adminPassword" trong settings.json)');

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let body = '', size = 0;
    req.setEncoding('utf8');
    req.on('data', c => {
      size += Buffer.byteLength(c);
      if (size > limit) { reject(Object.assign(new Error('noi dung qua lon'), { code: 413 })); req.destroy(); }
      else body += c;
    });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(Object.assign(new Error('JSON khong hop le'), { code: 400 })); } });
    req.on('error', reject);
  });
}

module.exports = { readSettings, writeSettings, isLocal, isAdmin, forbidden, readBody };
