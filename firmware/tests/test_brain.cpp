// Drives a pretend bus over pretend roads and checks what the box decides. No hardware needed:
//   g++ -O2 -o /tmp/t firmware/tests/test_brain.cpp && /tmp/t
// Every break-it test is something that will happen on a real bus.
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <vector>
#include "../roadsense_esp32/brain.h"
#include "../roadsense_esp32/log.h"

int failed = 0;
void check(bool ok, const char* what) { printf("%s  %s\n", ok ? "pass" : "FAIL", what); failed += !ok; }

struct Hit { float at; char what; };               // seconds; p = pothole, m = pothole the wheel missed, b = breaker, d = door slam
struct Ride {
  float seconds = 60, kmh = 20, tiltX = 0, tiltY = 0;
  bool laser = true, imuGap = false, noisyLaser = false;
  uint32_t startMs = 0;
  std::vector<Hit> hits;
  std::function<void(Sample&, float)> spoil;       // break something
  RoadBrain* brain = nullptr;
};
float noise(float size) { return size * (rand() / (float)RAND_MAX * 2 - 1); }

// How the body of the bus moves. A pothole is a short drop and a hard hit, a breaker a longer push up, down, up.
float shape(char what, float t) {
  if (what == 'p') return t < 0 || t > 0.5f ? 0 : (t < 0.08f ? -0.6f * sinf(t / 0.08f * M_PI) : 1.3f * expf(-(t - 0.08f) * 9) * cosf((t - 0.08f) * 38));
  if (what == 'b') return t < 0 || t > 1.0f ? 0 : 0.8f * sinf(t * 2 * M_PI * 2.2f) * expf(-t * 1.5f);
  if (what == 'd') return t < 0 || t > 0.15f ? 0 : 0.25f * expf(-t * 25) * cosf(t * 90);
  return 0;
}

std::vector<RoadEvent> drive(Ride r) {
  static RoadBrain* keep = nullptr;
  if (!r.brain) { delete keep; r.brain = keep = new RoadBrain; }
  RoadBrain& b = *r.brain;
  srand(1);
  b.speed = 0;
  b.start(r.startMs);
  std::vector<RoadEvent> found;
  float behind = b.laserBehindWheel / (fmaxf(r.kmh, 1) / 3.6f);
  for (int i = 0; i < r.seconds * 50; i++) {
    float t = i / 50.0f;
    bool moving = t > 4;
    b.speed = moving ? r.kmh : 0;
    float z = 1 + noise(moving ? 0.04f : 0.004f), side = noise(moving ? 0.03f : 0.004f);
    float road = 400 + noise(4) + (moving ? 6 * sinf(t * 7) : 0);
    for (Hit h : r.hits) {
      z += shape(h.what, t - h.at);
      float under = t - h.at - behind;             // when the laser is over it
      float length = 0.5f / (fmaxf(r.kmh, 1) / 3.6f);
      if ((h.what == 'p' || h.what == 'm') && under >= 0 && under <= fmaxf(length, 0.021f)) road = 480;
      if (h.what == 'b' && under >= -length && under <= length) road = 310;
    }
    Sample s = {};
    s.ms = r.startMs + i * 20;
    float x = side, y = noise(0.01f), cx = cosf(r.tiltX), sx = sinf(r.tiltX), cy = cosf(r.tiltY), sy = sinf(r.tiltY);
    float y1 = y * cx - z * sx, z1 = y * sx + z * cx;                   // mounted crooked
    s.a[0] = x * cy + z1 * sy; s.a[1] = y1; s.a[2] = -x * sy + z1 * cy;
    s.mm = r.laser ? (int16_t)road : -1;
    if (r.spoil) r.spoil(s, t);
    if (s.ms == UINT32_MAX) continue;              // this reading never arrived
    b.add(s);
    RoadEvent e;
    while (b.next(e)) found.push_back(e);
  }
  return found;
}
void show(const std::vector<RoadEvent>& v) {
  for (auto& e : v) printf("      %s %s jolt %.2fs hole %.2fs %.2fg %dmm\n", e.kind == POTHOLE ? "pothole" : "breaker", e.sure ? "sure" : "possible", e.joltMs / 1e3, e.holeMs / 1e3, e.peakG, e.depthMm);
}
int count(const std::vector<RoadEvent>& v, Kind k, int sure = -1) {
  int n = 0;
  for (auto& e : v) n += e.kind == k && (sure < 0 || e.sure == (bool)sure);
  return n;
}

