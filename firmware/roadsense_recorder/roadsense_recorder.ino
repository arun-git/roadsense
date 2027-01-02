/*
  RoadSense recorder: streams raw MPU6050 readings to a laptop so you can train the model.
  Same wiring as roadsense_esp32 (SDA->GPIO21, SCL->GPIO22). No GPS or WiFi needed.

  1. Upload this sketch, then close the Arduino Serial Monitor.
  2. On the laptop: python ml/record.py ride1
  Mount the sensor flat (z pointing up) and stick it down hard. Do not hold it.
*/
#include <Wire.h>
#include "imu.h"   // the same file as in roadsense_esp32

const unsigned long EVERY_US = 20000;  // 50 readings a second, the rate the model expects

Imu imu;
unsigned long nextRead = 0;

void start() {
  freeI2C(21, 22);
  while (!imu.begin()) { Serial.println("MPU6050 not found. Check SDA/SCL wiring."); delay(1000); freeI2C(21, 22); }
  nextRead = micros();
}

void setup() {
  Serial.begin(115200);
  start();
}

void loop() {
  if ((long)(micros() - nextRead) < 0) return;
  nextRead += EVERY_US;
  float a[3], turn[3];
  static int misses = 0;
  if (!imu.read(a, turn)) { if (++misses > 5) { misses = 0; start(); } return; }
  misses = 0;
  Serial.printf("%.3f,%.3f,%.3f\n", a[0], a[1], a[2]);
}
