/*
  RoadSense main board: ESP32 DevKit V1.

  Finds potholes with the motion sensor, the trained model and the laser, writes them to the memory
  card, tells the camera board which photo to keep, and uploads when it sees Wi-Fi.

  Settings and pins: config.h     Wi-Fi password: secrets.h (copy secrets.example.h)
  Wiring, first test and what each blink means: ../README.md

  Libraries (Library Manager): "VL53L1X" by Pololu, "TinyGPSPlus" by Mikal Hart
  Board package "esp32" by Espressif, 3.3 or newer. Board: "DOIT ESP32 DEVKIT V1"

  Four jobs run side by side, so that a slow one never makes us miss a pothole:
    sensorJob  reads motion + laser 50 times a second                    (most important)
    brainJob   decides what each jolt was, with the trained model (this takes longer than one reading)
    loop       GPS, memory card, light, camera wire
    uploadJob  Wi-Fi and the website, on the other processor core
*/
#include <Preferences.h>
#include <SD.h>
#include <SPI.h>
#include <TinyGPSPlus.h>
#include <VL53L1X.h>
#include <Wire.h>
#ifndef NO_WIFI
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>
#endif
#include <esp_task_wdt.h>

#include "brain.h"
#include "config.h"
#include "imu.h"
#include "log.h"

// ---------- shared between the jobs ----------
void uploadJob(void*);
RoadBrain brain;
QueueHandle_t sampleQueue, rawQueue, eventQueue, unsentQueue;   // sensor -> brain, sensor -> card, brain -> loop, loop -> upload (no card)
SemaphoreHandle_t cardLock;                        // only one job may use the card at a time
volatile bool imuOk = false, laserOk = false, cardOk = false, uploading = false;
volatile uint32_t imuFails = 0, laserFails = 0, rawLost = 0, uploaded = 0, late = 0;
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
VL53L1X laser;

