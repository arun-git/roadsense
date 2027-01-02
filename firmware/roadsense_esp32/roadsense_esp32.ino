/*
  RoadSense main board: ESP32 DevKit V1.

  Finds potholes with the motion sensor, the trained model and the laser, and sends them to the
  website over a phone hotspot. No camera and no memory card: when the hotspot drops, everything
  is kept in the ESP32's own memory (it survives switching off) and sent later.

  Settings and pins: config.h     Wi-Fi password: secrets.h (copy secrets.example.h)
  Wiring, first test and what each blink means: ../README.md

  Libraries (Library Manager): "VL53L0X" by Pololu, "TinyGPSPlus" by Mikal Hart
  Board package "esp32" by Espressif, 3.3 or newer. Board: "DOIT ESP32 DEVKIT V1"

  Four jobs run side by side, so that a slow one never makes us miss a pothole:
    sensorJob  reads motion + laser 50 times a second                    (most important)
    brainJob   decides what each jolt was, with the trained model (this takes longer than one reading)
    loop       GPS, light, keyboard
    uploadJob  Wi-Fi, the website and the ESP32's own memory, on the other processor core
*/
#include <LittleFS.h>
#include <TinyGPSPlus.h>
#include <VL53L0X.h>
#include <Wire.h>
#ifndef NO_WIFI
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>
#endif
#include <esp_task_wdt.h>

#include <type_traits>
#include "brain.h"
#include "cart.h"
#include "config.h"
#include "imu.h"
#include "log.h"

// ---------- shared between the jobs ----------
void uploadJob(void*);
std::conditional_t<SMALL_CART, CartBrain, RoadBrain> brain;   // the cart has its own rules, see cart.h
QueueHandle_t sampleQueue, eventQueue, lineQueue;  // sensor -> brain, brain -> loop, loop -> upload
volatile bool imuOk = false, laserOk = false, storeOk = false, uploading = false;
volatile bool online = false;                      // hotspot found and the website answers
volatile bool potholeWaiting = false, showStored = false;
volatile uint32_t imuFails = 0, laserFails = 0, lost = 0, uploaded = 0, late = 0;
volatile int lastMm = -1, lastHttp = 0;
volatile int64_t clockOffset = 0;                  // add to millis() to get the real time. 0 = not known

portMUX_TYPE clockLock = portMUX_INITIALIZER_UNLOCKED;
int64_t realTime(uint32_t ms) {
  portENTER_CRITICAL(&clockLock);
  int64_t offset = clockOffset;
  portEXIT_CRITICAL(&clockLock);
  if (!offset) return 0;
  return offset + ms;
}
void setClock(int64_t offset) {
  portENTER_CRITICAL(&clockLock);
  clockOffset = offset;
  portEXIT_CRITICAL(&clockLock);
}

// ==================== job 1: sensors ====================
Imu imu;
VL53L0X laser;

// Fetches a distance if a new one is ready, without waiting for it. mm = -1: the laser says the reading is no good.
// (The library's own read function waits for the next reading, which would hold up the motion sensor.)
bool readLaser(int& mm) {
  uint8_t ready = laser.readReg(VL53L0X::RESULT_INTERRUPT_STATUS);
  if (laser.last_status != 0 || (ready & 0x07) == 0) return false;
  uint8_t status = (laser.readReg(VL53L0X::RESULT_RANGE_STATUS) & 0x78) >> 3;    // 11 = good
  bool ok = laser.last_status == 0;
  int got = laser.readReg16Bit(VL53L0X::RESULT_RANGE_STATUS + 10);
  ok = ok && laser.last_status == 0;
  laser.writeReg(VL53L0X::SYSTEM_INTERRUPT_CLEAR, 0x01);
  if (!ok || laser.last_status != 0) return false;
  mm = status == 11 && got > 20 && got < 2000 ? got : -1;
  return true;
}

bool startLaser() {
  laser.setBus(&Wire);
  laser.setTimeout(60);
  if (!laser.init()) return false;
  if (!laser.setMeasurementTimingBudget(33000)) return false;    // 33 ms each, about 30 readings a second
  laser.startContinuous();
  return true;
}

