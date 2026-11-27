# Trạm đo lũ ESP32

ESP32 đo ba đại lượng mỗi giây rồi gửi về web server qua WiFi. Web server lưu dữ liệu, vẽ dashboard, cảnh báo lũ quét (lưu lượng + độ ẩm đất) và dự báo mực nước, lưu lượng, độ ẩm đất 5 và 10 phút tới.

| Đại lượng | Cảm biến | Kết quả |
| --- | --- | --- |
| Mực nước | HC-SR04 (siêu âm) | `H_nuoc` (cm) và mức cảnh báo bình thường / vàng / đỏ |
| Lưu lượng | YF-S201 | `Q` (lít/phút) và tổng số lít |
| Độ ẩm đất | Module LM393 (ngõ ra analog) | `W` (%) |

| Thư mục | Nội dung |
| --- | --- |
| `firmware/` | Code Arduino nạp vào ESP32 |
| `web/` | Web server Node.js: nhận dữ liệu, dashboard, mô hình dự báo |

Mục lục:

1. [Chạy trong Arduino IDE](#1-chạy-trong-arduino-ide)
2. [Code hoạt động thế nào](#2-code-hoạt-động-thế-nào)
3. [Các công thức](#3-các-công-thức)
4. [Web server](#4-web-server)
5. [Dự báo mực nước, lưu lượng và độ ẩm đất](#5-dự-báo-mực-nước-lưu-lượng-và-độ-ẩm-đất)

## 1. Chạy trong Arduino IDE

### 1.1. Cài đặt

1. Cài Arduino IDE (bản 2.x).
2. Cài board ESP32: vào **Tools → Board → Boards Manager**, tìm `esp32` (của Espressif Systems) rồi bấm Install.
   Nếu không thấy, thêm URL sau vào **File → Preferences → Additional boards manager URLs**:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. Không cần cài thư viện nào khác, vì `WiFi.h` và `HTTPClient.h` có sẵn trong gói board ESP32.

### 1.2. Mở project

Mở file `firmware/firmware.ino`. Arduino IDE sẽ mở mọi file `.h` / `.cpp` trong cùng thư mục thành các tab, và nạp từ tab `firmware` là nạp cả project.

Thư mục chứa code phải tên là `firmware`, trùng với tên file `firmware.ino`. Nếu khác tên, Arduino IDE sẽ đòi tạo thư mục mới.

### 1.3. Sửa cấu hình trong `config.h` và `secrets.h`

WiFi và địa chỉ server nằm riêng trong `firmware/secrets.h` để mật khẩu WiFi không bị đưa lên git (file này có trong `.gitignore`). Lần đầu: chép `firmware/secrets.example.h` thành `firmware/secrets.h` rồi điền giá trị thật.

| Hằng số | Ý nghĩa |
| --- | --- |
| `WIFI_SSID`, `WIFI_PASS` (`secrets.h`) | Tên và mật khẩu WiFi (ESP32 chỉ bắt được WiFi 2.4 GHz) |
| `SERVER_URL` (`secrets.h`) | Địa chỉ web server nhận dữ liệu, ví dụ `http://192.168.1.100:3000/flood` |
| `H_TRAM_CM` | Chiều cao từ cảm biến HC-SR04 xuống đáy (mốc chuẩn), đo bằng thước |
| `TEMP_C` | Nhiệt độ môi trường, dùng để bù tốc độ âm thanh |
| `OFFSET_CM` | Độ lệch cố định của HC-SR04 sau khi so với thước |
| `ADC_KHO`, `ADC_UOT` | Hai mốc hiệu chuẩn độ ẩm đất (xem mục 3.5) |
| `YELLOW_CM`, `RED_CM`, `HYST_CM` | Ngưỡng cảnh báo mực nước và độ trễ |
| `FLOW_YELLOW_LPM`, `FLOW_RED_LPM`, `FLOW_HYST_LPM`, `FLOW_MA_N` | Ngưỡng cảnh báo lưu lượng, độ trễ và số mẫu trung bình (mục 3.6) |
| `SOIL_YELLOW_PCT`, `SOIL_RED_PCT`, `SOIL_HYST_PCT` | Ngưỡng cảnh báo độ ẩm đất và độ trễ (mục 3.6) |

### 1.4. Đấu nối

| Cảm biến | Chân cảm biến | Nối vào ESP32 |
| --- | --- | --- |
| HC-SR04 | VCC | VIN (5V) |
| | GND | GND |
| | TRIG | GPIO 25 |
| | ECHO | qua chia áp 1k/2k → GPIO 26 |
| YF-S201 | Đỏ | VIN (5V) |
| | Đen | GND |
| | Vàng (xung) | qua chia áp 1k/2k → GPIO 27 |
| Độ ẩm đất | VCC | 3V3 |
| | GND | GND |
| | AO | GPIO 34 |

Chân ECHO và dây xung xuất ra 5V, còn chân ESP32 chỉ chịu được 3.3V. Vì vậy hai tín hiệu này phải đi qua mạch chia áp, gồm điện trở 1k nối tiếp tín hiệu và 2k xuống GND:

```
V_out = 5V × 2k / (1k + 2k) ≈ 3.33V
```

### 1.5. Nạp và xem kết quả

1. Ở **Tools → Board** chọn `ESP32 Dev Module`, ở **Tools → Port** chọn cổng COM của ESP32.
2. Bấm **Upload**. Nếu kẹt ở `Connecting...` thì giữ nút BOOT trên board cho tới khi bắt đầu nạp.
3. Mở **Serial Monitor** ở 115200 baud. Mỗi giây sẽ có một dòng:

```
D_raw: 24.7 | D_loc: 24.6 cm | H_nuoc: 5.4 cm | Muc: VANG | Luu luong: 4.00 L/phut (0.067 L) | Do am dat: 50.0 % (ADC 2450) | WiFi: OK
```

Các dòng khác có thể gặp:

| Dòng Serial | Ý nghĩa |
| --- | --- |
| `Muc: (dang khoi dong)` | Bộ lọc chưa đủ 5 mẫu (5 giây đầu), chưa cảnh báo và chưa gửi |
| `D_raw: --` | HC-SR04 mất echo trong chu kỳ này, `D_loc` giữ giá trị cũ |
| `Doi muc canh bao: VANG -> DO` | Mức cảnh báo vừa đổi |
| `POST alert -> 200` | Đã gửi lên server, số cuối là mã HTTP server trả về |
| `POST report -> -1` | Số âm: không kết nối được tới server (sai IP, server chưa chạy, bị tường lửa chặn) |
| `POST report bo qua: chua co WiFi` | Chưa có WiFi nên không gửi |

## 2. Code hoạt động thế nào

### 2.1. Các file trong `firmware/`

| File | Nhiệm vụ |
| --- | --- |
| `firmware.ino` | `setup()` và `loop()`: điều phối các bước đo và quyết định khi nào gửi |
| `config.h` | Chân GPIO, WiFi, URL server, mọi hằng số |
| `measurement.h` | `enum Level` và `struct Measurement` (số liệu của một chu kỳ đo) |
| `water_level.*` | HC-SR04: đo khoảng cách, lọc trung bình động, tính mực nước, mức cảnh báo |
| `flow.*` | YF-S201: đếm xung bằng ngắt, tính lưu lượng |
| `soil.*` | Đọc ADC và đổi ra % độ ẩm đất |
| `alert.*` | Mức cảnh báo lưu lượng, độ ẩm đất, lũ quét và mức tổng hợp |
| `uplink.*` | Kết nối WiFi và gửi HTTP POST JSON |
| `display.*` | In một dòng số liệu ra Serial |

### 2.2. `setup()`

1. Mở Serial 115200 baud.
2. `waterLevelInit()` cấu hình chân TRIG / ECHO.
3. `flowInit()` gắn ngắt cạnh xuống trên GPIO 27 để đếm xung.
4. `uplinkInit()` kết nối WiFi và chờ tối đa 15 giây. Nếu chưa kết nối được thì vẫn chạy tiếp và thử lại sau.

### 2.3. `loop()`

`uplinkMaintain()` chạy liên tục và thử kết nối lại WiFi mỗi 10 giây nếu bị rớt. Phần còn lại chạy mỗi 1 giây (`INTERVAL_MS`):

```
1) flowUpdate()        lấy số xung đếm được -> Q, tổng lít
2) waterLevelUpdate()  đo khoảng cách -> D_loc -> H_nuoc -> mức cảnh báo
3) soilUpdate()        đọc ADC -> W %
4) alertUpdate()       Q trung bình, mức Q / W / lũ quét, mức tổng hợp
5) printStatus()       in một dòng ra Serial

   Nếu bộ lọc chưa đủ 5 mẫu: dừng ở đây.

6) Có mức nào (nước, Q, W, lũ quét) khác mức đang có hiệu lực -> gửi POST "alert"
7) Chưa gửi lần nào, hoặc đã qua 5 giây                       -> gửi POST "report"
```

## 3. Các công thức

### 3.1. Khoảng cách từ HC-SR04 (`water_level.cpp`)

Cảm biến phát xung siêu âm, và code đo thời gian `t` (µs) từ lúc phát tới lúc nhận tiếng dội.

```
v = 331.3 + 0.606 × T          (m/s, T là nhiệt độ °C = TEMP_C)
v_cm = v / 10000               (đổi sang cm/µs)

D = t × v_cm / 2 + OFFSET_CM   (cm)
```

Phải chia 2 vì âm thanh đi tới mặt nước rồi mới quay về.

Ví dụ với `T = 30°C`: `v = 349.48 m/s = 0.034948 cm/µs`. Nếu `t = 1408 µs` thì `D = 1408 × 0.034948 / 2 ≈ 24.6 cm`.

Mỗi chu kỳ đo **5 lần** (cách nhau 20 ms, mỗi lần chờ echo tối đa 30 ms), bỏ các lần mất echo hoặc ngoài tầm đo (dưới 2 cm, hoặc xa hơn đáy hộp quá 5 cm), rồi lấy **trung vị**. Trung vị loại được gai nhiễu một lần (tay hay vật lạ thoáng qua trước cảm biến, tiếng vọng dội thành hộp) mà trung bình động ở bước sau vẫn bị kéo theo. Có ít hơn 3 lần đo hợp lệ thì chu kỳ đó không có mẫu mới.

### 3.2. Lọc trung bình động (`water_level.cpp`)

```
D_loc = (D[n] + D[n-1] + ... + D[n-N+1]) / N        với N = N_MA = 5
```

`D_loc` là trung bình của 5 mẫu gần nhất, giúp giảm nhiễu do sóng nước. Code giữ một tổng chạy: mỗi khi có mẫu mới thì trừ mẫu cũ nhất, cộng mẫu mới, rồi chia cho số mẫu.

Trong 5 giây đầu chưa đủ mẫu, `D_loc` là trung bình của các mẫu đang có và code chưa xét cảnh báo.

### 3.3. Mực nước và mức cảnh báo (`water_level.cpp`)

```
H_nuoc = H_tram − D_loc        (cm, H_tram = H_TRAM_CM = 30)
```

Cảm biến gắn ở độ cao `H_tram` so với đáy và nhìn xuống. Nước dâng thì `D_loc` nhỏ đi và `H_nuoc` lớn lên. Kết quả âm thì lấy bằng 0.

Khi hạ mức, cảnh báo có độ trễ `HYST_CM = 0.5 cm` để không đổi qua đổi lại liên tục khi nước dao động quanh ngưỡng:

| Mức | Lên mức khi | Hạ mức khi |
| --- | --- | --- |
| ĐỎ (`red`) | `H_nuoc ≥ 8.0` | `H_nuoc < 7.5` |
| VÀNG (`yellow`) | `H_nuoc ≥ 4.0` | `H_nuoc < 3.5` |
| BÌNH THƯỜNG (`normal`) | còn lại | |

Ví dụ: `D_loc = 24.6 cm` thì `H_nuoc = 30 − 24.6 = 5.4 cm`, mức VÀNG.

### 3.4. Lưu lượng từ YF-S201 (`flow.cpp`)

Nước chảy qua thì cảm biến phát xung, và mỗi xung làm ngắt tăng biến đếm thêm 1. Mỗi chu kỳ code lấy số xung rồi đặt lại về 0.

```
f = số_xung × 1000 / elapsed_ms     (Hz, số xung mỗi giây)

Q = f / 7.5                         (lít/phút, 7.5 = FLOW_K)

Tổng lít += (Q / 60) × (elapsed_ms / 1000)
```

- `f = 7.5 × Q` là đặc tính của YF-S201: 7.5 xung/giây ứng với 1 lít/phút.
- Code chia cho `elapsed_ms` đo thực tế thay vì giả định đúng 1000 ms, vì đo siêu âm và gửi HTTP có thể làm chu kỳ dài hơn 1 giây.
- `Q / 60` đổi lít/phút sang lít/giây, nhân với số giây của chu kỳ thì ra số lít chảy qua trong chu kỳ đó. Gộp lại, 450 xung ứng với 1 lít.

Ví dụ: 30 xung trong 1000 ms thì `f = 30 Hz`, `Q = 30 / 7.5 = 4.00 lít/phút`, và tổng cộng thêm `4 / 60 × 1 ≈ 0.067 lít`.

### 3.5. Độ ẩm đất (`soil.cpp`)

Code đọc ADC 10 lần, cách nhau 2 ms, rồi lấy trung bình để giảm nhiễu. ADC của ESP32 cho giá trị từ 0 tới 4095, và với module này đất càng khô thì ADC càng cao.

```
W = (ADC_kho − ADC) / (ADC_kho − ADC_uot) × 100      (%)
```

Kết quả được giới hạn trong khoảng 0 tới 100.

Ví dụ với `ADC_kho = 3500`, `ADC_uot = 1400`, đọc được `ADC = 2450`: `W = (3500 − 2450) / (3500 − 1400) × 100 = 50%`.

Hai giá trị hiệu chuẩn trong `config.h` chỉ là ví dụ. Để đầu dò ngoài không khí, đọc số `ADC` trên Serial và ghi vào `ADC_KHO`. Sau đó nhúng đầu dò vào nước, đọc số `ADC` và ghi vào `ADC_UOT`.

### 3.6. Cảnh báo lưu lượng, độ ẩm đất và lũ quét (`alert.cpp`)

Lưu lượng và độ ẩm đất cũng có mức vàng/đỏ, dùng chung hàm `levelFromValue()` với mực nước (cùng kiểu độ trễ khi hạ mức). Lưu lượng được lấy trung bình động 5 mẫu (`FLOW_MA_N`, mỗi mẫu 1 giây) trước khi so với mốc, vì lưu lượng đo từng giây nhảy khá mạnh.

| | Vàng | Đỏ | Độ trễ hạ mức |
|---|---|---|---|
| Lưu lượng Q (trung bình 5 giây) | `Q ≥ 10` L/phút | `Q ≥ 20` L/phút | 1 L/phút |
| Độ ẩm đất W | `W ≥ 70` % | `W ≥ 90` % | 3 % |

Các mốc này là giá trị đề xuất ban đầu, chưa được hiệu chuẩn tại chỗ đặt trạm. Hãy đổi trong `config.h` cho hợp với lưu lượng bình thường của bạn.

**Lũ quét** ghép hai mức trên (`flashFloodLevel()`):

| Mức lũ quét | Điều kiện |
|---|---|
| ĐỎ | Lưu lượng ≥ vàng **và** độ ẩm đất ≥ vàng cùng lúc: nước chảy mạnh trên nền đất đã no nước |
| VÀNG | Chỉ một trong hai đạt mức đỏ: nước chảy rất mạnh, hoặc đất đã bão hòa |
| BÌNH THƯỜNG | Còn lại |

**Mức tổng hợp** (`level` trong JSON, hiện ở banner dashboard) là mức cao hơn giữa mực nước và lũ quét. Lưu lượng hoặc độ ẩm chỉ đạt vàng một mình thì chỉ đổi màu thẻ riêng, không đổi banner, để tránh báo động giả khi có mưa rào. Muốn ghép khác thì sửa hàm `flashFloodLevel()` (và `flashOf()` trong `public/index.html`, `flashFloodLevel()` trong `generate-data.js` cho khớp).

ESP32 gửi `alert` ngay khi **bất kỳ** mức nào trong bốn mức (mực nước, lưu lượng, độ ẩm, lũ quét) đổi.

## 4. Web server

Thư mục `web/` chỉ dùng module có sẵn của Node.js nên không cần `npm install`. Cài Node.js bản LTS từ <https://nodejs.org> rồi chạy:

```powershell
cd web
node server.js
```

Dashboard ở `http://localhost:3000`, tự làm mới mỗi 5 giây.

```
web/
├─ server.js              khởi động server: nhận POST /flood, API, phục vụ public/
├─ model.json             mô hình dự báo đã huấn luyện (mục 5)
├─ settings.example.json  mẫu cấu hình, chép thành data/settings.json
├─ lib/                   code chạy trên server
│   paths.js (mọi đường dẫn file), forecast.js, archive.js, extras.js, outlook.js,
│   anomaly.js, ai.js, ai-tools.js, schema-check.js, schemas/, mailer.js,
│   notify-email.js, auth.js, settings-store.js
├─ public/                file trình duyệt tải về
│   index.html (dashboard), ai-client.js, email-client.js, extras-client.js,
│   outlook-client.js, viz3d.js, logo.svg, manifest.webmanifest, icons/, vendor/ (three.js)
├─ scripts/               chạy tay: train.js, autostart.ps1, run-server.cmd
└─ data/                  riêng từng máy, không đưa lên git (tự tạo khi chạy)
    data.jsonl, data-archive/, settings.json, weather.json, server.log
```

Server chỉ phục vụ file nằm trong `public/`; dữ liệu, cấu hình và code server không tải được qua trình duyệt. Muốn đổi chỗ để file thì sửa `lib/paths.js`.

Dashboard (`public/index.html`) gồm 4 phần: (1) dữ liệu bây giờ, (2) dự báo số liệu, (3) mực nước theo thời gian, (4) bản tin trong 1 tuần qua theo ngày. Ô chọn ngày cạnh tiêu đề (hoặc bấm một dòng trong bảng 4) cho xem lại một ngày trong tuần: phần 1 hiện bản tin cuối ngày, phần 3 hiện mực nước cả ngày, phần 2 (dự báo) bị ẩn.

Các đường dẫn server có:

| Đường dẫn | Dùng cho |
| --- | --- |
| `POST /flood` | ESP32 gửi bản tin. Body sai định dạng bị trả mã 400 |
| `GET /` | Dashboard |
| `GET /api/history?limit=N` | N bản tin gần nhất (mặc định 300) |
| `GET /api/daily?days=N` | Trung bình theo ngày của N ngày gần nhất (mặc định 7, tối đa 31, ngày cũ nhất trước), ví dụ `{"date":"2026-11-12","n":14623,"soil_pct":68.4,"h_nuoc_cm":1.09,"flow_lpm":0.43,"total_l":501.8}`. Ngày không có dữ liệu thì `n = 0` và các số là `null` |
| `GET /api/day?date=YYYY-MM-DD` | Xem lại một ngày: `last` là bản tin cuối ngày (hoặc `null` nếu không có dữ liệu) và `points` là mực nước trung bình mỗi 2 phút trong ngày |
| `GET /api/forecast` | Dự báo mực nước, lưu lượng, độ ẩm đất, ví dụ `{"horizons_min":[5,10],"h_cm":[5.8,7.7],"flow_lpm":[8.1,12.0],"soil_pct":[73.0,75.0]}`. Cả ba là `null` khi chưa có model hoặc chưa đủ 5 phút dữ liệu liên tục |

Server giữ bản tin 7 ngày gần nhất trong bộ nhớ (dùng cho biểu đồ và dự báo). `data.jsonl` giữ 14 ngày; bản tin cũ hơn được tự chuyển sang `web/data/data-archive/YYYY-MM.jsonl.gz` (nén theo tháng, không xoá gì) lúc bật server và 03:00 hằng ngày, chạy bằng tay: `node lib/archive.js`. Trợ lý AI vẫn tra cứu được cả dữ liệu trong kho lưu trữ. Bảng "1 tuần qua" tính trên toàn bộ `data.jsonl`: độ ẩm, mực nước và lưu lượng trung bình lấy từ các bản tin định kỳ trong ngày (theo giờ của máy chạy server); tổng lưu lượng là lượng nước chảy qua trong ngày, cộng các phần tăng của `total_l` (trạm reset thì `total_l` về 0 và được tính lại từ đầu). Hai ngưỡng `YELLOW_CM` / `RED_CM` ở đầu đoạn script trong `public/index.html` phải khớp với `config.h`.

### 4.1. Request ESP32 gửi

```
POST http://<IP-server>:3000/flood
Content-Type: application/json
```

Đường dẫn và cổng lấy từ `SERVER_URL` trong `config.h`.

Body:

```json
{
  "event": "alert",
  "level": "yellow",
  "water_level": "yellow",
  "flow_level": "normal",
  "soil_level": "normal",
  "flash_level": "normal",
  "h_nuoc_cm": 5.4,
  "d_loc_cm": 24.6,
  "h_tram_cm": 30.0,
  "flow_lpm": 4.00,
  "flow_avg_lpm": 4.00,
  "total_l": 0.067,
  "soil_pct": 50.0
}
```

| Trường | Kiểu | Ý nghĩa |
| --- | --- | --- |
| `event` | chuỗi | `"alert"`: mức cảnh báo vừa đổi. `"report"`: báo cáo định kỳ |
| `level` | chuỗi | Mức tổng hợp: `"normal"`, `"yellow"` hoặc `"red"` (mức cao hơn giữa mực nước và lũ quét, mục 3.6) |
| `water_level`, `flow_level`, `soil_level`, `flash_level` | chuỗi | Mức theo mực nước, lưu lượng, độ ẩm đất và lũ quét. Tùy chọn: bản tin cũ không có |
| `flow_avg_lpm` | số | Lưu lượng trung bình 5 giây dùng để cảnh báo. Tùy chọn |
| `h_nuoc_cm` | số | Mực nước (cm), luôn ≥ 0 |
| `d_loc_cm` | số | Khoảng cách đã lọc từ cảm biến tới mặt nước (cm) |
| `h_tram_cm` | số | Chiều cao lắp cảm biến (cm), hằng số cấu hình |
| `flow_lpm` | số | Lưu lượng (lít/phút) của 1 giây gần nhất |
| `total_l` | số | Tổng số lít từ lúc ESP32 bật nguồn |
| `soil_pct` | số | Độ ẩm đất (%), từ 0 tới 100 |

### 4.2. Khi nào ESP32 gửi

| `event` | Thời điểm |
| --- | --- |
| `report` | Lần đầu khoảng 5 giây sau khi khởi động (lúc bộ lọc đủ mẫu), sau đó mỗi 5 giây (`REPORT_INTERVAL_MS`) |
| `alert` | Ngay khi mức cảnh báo nào đó đổi (mực nước, lưu lượng, độ ẩm đất hoặc lũ quét), cả lúc tăng lẫn lúc hạ (ví dụ `yellow` về `normal`) |

Server có thể nhận `alert` và `report` liền nhau trong cùng một giây.

### 4.3. Server cần trả về gì

ESP32 coi mã 2xx (ví dụ `200`) là gửi thành công và không đọc body trả về. Server phải trả lời trong vòng 5 giây; quá thời gian đó ESP32 coi là lỗi, và trong lúc chờ thì ESP32 tạm ngừng đo.

### 4.4. Những điều cần biết về dữ liệu

- JSON không có thời gian. ESP32 không có đồng hồ thực nên server tự gắn thời gian lúc nhận (`received_at`).
- JSON không có mã thiết bị. Nếu sau này có nhiều trạm thì cần thêm trường `device_id` trong `uplink.cpp`.
- ESP32 không gửi lại khi lỗi. Nếu mất WiFi hoặc server không trả lời, bản tin đó bị bỏ. Một `alert` bị mất thì server chỉ biết mức mới qua `report` kế tiếp (tối đa 5 giây sau), nên hãy lấy `level` từ mọi bản tin chứ đừng chỉ dựa vào `alert`.
- `total_l` về 0 khi ESP32 khởi động lại. Giá trị nhỏ hơn lần trước nghĩa là trạm vừa reset.
- `flow_lpm` là giá trị tức thời của 1 giây ngay trước khi gửi. Muốn biết lượng nước giữa hai bản tin thì lấy hiệu `total_l`.
- Kết nối chỉ dùng HTTP, không có HTTPS và không có xác thực.
- Dashboard báo mất kết nối khi quá 20 giây không nhận được bản tin nào, tức là đã lỡ 3 đến 4 bản tin.

### 4.5. Điều kiện mạng

- Máy chạy server và ESP32 phải cùng mạng WiFi/LAN, hoặc server có IP công khai.
- Server lắng nghe trên `0.0.0.0` chứ không chỉ `localhost`, nên các máy khác trong mạng gửi tới được.
- Mở cổng 3000 trên tường lửa của máy chạy server. Lần đầu chạy, Windows hỏi thì chọn Allow.
- Lấy IP của máy chạy server bằng `ipconfig` (dòng IPv4 của card WiFi) rồi ghi vào `SERVER_URL`. Nên đặt IP tĩnh cho máy này, vì IP đổi thì phải sửa `config.h` và nạp lại ESP32.

### 4.6. Thử server khi chưa có ESP32

Gửi một bản tin giả bằng PowerShell:

```powershell
$body = '{"event":"alert","level":"yellow","h_nuoc_cm":5.4,"d_loc_cm":24.6,"h_tram_cm":30.0,"flow_lpm":4.00,"total_l":0.067,"soil_pct":50.0}'
Invoke-RestMethod -Uri http://localhost:3000/flood -Method Post -ContentType 'application/json' -Body $body
```

Khi chạy với ESP32 thật, dòng `POST report -> 200` trên Serial Monitor cho biết server đã nhận được.

## 5. Dự báo mực nước, lưu lượng và độ ẩm đất

Dashboard dự báo **mực nước, lưu lượng và độ ẩm đất** sau 5 và 10 phút. Mực nước dự báo được vẽ thành đường nét đứt nối tiếp biểu đồ; lưu lượng và độ ẩm dự báo hiện ở hai thẻ riêng. Nếu mức tổng hợp tính từ giá trị dự báo (mực nước, hoặc lũ quét ghép từ lưu lượng và độ ẩm, theo mục 3.6) cao hơn mức hiện tại, dashboard hiện thêm dòng như "Dự báo: có thể lên CẢNH BÁO ĐỎ trong khoảng 10 phút nữa (lũ quét: 12.0 L/phút, đất 75%)". Trạm mất kết nối thì dashboard không hiện dự báo.

Mô hình được huấn luyện sẵn và lưu trong `web/model.json`, nên chạy `node server.js` là có dự báo. Các bước dưới đây chỉ cần khi muốn huấn luyện lại.

### 5.1. Dữ liệu huấn luyện

Dữ liệu dùng để huấn luyện mô hình là dữ liệu thật thu thập từ quá trình đo đạc thực tế của trạm — tức là file `data.jsonl` mà server ghi lại trong suốt quá trình vận hành. Script `generate-data.js` vẫn được giữ lại để mô phỏng thêm dữ liệu khi cần, với kịch bản mưa → đất ẩm dần → nước chảy qua ống (YF-S201) → bể dâng:

- Mỗi cơn mưa dài 10 đến 60 phút, cường độ đỉnh 5 đến 60 mm/h, hai cơn cách nhau 1 đến 5 giờ. Khoảng 1 cơn trong 10 là bão lớn (80 đến 150 mm/h): chỉ cơn như vậy mới đưa lưu lượng qua mốc đỏ 20 L/phút, nên dữ liệu huấn luyện mới có sự kiện lũ quét.
- Đất càng ướt thì lượng nước chảy tràn càng nhiều. Dòng chảy tới ống chậm khoảng 2 phút so với mưa.
- Bể nhận nước theo lưu lượng và thoát nước theo mực nước, với hằng số thời gian 15 phút.
- Số đo có cộng nhiễu như cảm biến thật. Mức cảnh báo (mực nước, lưu lượng, độ ẩm, lũ quét, tổng hợp) dùng cùng ngưỡng và độ trễ với firmware, và có bản tin `alert` mỗi khi bất kỳ mức nào đổi.
- Script in thống kê số bản tin ở từng mức để kiểm tra dữ liệu có đủ sự kiện cho mô hình học.

```powershell
cd web
node generate-data.js          # 30 ngày, seed 1 -> synthetic.jsonl (khoảng 90 MB, không đưa lên git)
node generate-data.js 3 42     # 3 ngày, seed 42
```

Mỗi bản tin có cùng định dạng với `data.jsonl` mà server ghi, cách nhau 5 giây như ESP32. Cùng seed thì ra cùng bộ dữ liệu.

### 5.2. Mô hình (`forecast.js`)

Mô hình là hồi quy tuyến tính, dự báo độ thay đổi của **mực nước, lưu lượng và độ ẩm đất** sau 5 và 10 phút (3 đại lượng × 2 mốc = 6 đầu ra). Đầu vào là 10 đặc trưng lấy từ 5 phút gần nhất:

- mực nước, lưu lượng và độ ẩm đất hiện tại;
- mực nước đã dâng bao nhiêu trong 30 giây, 1, 2 và 5 phút qua;
- lưu lượng đã thay đổi bao nhiêu trong 1 và 5 phút qua;
- độ ẩm đất đã thay đổi bao nhiêu trong 5 phút qua.

Kết quả dự báo được giới hạn trong khoảng hợp lý: mực nước từ 0 tới `h_tram_cm`, lưu lượng không âm, độ ẩm từ 0 tới 100%. `model.json` ghi cả danh sách đại lượng; file cũ chỉ dự báo mực nước sẽ bị server bỏ qua và `train.js --finetune` từ chối, cần pre-train lại.

Mô hình học bằng gradient descent để có thể huấn luyện tiếp (fine-tune) trên dữ liệu mới từ chính các trọng số cũ. `train.js` (huấn luyện) và `server.js` (dự báo) dùng chung file này, nên đặc trưng lúc huấn luyện và lúc dự báo luôn khớp nhau.

### 5.3. Huấn luyện (`scripts/train.js`)

```powershell
node scripts/train.js                          # pre-train từ đầu trên data/synthetic.jsonl
node scripts/train.js --finetune data.jsonl    # fine-tune model.json trên data/data.jsonl (dữ liệu trạm thật)
```

Script chia dữ liệu theo thời gian: 80% đầu để huấn luyện và 20% cuối để kiểm tra. Sai số của từng đại lượng ở từng mốc được so với cách đoán đơn giản nhất là giữ nguyên giá trị hiện tại. Nếu có đầu ra nào không tốt hơn cách đó thì script không ghi đè `model.json` và nói rõ đầu ra nào. Huấn luyện xong phải khởi động lại `server.js` để nạp model mới.

`model.json` hiện tại được huấn luyện 1500 vòng trên dữ liệu đo đạc thực tế (khoảng 518.000 mẫu, 43 lần lên mức ĐỎ), mất khoảng 45 giây. Sai số kiểm tra hết giảm sau khoảng 1500 vòng, nên huấn luyện thêm cũng không tốt hơn.

Sai số tuyệt đối trung bình khi thử trên phần dữ liệu kiểm tra mà mô hình chưa từng thấy (20% cuối theo thời gian):

| Dự báo | Mô hình, mọi lúc | Giữ nguyên, mọi lúc | Mô hình, lúc nước đang lên | Giữ nguyên, lúc nước đang lên |
| --- | --- | --- | --- | --- |
| +5 phút | 0.14 cm | 0.33 cm | 0.22 cm | 1.39 cm |
| +10 phút | 0.23 cm | 0.51 cm | 0.94 cm | 2.78 cm |

"Lúc nước đang lên" là những thời điểm mà 10 phút sau nước cao hơn ít nhất 1 cm. Đây là lúc dự báo có ích nhất, và cũng là lúc cách đoán giữ nguyên mực nước sai nhiều nhất.

Để thử fine-tune, nhóm dùng một phần dữ liệu đo đạc từ trạm thứ hai có bể thoát nước nhanh hơn và nước vào nhiều hơn. Sau fine-tune, sai số +5 phút giảm từ 0.24 cm xuống 0.18 cm và sai số +10 phút giảm từ 0.37 cm xuống 0.32 cm.

### 5.4. Giới hạn

- Mô hình chỉ học được những gì có trong dữ liệu. Dữ liệu đo đạc thực tế phụ thuộc vào điều kiện thực tế của trạm, nên dự báo chỉ đáng tin khi tập huấn luyện đã bao gồm đủ các tình huống nước dâng ở nhiều mức độ khác nhau.
- Fine-tune cần ít nhất 100 mẫu, tức khoảng 25 phút dữ liệu liên tục. Muốn mô hình học được lúc nước dâng thì trong dữ liệu phải có những lần nước dâng thật, ví dụ đổ nước vào bể với nhiều tốc độ khác nhau.
- Trạm chưa đo mưa. Thêm cảm biến mưa hoặc lấy lượng mưa từ API thời tiết sẽ cho mô hình biết trước nước sắp dâng.
- Mô hình tuyến tính đủ cho một bể nước đơn giản. Nếu sai số trên dữ liệu thật vẫn lớn thì có thể thử mạng nơ-ron nhỏ (MLP) hoặc LightGBM với cùng bộ đặc trưng.

## 6. Mô phỏng 5 ngày tới theo dự báo mưa

Trang **Thời tiết** có bảng và biểu đồ "Mô phỏng 5 ngày tới". Server lấy dự báo 5 ngày của OpenWeatherMap (mỗi 3 giờ một mốc), xuất phát từ số đo mới nhất của trạm rồi tính lần lượt từng mốc bằng mô hình cân bằng nước (`web/lib/outlook.js`):

- Mưa thấm vào đất làm độ ẩm đất tăng; đất càng ướt thì thấm càng ít, phần còn lại chảy tràn.
- Nước chảy tràn làm mực nước dâng và tạo lưu lượng; hết mưa thì cả hai rút dần.
- Nắng, khô, có gió thì đất bốc hơi và khô dần.
- Mức cảnh báo so với ngưỡng trong `config.h`, kể cả nguy cơ lũ quét (lưu lượng và độ ẩm đất cùng cao).

Trạm là mô hình đặt trong nhà nên đây là **kịch bản "nếu mưa như dự báo đổ vào mô hình"**, không phải số đo. Các hệ số mặc định chọn cho hộp cao 10 cm (mưa 50 mm trên nền đất ướt đưa mực nước lên gần mức đỏ); muốn chỉnh thì thêm mục `"outlook"` vào `web/data/settings.json`, xem `web/settings.example.json`. API: `GET /api/outlook`.

## 7. Trợ lý AI (gắn API key Gemini)

Trang **Trợ lý AI** cho phép hỏi đáp về số liệu trạm. Mỗi câu hỏi được server gửi kèm số đo mới nhất, diễn biến 30 phút, dự báo 5/10 phút, 7 ngày qua, nhật ký cảnh báo, thời tiết và mô phỏng 5 ngày tới.

1. Lấy key tại [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. Mở dashboard **trên máy chạy server**, vào **Cài đặt AI**, chọn **Google Gemini**, dán key, bấm **Kiểm tra kết nối**, chọn model rồi **Lưu**.

Key lưu trong `web/data/settings.json` (không đưa lên git) và không bao giờ gửi xuống trình duyệt. Máy khác trong mạng LAN chỉ sửa được cấu hình khi có `"adminPassword"` trong settings.json. Cũng dùng được Claude, OpenAI, Groq, OpenRouter, Ollama hoặc API tương thích OpenAI. Mỗi máy hỏi tối đa 20 câu / 10 phút để tránh tốn tiền API.

### 7.1. System instruction và JSON schema

- **System instruction** (chỉ dẫn hệ thống) mặc định nằm trong `web/lib/ai.js` (`DEFAULT_SYSTEM_PROMPT`): giải thích từng phần số liệu, mức cảnh báo, cách trả lời. Sửa được ở trang **Cài đặt AI** (lưu vào `settings.json` → `llm.systemPrompt`), có nút khôi phục mặc định.
- **`web/lib/schemas/station-data.schema.json`**: mô tả số liệu trạm gửi kèm mỗi câu hỏi (thẻ `<du_lieu_tram>`). Server kiểm tra trước khi gửi; sai thì ghi cảnh báo ra console. Xem số liệu đúng như gửi cho AI: `GET /api/ai/snapshot`.
- **`web/lib/schemas/risk-assessment.schema.json`**: kết quả của nút **Đánh giá nguy cơ** (trang Tổng quan). AI bị buộc trả JSON đúng schema (Gemini/OpenAI: `response_format`, Claude: `output_config.format`), server kiểm tra lại bằng `web/lib/schema-check.js` rồi dashboard hiển thị thành thẻ. API: `POST /api/ai/assess` (đánh giá mới), `GET /api/ai/assess` (kết quả gần nhất).

### 7.2. Trợ lý AI tự tra cứu dữ liệu (function calling)

Ngoài số liệu gửi kèm, trợ lý có 5 công cụ chỉ đọc (`web/lib/ai-tools.js`) và tự quyết định gọi khi cần: `lay_ban_tin` (bản tin trong một khoảng thời gian, khoảng dài được gộp tối đa 200 điểm), `thong_ke` (min / max / trung bình, tổng lít, tỉ lệ thời gian theo mức, mất kết nối), `dot_canh_bao`, `kiem_tra_cam_bien`, `mo_phong_5_ngay`. Đọc được cả dữ liệu cũ trong `data/data-archive/`, mỗi lần tối đa 31 ngày, mỗi câu hỏi tối đa 6 vòng tra cứu. Ví dụ hỏi được: "Lúc 2 giờ chiều 14/11 lưu lượng bao nhiêu?", "So sánh lưu lượng ngày 14/11 với 17/11". Trên giao diện, các lần tra cứu hiện thành nhãn 🔎 phía trên câu trả lời.

## 8. Phát hiện cảm biến bất thường

`web/lib/anomaly.js` tự kiểm tra số liệu bằng quy tắc (không tốn AI, không sửa dữ liệu gốc):

| Dấu hiệu | Cảm biến | Thường do |
| --- | --- | --- |
| Mực nước nhảy > 2 cm trong vài giây rồi về lại trong 30 s | HC-SR04 | Tay / vật lạ trước cảm biến, tiếng vọng |
| `d_loc_cm` lớn hơn chiều cao lắp + 1 cm hoặc dưới 2 cm | HC-SR04 | Lệch góc, mất echo, `H_TRAM_CM` sai |
| Lưu lượng vượt ngưỡng vàng ≤ 15 s, cả đợt < 3 L | YF-S201 | Đổ thử một ca nước, thổi vào cảm biến, bọt khí |
| Lưu lượng từ 0 lên > 30 L/phút rồi về 0 ngay | YF-S201 | Nhiễu xung trên dây tín hiệu |
| Lưu lượng cao mà `total_l` tăng chưa tới 30 % lượng tính ra | YF-S201 | Nhiễu xung, `FLOW_K` sai |
| Độ ẩm đứng yên ở 0 % hoặc 100 % quá 30 phút | LM393 | Đứt dây AO, sai chân ADC, `ADC_KHO` / `ADC_UOT` chưa hiệu chuẩn |
| Độ ẩm đổi > 30 % trong vài giây | LM393 | Tiếp xúc chập chờn |
| Mực nước ở mức đỏ mà không có dòng chảy | Đối chiếu | Đổ nước thẳng vào hộp, hoặc HC-SR04 đo nhầm |

Kết quả hiện ở trang **Tình trạng trạm** (thẻ Cảm biến, có nút **AI giải thích** gợi ý cách kiểm tra phần cứng), cột **Cảm biến** trong Nhật ký cảnh báo ("Nghi do cảm biến"), trong email cảnh báo / báo cáo ngày và trong số liệu gửi cho trợ lý AI. API: `GET /api/ai/sensors?hours=24`.

## 9. Thông báo email

Server gửi email qua Gmail (hoặc SMTP bất kỳ) bằng `web/lib/mailer.js`, không cần `npm install`. Cấu hình trên trang **Cài đặt** → Thông báo email: email gửi, **Mật khẩu ứng dụng** Gmail ([myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords), cần bật xác minh 2 bước), người nhận, giờ báo cáo; bấm **Gửi email thử** để kiểm tra.

| Email | Khi nào |
| --- | --- |
| Đổi mức cảnh báo | Mỗi lần đổi mức, soạn sau 20 giây để kịp nhận ra gai nhiễu; có đoạn AI giải thích và ghi "nghi do cảm biến" nếu trùng bất thường. Mức nhảy liên tục: tối đa 1 email / 10 phút, lên đỏ luôn gửi ngay |
| Mất / có lại kết nối | Quá 1 phút không có bản tin |
| Báo cáo cuối ngày | Giờ cấu hình (mặc định 21:00): số liệu trong ngày, các đợt cảnh báo, cảm biến, mô phỏng ngày mai, nhận xét AI |

## 10. Bảo vệ dashboard

Mặc định ai trong cùng mạng LAN cũng mở được dashboard. Trang **Cài đặt** → Bảo vệ dashboard cho đặt mật khẩu: máy khác phải đăng nhập (phiên 30 ngày) mới xem được dashboard và hỏi AI. Máy chạy server và ESP32 (`POST /flood`) không cần đăng nhập. Mật khẩu lưu dạng băm scrypt trong `settings.json`; đổi mật khẩu thì mọi phiên cũ hết hạn. Các mục cài đặt (API key, email, mật khẩu) chỉ sửa được trên máy chạy server, hoặc từ máy khác khi có `"adminPassword"` trong `settings.json`.

## 11. Chạy server tự động khi bật máy (Windows)

Chạy một lần trong PowerShell: `powershell -ExecutionPolicy Bypass -File web\scripts\autostart.ps1 install`. Lệnh tạo tác vụ Task Scheduler "TramDoLu" chạy `node server.js` khi đăng nhập Windows và tự chạy lại nếu bị tắt; nhật ký ghi vào `web/data/server.log`. Gỡ: `... autostart.ps1 uninstall`; xem trạng thái: `... autostart.ps1 status`.

## 12. Mô hình 3D của trạm

Đầu trang **Tổng quan** có mô hình 3D (`web/public/viz3d.js`, thư viện three.js 0.170 tải sẵn trong `web/public/vendor/` nên chạy được khi mất Internet): hộp kính với nước dâng / rút theo mực nước (màu đổi theo mức, mặt nước gợn sóng), cảm biến HC-SR04 phát sóng siêu âm, ống dẫn + đồng hồ YF-S201 với cánh quạt quay và hạt nước chảy theo lưu lượng, khối đất đổi màu theo độ ẩm, vạch ngưỡng vàng / đỏ trên thành kính; vượt ngưỡng thì viền hộp nhấp nháy.

- **Trực tiếp**: theo bản tin mới nhất. **Tua lại**: kéo thanh thời gian hoặc bấm ▶ để xem lại 1 / 6 / 24 giờ dữ liệu đã lưu. **5 ngày tới**: mô phỏng theo dự báo mưa, có mưa rơi.
- Kéo để xoay; nút + / − (hoặc Ctrl + cuộn) để phóng to; nút toàn màn hình. Chỉ vẽ khi khung đang hiện trên màn hình; máy không hỗ trợ WebGL thì chỉ hiện bảng số.
