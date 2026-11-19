// Gửi email qua SMTP, viết tay bằng net/tls có sẵn của Node để khỏi cần npm install (thay cho nodemailer).
// Hỗ trợ: cổng 465 (TLS ngay từ đầu, Gmail mặc định) và 587 (STARTTLS); đăng nhập AUTH LOGIN; email HTML + chữ thường.
//   await sendMail({ host, port, user, pass }, { from, to: ['a@b.c'], subject, text, html })
// Gmail: host smtp.gmail.com, cổng 465, user = địa chỉ Gmail, pass = Mật khẩu ứng dụng 16 ký tự
// (myaccount.google.com/apppasswords, cần bật xác minh 2 bước).
const net = require('net');
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

const TIMEOUT_MS = 20000;
const EMAIL_RE = /^[^\s@<>,;"'\r\n]+@[^\s@<>,;"'\r\n]+\.[^\s@<>,;"'\r\n]+$/;
const isEmail = s => typeof s === 'string' && s.length <= 254 && EMAIL_RE.test(s);

// Đọc từng phản hồi SMTP (có thể nhiều dòng "250-..." rồi kết thúc bằng "250 ...")
function replyReader(sock) {
  let buf = '', waiting = null, error = null;
  const queue = [];
  const flush = () => {
    let m;
    while ((m = buf.match(/^(\d{3})([ -])([^\r\n]*)\r?\n/))) {
      buf = buf.slice(m[0].length);
      (flush.lines = flush.lines || []).push(m[3]);
      if (m[2] === ' ') { queue.push({ code: Number(m[1]), text: flush.lines.join(' ') }); flush.lines = []; }
    }
    if (waiting && (queue.length || error)) { const w = waiting; waiting = null; error ? w.reject(error) : w.resolve(queue.shift()); }
  };
  const onData = d => { buf += d.toString('utf8'); flush(); };
  const onErr = e => { error = e; flush(); };
  return {
    attach(s) { s.on('data', onData); s.on('error', onErr); s.on('close', () => onErr(new Error('Máy chủ email đóng kết nối'))); },
    detach(s) { s.removeListener('data', onData); },
    next() { return new Promise((resolve, reject) => { waiting = { resolve, reject }; flush(); }); },
  };
}

// Base64 cắt dòng 76 ký tự theo chuẩn MIME
const b64 = s => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
const encodeHeader = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const noCrlf = s => String(s).replace(/[\r\n]+/g, ' ');   // chặn chèn header qua tiêu đề / tên

function buildMessage({ from, fromName, to, subject, text, html }) {
  const boundary = 'b_' + crypto.randomBytes(12).toString('hex');
  const domain = from.split('@')[1];
  const headers = [
    `From: ${fromName ? `${encodeHeader(noCrlf(fromName))} <${from}>` : from}`,
    `To: ${to.join(', ')}`,
    `Subject: ${encodeHeader(noCrlf(subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomBytes(16).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type, body) => `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(body)}\r\n`;
  return `${headers.join('\r\n')}\r\n\r\n${part('text/plain', text || '')}${html ? part('text/html', html) : ''}--${boundary}--\r\n`;
}

async function sendMail(smtp, mail) {
  const port = Number(smtp.port) || 465;
  const to = [].concat(mail.to).filter(Boolean);
  if (!smtp.host || !smtp.user || !smtp.pass) throw new Error('Thiếu máy chủ, tài khoản hoặc mật khẩu email');
  if (!isEmail(mail.from)) throw new Error('Địa chỉ người gửi không hợp lệ');
  if (!to.length || !to.every(isEmail)) throw new Error('Địa chỉ người nhận không hợp lệ');

  const reader = replyReader();
  let sock = port === 465
    ? tls.connect({ host: smtp.host, port, servername: smtp.host })
    : net.connect({ host: smtp.host, port });
  sock.setTimeout(TIMEOUT_MS, () => sock.destroy(new Error('Quá thời gian chờ máy chủ email')));
  reader.attach(sock);

  const send = line => sock.write(line + '\r\n');
  const expect = async (codes, what) => {
    const r = await reader.next();
    if (!codes.includes(r.code)) {
      const hint = r.code === 535 || r.code === 534 ? 'Sai tài khoản hoặc mật khẩu ứng dụng (Gmail cần Mật khẩu ứng dụng, không dùng mật khẩu thường)' : `Máy chủ email từ chối ở bước ${what}`;
      throw new Error(`${hint} (SMTP ${r.code}: ${r.text.slice(0, 200)})`);
    }
    return r;
  };
  const hostname = (os.hostname() || 'localhost').replace(/[^\w.-]/g, '') || 'localhost';
  try {
    await expect([220], 'kết nối');
    send(`EHLO ${hostname}`);
    let ehlo = await expect([250], 'EHLO');
    if (port !== 465) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('Máy chủ email không hỗ trợ STARTTLS, không gửi mật khẩu qua kết nối không mã hoá');
      send('STARTTLS');
      await expect([220], 'STARTTLS');
      reader.detach(sock);
      sock = tls.connect({ socket: sock, servername: smtp.host });
      sock.setTimeout(TIMEOUT_MS, () => sock.destroy(new Error('Quá thời gian chờ máy chủ email')));
      reader.attach(sock);
      await new Promise((resolve, reject) => { sock.once('secureConnect', resolve); sock.once('error', reject); });
      send(`EHLO ${hostname}`);
      ehlo = await expect([250], 'EHLO');
    }
    send('AUTH LOGIN');
    await expect([334], 'đăng nhập');
    send(Buffer.from(smtp.user).toString('base64'));
    await expect([334], 'đăng nhập');
    send(Buffer.from(String(smtp.pass).replace(/\s+/g, '')).toString('base64'));   // Gmail hiển thị mật khẩu ứng dụng có dấu cách
    await expect([235], 'đăng nhập');
    send(`MAIL FROM:<${mail.from}>`);
    await expect([250], 'MAIL FROM');
    for (const r of to) { send(`RCPT TO:<${r}>`); await expect([250, 251], `người nhận ${r}`); }
    send('DATA');
    await expect([354], 'DATA');
    // Dòng bắt đầu bằng "." phải nhân đôi dấu chấm (dot-stuffing); kết thúc bằng một dòng chỉ có "."
    sock.write(buildMessage({ ...mail, to }).replace(/^\./gm, '..') + '\r\n.\r\n');
    await expect([250], 'gửi nội dung');
    send('QUIT');
  } finally {
    setTimeout(() => sock.destroy(), 500).unref();
  }
}

module.exports = { sendMail, isEmail };