void sensorJob(void*) {
  esp_task_wdt_add(NULL);                          // if this job ever freezes, the board restarts itself
  freeI2C(PIN_SDA, PIN_SCL);
  imuOk = imu.begin();
  laserOk = startLaser();
  uint32_t lastImuTry = millis(), lastLaserTry = millis(), lastLaserData = millis();
  int misses = 0;
  TickType_t tick = xTaskGetTickCount();

  for (;;) {
    esp_task_wdt_reset();
    if (xTaskDelayUntil(&tick, pdMS_TO_TICKS(20)) == pdFALSE) {
      late = late + 1;                             // we were busy too long (a sensor being restarted)
      tick = xTaskGetTickCount();
    }
    uint32_t now = millis();
    Sample s;
    s.ms = now;
    s.mm = -1;

    // ----- laser: carry on without it if it fails, and keep trying to get it back -----
    if (laserOk) {
      int mm;
      if (readLaser(mm)) {
        lastLaserData = now;
        if (mm > 0) s.mm = mm;                     // sunlight, puddles and dirt give an invalid reading: skipped
      } else if (now - lastLaserData > 500) {
        laserOk = false;
        laserFails = laserFails + 1;
      }
    } else if (now - lastLaserTry > 5000) {
      lastLaserTry = now;
      Wire.beginTransmission(0x29);                // quick knock first, a full start takes much longer
      if (Wire.endTransmission() == 0) laserOk = startLaser();
      lastLaserData = millis();
    }
    if (s.mm >= 0) lastMm = s.mm;
    else if (!laserOk) lastMm = -1;

    // ----- motion sensor -----
    if (imuOk) {
      if (imu.read(s.a, s.turn)) {
        misses = 0;
        if (xQueueSend(sampleQueue, &s, 0) != pdTRUE) lost = lost + 1;
      } else if (++misses > 5) {                   // one miss is a spark, six in a row is a loose wire
        imuOk = false;
        imuFails = imuFails + 1;
        lastImuTry = now;
      }
    } else if (now - lastImuTry > 2000) {
      lastImuTry = now;
      freeI2C(PIN_SDA, PIN_SCL);
      imuOk = imu.begin();
      misses = 0;
    }
  }
}

// ==================== job 2: brain ====================
void brainJob(void*) {
  esp_task_wdt_add(NULL);
  brain.start(millis());
  for (;;) {
    esp_task_wdt_reset();
    Sample s;
    if (xQueueReceive(sampleQueue, &s, pdMS_TO_TICKS(1000)) != pdTRUE) continue;
    brain.add(s);
    RoadEvent e;
    while (brain.next(e)) xQueueSend(eventQueue, &e, 0);
  }
}

// Hands one line to the upload job, which sends it or stores it.
void save(const char* line) {
  if (line[0] != 'R') Serial.print(line);          // the place every 2 s would only push the potholes off the screen
  if (line[0] == 'N') return;
  char full[LINE_MAX_CHARS] = {};
  strlcpy(full, line, sizeof(full));
  if (xQueueSend(lineQueue, full, 0) != pdTRUE) {  // full: drop the oldest
    char old[LINE_MAX_CHARS];
    xQueueReceive(lineQueue, old, 0);
    xQueueSend(lineQueue, full, 0);
    lost = lost + 1;
  }
  if (line[0] == 'E') potholeWaiting = true;
}

// ==================== job 3: loop ====================
TinyGPSPlus gps;
Track track;
HardwareSerial gpsWire(2);
uint32_t lastGpsByte = 0, lastReading = 0, lastStatus = 0, potholes = 0, breakers = 0, noPlace = 0;
int movesSeen = 0;
char lastFound[60] = "nothing yet";
uint32_t lastFoundMs = 0;
volatile uint32_t storedBytes = 0;                 // kept inside the ESP32, still to be sent

void readGps() {
  while (gpsWire.available()) {
    char c = gpsWire.read();
    lastGpsByte = millis();
    if (!gps.encode(c) || !gps.speed.isUpdated() || !gps.location.isValid()) continue;   // once per fix
    float kmh = gps.speed.kmph();
    double lat = gps.location.lat(), lng = gps.location.lng();
    if (lat == 0 && lng == 0) continue;
    if (gps.hdop.isValid() && gps.hdop.hdop() > 8) continue;       // too vague to place a pothole
    uint32_t ms = millis() - gps.location.age();
    track.add({ms, lat, lng, kmh});
    if (gps.date.isValid() && gps.time.isValid() && gps.date.month() && gps.date.day() && gps.time.age() < 1500) {
      int64_t t = toEpochMs(gps.date.year(), gps.date.month(), gps.date.day(), gps.time.hour(), gps.time.minute(),
                            gps.time.second(), gps.time.centisecond()) - (int64_t)(millis() - gps.time.age());
      if (llabs(t - clockOffset) > 1500) setClock(t);              // set once, then only if it was clearly wrong
    }
  }
  // If someone forgets to switch the test off, a real fix at driving speed wins from the pretend one.
  static bool pretend = TEST_WITHOUT_GPS;
  if (pretend && gps.location.isValid() && gps.location.age() < 2000 && gps.speed.kmph() > 15) pretend = false;
  if (pretend) {
    static uint32_t last = 0;
    if (millis() - last > 1000) track.add({last = millis(), TEST_LAT, TEST_LNG, TEST_SPEED_KMH});
    time_t t = time(NULL);                         // the clock comes over Wi-Fi in this mode
    if (!clockOffset && t > 1767225600) setClock((int64_t)t * 1000 - millis());
  }
  // In a tunnel or under a flyover the GPS drops out: trust the last speed for 5 s, then stop listening.
  brain.speed = track.fresh(millis(), 5000) ? track.speed() : 0;
}

