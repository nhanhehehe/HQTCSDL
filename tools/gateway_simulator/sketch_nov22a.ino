// Gateway ESP32: E32 (LoRa) -> SD (hang doi) -> WiFi -> Backend (Integration Contract v1.0, 11/11/2026)
//
// Phia Backend (contract): POST /api/v1/ingestion/measurements, X-API-Key, records 1..50,
// ACK2 theo tung record: STORED / ALREADY_EXISTS (ack=true), RETRY_LATER / REJECTED (ack=false).
//
// LUU Y: khung Node->Gateway va ACK1 (muc "GIAO THUC TAM" ben duoi) la khung TAM do minh dat,
#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <SD.h>
#include <Wire.h>
#include <RTClib.h>
#include <ArduinoJson.h>
#include <vector>
#include <time.h>
#include "mbedtls/md.h"
#include "config.h"
struct Line;

#define SELFTEST 1                       // 1: tu sinh khung gia cua NODE 1 moi 60 giay de thu SD/RTC/backend
#define SD_MIN_FREE (4ULL * 1024 * 1024) // SD con it hon muc nay thi ngung ACK ban moi
#define IDLE_POLL_MS 10000UL             // chu ky kiem tra hang doi khi khong co gi moi
#define MAX_BATCH 20                     // contract cho phep toi da 50 record / request

// ======================= GIAO THUC TAM (Node -> Gateway) =======================
// DATA, 45 byte, little-endian:
//  0 magic 0xA5 | 1 type 0x01 | 2 node_idx (1..NODE_COUNT)
//  3..6 boot_id | 7..10 seq | 11 flags (bit0 = t_node hop le -> time_status VALID)
//  12..15 t_node (epoch giay UTC) | 16 status (bit i = 1 -> cam bien i READ_ERROR)
//  17..36 nam gia tri int32 da nhan he so: temperature x100, airHumidity x100,
//         pressure x100, light x10, soilMoisture x10
//  37..44 HMAC-SHA256 cat 8 byte, tinh tren byte 0..36
// ACK1 (Gateway -> Node), 23 byte:
//  0 0xA5 | 1 0x81 | 2 node_idx | 3..6 boot_id | 7..10 seq
//  11..14 gio Gateway (epoch giay, 0 = chua co gio) | 15..22 HMAC8 tren byte 0..14
static const uint8_t MAGIC = 0xA5;
static const uint8_t TYPE_DATA = 0x01;
static const uint8_t TYPE_ACK1 = 0x81;
static const size_t DATA_LEN = 45;
static const size_t ACK_LEN = 23;
static const size_t MAC_LEN = 8;

static const char* METRIC[5] = {"temperature", "airHumidity", "pressure", "light", "soilMoisture"};
static const int32_t SCALE[5] = {100, 100, 100, 10, 10};   // he so nhan (2/2/2/1/1 chu so thap phan)

// ======================= Bien toan cuc =======================
static const char* F_PENDING = "/pending.jsonl";     // hang doi chinh (chi them cuoi, co con tro)
static const char* F_CURSOR = "/cursor.txt";         // vi tri byte dau tien chua xu ly cua hang doi chinh
static const char* F_RETRY = "/retry.jsonl";         // record da nhan RETRY_LATER, gui lai sau
static const char* F_RETRY_TMP = "/retry.tmp";
static const char* F_SEEN = "/seen.bin";             // nhat ky khoa da luu (chong trung o chang Node->Gateway)
static const char* F_QUAR = "/quarantine.jsonl";     // record bi REJECTED / sai dinh dang: giu de kiem tra

RTC_DS3231 rtc;
bool rtcOk = false;
bool timeGood = false;
bool sdOk = false;

uint32_t mainCursor = 0;
size_t maxBatch = MAX_BATCH;
uint32_t holdUntil = 0;        // loi mang/HTTP: tam dung ca hai hang doi den moc nay
uint32_t mainNextAt = 0;
uint32_t retryNextAt = 0;
uint32_t retryInterval = 15000;

enum SendResult { SR_OK, SR_WAIT, SR_FAIL };

