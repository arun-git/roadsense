/*
  RoadSense camera board: ESP32-CAM (AI-Thinker), with its own memory card.

  It films all the time and remembers the last few seconds. When the main board says
  "57, 820 ms ago", it finds the picture from that moment and saves it as 57.jpg.
  So the photo shows the hole itself, not the road after it.

  Wiring: main board GPIO27 -> GPIO13 here. 5V and GND from the converter. Shared ground is a must.
  Board in Arduino IDE: "AI Thinker ESP32-CAM" (it switches PSRAM and the big partition on by itself).
  To upload code: GPIO0 to GND, press reset, upload, take GPIO0 off GND, press reset again.

  Small red light on the back: steady = ready. 2 blinks = camera, 3 blinks = memory card,
  4 blinks = main board silent for 15 s. It goes dark for a moment on every photo.

  Photos on the website: put a copy of the main board's secrets.h in this folder. The photos then go to
  the website over Wi-Fi, and move from /photos to /sent on the card. Without secrets.h it uses no Wi-Fi.
*/
#include <SD_MMC.h>
#include <esp_camera.h>
#include <esp_task_wdt.h>
#include "log.h"
#if __has_include("secrets.h")
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>
#include "secrets.h"
#define WITH_WIFI
#endif

const int PIN_FROM_MAIN = 13;
const int PIN_LIGHT = 33;                          // on the board itself. LOW = on
const int PIN_FLASH = 4;                           // the very bright lamp: kept off
const framesize_t SIZE = FRAMESIZE_VGA;            // 640x480: small enough to film fast

// ---------- the last few seconds of film, in the big memory ----------
const size_t FILM_BYTES = 3 * 1024 * 1024;
const int FRAMES = 256;
struct Frame { uint32_t ms, start, length; };
uint8_t* film = nullptr;
size_t filmSize = 0;
Frame frames[FRAMES];
uint32_t newest = 0, oldest = 0, writeAt = 0;      // frame numbers, and where the next picture goes

void remember(const camera_fb_t* fb, uint32_t ms) {
  if (fb->len == 0 || fb->len > filmSize / 4) return;
  if (writeAt + fb->len > filmSize) writeAt = 0;
  // Forget old pictures that are about to be written over.
  while (oldest != newest) {
    const Frame& f = frames[oldest % FRAMES];
    bool overlaps = f.start < writeAt + fb->len && writeAt < f.start + f.length;
    if (!overlaps && newest - oldest < FRAMES) break;
    oldest++;
  }
  memcpy(film + writeAt, fb->buf, fb->len);
  frames[newest++ % FRAMES] = {ms, writeAt, fb->len};
  writeAt += fb->len;
}

const Frame* closest(uint32_t ms) {
  const Frame* best = nullptr;
  uint32_t gap = UINT32_MAX;
  for (uint32_t i = oldest; i != newest; i++) {
    uint32_t d = abs((int32_t)(frames[i % FRAMES].ms - ms));
    if (d < gap) { gap = d; best = &frames[i % FRAMES]; }
  }
  return best;
}

// ---------- camera ----------
bool cameraOk = false;
uint32_t lastFrame = 0;

bool startCamera() {
  camera_config_t c = {};
  c.pin_pwdn = 32; c.pin_reset = -1; c.pin_xclk = 0; c.pin_sccb_sda = 26; c.pin_sccb_scl = 27;   // AI-Thinker pins
  c.pin_d7 = 35; c.pin_d6 = 34; c.pin_d5 = 39; c.pin_d4 = 36; c.pin_d3 = 21; c.pin_d2 = 19; c.pin_d1 = 18; c.pin_d0 = 5;
  c.pin_vsync = 25; c.pin_href = 23; c.pin_pclk = 22;
  c.xclk_freq_hz = 20000000;
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer = LEDC_TIMER_0;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = SIZE;
  c.jpeg_quality = 12;
  c.fb_count = psramFound() ? 2 : 1;
  c.fb_location = psramFound() ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  c.grab_mode = CAMERA_GRAB_LATEST;
  if (esp_camera_init(&c) != ESP_OK) { esp_camera_deinit(); return false; }
  sensor_t* s = esp_camera_sensor_get();
  if (s) {
    s->set_gainceiling(s, GAINCEILING_16X);        // more gain = shorter exposure = less motion blur
    s->set_ae_level(s, -1);
  }
  lastFrame = millis();
  return true;
}

// ---------- memory card ----------
volatile bool cardOk = false;
SemaphoreHandle_t cardLock;                        // filming and uploading take turns on the card

bool startCard() {
  xSemaphoreTake(cardLock, portMAX_DELAY);
  Serial1.end();                                   // GPIO13 must be quiet and high while the card wakes up
  pinMode(PIN_FROM_MAIN, INPUT_PULLUP);
  SD_MMC.end();
  bool ok = SD_MMC.begin("/sdcard", true) && SD_MMC.cardType() != CARD_NONE;   // true = one wire mode, leaves GPIO13 and the flash free
  pinMode(PIN_FLASH, OUTPUT);
  digitalWrite(PIN_FLASH, LOW);
  Serial1.setRxBufferSize(512);
  Serial1.begin(9600, SERIAL_8N1, PIN_FROM_MAIN, -1);
  pinMode(PIN_FROM_MAIN, INPUT_PULLUP);            // a missing wire must not look like messages
  Serial1.begin(9600, SERIAL_8N1, PIN_FROM_MAIN, -1);
  if (ok) SD_MMC.mkdir("/photos");
  xSemaphoreGive(cardLock);
  return ok;
}