void handleEvent(const RoadEvent& e) {
  Fix place;
  if (!track.at(e.joltMs, place)) { noPlace++; return; }           // a pothole nobody can find is no use
  char line[LINE_MAX_CHARS];
  if (e.kind == POTHOLE) potholes++;
  else breakers++;
  eventLine(line, realTime(e.joltMs), place, e.peakG, e.kind == BREAKER, e.sure, e.depthMm, 0);   // 0 = no photo
  save(line);
  if (e.kind == BREAKER) snprintf(lastFound, sizeof(lastFound), "SPEED BUMP%s", e.sure ? "" : ", not sure");
  else if (e.depthMm > 0) snprintf(lastFound, sizeof(lastFound), "POTHOLE %.1f cm deep%s", e.depthMm / 10.0, e.sure ? "" : ", not sure: no jolt felt");
  else snprintf(lastFound, sizeof(lastFound), "POTHOLE, depth not measured");
  lastFoundMs = lastStatus = millis();             // and no status for the next 10 seconds, so this stays on the screen
  Serial.printf("\n**************************************\n>>> %s\n**************************************\n\n", lastFound);
}

// Which motion sensor answered. They all work the same here.
const char* sensorName() {
  switch (imu.chip) {
    case 0x68: return "MPU6050";
    case 0x70: return "MPU6500";
    case 0x71: return "MPU9250";
    case 0x00: case 0xFF: return "none";
    default: return "other";
  }
}

// What is wrong, most important first. The light blinks this many times, then pauses.
//   0 fine   1 waiting for GPS   2 motion sensor   3 hotspot or website   4 laser   5 box has come loose
int problem() {
  if (!imuOk) return 2;
  if (brain.loose()) return 5;
  if (!laserOk) return 4;
  if (!track.fresh(millis(), 5000)) return 1;
  if (!online && strlen(WIFI_1_NAME)) return 3;    // still logging: the lines are kept inside the ESP32
  return 0;
}

void light() {
  int p = problem();
  uint32_t t = millis();
  bool on = true;                                                  // steady = logging
  if (p) {
    uint32_t phase = t % (p * 400 + 1200);
    on = phase < (uint32_t)p * 400 && phase % 400 < 200;
  } else if (uploading) on = t % 200 < 100;                        // quick flicker = uploading
  digitalWrite(PIN_LED, on);
}

void printStatus() {
  static const char* const MEANING[] = {"all fine", "no location yet", "motion sensor not answering", "no hotspot or website (still detecting)",
                                        "laser not answering", "box has come loose"};
  int p = problem();
  Serial.println("\n---------- status ----------");
  Serial.printf("problem    = %d  (%s)\n", p, MEANING[p]);
  Serial.printf("sensor     = %s\n", sensorName());
  Serial.printf("laser      = %d mm\n", (int)lastMm);
  Serial.printf("normal     = %d mm%s\n", brain.normalMm(), brain.normalMm() < 0 ? "  (still learning: keep it still)" : "");
  Serial.printf("up         = %.2f g\n", brain.upNow);
  Serial.printf("level      = %d\n", brain.level);
  Serial.printf("potholes   = %lu\n", (unsigned long)potholes);
  Serial.printf("breakers   = %lu\n", (unsigned long)breakers);
  if (lastFoundMs) Serial.printf("last found = %s, %lu s ago\n", lastFound, (unsigned long)((millis() - lastFoundMs) / 1000));
  else Serial.printf("last found = %s\n", lastFound);
  Serial.println("--- website ---");
  Serial.printf("online     = %d\n", (int)online);
  Serial.printf("clock      = %d\n", clockOffset != 0);
  Serial.printf("http       = %d\n", (int)lastHttp);
  Serial.printf("uploaded   = %lu\n", (unsigned long)uploaded);
  Serial.printf("waiting    = %u\n", (unsigned)uxQueueMessagesWaiting(lineQueue));
  Serial.printf("stored_kb  = %lu\n", (unsigned long)(storedBytes / 1024));
  Serial.println("----------------------------");
}