bool startLaser() {
  laser.setBus(&Wire);
  laser.setTimeout(60);
  if (!laser.init()) return false;
  laser.setDistanceMode(VL53L1X::Short);           // up to 1.3 m, and copes best with sunlight
  laser.setROISize(8, 8);                          // look at a smaller patch of road
  if (!laser.setMeasurementTimingBudget(20000)) return false;
  laser.startContinuous(20);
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
      if (laser.dataReady() && laser.last_status == 0) {
        laser.read(false);
        lastLaserData = now;
        if (laser.last_status == 0 && laser.ranging_data.range_status == VL53L1X::RangeValid && laser.ranging_data.range_mm > 20)
          s.mm = laser.ranging_data.range_mm;      // sunlight, puddles and dirt give an invalid reading: skipped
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
        if (xQueueSend(sampleQueue, &s, 0) != pdTRUE) rawLost = rawLost + 1;
        if (LOG_RAW && xQueueSend(rawQueue, &s, 0) != pdTRUE) rawLost = rawLost + 1;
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

// ==================== memory card ====================
File rideFile, rawFile;
unsigned rideNumber = 0, cardStarts = 0;
char rawBuffer[4096];
int rawLength = 0;
bool rawFull = false;
uint32_t lastCardTry = 0;

String ridePath(const char* folder, unsigned n) {
  char p[32];
  snprintf(p, sizeof(p), "/%s/%05u.csv", folder, n);
  return p;
}

unsigned lastRide() {                              // the highest file number already on the card
  unsigned top = 0;
  File dir = SD.open("/rides");
  if (!dir) return 0;
  for (String name = dir.getNextFileName(); name.length(); name = dir.getNextFileName()) {
    unsigned n = strtoul(name.c_str() + name.lastIndexOf('/') + 1, NULL, 10);
    if (n > top) top = n;
    esp_task_wdt_reset();
  }
  return top;
}

bool startCard() {                                 // call with cardLock held
  lastCardTry = millis();
  cardStarts++;
  rideFile.close();
  rawFile.close();
  SD.end();
  if (!SD.begin(PIN_SD_CS, SPI, 4000000) && !SD.begin(PIN_SD_CS, SPI, 1000000)) return false;   // slower for long wires
  if (SD.cardType() == CARD_NONE) return false;
  SD.mkdir("/rides");
  SD.mkdir("/raw");
  rideNumber = lastRide() + 1;                     // never write over an older ride
  while (SD.exists(ridePath("rides", rideNumber).c_str())) rideNumber++;
  rideFile = SD.open(ridePath("rides", rideNumber), FILE_WRITE);
  if (LOG_RAW) {
    rawFile = SD.open(ridePath("raw", rideNumber), FILE_WRITE);
    if (rawFile) rawFile.print("ms,ax,ay,az,gx,gy,gz,laser_mm\n");
    rawLength = 0;
    rawFull = !rawFile;
  }
  return (bool)rideFile;
}

// Saves one line. Without a card it goes straight to the upload job instead.
void save(const char* line) {
  Serial.print(line);
  if (cardOk) {
    xSemaphoreTake(cardLock, portMAX_DELAY);
    bool ok = rideFile.print(line) == strlen(line);
    rideFile.flush();                              // so a power cut loses nothing
    if (!ok || rideFile.getWriteError()) cardOk = false;
    xSemaphoreGive(cardLock);
    if (cardOk) return;
  }
  if (line[0] == 'N') return;
  if (xQueueSend(unsentQueue, line, 0) != pdTRUE) {   // full: drop the oldest
    char old[LINE_MAX_CHARS];
    xQueueReceive(unsentQueue, old, 0);
    xQueueSend(unsentQueue, line, 0);
  }
}

void saveRaw() {
  Sample r;
  while (rawLength < (int)sizeof(rawBuffer) - 100 && xQueueReceive(rawQueue, &r, 0) == pdTRUE)
    if (cardOk && !rawFull)
      rawLength += snprintf(rawBuffer + rawLength, sizeof(rawBuffer) - rawLength, "%lu,%.3f,%.3f,%.3f,%.1f,%.1f,%.1f,%d\n",
                            (unsigned long)r.ms, r.a[0], r.a[1], r.a[2], r.turn[0], r.turn[1], r.turn[2], r.mm);
  if (rawLength < (int)sizeof(rawBuffer) - 100) return;
  if (cardOk && !rawFull) {
    xSemaphoreTake(cardLock, portMAX_DELAY);
    if ((int)rawFile.write((uint8_t*)rawBuffer, rawLength) != rawLength) rawFull = true;   // keep the potholes, stop the extras
    rawFile.flush();
    xSemaphoreGive(cardLock);
  }
  rawLength = 0;
}

// ==================== job 3: loop ====================
TinyGPSPlus gps;
Track track;
Preferences memory;                                // survives switching off
HardwareSerial gpsWire(2), cameraWire(1);
unsigned photoNumber = 0;
uint32_t lastGpsByte = 0, lastReading = 0, lastStatus = 0, potholes = 0, breakers = 0, noPlace = 0;
int movesSeen = 0;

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

void tellCamera(unsigned photo, uint32_t whenMs) {
  char line[32];
  for (int i = 0; i < 2; i++) {                    // twice, in case one gets garbled. The camera ignores the copy
    cameraLine(line, photo, millis() - whenMs);
    cameraWire.print(line);
  }
}

void handleEvent(const RoadEvent& e) {
  Fix place;
  if (!track.at(e.joltMs, place)) { noPlace++; return; }           // a pothole nobody can find is no use
  char line[LINE_MAX_CHARS];
  if (e.kind == POTHOLE) {
    potholes++;
    photoNumber++;
    memory.putUInt("photo", photoNumber);          // remembered, so photo 57 is never used twice
    tellCamera(photoNumber, e.holeMs);
  } else breakers++;
  eventLine(line, realTime(e.joltMs), place, e.peakG, e.kind == BREAKER, e.sure, e.depthMm, e.kind == POTHOLE ? photoNumber : 0);
  save(line);
}

// What is wrong, most important first. The light blinks this many times, then pauses.
//   0 fine   1 waiting for GPS   2 motion sensor   3 memory card   4 laser   5 box has come loose
int problem() {
  if (!imuOk) return 2;
  if (brain.loose()) return 5;
  if (!cardOk) return 3;
  if (!laserOk) return 4;
  if (!track.fresh(millis(), 5000)) return 1;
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
  Serial.printf("N,status,problem=%d,speed=%.1f,laser=%d,normal=%d,up=%.2f,level=%d,shaking=%.3f,sats=%lu,gps_wire=%s,clock=%d,ride=%u,"
                "potholes=%lu,breakers=%lu,no_place=%lu,photo=%u,uploaded=%lu,http=%d,imu_fails=%lu,laser_fails=%lu,raw_lost=%lu,late=%lu,free=%lu\n",
                problem(), (float)brain.speed, (int)lastMm, brain.normalMm(), brain.upNow, brain.level, brain.usualShaking(),
                (unsigned long)gps.satellites.value(), !lastGpsByte || millis() - lastGpsByte > 3000 ? "silent" : "ok", clockOffset != 0, rideNumber,
                (unsigned long)potholes, (unsigned long)breakers, (unsigned long)noPlace, photoNumber, (unsigned long)uploaded, (int)lastHttp,
                (unsigned long)imuFails, (unsigned long)laserFails, (unsigned long)rawLost, (unsigned long)late, (unsigned long)ESP.getFreeHeap());
}

// Type in the Serial Monitor:  s = status    p = pretend pothole (tests card, camera and upload)
void readKeyboard() {
  int c = Serial.read();
  if (c == 's') printStatus();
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

  esp_task_wdt_config_t dog = {};                  // restart if a job hangs for 20 s
  dog.timeout_ms = 20000;
  dog.trigger_panic = true;
  esp_task_wdt_reconfigure(&dog);
  enableLoopWDT();

  gpsWire.setRxBufferSize(2048);                   // two seconds of GPS, in case the card is slow
  gpsWire.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
  cameraWire.begin(9600, SERIAL_8N1, -1, PIN_CAM);
  memory.begin("roadsense");
  photoNumber = memory.getUInt("photo", 0);

  brain.laserBehindWheel = LASER_BEHIND_WHEEL_M;
  brain.dipMm = DIP_MM;
  brain.minSpeed = MIN_SPEED_KMH;

  sampleQueue = xQueueCreate(50, sizeof(Sample));                  // 1 second, while the model is thinking
  rawQueue = xQueueCreate(LOG_RAW ? 250 : 1, sizeof(Sample));      // 5 seconds, while the card is busy
  eventQueue = xQueueCreate(20, sizeof(RoadEvent));
  unsentQueue = xQueueCreate(100, LINE_MAX_CHARS);
  cardLock = xSemaphoreCreateMutex();
  if (!sampleQueue || !rawQueue || !eventQueue || !unsentQueue || !cardLock) ESP.restart();

  xTaskCreatePinnedToCore(sensorJob, "sensors", 4096, NULL, 10, NULL, 1);
  xTaskCreatePinnedToCore(brainJob, "brain", 4096, NULL, 5, NULL, 1);
  SPI.begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
  xSemaphoreTake(cardLock, portMAX_DELAY);
  cardOk = startCard();
  xSemaphoreGive(cardLock);
#ifndef NO_WIFI
  if (strlen(WIFI_1_NAME)) xTaskCreatePinnedToCore(uploadJob, "upload", 12288, NULL, 1, NULL, 0);
#endif
}

void loop() {
  esp_task_wdt_reset();
  uint32_t now = millis();
  readGps();
  readKeyboard();
  light();

  RoadEvent e;
  if (xQueueReceive(eventQueue, &e, 0) == pdTRUE) handleEvent(e);
  if (LOG_RAW) saveRaw();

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
  if (!cardOk && now - lastCardTry > 20000) {      // pulled out, loose or full: keep trying
    xSemaphoreTake(cardLock, portMAX_DELAY);
    cardOk = startCard();
    xSemaphoreGive(cardLock);
  }
  if (now - lastStatus > 10000) { lastStatus = now; printStatus(); }
  static uint32_t lastHello = 0;                   // so the camera board can tell that the wire works
  if (now - lastHello > 5000) { lastHello = now; tellCamera(0, now); }
  delay(2);
}

// ==================== job 4: upload ====================
#ifndef NO_WIFI
Message message;
NetworkClientSecure secure;
NetworkClient plain;                               // for a laptop at http://192.168...

// Where we got to is kept on the card itself, so a different card starts from its own place.
bool loadPlace(unsigned& ride, uint32_t& at) {
  File f = SD.open("/sent.txt");
  if (!f) return false;
  String s = f.readStringUntil('\n');
  f.close();
  unsigned long a;
  return sscanf(s.c_str(), "%u,%lu!", &ride, &a) == 2 && s.indexOf('!') > 0 && ((at = a), true);
}
void savePlace(unsigned ride, uint32_t at) {
  File f = SD.open("/sent.txt", FILE_WRITE);
  if (f) f.printf("%u,%lu!\n", ride, (unsigned long)at);
  f.close();
}

bool post() {
  HTTPClient http;
  http.setConnectTimeout(8000);
  http.setTimeout(10000);
  bool https = strncmp(SERVER_URL, "https", 5) == 0;
  if (!(https ? http.begin(secure, SERVER_URL) : http.begin(plain, SERVER_URL))) return false;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_KEY);
  const char* body = message.json(BUS_ID);
  lastHttp = http.POST((uint8_t*)body, strlen(body));
  bool ok = lastHttp == 200;
  if (!ok) Serial.printf("N,upload answer %d: %s\n", (int)lastHttp, lastHttp > 0 ? http.getString().substring(0, 200).c_str() : "no connection");
  http.end();
  return ok;
}

// Sends one batch from the card. 1 = sent something, 0 = nothing to send, -1 = failed.
int sendFromCard() {
  static unsigned ride = 0;
  static uint32_t at = 0;
  static unsigned loadedFor = 0;                   // a card was put in: read where we got to on that card
  uint32_t next = at;
  xSemaphoreTake(cardLock, portMAX_DELAY);
  if (loadedFor != cardStarts) {
    if (!loadPlace(ride, at)) { ride = 1; at = 0; }
    if (ride > rideNumber) { ride = 1; at = 0; }
    loadedFor = cardStarts;
  }
  next = at;
  bool ended = true;
  message.start();
  File f = SD.open(ridePath("rides", ride));
  if (f && f.seek(at)) {
    uint32_t until = millis() + 800;               // do not keep the card from the pothole logger for long
    char line[LINE_MAX_CHARS + 1];
    int n = 0;
    ended = false;
    for (;;) {
      int c = f.read();
      if (c < 0) { ended = f.position() >= f.size(); break; }      // a half-written last line is left for later
      if (n < LINE_MAX_CHARS) line[n++] = c;
      if (c != '\n') continue;
      line[n] = 0;
      if (!message.add(line)) break;               // full
      next = f.position();
      n = 0;
      if ((int32_t)(millis() - until) > 0) break;
    }
  }
  else if (!SD.exists("/rides")) ended = false;    // the card is gone, not the file: do not skip this ride
  f.close();
  xSemaphoreGive(cardLock);

  bool sent = message.rows > 0;
  if (sent && !post()) return -1;
  if (sent) uploaded = uploaded + message.rows;
  bool more = ended && ride < rideNumber;          // finished an older ride: go to the next one
  if (next == at && !more) return 0;
  at = next;
  if (more) { ride++; at = 0; }
  xSemaphoreTake(cardLock, portMAX_DELAY);
  if (loadedFor == cardStarts) savePlace(ride, at);
  xSemaphoreGive(cardLock);
  return 1;
}

int sendFromMemory() {                             // no card: send what we still hold
  static char held[10][LINE_MAX_CHARS];            // kept until the website says it has them
  static int count = 0;
  while (count < 10 && xQueueReceive(unsentQueue, held[count], 0) == pdTRUE) count++;
  if (!count) return 0;
  message.start();
  for (int i = 0; i < count; i++) message.add(held[i]);
  if (message.rows && !post()) return -1;
  uploaded = uploaded + message.rows;
  count = 0;
  return 1;
}

void uploadJob(void*) {
  // Not watched by the watchdog: a slow website must never restart a board that is logging fine.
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
      if (WiFi.status() != WL_CONNECTED) {
        network = !network;
        delay(10000);
        continue;
      }
      Serial.println("N,wifi connected");
      if (TEST_WITHOUT_GPS) configTime(0, 0, "pool.ntp.org", "time.google.com");
    }
    int result = 0;
    if (strlen(SERVER_URL)) {
      uploading = true;
      if (cardOk) result = sendFromCard();
      if (result == 0) result = sendFromMemory();
      uploading = false;
    }
    if (result < 0) wait = min(wait * 2, (uint32_t)300000);        // server trouble: try less and less often
    else wait = result > 0 ? 200 : 10000;
    if (wait < 5000 && result < 0) wait = 5000;
    delay(wait);
  }
}
#endif