bool writePhoto(unsigned number, const Frame& f) {
  char path[40];
  snprintf(path, sizeof(path), "/photos/%u.jpg", number);
  for (int i = 2; SD_MMC.exists(path) && i < 100; i++)             // never write over an older photo
    snprintf(path, sizeof(path), "/photos/%u_%d.jpg", number, i);
  File out = SD_MMC.open(path, FILE_WRITE);
  if (!out) return false;
  size_t done = out.write(film + f.start, f.length);
  out.close();
  if (done != f.length) { SD_MMC.remove(path); return false; }     // full: no broken photos
  Serial.printf("saved %s, %u bytes\n", path, (unsigned)f.length);
  return true;
}

bool savePhoto(unsigned number, const Frame& f) {
  xSemaphoreTake(cardLock, portMAX_DELAY);
  bool ok = writePhoto(number, f);
  xSemaphoreGive(cardLock);
  return ok;
}

// ---------- photos to the website, on the other processor core ----------
#ifdef WITH_WIFI
NetworkClientSecure secure;
NetworkClient plain;                               // for a laptop at http://192.168...

// Takes one photo from the card. Returns its size, 0 = nothing to send.
size_t nextPhoto(String& name, uint8_t*& jpeg) {
  size_t size = 0;
  xSemaphoreTake(cardLock, portMAX_DELAY);
  File folder = SD_MMC.open("/photos");
  File f;
  while (folder && (f = folder.openNextFile())) {
    name = f.name();
    size = f.size();
    if (!f.isDirectory() && atoi(name.c_str()) > 0 && size > 100 && size < 1000000) break;   // not "._57.jpg" from a Mac
    f.close();
    size = 0;
  }
  if (size) {
    jpeg = (uint8_t*)(psramFound() ? ps_malloc(size) : malloc(size));
    if (!jpeg || f.read(jpeg, size) != size) { free(jpeg); jpeg = nullptr; size = 0; }
  }
  f.close();
  folder.close();
  xSemaphoreGive(cardLock);
  return size;
}

// The photo stays on the card, in /sent or /refused, so nothing is ever lost.
void movePhoto(const String& name, const char* folder) {
  xSemaphoreTake(cardLock, portMAX_DELAY);
  SD_MMC.mkdir(folder);
  String to = String(folder) + "/" + name;
  for (int i = 2; SD_MMC.exists(to) && i < 100; i++) to = String(folder) + "/" + atoi(name.c_str()) + "_" + i + ".jpg";
  SD_MMC.rename("/photos/" + name, to);
  xSemaphoreGive(cardLock);
}

int sendPhoto(const String& name, uint8_t* jpeg, size_t size) {
  String url = SERVER_URL;
  url.replace("/api/ingest", "/api/photo");
  url += String("?key=") + BUS_ID + "/" + atoi(name.c_str());
  HTTPClient http;
  http.setConnectTimeout(8000);
  http.setTimeout(15000);
  if (!(url.startsWith("https") ? http.begin(secure, url) : http.begin(plain, url))) return -1;
  http.addHeader("Content-Type", "application/octet-stream");
  http.addHeader("X-Device-Key", DEVICE_KEY);
  int code = http.POST(jpeg, size);
  Serial.printf("photo %s to the website: %d %s\n", name.c_str(), code, code == 200 ? "ok" : code > 0 ? http.getString().substring(0, 200).c_str() : "no connection");
  http.end();
  return code;
}

void uploadJob(void*) {
  secure.useBuiltinCACertBundle();                 // checks that the website is really ours
  secure.setHandshakeTimeout(12);
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  int network = 0;
  uint32_t wait = 5000;
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      const char* name = network ? WIFI_2_NAME : WIFI_1_NAME;
      if (strlen(name)) {
        WiFi.disconnect();
        WiFi.begin(name, network ? WIFI_2_PASSWORD : WIFI_1_PASSWORD);
        for (int i = 0; i < 24 && WiFi.status() != WL_CONNECTED; i++) delay(500);
      }
      if (WiFi.status() != WL_CONNECTED) { network = !network; delay(10000); continue; }
      Serial.println("wifi connected");
    }
    String name;
    uint8_t* jpeg = nullptr;
    size_t size = cardOk ? nextPhoto(name, jpeg) : 0;
    int code = size ? sendPhoto(name, jpeg, size) : 0;
    free(jpeg);
    if (code == 200) movePhoto(name, "/sent");
    if (code == 400) movePhoto(name, "/refused");  // the website will never take this one: do not let it block the rest
    if (code == 200 || code == 400) wait = 200;
    else if (!size) wait = 3000;
    else wait = constrain(wait * 2, 5000UL, 300000UL);                       // server trouble: try less and less often
    delay(wait);
  }
}
#endif