// Everything else, for finding a fault.
void printMore() {
  Serial.println("\n---------- more ----------");
  Serial.printf("speed       = %.1f km/h\n", (float)brain.speed);
  Serial.printf("shaking     = %.3f g\n", brain.usualShaking());
  Serial.printf("sats        = %lu\n", (unsigned long)gps.satellites.value());
  Serial.printf("gps_wire    = %s\n", !lastGpsByte || millis() - lastGpsByte > 3000 ? "silent" : "ok");
  Serial.printf("no_place    = %lu\n", (unsigned long)noPlace);
  Serial.printf("store       = %d\n", (int)storeOk);
  Serial.printf("imu_fails   = %lu\n", (unsigned long)imuFails);
  Serial.printf("laser_fails = %lu\n", (unsigned long)laserFails);
  Serial.printf("lost        = %lu\n", (unsigned long)lost);
  Serial.printf("late        = %lu\n", (unsigned long)late);
  Serial.printf("free        = %lu\n", (unsigned long)ESP.getFreeHeap());
  Serial.println("--------------------------");
}

// Type in the Serial Monitor:  s = status    m = more values    p = pretend pothole (tests the upload)    d = show what is still stored
void readKeyboard() {
  int c = Serial.read();
  if (c == 's') printStatus();
  if (c == 'm') printMore();
  if (c == 'd') showStored = true;
  if (c == 'p') {
    RoadEvent e = {POTHOLE, false, millis() - 1000, millis() - 500, 0.5f, -1, 0};
    if (!track.fresh(millis(), 5000)) Serial.println("No GPS yet. Go outside, or set TEST_WITHOUT_GPS to true.");
    handleEvent(e);
  }
}

void setup() {
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, HIGH);                     // lamp test: on during start-up
  Serial.begin(115200);
  if (TEST_WITHOUT_GPS) Serial.println("\nTEST MODE: using a pretend place and speed. Set TEST_WITHOUT_GPS to false in config.h for a real ride.");
  Serial.printf("\nRoadSense %s. Reason for starting: %d (1 = power on, 9 = power too weak, 5 to 7 = it froze)\n", BUS_ID, (int)esp_reset_reason());

  storeOk = LittleFS.begin(true);                  // the very first time this clears the space, which can take a while
  if (storeOk) LittleFS.mkdir("/wait");
  else Serial.println("N,cannot use the ESP32's own memory: without a hotspot only the newest 100 lines are kept");

  esp_task_wdt_config_t dog = {};                  // restart if a job hangs for 20 s
  dog.timeout_ms = 20000;
  dog.trigger_panic = true;
  esp_task_wdt_reconfigure(&dog);
  enableLoopWDT();

  gpsWire.setRxBufferSize(2048);                   // two seconds of GPS, in case we are busy
  gpsWire.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);

  brain.laserBehindWheel = LASER_BEHIND_WHEEL_M;
  brain.dipMm = SMALL_CART ? CART_MIN_MM : DIP_MM;
  brain.minSpeed = MIN_SPEED_KMH;

  sampleQueue = xQueueCreate(50, sizeof(Sample));                  // 1 second, while the model is thinking
  eventQueue = xQueueCreate(20, sizeof(RoadEvent));
  lineQueue = xQueueCreate(100, LINE_MAX_CHARS);
  if (!sampleQueue || !eventQueue || !lineQueue) ESP.restart();

  xTaskCreatePinnedToCore(sensorJob, "sensors", 4096, NULL, 10, NULL, 1);
  xTaskCreatePinnedToCore(brainJob, "brain", 4096, NULL, 5, NULL, 1);
  xTaskCreatePinnedToCore(uploadJob, "upload", 12288, NULL, 1, NULL, 0);
}