// ======================= Tien ich =======================
static inline uint32_t rd32(const uint8_t* p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline void wr32(uint8_t* p, uint32_t v) {
  p[0] = v; p[1] = v >> 8; p[2] = v >> 16; p[3] = v >> 24;
}
static inline bool due(uint32_t t) { return (int32_t)(millis() - t) >= 0; }

static void hmac8(const uint8_t* key, const uint8_t* data, size_t len, uint8_t out[MAC_LEN]) {
  uint8_t full[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, key, 32);
  mbedtls_md_hmac_update(&ctx, data, len);
  mbedtls_md_hmac_finish(&ctx, full);
  mbedtls_md_free(&ctx);
  memcpy(out, full, MAC_LEN);
}

static bool ctEq(const uint8_t* a, const uint8_t* b, size_t n) {
  uint8_t d = 0;
  for (size_t i = 0; i < n; i++) d |= a[i] ^ b[i];
  return d == 0;
}

uint32_t nowEpoch() { return rtcOk ? rtc.now().unixtime() : 0; }

// Thoi gian lui dan cho loi mang/HTTP: 5s, 10s, 20s ... toi da 120s; reset ve 5s khi co tien trien
static uint32_t& backoffRef() { static uint32_t b = 5000; return b; }
uint32_t nextBackoff() {
  uint32_t v = backoffRef();
  backoffRef() = (v * 2 > 120000UL) ? 120000UL : v * 2;
  return v;
}

// ======================= Dong bo gio RTC bang NTP =======================
bool syncRtcFromNtp() {
  if (!rtcOk || WiFi.status() != WL_CONNECTED) return false;
  configTime(0, 0, "pool.ntp.org", "time.google.com");   // RTC luu gio UTC
  struct tm t;
  if (!getLocalTime(&t, 3000)) return false;
  time_t now;
  time(&now);
  if (now < 1700000000) return false;
  rtc.adjust(DateTime((uint32_t)now));
  timeGood = true;
  Serial.println("RTC: da chinh theo NTP");
  return true;
}

void ntpTick() {
  static uint32_t last = 0;
  static uint32_t interval = 0;
  static bool first = true;
  if (WiFi.status() != WL_CONNECTED) return;
  if (first || millis() - last >= interval) {
    first = false;
    last = millis();
    interval = syncRtcFromNtp() ? 6UL * 3600UL * 1000UL : 60UL * 1000UL;
  }
}

// ======================= WiFi =======================
void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) delay(300);
  Serial.println(WiFi.status() == WL_CONNECTED ? "WiFi OK: " + WiFi.localIP().toString() : "WiFi FAIL");
}

void ensureWiFi() {
  static uint32_t last = 0;
  if (WiFi.status() == WL_CONNECTED || millis() - last < 15000) return;
  last = millis();
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASS);   // khong cho, vong lap chinh tiep tuc nhan LoRa
}

// ======================= Chong trung o chang Node -> Gateway =======================
struct Key { uint8_t node; uint32_t boot; uint32_t seq; };
static const int RING = 2048;
Key ring[RING];
int ringCount = 0, ringHead = 0;

bool seenKey(uint8_t node, uint32_t boot, uint32_t seq) {
  for (int i = 0; i < ringCount; i++)
    if (ring[i].node == node && ring[i].boot == boot && ring[i].seq == seq) return true;
  return false;
}

void rememberKey(uint8_t node, uint32_t boot, uint32_t seq) {
  ring[ringHead] = {node, boot, seq};
  ringHead = (ringHead + 1) % RING;
  if (ringCount < RING) ringCount++;
}

void appendSeen(uint8_t node, uint32_t boot, uint32_t seq) {
  File f = SD.open(F_SEEN, FILE_APPEND);
  if (!f) return;
  uint8_t b[9];
  b[0] = node; wr32(b + 1, boot); wr32(b + 5, seq);
  f.write(b, 9);
  f.close();
}

void loadSeen() {
  File f = SD.open(F_SEEN, FILE_READ);
  if (!f) return;
  size_t total = f.size() / 9;
  size_t n = total < (size_t)RING ? total : (size_t)RING;
  f.seek((total - n) * 9);
  uint8_t b[9];
  for (size_t i = 0; i < n; i++) {
    if (f.read(b, 9) != 9) break;
    rememberKey(b[0], rd32(b + 1), rd32(b + 5));
  }
  f.close();
}