// ---------- requests from the main board ----------
struct Request { unsigned number; uint32_t ms; int tries; };
Request waiting[8];
int waitingCount = 0;
uint32_t lastHeard = 0;
unsigned lastNumber = 0;

void listen() {
  static char line[32];
  static int n = 0;
  while (Serial1.available()) {
    char c = Serial1.read();
    if (c != '\n') { if (n < 31) line[n++] = c; continue; }
    line[n] = 0;
    n = 0;
    unsigned number, ago;
    if (!readCameraLine(line, number, ago)) continue;
    lastHeard = millis();
    if (number == 0 || number == lastNumber || ago > 60000) continue;   // 0 = "I am here", and every number comes twice
    lastNumber = number;
    if (waitingCount < 8) waiting[waitingCount++] = {number, millis() - ago, 0};
  }
}

void light() {
  int p = !cameraOk ? 2 : !cardOk ? 3 : millis() - lastHeard > 15000 ? 4 : 0;
  uint32_t phase = millis() % (p * 400 + 1200);
  digitalWrite(PIN_LIGHT, p == 0 || (phase < (uint32_t)p * 400 && phase % 400 < 200) ? LOW : HIGH);
}

void setup() {
  Serial.begin(115200);
  Serial.printf("\nRoadSense camera. Reason for starting: %d (9 = power too weak)\n", (int)esp_reset_reason());
  pinMode(PIN_LIGHT, OUTPUT);
  esp_task_wdt_config_t dog = {};
  dog.timeout_ms = 20000;                          // frozen for 20 s: restart
  dog.trigger_panic = true;
  esp_task_wdt_reconfigure(&dog);
  enableLoopWDT();

  for (filmSize = psramFound() ? FILM_BYTES : 60000; filmSize > 20000 && !film; ) {
    film = (uint8_t*)(psramFound() ? ps_malloc(filmSize) : malloc(filmSize));
    if (!film) filmSize /= 2;
  }
  if (!film) { Serial.println("No memory for pictures"); delay(5000); ESP.restart(); }
  if (!psramFound()) Serial.println("PSRAM not found: choose board AI Thinker ESP32-CAM. Photos will be late.");
  cardLock = xSemaphoreCreateMutex();
  cardOk = startCard();
  cameraOk = startCamera();
#ifdef WITH_WIFI
  if (strlen(WIFI_1_NAME) && strlen(SERVER_URL)) xTaskCreatePinnedToCore(uploadJob, "upload", 12288, NULL, 1, NULL, 0);
#endif
}

void loop() {
  static uint32_t lastTry = 0, lastPrint = 0;
  static bool testDone = false;
  esp_task_wdt_reset();
  uint32_t now = millis();

  if (cameraOk) {
    camera_fb_t* fb = esp_camera_fb_get();
    if (fb) {
      remember(fb, millis());
      esp_camera_fb_return(fb);
      lastFrame = millis();
    } else if (now - lastFrame > 5000) {           // ribbon cable loose, or it hung
      esp_camera_deinit();
      cameraOk = false;
    }
  }
  if (now - lastTry > 10000) {                     // whatever is missing: try again
    lastTry = now;
    if (!cameraOk) {
      digitalWrite(32, HIGH);                      // cut its power for a moment
      delay(100);
      cameraOk = startCamera();
    }
    if (!cardOk) cardOk = startCard();
  }

  listen();
  light();

  if (cardOk && cameraOk && !testDone && now > 5000 && newest) {   // one photo at every start, to check aim and focus
    testDone = true;
    const Frame& f = frames[(newest - 1) % FRAMES];
    xSemaphoreTake(cardLock, portMAX_DELAY);
    File out = SD_MMC.open("/start.jpg", FILE_WRITE);
    if (out) out.write(film + f.start, f.length);
    out.close();
    xSemaphoreGive(cardLock);
  }

  // Wait until we are 100 ms past the moment, then pick the nearest picture.
  if (waitingCount && (int32_t)(now - waiting[0].ms) > 100) {
    Request& r = waiting[0];
    const Frame* f = closest(r.ms);
    bool saved = false;
    if (f && cardOk) {
      digitalWrite(PIN_LIGHT, HIGH);
      saved = savePhoto(r.number, *f);
      if (!saved) cardOk = SD_MMC.exists("/photos") && r.tries == 0;
    }
    if (saved || ++r.tries > 1 || !f) {
      if (!saved) Serial.printf("could not save photo %u\n", r.number);
      waitingCount--;
      memmove(waiting, waiting + 1, waitingCount * sizeof(Request));
    }
  }

  if (now - lastPrint > 10000) {
    lastPrint = now;
    uint32_t held = newest - oldest;
    uint32_t span = held > 1 ? frames[(newest - 1) % FRAMES].ms - frames[oldest % FRAMES].ms : 0;
    Serial.printf("camera=%d card=%d main_board=%s remembering %lu pictures, %.1f s\n", cameraOk, cardOk,
                  now - lastHeard < 15000 ? "ok" : "silent", (unsigned long)held, span / 1000.0);
  }
  if (!cameraOk) delay(20);
}
