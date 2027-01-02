// What we write on the card, and how it becomes the message for the website.
// No hardware in here, so tests/test_brain.cpp can check it on a laptop.
//
// The card gets one file per switch-on, one line per thing that happened:
//   R,time,lat,lng,speed,updown                              where the bus is, every 2 s
//   E,time,lat,lng,speed,peak_g,kind,sure,depth_mm,photo     a pothole or speed breaker
//   N,...                                                    a note for us, never uploaded
// time is milliseconds since 1970, UTC. 0 = the clock was not known yet.
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

const int LINE_MAX_CHARS = 140;

// ---------- where were we at a given moment? ----------
// GPS speaks once a second. At 40 km/h that is 11 m, so we work out the spot in between.
struct Fix { uint32_t ms; double lat, lng; float kmh; };

class Track {
 public:
  void add(const Fix& f) {
    if (n && f.ms == fix[(n - 1) % SIZE].ms) return;
    fix[n++ % SIZE] = f;
  }
  bool fresh(uint32_t now, uint32_t within) const { return n && now - fix[(n - 1) % SIZE].ms < within; }
  float speed() const { return n ? fix[(n - 1) % SIZE].kmh : 0; }

  // False when no GPS fix was close enough to that moment to be honest about the place.
  bool at(uint32_t ms, Fix& out) const {
    int have = n < SIZE ? n : SIZE;
    if (!have) return false;
    const Fix* after = nullptr;
    for (int i = 0; i < have; i++) {                      // newest first
      const Fix& f = fix[(n - 1 - i) % SIZE];
      if ((int32_t)(ms - f.ms) < 0) { after = &f; continue; }
      out = f;
      if (after && after->ms - f.ms < 5000) mix(out, f, *after, ms);
      else if (i == 0 && have > 1 && f.ms - fix[(n - 2) % SIZE].ms < 5000 && ms - f.ms < 1500)
        mix(out, fix[(n - 2) % SIZE], f, ms);             // a moment past the newest fix
      out.ms = ms;
      return ms - f.ms < 5000;
    }
    out = *after;                                         // before the oldest one we kept
    out.ms = ms;
    return after->ms - ms < 2000;
  }

 private:
  static const uint32_t SIZE = 12;
  Fix fix[SIZE];
  uint32_t n = 0;
  static void mix(Fix& out, const Fix& a, const Fix& b, uint32_t ms) {
    double k = (double)(int32_t)(ms - a.ms) / (double)(b.ms - a.ms);
    out.lat = a.lat + (b.lat - a.lat) * k;
    out.lng = a.lng + (b.lng - a.lng) * k;
  }
};

// ---------- clock ----------
// GPS date and time to milliseconds since 1970.
inline int64_t toEpochMs(int year, int month, int day, int hour, int minute, int second, int hundredths) {
  int y = year - (month <= 2);
  int era = y / 400, yoe = y - era * 400;
  int doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
  int64_t days = era * 146097LL + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
  int64_t ms = ((days * 24 + hour) * 60 + minute) * 60000LL + second * 1000LL + hundredths * 10;
  // Old and copied NEO-6M chips count weeks up to 1024 and then start again, 19.6 years in the past.
  while (ms < 1767225600000LL) ms += 1024LL * 7 * 86400000;     // before 2026 cannot be right
  return ms;
}

inline void isoTime(int64_t epochMs, char out[40]) {
  time_t s = epochMs / 1000;
  struct tm t;
  gmtime_r(&s, &t);
  snprintf(out, 40, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", (t.tm_year + 1900) % 10000, t.tm_mon + 1, t.tm_mday,
           t.tm_hour, t.tm_min, t.tm_sec, (int)((uint64_t)epochMs % 1000u));
}