// ======================= SD =======================
uint64_t sdFree() {
  static uint32_t t = 0;
  static uint64_t v = 0;
  if (t == 0 || millis() - t > 60000) {
    v = SD.totalBytes() - SD.usedBytes();
    t = millis();
  }
  return v;
}

size_t fileSize(const char* path) {
  File f = SD.open(path, FILE_READ);
  if (!f) return 0;
  size_t s = f.size();
  f.close();
  return s;
}

// Ghi 1 dong, dong file, mo lai kiem tra kich thuoc: chi tra true khi ghi du va ben vung
bool appendDurable(const char* path, const String& line) {
  size_t before = fileSize(path);
  File f = SD.open(path, FILE_APPEND);
  if (!f) return false;
  size_t w = f.print(line) + f.print('\n');
  f.flush();
  f.close();
  size_t after = fileSize(path);
  return w == line.length() + 1 && after == before + w;
}

void saveCursor() {
  File f = SD.open(F_CURSOR, FILE_WRITE);
  if (!f) return;
  f.print(mainCursor);
  f.close();
}

void loadCursor() {
  File f = SD.open(F_CURSOR, FILE_READ);
  if (f) { mainCursor = (uint32_t)f.parseInt(); f.close(); }
  if (mainCursor > fileSize(F_PENDING)) mainCursor = 0;   // an toan: gui lai se duoc backend tra ALREADY_EXISTS
}

// Khi da xu ly het hang doi chinh thi cat file ve 0 de khong phinh mai
void maybeResetMain() {
  if (mainCursor == 0) return;
  if (mainCursor >= fileSize(F_PENDING)) {
    File t = SD.open(F_PENDING, FILE_WRITE);   // FILE_WRITE cat file
    if (t) t.close();
    mainCursor = 0;
    saveCursor();
  }
}

// ======================= Tao record theo contract (muc 4.3) =======================
void fmtScaled(int32_t v, int32_t scale, char* out, size_t n) {
  const char* sign = v < 0 ? "-" : "";
  uint32_t a = v < 0 ? (uint32_t)(-(int64_t)v) : (uint32_t)v;
  if (scale == 100) snprintf(out, n, "%s%lu.%02lu", sign, (unsigned long)(a / 100), (unsigned long)(a % 100));
  else snprintf(out, n, "%s%lu.%lu", sign, (unsigned long)(a / 10), (unsigned long)(a % 10));
}

// Giu nguyen noi dung do goc cua Node (khong sua t_node, khong ep gia tri vao mien hop le):
// Backend moi la ben quyet dinh INVALID_RECORD. rssi la truong tuy chon, E32 khong cung cap nen bo qua.
String buildRecord(const uint8_t* f, uint8_t idx) {
  uint32_t boot = rd32(f + 3), seq = rd32(f + 7), tNode = rd32(f + 12);
  bool tv = f[11] & 1;
  uint8_t st = f[16];

  String s;
  s.reserve(420);
  s += "{\"device_id\":\""; s += NODE_IDS[idx - 1]; s += "\"";
  s += ",\"boot_id\":"; s += String(boot);
  s += ",\"seq\":"; s += String(seq);
  s += ",\"t_node\":"; s += tv ? String(tNode) : String("null");
  s += ",\"time_status\":\""; s += tv ? "VALID" : "UNKNOWN"; s += "\"";
  s += ",\"recv_time\":"; s += String(nowEpoch());
  s += ",\"measurements\":{";
  for (int i = 0; i < 5; i++) {
    int32_t v = (int32_t)rd32(f + 17 + 4 * i);
    if (i) s += ",";
    s += "\""; s += METRIC[i]; s += "\":{\"value\":";
    if (st & (1 << i)) {
      s += "null,\"status\":\"READ_ERROR\"}";
    } else {
      char num[24];
      fmtScaled(v, SCALE[i], num, sizeof(num));
      s += num; s += ",\"status\":\"OK\"}";
    }
  }
  s += "}}";
  return s;
}

// ======================= LoRa (E32 truyen trong suot) =======================
HardwareSerial& LoRa = Serial2;

void waitAux(uint32_t ms) {
  uint32_t t = millis();
  while (digitalRead(PIN_AUX) == LOW && millis() - t < ms) delay(1);
}

