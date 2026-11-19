#include <Arduino.h>
#include "config.h"
#include "water_level.h"

// ---------------------- TRẠNG THÁI NỘI BỘ ----------------------
// Bộ lọc trung bình động: bộ đệm vòng + tổng chạy
static float maBuf[N_MA];
static int   maIdx   = 0;
static int   maCount = 0;
static float maSum   = 0.0;
static float dLoc    = -1;            // D_loc gần nhất (-1 = chưa có mẫu)

static Level currentLevel     = NORMAL;   // mức cảnh báo chung đã gửi server
static Level waterSensorLevel = NORMAL;   // mức cảnh báo riêng của mực nước (dùng tính độ trễ)

// ---------------------- ĐO KHOẢNG CÁCH ----------------------
// Một lần đo thô, trả về cm hoặc -1 nếu không nhận được echo
static float readOnce() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  unsigned long duration = pulseIn(ECHO_PIN, HIGH, 30000);
  if (duration == 0) return -1;

  float speed = (331.3 + 0.606 * TEMP_C) / 10000.0;   // cm/µs
  return duration * speed / 2.0;
}

// Lấy một mẫu D_n cho chu kỳ này: đo 5 lần, bỏ các lần mất echo hoặc ngoài tầm đo của HC-SR04
// (dưới 2 cm hoặc xa hơn đáy hộp quá 5 cm), rồi lấy TRUNG VỊ. Trung vị loại được gai nhiễu một lần
// (tay hay vật lạ thoáng qua trước cảm biến, echo dội) mà trung bình động phía sau vẫn bị kéo theo.
// Cần ít nhất 3 lần đo hợp lệ, nếu không trả -1 (giữ D_loc cũ). Tốn tối đa khoảng 5 x 50 ms.
static const int   N_MEDIAN  = 5;
static const float D_MIN_CM  = 2.0;
static float readSample() {
  float v[N_MEDIAN];
  int n = 0;
  for (int i = 0; i < N_MEDIAN; i++) {
    float d = readOnce();
    if (d > 0) {
      d += OFFSET_CM;
      if (d >= D_MIN_CM && d <= H_TRAM_CM + 5.0) v[n++] = d;
    }
    if (i < N_MEDIAN - 1) delay(20);   // chờ tiếng vọng lần trước tắt hẳn
  }
  if (n < 3) return -1;
  for (int i = 1; i < n; i++) {        // sắp xếp chèn, n <= 5
    float x = v[i];
    int j = i - 1;
    while (j >= 0 && v[j] > x) { v[j + 1] = v[j]; j--; }
    v[j + 1] = x;
  }
  return (n % 2) ? v[n / 2] : (v[n / 2 - 1] + v[n / 2]) / 2.0;
}

// ---------------------- BỘ LỌC TRUNG BÌNH ĐỘNG ----------------------
// Đưa mẫu mới vào cửa sổ N, trả về D_loc = trung bình các mẫu đang có.
// Dùng tổng chạy (running sum) nên mỗi mẫu chỉ tốn O(1).
static float movingAverage(float d) {
  if (maCount == N_MA) maSum -= maBuf[maIdx];   // bỏ mẫu cũ nhất ra khỏi tổng
  maBuf[maIdx] = d;
  maSum += d;
  maIdx = (maIdx + 1) % N_MA;
  if (maCount < N_MA) maCount++;
  return maSum / maCount;
}

// ---------------------- MỨC CẢNH BÁO ----------------------
// Lên mức: so ngưỡng thẳng. Hạ mức: phải tụt dưới (ngưỡng - HYST_CM) mới hạ,
// tránh gửi cảnh báo liên tục khi mực nước dao động quanh ngưỡng.
static Level computeLevel(float h, Level prev) {
  if (h >= RED_CM)                                 return RED;
  if (prev == RED    && h >= RED_CM    - HYST_CM)  return RED;
  if (h >= YELLOW_CM)                              return YELLOW;
  if (prev == YELLOW && h >= YELLOW_CM - HYST_CM)  return YELLOW;
  return NORMAL;
}

const char* levelName(Level l) {
  switch (l) {
    case RED:    return "red";
    case YELLOW: return "yellow";
    default:     return "normal";
  }
}

const char* levelLabel(Level l) {
  switch (l) {
    case RED:    return "DO";
    case YELLOW: return "VANG";
    default:     return "BINH THUONG";
  }
}

// ---------------------- API ----------------------
void waterLevelInit() {
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  digitalWrite(TRIG_PIN, LOW);
}

void waterLevelUpdate(Measurement& m) {
  m.dRaw = readSample();
  if (m.dRaw > 0) dLoc = movingAverage(m.dRaw);   // mất echo: giữ D_loc cũ
  m.dLoc = dLoc;

  m.filterReady = (maCount == N_MA);              // bộ lọc đã đủ N mẫu

  m.hNuoc = (dLoc > 0) ? (H_TRAM_CM - dLoc) : 0;  // H_nuoc = H_tram - D_loc
  if (m.hNuoc < 0) m.hNuoc = 0;                   // nước thấp hơn mốc chuẩn -> coi như 0

  // Chỉ xét cảnh báo khi bộ lọc đã đầy, tránh cảnh báo giả lúc mới bật
  if (m.filterReady) {
    waterSensorLevel = computeLevel(m.hNuoc, waterSensorLevel);
  }
  m.level = waterSensorLevel;
}

Level waterLevelCurrent() {
  return currentLevel;
}

void waterLevelCommit(Level l) {
  currentLevel = l;
}