// ---------- lines ----------
inline void readingLine(char* out, int64_t t, const Fix& f, float upG) {
  snprintf(out, LINE_MAX_CHARS, "R,%lld,%.6f,%.6f,%.1f,%.2f\n", (long long)t, f.lat, f.lng, f.kmh, upG);
}
inline void eventLine(char* out, int64_t t, const Fix& f, float peakG, bool breaker, bool sure, int depthMm, unsigned photo) {
  snprintf(out, LINE_MAX_CHARS, "E,%lld,%.6f,%.6f,%.1f,%.2f,%s,%d,%d,%u\n", (long long)t, f.lat, f.lng, f.kmh, peakG,
           breaker ? "breaker" : "pothole", sure ? 1 : 0, depthMm, photo);
}

// Turns lines into {"bus_id":..,"readings":[..],"potholes":[..]}. Broken lines are left out.
class Message {
 public:
  int rows = 0;
  void start() { rn = en = rows = 0; }

  // False when the message is full: send this one first.
  bool add(const char* line) {
    long long t;
    double lat, lng;
    float kmh, x;
    char kind[8], when[40];
    int sure, depth;
    unsigned photo;
    if (ROOM_R - rn < 180 || ROOM_E - en < 260) return false;
    if (sscanf(line, "R,%lld,%lf,%lf,%f,%f", &t, &lat, &lng, &kmh, &x) == 5) {
      if (!sane(t, lat, lng, kmh, x)) return true;
      isoTime(t, when);
      rn += snprintf(r + rn, ROOM_R - rn, "%s{\"recorded_at\":\"%s\",\"lat\":%.6f,\"lng\":%.6f,\"speed_kmh\":%.1f,\"accel_z_g\":%.2f}",
                     rn ? "," : "", when, lat, lng, kmh, x);
      rows++;
    } else if (sscanf(line, "E,%lld,%lf,%lf,%f,%f,%7[a-z],%d,%d,%u", &t, &lat, &lng, &kmh, &x, kind, &sure, &depth, &photo) == 9) {
      if (!sane(t, lat, lng, kmh, x)) return true;
      isoTime(t, when);
      en += snprintf(e + en, ROOM_E - en, "%s{\"recorded_at\":\"%s\",\"lat\":%.6f,\"lng\":%.6f,\"speed_kmh\":%.1f,\"peak_g\":%.2f,\"kind\":\"%s\",\"sure\":%s",
                     en ? "," : "", when, lat, lng, kmh, x, kind, sure ? "true" : "false");
      if (depth >= 0) en += snprintf(e + en, ROOM_E - en, ",\"depth_mm\":%d", depth);
      en += snprintf(e + en, ROOM_E - en, ",\"photo\":%u}", photo);
      rows++;
    }
    return true;
  }

  const char* json(const char* bus) {
    snprintf(all, sizeof(all), "{\"bus_id\":\"%s\",\"readings\":[%.*s],\"potholes\":[%.*s]}", bus, rn, r, en, e);
    return all;
  }

 private:
  static const int ROOM_R = 6000, ROOM_E = 4000;
  char r[ROOM_R], e[ROOM_E], all[ROOM_R + ROOM_E + 100];
  int rn = 0, en = 0;
  static bool sane(long long t, double lat, double lng, float kmh, float x) {
    return t > 1767225600000LL && t < 4102444800000LL && fabs(lat) <= 90 && fabs(lng) <= 180 && kmh >= 0 && kmh < 300 && fabsf(x) < 100;
  }
};

// ---------- the wire to the camera ----------
// "57,820*4F": take photo 57 from 820 ms ago. The two letters at the end prove nothing got garbled.
inline uint8_t checksum(const char* s, int n) {
  uint8_t c = 0x5A;
  for (int i = 0; i < n; i++) c = (uint8_t)((c << 1 | c >> 7) ^ s[i]);
  return c;
}
inline void cameraLine(char out[32], unsigned photo, unsigned agoMs) {
  int n = snprintf(out, 24, "%u,%u", photo, agoMs);
  snprintf(out + n, 32 - n, "*%02X\n", checksum(out, n));
}
inline bool readCameraLine(const char* line, unsigned& photo, unsigned& agoMs) {
  const char* star = strchr(line, '*');
  unsigned sum;
  return star && sscanf(star + 1, "%2X", &sum) == 1 && sum == checksum(line, star - line) &&
         sscanf(line, "%u,%u", &photo, &agoMs) == 2;
}
