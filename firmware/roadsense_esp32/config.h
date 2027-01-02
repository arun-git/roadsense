// Pins and settings for the main board. This is the file to change on build day.
#pragma once
#if __has_include("secrets.h")
#include "secrets.h"
#else                                    // no secrets.h: it logs, and keeps everything inside the ESP32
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
const int PIN_LED = 26;                         // through the 220 ohm resistor

// ---------- cart or bus? ----------
const bool  SMALL_CART = true;           // true = box on little wheels, pushed over a track. false = a real vehicle
const int   CART_MIN_MM = 10;            // cart only: smallest hole or bump that counts, in mm. Do not go below 8

// ---------- the box, only used when SMALL_CART is false ----------
const float LASER_BEHIND_WHEEL_M = 1.0;  // measure this! Distance from the axle back to the laser
const int   DIP_MM = 40;                 // the road must drop this much below normal to count as a hole

// ---------- when to listen ----------
const float MIN_SPEED_KMH = 3.0;         // ignore jolts when standing still (doors, people walking)

// ---------- testing indoors, or on the cart: GPS does not work there ----------
const bool   TEST_WITHOUT_GPS = true;    // true = pretend to be at the spot below, at the speed below
const double TEST_LAT = 12.9106, TEST_LNG = 77.6958;
const float  TEST_SPEED_KMH = 1.0;       // only shown on the website. 1 km/h is 1 metre in 3.6 seconds

// ---------- logging ----------
const unsigned long READING_EVERY_MS = 2000;