void loop() {
  esp_task_wdt_reset();
  uint32_t now = millis();
  readGps();
  readKeyboard();
  light();

  RoadEvent e;
  if (xQueueReceive(eventQueue, &e, 0) == pdTRUE) handleEvent(e);

  if (now - lastReading >= READING_EVERY_MS) {
    lastReading = now;
    Fix f;
    if (track.fresh(now, 5000) && track.at(now, f)) {
      char line[LINE_MAX_CHARS];
      readingLine(line, realTime(now), f, brain.upNow);
      save(line);
    }
  }
  if (brain.moves != movesSeen) {                  // the box shifted: write down where, so someone can check it
    movesSeen = brain.moves;
    Fix f = {};
    track.at(now, f);
    char line[LINE_MAX_CHARS];
    snprintf(line, sizeof(line), "N,box moved %d times,%.6f,%.6f%s\n", movesSeen, f.lat, f.lng, brain.loose() ? ",CHECK MOUNTING: stopped logging potholes" : "");
    save(line);
  }
  if (millis() - lastStatus > 10000) { lastStatus = millis(); printStatus(); }
  delay(2);
}

// ==================== job 4: upload ====================
// The only job that touches the ESP32's own memory, so nothing has to wait for it.
// Writing there stops the sensors for a moment (about 1/20 s), so we only do it when there is no
// hotspot, and then many lines at a time. A pothole is stored at once.
char held[12][LINE_MAX_CHARS];                     // lines we are busy with
int heldCount = 0;
unsigned oldest = 1, newest = 1;                   // the files still waiting: /wait/00001.csv and so on
uint32_t sentUpTo = 0;                             // how much of the oldest file the website already has
const uint32_t FILE_BYTES = 32000;

String waitPath(unsigned n) {
  char p[24];
  snprintf(p, sizeof(p), "/wait/%05u.csv", n);
  return p;
}

void findStored() {                                // what was left from before we were switched off
  unsigned low = 0, high = 0;
  storedBytes = 0;
  File dir = LittleFS.open("/wait");
  for (File f = dir.openNextFile(); f; f = dir.openNextFile()) {
    const char* slash = strrchr(f.name(), '/');
    unsigned n = strtoul(slash ? slash + 1 : f.name(), NULL, 10);
    if (!n) continue;
    if (!low || n < low) low = n;
    if (n > high) high = n;
    storedBytes = storedBytes + f.size();
  }
  oldest = low ? low : 1;
  newest = high ? high : 1;
}

void forgetOldest() {
  LittleFS.remove(waitPath(oldest));
  sentUpTo = 0;
  if (oldest == newest) newest++;
  oldest++;
  findStored();
}

void takeLines() {
  while (heldCount < 12 && xQueueReceive(lineQueue, held[heldCount], 0) == pdTRUE) heldCount++;
}

// Moves everything that waits in working memory to the ESP32's own memory.
void store() {
  if (!storeOk) return;
  potholeWaiting = false;
  takeLines();
  if (!heldCount) return;
  if (LittleFS.totalBytes() - LittleFS.usedBytes() < 2 * FILE_BYTES && oldest < newest) {
    lost = lost + 1;
    forgetOldest();                                // full after many hours: the newest matter most
  }
  File f = LittleFS.open(waitPath(newest), "a");
  bool ok = f;
  while (ok && heldCount) {
    for (int i = 0; i < heldCount && ok; i++) {
      ok = f.print(held[i]) == strlen(held[i]);
      if (ok) storedBytes = storedBytes + strlen(held[i]);
    }
    if (!ok) break;
    heldCount = 0;
    takeLines();
  }
  uint32_t size = f ? f.size() : 0;
  f.close();
  if (!ok) { storeOk = false; Serial.println("N,storing inside the ESP32 failed"); return; }
  if (size > FILE_BYTES) newest++;
}

void printStored() {                               // copy these lines into a .csv file to load them on the website by hand
  Serial.println("N,stored lines start");
  for (unsigned n = oldest; n <= newest; n++) {
    File f = LittleFS.exists(waitPath(n)) ? LittleFS.open(waitPath(n)) : File();
    while (f && f.available()) {
      Serial.write(f.read());
    }
  }
  Serial.println("N,stored lines end");
}

#ifndef NO_WIFI
// An https address needs 200 KB more program space than an http one, for the encryption. It is only built
// in when SERVER_URL starts with https. Then the sketch does not fit the usual board choice: see ../README.md.
constexpr bool HTTPS = SERVER_URL[0] && SERVER_URL[1] && SERVER_URL[2] && SERVER_URL[3] && SERVER_URL[4] == 's';

