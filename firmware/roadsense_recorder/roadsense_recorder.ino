/*
  RoadSense recorder: streams raw MPU6050 readings to a laptop so you can train the model.
  Same wiring as roadsense_esp32 (SDA->GPIO21, SCL->GPIO22). No GPS or WiFi needed.

  1. Upload this sketch, then close the Arduino Serial Monitor.
  2. On the laptop: python ml/record.py ride1
  Mount the sensor flat (z pointing up) and stick it down hard. Do not hold it.
*/
#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>

const unsigned long EVERY_US = 20000;  // 50 readings a second, the rate the model expects

Adafruit_MPU6050 mpu;
unsigned long nextRead = 0;

void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22);
  Wire.setClock(400000);
  if (!mpu.begin()) { Serial.println("MPU6050 not found. Check SDA/SCL wiring."); while (true) delay(1000); }
  mpu.setAccelerometerRange(MPU6050_RANGE_4_G);
  mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);  // must stay below half of 50
  nextRead = micros();
}

void loop() {
  if ((long)(micros() - nextRead) < 0) return;
  nextRead += EVERY_US;
  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);
  Serial.printf("%.3f,%.3f,%.3f\n", a.acceleration.x / 9.81, a.acceleration.y / 9.81, a.acceleration.z / 9.81);
}
