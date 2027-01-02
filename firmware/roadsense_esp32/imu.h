// Motion sensor (GY-521). We talk to it directly instead of using a library, because many cheap
// GY-521 boards carry a sister chip (MPU6500, MPU9250) that the usual library refuses to start.
// The same file is in roadsense_recorder, so the model hears the same signal it was trained on.
#pragma once
#include <Wire.h>

class Imu {
 public:
  bool ok = false;
  uint8_t chip = 0;                      // 0x68 = MPU6050, 0x70 = MPU6500, 0x71 = MPU9250

  bool begin() {
    ok = false;
    for (uint8_t a : {0x68, 0x69}) {     // 0x69 if the AD0 pin is pulled high
      address = a;
      if (!readBytes(0x75, &chip, 1) || chip == 0x00 || chip == 0xFF) continue;
      write(0x6B, 0x80);                 // reset
      delay(100);
      write(0x6B, 0x01);                 // wake up
      delay(10);
      write(0x1A, 4);                    // built-in filter at 21 Hz: takes out engine buzz
      if (chip != 0x68) write(0x1D, 4);  // the sister chips keep this filter setting here
      write(0x19, 4);                    // 200 fresh readings a second
      write(0x1B, 0x08);                 // turning: up to 500 degrees a second
      write(0x1C, 0x10);                 // shaking: up to 8 g
      uint8_t check = 0;
      ok = readBytes(0x1C, &check, 1) && check == 0x10;
      same = 0;
      if (ok) return true;
    }
    return false;
  }

  // Shaking in g, turning in degrees a second. False = the sensor did not answer, or is stuck.
  bool read(float a[3], float turn[3]) {
    uint8_t b[14];
    if (!readBytes(0x3B, b, 14)) return ok = false;
    int16_t v[7];
    bool changed = false;
    for (int i = 0; i < 7; i++) {
      v[i] = (int16_t)(b[2 * i] << 8 | b[2 * i + 1]);
      if (i != 3 && v[i] != last[i]) changed = true;   // v[3] is temperature
      last[i] = v[i];
    }
    same = changed ? 0 : same + 1;       // real readings always wobble a little
    if (same > 25) return ok = false;    // half a second of identical numbers: it fell asleep
    for (int i = 0; i < 3; i++) { a[i] = v[i] / 4096.0f; turn[i] = v[i + 4] / 65.5f; }
    return true;
  }

 private:
  uint8_t address = 0x68;
  int16_t last[7] = {0};
  int same = 0;

  void write(uint8_t reg, uint8_t value) {
    Wire.beginTransmission(address);
    Wire.write(reg);
    Wire.write(value);
    Wire.endTransmission();
  }
  bool readBytes(uint8_t reg, uint8_t* to, int n) {
    Wire.beginTransmission(address);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return false;
    if ((int)Wire.requestFrom((int)address, n) != n) return false;
    for (int i = 0; i < n; i++) to[i] = Wire.read();
    return true;
  }
};

// A loose wire can leave a sensor holding the data line down forever. Nine clock pulses free it.
inline void freeI2C(int sda, int scl) {
  Wire.end();
  pinMode(sda, INPUT_PULLUP);
  pinMode(scl, OUTPUT_OPEN_DRAIN);
  for (int i = 0; i < 9; i++) {
    digitalWrite(scl, LOW);  delayMicroseconds(5);
    digitalWrite(scl, HIGH); delayMicroseconds(5);
  }
  Wire.begin(sda, scl);
  Wire.setClock(400000);
  Wire.setTimeOut(20);                   // never wait longer than this for a dead sensor
}