int main() {
  puts("--- ordinary drives");
  Ride r;
  r.hits = {{20, 'p'}, {30, 'b'}, {40, 'p'}};
  auto v = drive(r); show(v);
  check(count(v, POTHOLE) == 2 && count(v, BREAKER) == 1, "2 potholes and 1 breaker at 20 km/h");
  check(count(v, POTHOLE) == 2 && abs(v[0].depthMm - 80) < 15 && fabsf(v[0].joltMs / 1e3f - 20.1f) < 0.15f && fabsf(v[0].holeMs / 1e3f - 20.25f) < 0.15f, "right depth, right moment for GPS and photo");
  for (float kmh : {5.0f, 40.0f, 60.0f}) {
    r.kmh = kmh; v = drive(r); show(v);
    char s[60]; snprintf(s, 60, "same road at %.0f km/h", kmh);
    check(count(v, POTHOLE) == 2 && count(v, BREAKER) == 1, s);
  }
  r.kmh = 20; r.hits = {};  r.seconds = 600;
  check(drive(r).empty(), "10 minutes of smooth road: nothing");
  r.seconds = 60; r.hits = {{20, 'm'}};
  v = drive(r); check(count(v, POTHOLE, 0) == 1 && v[0].depthMm > 60, "wheel missed the hole, laser saw it: possible");
  r.hits = {{20, 'd'}, {25, 'd'}};
  check(drive(r).empty(), "door slams: nothing");
  r.kmh = 0; r.hits = {{20, 'p'}};
  check(drive(r).empty(), "standing still, someone bumps the box: nothing");

  puts("--- things that go wrong");
  Ride bad; bad.hits = {{20, 'p'}, {30, 'b'}, {40, 'p'}};
  Ride q = bad; q.laser = false; v = drive(q); show(v);
  check(v.size() == 3 && v[0].depthMm == -1 && !count(v, POTHOLE, 1) && !count(v, BREAKER, 1), "laser dead: still logs all 3 jolts, says it is not sure");
  q = bad; q.tiltX = 0.6f; q.tiltY = -0.3f; v = drive(q);
  check(count(v, POTHOLE, 1) == 2 && count(v, BREAKER) == 1, "box mounted 40 degrees crooked: same answer");
  q = bad; q.tiltX = M_PI; v = drive(q);
  check(count(v, POTHOLE, 1) == 2 && count(v, BREAKER) == 1, "sensor upside down: same answer");
  q = bad; q.spoil = [](Sample& s, float t) { if (rand() % 20 == 0) s.mm = rand() % 1300; }; v = drive(q); show(v);
  check(count(v, POTHOLE, 1) == 2 && count(v, POTHOLE) <= 3, "5% nonsense from the laser");
  q = bad; q.hits = {}; q.spoil = [](Sample& s, float t) { if (t > 20 && t < 35) s.mm = -1; if (t >= 35) s.mm = 700; };
  check(drive(q).empty(), "laser stops, then comes back with a new normal height");
  q = bad; q.hits = {}; q.spoil = [](Sample& s, float t) { if (t > 20) s.mm += 60; }; v = drive(q); show(v);
  check(v.size() <= 1, "road surface steps down for good: at most one possible");
  q = bad; q.hits = {}; q.spoil = [](Sample& s, float t) { if (t > 20 && t < 23) s.ms = UINT32_MAX; if (t >= 23) s.a[2] += 0.05f; };
  check(drive(q).empty(), "3 s without motion readings: the gap is not a pothole");
  q = bad; q.hits = {}; q.spoil = [](Sample& s, float t) { if (t > 20 && t < 20.4f) s.a[0] = s.a[1] = s.a[2] = 0; };
  check(drive(q).empty(), "motion sensor loses power for 0.4 s: not a pothole");
  q = bad; q.hits = {}; q.spoil = [](Sample& s, float t) { if (t > 20 && t < 20.1f) { s.a[2] = t < 20.05f ? NAN : 1e9f; } };
  check(drive(q).empty(), "broken numbers from the sensor are thrown away");
  RoadBrain loose; q = Ride(); q.brain = &loose; q.seconds = 600;
  q.spoil = [](Sample& s, float t) { float a = 0.5f * (int)(t / 120); float x = s.a[0], z = s.a[2]; s.a[0] = x * cosf(a) + z * sinf(a); s.a[2] = z * cosf(a) - x * sinf(a); };
  v = drive(q); printf("      moved %d times\n", loose.moves); show(v);
  check(loose.loose() && v.size() <= 1, "box works loose: notices and stops");
  RoadBrain hill; q = Ride(); q.brain = &hill; q.seconds = 300;
  q.spoil = [](Sample& s, float t) { if (t > 60 && t < 240) { s.a[0] += 0.12f; } };
  check(drive(q).empty() && hill.moves == 0, "3 minutes on a 7 degree hill: not called loose");
  q = bad; q.startMs = UINT32_MAX - 25000; v = drive(q);
  check(count(v, POTHOLE, 1) == 2, "clock counter rolls over after 49 days");
  RoadBrain late; q = bad; q.brain = &late;
  q.spoil = [](Sample& s, float t) { s.a[2] += t < 15 ? 0.3f * sinf(t * 40) : 0; }; v = drive(q);
  check(late.level && count(v, POTHOLE, 1) == 2, "switched on while the bus already shakes");

  puts("--- log, clock, place");
  check(toEpochMs(2027, 1, 2, 3, 4, 5, 60) == 1798859045600LL, "GPS time to epoch");
  check(toEpochMs(2007, 5, 19, 3, 4, 5, 60) == 1798859045600LL, "old GPS chip 1024 weeks behind is corrected");
  Track t; Fix f;
  check(!t.at(1000, f), "no GPS yet: no place");
  t.add({1000, 12.9, 77.6, 36}); t.add({2000, 12.9001, 77.6, 36});
  check(t.at(1500, f) && fabs(f.lat - 12.90005) < 1e-9, "place between two fixes");
  check(t.at(2500, f) && fabs(f.lat - 12.90015) < 1e-9, "place just after the last fix");
  check(!t.at(9000, f), "7 s after the last fix: honest no");
  char line[LINE_MAX_CHARS];
  static Message m; m.start();
  eventLine(line, 1798859045600LL, {0, 12.91, 77.69, 20}, 0.95f, false, true, 80, 57); m.add(line);
  readingLine(line, 1798859045600LL, {0, 12.91, 77.69, 20}, 1.02f); m.add(line);
  readingLine(line, 0, {0, 12.91, 77.69, 20}, 1.02f); m.add(line);
  m.add("E,17988590456"); m.add(""); m.add("N,note\n"); m.add("\xff\xfe,1,2\n");
  check(m.rows == 2, "broken lines, notes and rows without a clock are not sent");
  puts(m.json("BUS-A1"));
  int n = 0; m.start(); readingLine(line, 1798859045600LL, {0, 12.91, 77.69, 20}, 1.02f); while (m.add(line)) n++;
  check(n > 30 && n < 500 && strlen(m.json("BUS-A1")) < 10000, "a full message stays inside its box");
  char c[32]; unsigned a, b;
  cameraLine(c, 57, 820); check(readCameraLine(c, a, b) && a == 57 && b == 820, "camera wire: 57 arrives as 57");
  c[1] = '8'; check(!readCameraLine(c, a, b), "camera wire: garbled number refused");
  cameraLine(c, 4294967295u, 4294967295u); check(readCameraLine(c, a, b), "camera wire: biggest numbers fit");
  printf("\n%s\n", failed ? "SOME TESTS FAILED" : "all passed");
  return failed;
}
