#pragma once
// KHONG commit file nay (da nam trong .gitignore: gateway/include/config.h)
#include <stdint.h>

// Ket noi voi wifi va backend
#define WIFI_SSID   "..."
#define WIFI_PASS   "..."
#define API_URL     "http://192.168.1.50:8000/api/v1/ingestion/measurements"
#define API_KEY     "..."          // key rieng cua Gateway, cap tu trang Admin
#define GATEWAY_ID  "GW-01"        // phai khop Gateway cua API key (neu lech -> HTTP 403)

// Chan ket noi 
#define PIN_LORA_RX 16             // ESP32 RX2 <- E32 TXD
#define PIN_LORA_TX 17             // ESP32 TX2 -> E32 RXD
#define PIN_M0      25
#define PIN_M1      26
#define PIN_AUX     27
#define PIN_SD_CS   5
#define PIN_SD_SCK  18
#define PIN_SD_MISO 19
#define PIN_SD_MOSI 23
#define PIN_SDA     21
#define PIN_SCL     22

// ---------- Danh sach Node hop le (thu tu = node_idx 1, 2, ...) ----------
// device_id phai khop Node da dang ky va lien ket voi Gateway tren Backend
#define NODE_COUNT 2
static const char* NODE_IDS[NODE_COUNT] = {"NODE-01", "NODE-02"};

// Khoa HMAC-SHA256 rieng cho tung Node (32 byte). Nap CUNG khoa nay vao firmware Node.
// Tao khoa moi: python -c "import secrets;print(', '.join('0x%02x'%b for b in secrets.token_bytes(32)))"
static const uint8_t NODE_KEYS[NODE_COUNT][32] = {
  {0xf9, 0xf9, 0xac, 0x50, 0xfa, 0xcf, 0x72, 0x58, 0x6b, 0x10, 0xba, 0x1d, 0xed, 0x12, 0x87, 0xad,
   0xe9, 0x98, 0xf5, 0x89, 0x26, 0x5a, 0x6e, 0xcd, 0xda, 0x58, 0xfe, 0x57, 0xd9, 0x66, 0x47, 0x8f},
  {0x29, 0x58, 0x5d, 0x50, 0x8a, 0xf8, 0x68, 0x63, 0x3b, 0x77, 0xc1, 0x38, 0x6e, 0x7d, 0x1d, 0xf9,
   0x70, 0xcc, 0xdd, 0x36, 0x2e, 0xdf, 0x05, 0x75, 0xfb, 0x77, 0x9d, 0x0e, 0x51, 0x0b, 0x84, 0xe8},
};