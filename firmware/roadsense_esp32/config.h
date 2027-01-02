// Pins and settings for the main board. This is the file to change on build day.
#pragma once
#if __has_include("secrets.h")
#include "secrets.h"
#else                                    // no secrets.h: everything works except uploading
#define WIFI_1_NAME      ""
#define WIFI_1_PASSWORD  ""
#define WIFI_2_NAME      ""
#define WIFI_2_PASSWORD  ""
#define SERVER_URL       ""
#define DEVICE_KEY       ""
#define BUS_ID           "BUS-A1"
#endif

// ---------- pins (same as the wiring page) ----------
const int PIN_SDA = 21, PIN_SCL = 22;           // MPU6050 and laser share these
const int PIN_GPS_RX = 16, PIN_GPS_TX = 17;     // GPS TX goes to 16, GPS RX to 17
const int PIN_SD_CS = 5, PIN_SD_SCK = 18, PIN_SD_MISO = 19, PIN_SD_MOSI = 23;
const int PIN_LED = 26;                         // through the 220 ohm resistor
const int PIN_CAM = 27;                         // to GPIO13 on the ESP32-CAM

// ---------- the box ----------
const float LASER_BEHIND_WHEEL_M = 1.0;  // measure this! Distance from the axle back to the laser. Cart: maybe 0.15
const int   DIP_MM = 40;                 // the road must drop this much below normal to count as a hole

// ---------- when to listen ----------
const float MIN_SPEED_KMH = 3.0;         // ignore jolts when standing still (doors, people walking)

// ---------- testing indoors, or on the cart: GPS does not work there ----------
const bool   TEST_WITHOUT_GPS = false;   // true = pretend to be at the spot below, at the speed below
const double TEST_LAT = 12.9106, TEST_LNG = 77.6958;
const float  TEST_SPEED_KMH = 5.0;       // time the cart over a measured distance and put the speed here

// ---------- logging ----------
const bool LOG_RAW = true;               // also save every shake (about 10 MB an hour), to tune and retrain later
const unsigned long READING_EVERY_MS = 2000;