void sendAck(uint8_t idx, uint32_t boot, uint32_t seq) {
  uint8_t a[ACK_LEN];
  a[0] = MAGIC; a[1] = TYPE_ACK1; a[2] = idx;
  wr32(a + 3, boot); wr32(a + 7, seq);
  wr32(a + 11, timeGood ? nowEpoch() : 0);
  hmac8(NODE_KEYS[idx - 1], a, 15, a + 15);
  waitAux(500);
  LoRa.write(a, ACK_LEN);
  LoRa.flush();
  waitAux(1000);
}

void handleData(const uint8_t* f) {
  uint8_t idx = f[2];
  if (idx < 1 || idx > NODE_COUNT) return;

  // Gateway xac minh goi LoRa bang HMAC-SHA256 theo khoa rieng cua Node (contract 6.3)
  uint8_t mac[MAC_LEN];
  hmac8(NODE_KEYS[idx - 1], f, 37, mac);
  if (!ctEq(mac, f + 37, MAC_LEN)) { Serial.println("LoRa: HMAC sai, bo qua"); return; }

  uint32_t boot = rd32(f + 3), seq = rd32(f + 7);
  if (seq < 1) return;   // contract: seq bat dau tu 1

  if (seenKey(idx, boot, seq)) {                 // da luu ben vung o Gateway -> chi ACK1 lai
    sendAck(idx, boot, seq);
    return;
  }
  if (!sdOk) { Serial.println("SD loi, khong ACK1"); return; }
  if (!timeGood) { Serial.println("Chua co gio RTC, khong ACK1"); return; }
  if (sdFree() < SD_MIN_FREE) { Serial.println("SD day, khong ACK1 ban moi"); return; }

  String rec = buildRecord(f, idx);
  if (!appendDurable(F_PENDING, rec)) { Serial.println("Ghi SD that bai, khong ACK1"); return; }
  rememberKey(idx, boot, seq);
  appendSeen(idx, boot, seq);
  sendAck(idx, boot, seq);
  Serial.printf("Da luu %s boot=%lu seq=%lu\n", NODE_IDS[idx - 1], (unsigned long)boot, (unsigned long)seq);
  if (due(holdUntil)) mainNextAt = millis();     // gui ngay (online: batch 1 record) neu mang dang binh thuong
}

uint8_t rxbuf[64];
size_t rxlen = 0;
uint32_t lastRx = 0;

void pollLoRa() {
  while (LoRa.available()) {
    int c = LoRa.read();
    if (rxlen < sizeof(rxbuf)) rxbuf[rxlen++] = (uint8_t)c;
    lastRx = millis();
  }
  while (rxlen > 0) {
    if (rxbuf[0] != MAGIC) { memmove(rxbuf, rxbuf + 1, --rxlen); continue; }
    if (rxlen < 2) break;
    if (rxbuf[1] != TYPE_DATA) { memmove(rxbuf, rxbuf + 1, --rxlen); continue; }
    if (rxlen < DATA_LEN) break;
    handleData(rxbuf);
    memmove(rxbuf, rxbuf + DATA_LEN, rxlen - DATA_LEN);
    rxlen -= DATA_LEN;
  }
  if (rxlen > 0 && millis() - lastRx > 300) rxlen = 0;   // khung do dang, bo
}

// ======================= Doc hang doi =======================
struct Line {
  String text;
  uint32_t bytes = 0;
  bool bad = false;
  String dev;
  uint32_t boot = 0;
  uint32_t seq = 0;
};

bool parseLine(Line& L) {
  JsonDocument d;
  if (deserializeJson(d, L.text)) return false;
  if (!d["device_id"].is<const char*>() || !d["boot_id"].is<uint32_t>() || !d["seq"].is<uint32_t>()) return false;
  L.dev = d["device_id"].as<String>();
  L.boot = d["boot_id"].as<uint32_t>();
  L.seq = d["seq"].as<uint32_t>();
  return true;
}