bool openUrl(HTTPClient& http) {
  if constexpr (HTTPS) {
    static NetworkClientSecure secure;
    secure.useBuiltinCACertBundle();               // checks that the website is really ours
    secure.setHandshakeTimeout(12);
    return http.begin(secure, SERVER_URL);
  } else {
    static NetworkClient plain;
    return http.begin(plain, SERVER_URL);
  }
}

bool wifiUp() {
  static bool was = false;
  static int network = 1;
  static uint32_t lastTry = 0;
  bool up = WiFi.status() == WL_CONNECTED;
  if (up && !was) {
    Serial.printf("N,wifi connected,%s,this box is %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
    if (TEST_WITHOUT_GPS) configTime(0, 0, "pool.ntp.org", "time.google.com");
  }
  if (was && !up) { Serial.println("N,wifi lost: keeping everything inside"); lastTry = 0; }
  was = up;
  if (up || (lastTry && millis() - lastTry < 15000)) return up;
  lastTry = millis();
  network = !network;                              // take turns
  if (!strlen(network ? WIFI_2_NAME : WIFI_1_NAME)) network = !network;
  const char* name = network ? WIFI_2_NAME : WIFI_1_NAME;
  if (!strlen(name)) return false;
  WiFi.disconnect();
  WiFi.begin(name, network ? WIFI_2_PASSWORD : WIFI_1_PASSWORD);
  return false;
}

bool post(const char* body) {
  HTTPClient http;
  http.setConnectTimeout(8000);
  http.setTimeout(10000);
  if (!openUrl(http)) return false;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_KEY);
  lastHttp = http.POST((uint8_t*)body, strlen(body));
  bool ok = lastHttp == 200;
  if (!ok) Serial.printf("N,upload answer %d: %s\n", (int)lastHttp, lastHttp > 0 ? http.getString().substring(0, 200).c_str() : "no connection. Is SERVER_URL right, and is the laptop on this hotspot?");
  http.end();
  return ok;
}
#else
bool wifiUp() { return false; }
bool post(const char*) { return false; }
#endif

Message message;

// Each of these: 1 = sent something, 0 = nothing to send, -1 = failed.
int sendStored() {
  if (!storeOk || !storedBytes) return 0;
  if (!LittleFS.exists(waitPath(oldest))) {
    if (oldest < newest) { oldest++; sentUpTo = 0; return 1; }
    return 0;
  }
  File f = LittleFS.open(waitPath(oldest));
  if (!f || !f.seek(sentUpTo)) { f.close(); forgetOldest(); return 1; }
  message.start();
  uint32_t next = sentUpTo;
  char line[LINE_MAX_CHARS + 1];
  int n = 0;
  bool ended = false;
  for (;;) {
    int c = f.read();
    if (c < 0) { ended = true; break; }
    if (n < LINE_MAX_CHARS) line[n++] = c;
    if (c != '\n') continue;
    line[n] = 0;
    if (!message.add(line)) break;                 // full
    next = f.position();
    n = 0;
  }
  f.close();
  if (message.rows && !post(message.json(BUS_ID))) return -1;
  uploaded = uploaded + message.rows;
  sentUpTo = next;
  if (ended) forgetOldest();
  return 1;
}

int sendNew() {
  takeLines();
  if (!heldCount) return 0;
  potholeWaiting = false;
  message.start();
  for (int i = 0; i < heldCount; i++) message.add(held[i]);
  if (message.rows && !post(message.json(BUS_ID))) { potholeWaiting = true; return -1; }
  uploaded = uploaded + message.rows;
  heldCount = 0;                                   // only now: the website says it has them
  return 1;
}

void uploadJob(void*) {
  // Not watched by the watchdog: a slow website must never restart a board that is logging fine.
  if (storeOk) findStored();
#ifndef NO_WIFI
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
#endif
  uint32_t lastTry = 0, wait = 0;
  for (;;) {
    if (showStored) { showStored = false; printStored(); }
    bool up = wifiUp() && strlen(SERVER_URL);
    if (!up) { online = false; wait = 0; }
    else if (millis() - lastTry >= wait) {
      uploading = true;
      int result = sendNew();                      // new potholes first, so the map is live
      if (result >= 0) {
        int older = sendStored();
        if (older) result = older;
      }
      uploading = false;
      lastTry = millis();
      online = result >= 0;
      if (result < 0) wait = constrain(wait * 2, 5000, 60000);     // server trouble: try less and less often
      else wait = result > 0 && storedBytes ? 200 : 2000;
    }
    if (!online && (potholeWaiting || heldCount + uxQueueMessagesWaiting(lineQueue) >= 40)) store();
    delay(100);
  }
}
