// Đường dẫn dùng chung của web server, gom một chỗ để dễ đổi cấu trúc thư mục.
//   web/public/  file trình duyệt tải về (index.html, *.js, logo, icon, three.js)
//   web/data/    dữ liệu và cấu hình riêng của máy, không đưa lên git
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });   // máy mới clone về chưa có thư mục data/

module.exports = {
  ROOT,
  DATA_DIR,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  DATA_FILE: path.join(DATA_DIR, 'data.jsonl'),          // mỗi dòng một bản tin
  ARCHIVE_DIR: path.join(DATA_DIR, 'data-archive'),      // bản tin cũ hơn 14 ngày, nén gzip theo tháng
  SETTINGS_FILE: path.join(DATA_DIR, 'settings.json'),   // AI, email, mật khẩu... (tạo từ settings.example.json)
  WEATHER_FILE: path.join(DATA_DIR, 'weather.json'),     // API key OpenWeatherMap
  MODEL_FILE: path.join(ROOT, 'model.json'),             // mô hình dự báo, tạo bằng scripts/train.js
  FIRMWARE_CONFIG: path.join(ROOT, '..', 'firmware', 'config.h'),
};