std::vector<Line> readBatch(const char* path, uint32_t offset, size_t maxN) {
  std::vector<Line> v;
  File f = SD.open(path, FILE_READ);
  if (!f) return v;
  if (!f.seek(offset)) { f.close(); return v; }
  while (f.available() && v.size() < maxN) {
    Line L;
    L.text = f.readStringUntil('\n');
    L.bytes = L.text.length() + 1;
    L.text.trim();
    L.bad = (L.text.length() == 0) || !parseLine(L);   // dong hong -> cach ly, khong gui
    v.push_back(L);
  }
  f.close();
  return v;
}

// ======================= Doi chieu ACK2 (contract 5.2, 5.3, 5.7) =======================
// act[i]: 'R' = ACK2 thanh cong (giai phong)   'Q' = REJECTED / dong hong (cach ly)
//         'T' = RETRY_LATER (chuyen sang hang doi gui lai)   'K' = chua xac nhan duoc (giu nguyen)
void classify(const std::vector<Line>& b, const std::vector<int>& sendIdx, const String& resp, std::vector<char>& act) {
  size_t n = sendIdx.size();
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;              // response khong doc duoc -> giu het
  JsonArray results = doc["results"];
  if (results.isNull()) return;

  std::vector<int> cnt(n, 0);
  std::vector<JsonObject> by(n);
  for (JsonObject r : results) {
    if (!r["index"].is<int>()) continue;
    int i = r["index"];
    if (i >= 0 && i < (int)n) { cnt[i]++; by[i] = r; }
  }

  for (size_t k = 0; k < n; k++) {
    if (cnt[k] != 1) continue;                         // thieu hoac trung index -> khong xac nhan
    JsonObject r = by[k];
    if (!r["ack"].is<bool>() || !r["status"].is<const char*>()) continue;
    const Line& L = b[sendIdx[k]];
    bool ack = r["ack"];
    String st = r["status"].as<String>();

    bool hasId = r["device_id"].is<const char*>() && r["boot_id"].is<uint32_t>() && r["seq"].is<uint32_t>();
    bool idMatch = hasId && r["device_id"].as<String>() == L.dev &&
                   r["boot_id"].as<uint32_t>() == L.boot && r["seq"].as<uint32_t>() == L.seq;
    bool idOkForFail = !hasId || idMatch;              // loi: neu co echo identity thi phai khop

    String code = r["error"]["code"].is<const char*>() ? r["error"]["code"].as<String>() : String("");
    char a = 'K';
    if ((st == "STORED" || st == "ALREADY_EXISTS") && ack && idMatch) a = 'R';     // chi khi doi chieu duoc
    else if (st == "RETRY_LATER" && !ack && idOkForFail) a = 'T';
    else if (st == "REJECTED" && !ack && idOkForFail) a = 'Q';
    if (a == 'T' || a == 'Q')
      Serial.printf("  record #%u: %s %s\n", (unsigned)sendIdx[k], st.c_str(), code.c_str());
    act[sendIdx[k]] = a;
  }
}

