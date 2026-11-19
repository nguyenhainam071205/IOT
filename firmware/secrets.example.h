// Mẫu cấu hình riêng. Chép file này thành secrets.h (cùng thư mục) rồi điền giá trị thật.
// secrets.h đã có trong .gitignore nên mật khẩu WiFi không bị đưa lên git.
#ifndef SECRETS_H
#define SECRETS_H
const char* const WIFI_SSID  = "ten-wifi-2.4GHz";
const char* const WIFI_PASS  = "mat-khau-wifi";
const char* const SERVER_URL = "http://192.168.1.100:3000/flood";   // IP máy chạy web server + /flood
#endif
