/*
  RoadSense bus unit: ESP32 + MPU6050 (accelerometer) + NEO-6M GPS
  ----------------------------------------------------------------
  Every 2 seconds:  saves a GPS reading (where, how fast)
  All the time:     watches for a sharp vertical jolt = pothole
  Every 10 seconds: sends everything to https://YOUR-APP.vercel.app/api/ingest

  Wiring
    MPU6050  VCC->3V3  GND->GND  SDA->GPIO21  SCL->GPIO22
    NEO-6M   VCC->3V3  GND->GND  TX->GPIO16 (ESP32 RX2)  RX->GPIO17 (ESP32 TX2)

  Arduino IDE libraries (Tools > Manage Libraries)
    TinyGPSPlus (Mikal Hart), Adafruit MPU6050, Adafruit Unified Sensor

  Board: "ESP32 Dev Module". Serial Monitor at 115200 to see what it is doing.
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <TinyGPSPlus.h>

// ---------- change these ----------
const char* WIFI_NAME     = "your-wifi-or-phone-hotspot";
const char* WIFI_PASSWORD = "your-password";
const char* SERVER_URL    = "https://YOUR-APP.vercel.app/api/ingest";
const char* DEVICE_KEY    = "same-as-INGEST_KEY-on-vercel";
const char* BUS_ID        = "BUS-A1";          // must exist in the buses table

// ---------- tuning (try different values on your bump track!) ----------
const float POTHOLE_G       = 0.5;   // jolt bigger than this (in g, above normal gravity) = pothole
const float MIN_SPEED_KMH   = 3.0;   // ignore jolts when standing still (doors, people walking)
const unsigned long PAUSE_AFTER_HIT_MS = 1000;   // one pothole, not ten
const unsigned long READING_EVERY_MS   = 2000;
const unsigned long SEND_EVERY_MS      = 10000;
const bool TEST_WITHOUT_GPS = false; // true = use a fixed spot so you can test on a desk indoors

Adafruit_MPU6050 mpu;
TinyGPSPlus gps;
HardwareSerial gpsSerial(2);

String readingsJson = "";   // collected readings waiting to be sent
String potholesJson = "";
int readingCount = 0, potholeCount = 0;
unsigned long lastReading = 0, lastSend = 0, lastHit = 0;

// ISO time from GPS, e.g. 2026-12-10T02:05:10Z. Empty if the GPS has no time yet (server uses its clock).
String gpsTime() {
  if (!gps.date.isValid() || !gps.time.isValid() || gps.date.year() < 2024) return "";
  char buf[25];
  snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02dZ", gps.date.year(), gps.date.month(), gps.date.day(),
           gps.time.hour(), gps.time.minute(), gps.time.second());
  return String(buf);
}

bool haveFix(double &lat, double &lng, double &speed) {
  if (TEST_WITHOUT_GPS) { lat = 12.9106; lng = 77.6958; speed = 15; return true; }
  if (!gps.location.isValid() || gps.location.age() > 3000) return false;
  lat = gps.location.lat(); lng = gps.location.lng(); speed = gps.speed.kmph();
  return true;
}

String timeField() {
  String t = gpsTime();
  return t.length() ? "\"recorded_at\":\"" + t + "\"," : "";
}

void addReading(double lat, double lng, double speed, float zG) {
  if (readingCount >= 200) return;  // memory is small; drop extras if WiFi is down for long
  if (readingCount > 0) readingsJson += ",";
  readingsJson += "{" + timeField() + "\"lat\":" + String(lat, 6) + ",\"lng\":" + String(lng, 6) +
                  ",\"speed_kmh\":" + String(speed, 1) + ",\"accel_z_g\":" + String(zG, 2) + "}";
  readingCount++;
}

void addPothole(double lat, double lng, double speed, float peakG) {
  if (potholeCount >= 50) return;
  if (potholeCount > 0) potholesJson += ",";
  potholesJson += "{" + timeField() + "\"lat\":" + String(lat, 6) + ",\"lng\":" + String(lng, 6) +
                  ",\"speed_kmh\":" + String(speed, 1) + ",\"peak_g\":" + String(peakG, 2) + "}";
  potholeCount++;
  Serial.printf("POTHOLE! %.2f g at %.6f, %.6f\n", peakG, lat, lng);
}

void sendToServer() {
  if (readingCount == 0 && potholeCount == 0) return;
  if (WiFi.status() != WL_CONNECTED) { Serial.println("No WiFi, keeping data for later"); WiFi.reconnect(); return; }

  String body = "{\"bus_id\":\"" + String(BUS_ID) + "\",\"readings\":[" + readingsJson + "],\"potholes\":[" + potholesJson + "]}";
  WiFiClientSecure secureClient;
  secureClient.setInsecure();  // skips certificate checks: fine for a school project, not for a real product
  WiFiClient plainClient;        // for http:// (your laptop on the same WiFi)
  HTTPClient http;
  if (String(SERVER_URL).startsWith("https")) http.begin(secureClient, SERVER_URL);
  else http.begin(plainClient, SERVER_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_KEY);
  int code = http.POST(body);
  Serial.printf("Sent %d readings, %d potholes -> HTTP %d %s\n", readingCount, potholeCount, code, http.getString().c_str());
  http.end();

  if (code == 200) { readingsJson = ""; potholesJson = ""; readingCount = 0; potholeCount = 0; }
  else if (code == 400 || code == 401) { readingsJson = ""; potholesJson = ""; readingCount = 0; potholeCount = 0; } // bad data or key: do not resend forever
}

void setup() {
  Serial.begin(115200);
  gpsSerial.begin(9600, SERIAL_8N1, 16, 17);
  Wire.begin(21, 22);
  if (!mpu.begin()) { Serial.println("MPU6050 not found. Check SDA/SCL wiring."); while (true) delay(1000); }
  mpu.setAccelerometerRange(MPU6050_RANGE_4_G);
  mpu.setFilterBandwidth(MPU6050_BAND_44_HZ);

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  Serial.print("Connecting to WiFi");
  for (int i = 0; i < 20 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  Serial.println(WiFi.status() == WL_CONNECTED ? " connected" : " not yet (will keep trying)");
}

void loop() {
  while (gpsSerial.available()) gps.encode(gpsSerial.read());

  // Vertical acceleration. Lying flat, z is about 1 g (gravity). A pothole makes it jump.
  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);
  float zG = a.acceleration.z / 9.81;
  float joltG = fabs(zG - 1.0);

  double lat, lng, speed;
  bool fix = haveFix(lat, lng, speed);

  if (fix && joltG > POTHOLE_G && speed >= MIN_SPEED_KMH && millis() - lastHit > PAUSE_AFTER_HIT_MS) {
    lastHit = millis();
    addPothole(lat, lng, speed, joltG);
  }
  if (fix && millis() - lastReading > READING_EVERY_MS) {
    lastReading = millis();
    addReading(lat, lng, speed, zG);
  }
  if (!fix && millis() - lastReading > 5000) {
    lastReading = millis();
    Serial.printf("Waiting for GPS fix... satellites: %d\n", gps.satellites.value());
  }
  if (millis() - lastSend > SEND_EVERY_MS) {
    lastSend = millis();
    sendToServer();
  }
  delay(5);  // about 200 checks a second
}