// Gui mot batch (1..50 record) va doi chieu ket qua. Tra ve SR_OK khi nhan duoc HTTP 200.
SendResult postBatch(const std::vector<Line>& batch, std::vector<char>& act, uint32_t& waitMs) {
  act.assign(batch.size(), 'K');
  std::vector<int> sendIdx;
  String body = "{\"gateway_id\":\"" GATEWAY_ID "\",\"records\":[";
  for (size_t i = 0; i < batch.size(); i++) {
    if (batch[i].bad) { act[i] = 'Q'; continue; }
    if (!sendIdx.empty()) body += ",";
    body += batch[i].text;
    sendIdx.push_back((int)i);
  }
  body += "]}";
  if (sendIdx.empty()) return SR_OK;                   // chi co dong hong: cach ly, khong goi mang

  HTTPClient http;
  const char* keep[] = {"Retry-After"};
  http.collectHeaders(keep, 1);
  http.begin(API_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", API_KEY);
  http.setTimeout(10000);
  int code = http.POST(body);
  String resp = (code > 0) ? http.getString() : "";
  String ra = http.header("Retry-After");
  http.end();
  Serial.printf("Sync: %u record -> HTTP %d\n", (unsigned)sendIdx.size(), code);

  if (code == 200) { classify(batch, sendIdx, resp, act); return SR_OK; }

  // Cac ma HTTP o cap request: khong suy ra ACK, giu nguyen record (contract 5.6)
  if (code == 413) {
    if (maxBatch > 1) { maxBatch = (maxBatch / 2 < 1) ? 1 : maxBatch / 2; waitMs = 500; return SR_WAIT; }
    waitMs = nextBackoff(); return SR_FAIL;
  }
  if (code == 429) { int s = ra.toInt(); waitMs = (s > 0 ? s : 30) * 1000UL; return SR_WAIT; }
  if (code == 401 || code == 403) {
    Serial.println("!! API key / gateway_id bi tu choi: kiem tra Admin va config.h");
    waitMs = 300000UL; return SR_FAIL;
  }
  if (code == 400) {
    Serial.println("!! HTTP 400: request sai cau truc, kiem tra firmware");
    waitMs = 60000UL; return SR_FAIL;
  }
  waitMs = nextBackoff();                              // timeout, mat ket noi, 500/503: gui lai co lui dan
  return SR_FAIL;
}

// ======================= Hang doi chinh =======================
void syncMain() {
  if (!sdOk || WiFi.status() != WL_CONNECTED) { mainNextAt = millis() + 5000; return; }
  std::vector<Line> batch = readBatch(F_PENDING, mainCursor, maxBatch);
  if (batch.empty()) { maybeResetMain(); mainNextAt = millis() + IDLE_POLL_MS; return; }

  std::vector<char> act;
  uint32_t waitMs = 0;
  SendResult r = postBatch(batch, act, waitMs);
  if (r != SR_OK) { holdUntil = millis() + waitMs; mainNextAt = holdUntil; return; }

  // Chi nhay con tro qua day lien tiep cac dong da co ket cuc; dong sau mot dong 'K' neu da 'R'
  // se duoc gui lai va backend tra ALREADY_EXISTS (idempotent).
  uint32_t adv = 0;
  for (size_t i = 0; i < batch.size() && act[i] != 'K'; i++) {
    if (act[i] == 'Q') appendDurable(F_QUAR, batch[i].text);
    else if (act[i] == 'T' && !appendDurable(F_RETRY, batch[i].text)) break;   // chua luu duoc ban sao -> giu lai
    adv += batch[i].bytes;
  }
  if (adv) { mainCursor += adv; saveCursor(); }
  maybeResetMain();

  if (adv > 0) {
    backoffRef() = 5000;
    if (maxBatch < MAX_BATCH) maxBatch = (maxBatch * 2 > MAX_BATCH) ? MAX_BATCH : maxBatch * 2;
    mainNextAt = millis() + 300;                       // co the con du lieu: gui tiep som
  } else {
    holdUntil = millis() + nextBackoff();              // khong co ket cuc nao doi chieu duoc -> lui dan
    mainNextAt = holdUntil;
  }
}

// ======================= Hang doi gui lai (RETRY_LATER) =======================
// Ghi lai file: phan chua doc + cac dong van chua xong cua batch (xoay xuong cuoi), bo dong R/Q.
bool rewriteRetry(const std::vector<Line>& b, const std::vector<char>& act) {
  uint32_t off = 0;
  for (const Line& L : b) off += L.bytes;
  File in = SD.open(F_RETRY, FILE_READ);
  File out = SD.open(F_RETRY_TMP, FILE_WRITE);
  if (!in || !out) { if (in) in.close(); if (out) out.close(); return false; }
  in.seek(off);
  size_t kept = 0;
  while (in.available()) {
    String l = in.readStringUntil('\n');
    l.trim();
    if (l.length()) { out.print(l); out.print('\n'); kept++; }
  }
  in.close();
  for (size_t i = 0; i < b.size(); i++) {
    if (act[i] == 'T' || act[i] == 'K') { out.print(b[i].text); out.print('\n'); kept++; }
    else if (act[i] == 'Q') appendDurable(F_QUAR, b[i].text);
  }
  out.flush();
  out.close();
  SD.remove(F_RETRY);
  if (kept > 0) SD.rename(F_RETRY_TMP, F_RETRY);
  else SD.remove(F_RETRY_TMP);
  return true;
}

void syncRetry() {
  if (!sdOk || WiFi.status() != WL_CONNECTED) { retryNextAt = millis() + 15000; return; }
  std::vector<Line> batch = readBatch(F_RETRY, 0, maxBatch);
  if (batch.empty()) { retryNextAt = millis() + 30000; return; }

  std::vector<char> act;
  uint32_t waitMs = 0;
  SendResult r = postBatch(batch, act, waitMs);
  if (r != SR_OK) { holdUntil = millis() + waitMs; retryNextAt = holdUntil; return; }

  size_t released = 0;
  for (char c : act) if (c == 'R') released++;
  rewriteRetry(batch, act);
  // Co tien trien thi thu lai som; con bi tu choi (vi du RECEIVING_DISABLED) thi gian cach tang dan, khong gui don dap
  retryInterval = released > 0 ? 15000UL : (retryInterval * 2 > 300000UL ? 300000UL : retryInterval * 2);
  retryNextAt = millis() + retryInterval;
}

// ======================= Tu kiem tra (khong can Node that) =======================
#if SELFTEST
void selfTest() {
  static uint32_t last = 0, seq = 0, boot = 0;
  if (!timeGood) return;
  if (last != 0 && millis() - last < 60000UL) return;
  last = millis();
  if (!boot) boot = nowEpoch();
  uint8_t f[DATA_LEN] = {0};
  f[0] = MAGIC; f[1] = TYPE_DATA; f[2] = 1;
  wr32(f + 3, boot); wr32(f + 7, ++seq);
  f[11] = 1; wr32(f + 12, nowEpoch() - 2); f[16] = 0;
  int32_t val[5] = {2856, 7524, 100842, 2455, 0};     // 28.56C, 75.24%, 1008.42hPa, 245.5lux, dat 0.0%
  f[16] = 1 << 4;                                      // thu: soilMoisture READ_ERROR nhu vi du trong contract
  for (int i = 0; i < 5; i++) wr32(f + 17 + 4 * i, (uint32_t)val[i]);
  hmac8(NODE_KEYS[0], f, 37, f + 37);
  handleData(f);
}
#endif

void statusTick() {
  static uint32_t last = 0;
  if (millis() - last < 30000) return;
  last = millis();
  size_t pend = fileSize(F_PENDING);
  Serial.printf("[status] wifi=%d sd=%d gio=%d cho=%lu byte retry=%lu byte\n",
                WiFi.status() == WL_CONNECTED, sdOk, timeGood,
                (unsigned long)(pend > mainCursor ? pend - mainCursor : 0),
                (unsigned long)fileSize(F_RETRY));
}

// ======================= setup / loop =======================
void setup() {
  Serial.begin(115200);
  delay(300);

  pinMode(PIN_M0, OUTPUT); pinMode(PIN_M1, OUTPUT); pinMode(PIN_AUX, INPUT);
  digitalWrite(PIN_M0, LOW); digitalWrite(PIN_M1, LOW);   // che do truyen binh thuong
  LoRa.setRxBufferSize(1024);
  LoRa.begin(9600, SERIAL_8N1, PIN_LORA_RX, PIN_LORA_TX); // E32 mac dinh 9600 8N1

  Wire.begin(PIN_SDA, PIN_SCL);
  rtcOk = rtc.begin();
  timeGood = rtcOk && !rtc.lostPower() && nowEpoch() > 1700000000UL;
  Serial.printf("RTC: %s, gio hop le: %d\n", rtcOk ? "OK" : "KHONG THAY", timeGood);

  SPI.begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
  sdOk = SD.begin(PIN_SD_CS, SPI, 4000000);               // 4 MHz cho an toan voi HW-203
  Serial.println(sdOk ? "SD OK" : "SD LOI (kiem tra day va the nho FAT32)");
  if (sdOk) {
    if (!SD.exists(F_RETRY) && SD.exists(F_RETRY_TMP)) SD.rename(F_RETRY_TMP, F_RETRY);   // phuc hoi sau mat dien
    loadCursor();
    loadSeen();
  }

  connectWiFi();
  retryNextAt = millis() + 15000;
}

void loop() {
  pollLoRa();
#if SELFTEST
  selfTest();
#endif
  ensureWiFi();
  ntpTick();

  if (due(holdUntil)) {          // mot lan goi HTTP moi vong lap, uu tien hang doi chinh
    if (due(mainNextAt)) syncMain();
    else if (due(retryNextAt)) syncRetry();
  }
  statusTick();
}