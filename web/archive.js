// Lưu trữ data.jsonl để file không phình mãi: bản tin cũ hơn KEEP_DAYS ngày được chuyển sang
// data-archive/YYYY-MM.jsonl.gz (nén gzip, theo tháng). Không xoá dữ liệu nào.
//   rotate()                  chạy lúc bật server và 03:00 hằng ngày (server.js)
//   append(rec)               ghi thêm một bản tin (ghi đồng bộ, nên không chen ngang được lúc đang lưu trữ)
//   readRecords(fromMs, toMs) đọc bản tin trong khoảng, cả từ data.jsonl lẫn kho lưu trữ (cho trợ lý AI tra cứu)
//   node archive.js           chạy lưu trữ bằng tay
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DATA_FILE = path.join(__dirname, 'data.jsonl');
const ARCHIVE_DIR = path.join(__dirname, 'data-archive');
const KEEP_DAYS = 14;   // data.jsonl giữ 14 ngày (~60 MB nếu gửi 5 giây/lần); server nạp cả file này lúc khởi động

const pad2 = n => String(n).padStart(2, '0');
const monthKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
const timeOf = line => { try { return Date.parse(JSON.parse(line).received_at); } catch { return NaN; } };

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function readGz(file) {
  try { return zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}

function append(rec) {
  fs.appendFileSync(DATA_FILE, JSON.stringify(rec) + '\n');
}

function rotate(keepDays = KEEP_DAYS) {
  if (!fs.existsSync(DATA_FILE)) return { moved: 0 };
  const from = Date.now() - keepDays * 86400000;
  const lines = fs.readFileSync(DATA_FILE, 'utf8').split('\n').filter(Boolean);
  const keep = [], old = new Map();   // tháng -> các dòng
  for (const line of lines) {
    const t = timeOf(line);
    if (isFinite(t) && t < from) { const k = monthKey(t); (old.get(k) || old.set(k, []).get(k)).push(line); }
    else keep.push(line);   // dòng hỏng cũng giữ lại, không làm mất gì
  }
  if (!old.size) return { moved: 0 };
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  let moved = 0;
  // Ghi kho lưu trữ trước, xong hết mới cắt data.jsonl: lỗi giữa chừng thì cùng lắm trùng dòng, không mất dòng
  for (const [k, list] of old) {
    const file = path.join(ARCHIVE_DIR, `${k}.jsonl.gz`);
    writeAtomic(file, zlib.gzipSync(readGz(file) + list.join('\n') + '\n'));
    moved += list.length;
  }
  writeAtomic(DATA_FILE, keep.length ? keep.join('\n') + '\n' : '');
  console.log(`Luu tru: chuyen ${moved} ban tin cu hon ${keepDays} ngay sang data-archive/ (${[...old.keys()].join(', ')})`);
  return { moved, months: [...old.keys()] };
}

// Bản tin trong [fromMs, toMs], cũ nhất trước
function readRecords(fromMs, toMs) {
  const texts = [];
  const months = new Set();
  for (let d = new Date(fromMs); d.getTime() <= toMs; d.setDate(d.getDate() + 1)) months.add(monthKey(d.getTime()));
  months.add(monthKey(toMs));
  for (const k of months) texts.push(readGz(path.join(ARCHIVE_DIR, `${k}.jsonl.gz`)));
  try { texts.push(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
  const out = [];
  for (const text of texts) {
    for (const line of text.split('\n')) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      const t = Date.parse(r.received_at);
      if (t >= fromMs && t <= toMs) out.push(r);
    }
  }
  return out.sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));
}

module.exports = { rotate, append, readRecords, KEEP_DAYS, DATA_FILE };

if (require.main === module) console.log(rotate());
