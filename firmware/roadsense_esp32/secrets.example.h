// Copy this file, name the copy secrets.h, and fill it in. secrets.h is never uploaded to GitHub.
#pragma once
#define WIFI_1_NAME      "phone-hotspot"   // the ESP32 only sees 2.4 GHz
#define WIFI_1_PASSWORD  "password"
#define WIFI_2_NAME      ""              // second network, for example a phone hotspot. "" = not used
#define WIFI_2_PASSWORD  ""
#define SERVER_URL       "https://YOUR-APP.vercel.app/api/ingest"
#define DEVICE_KEY       "same-as-INGEST_KEY-on-vercel"
#define BUS_ID           "BUS-A1"        // must exist in the buses table
