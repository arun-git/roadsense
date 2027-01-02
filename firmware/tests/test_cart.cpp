// Pushes a pretend 21 cm cart over a pretend track. No hardware needed:
//   g++ -O2 -std=c++17 -o /tmp/c firmware/tests/test_cart.cpp && /tmp/c
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <vector>
#include "../roadsense_esp32/cart.h"

int failed = 0;
void check(bool ok, const char* what) { printf("%s  %s\n", ok ? "pass" : "FAIL", what); failed += !ok; }
float noise(float s) { return s * ((rand() + rand() + rand()) / (1.5f * RAND_MAX) - 1); }

struct Thing { float at, length, height; bool wheelsToo; };    // metres; height below 0 = hole
struct Track {
  std::vector<Thing> things;
  float wheelbase = 0.15f, laserMm = 70, speed = 0.3f, noiseMm = 3, every = 1;
  std::function<float(float)> where;                            // seconds -> metres, for uneven pushing
  std::function<void(Sample&, float)> spoil;
  float seconds = 0;
};
float ground(const Track& t, float x, bool wheel) {
  float h = 0;
  for (auto& q : t.things) if (!(wheel && !q.wheelsToo) && x > q.at && x < q.at + q.length) {
    float ramp = fminf(fminf(x - q.at, q.at + q.length - x) / 0.01f, 1);
    h += q.height * ramp;
  }
  return h;
}
std::vector<RoadEvent> push(Track t) {
  srand(3);
  CartBrain b;
  std::vector<RoadEvent> found;
  float total = t.seconds ? t.seconds : 4 + 2.2f / t.speed, lastBody = 0, lastV = 0;
  for (int i = 0; i < total * 50; i++) {
    float s = i / 50.0f, x = t.where ? t.where(s) : fmaxf(0, s - 3) * t.speed;    // laser position, 3 s standing still
    float front = ground(t, x + t.wheelbase / 2, true), rear = ground(t, x - t.wheelbase / 2, true), body = (front + rear) / 2;
    float v = (body - lastBody) * 50, acc = (v - lastV) * 50 / 9.81f; lastBody = body; lastV = v;
    Sample q = {};
    q.ms = 1000 + i * 20;
    q.a[0] = noise(0.02f); q.a[2] = 1.03f + noise(0.02f) + fmaxf(-1, fminf(1, acc * 0.4f));
    float spot = 0;                                              // the laser sees a patch of about 2 cm, not a point
    for (int k = -2; k <= 2; k++) spot += ground(t, x + k * 0.005f, false) / 5;
    q.mm = i % (int)t.every ? -1 : (int16_t)lroundf(t.laserMm + (body - spot) * 1000 + noise(t.noiseMm));
    if (t.spoil) t.spoil(q, s);
    b.add(q);
    RoadEvent e;
    while (b.next(e)) found.push_back(e);
  }
  return found;
}
void show(const std::vector<RoadEvent>& v) {
  for (auto& e : v) printf("      %s %s %.2fs %d mm %.2fg\n", e.kind == POTHOLE ? "pothole" : "bump", e.sure ? "sure" : "possible", e.holeMs / 1e3, e.depthMm, e.peakG);
}
bool holeThenBump(const std::vector<RoadEvent>& v, int depth, int within = 5) {
  return v.size() == 2 && v[0].kind == POTHOLE && v[1].kind == BREAKER && abs(v[0].depthMm - depth) <= within;
}

int main() {
  Track t;
  t.things = {{0.6f, 0.08f, -0.02f, true}, {1.3f, 0.06f, 0.02f, true}};
  for (float speed : {0.15f, 0.3f, 0.5f})
    for (bool wheels : {true, false}) {
      t.speed = speed; t.things[0].wheelsToo = wheels;
      auto v = push(t); show(v);
      char s[90]; snprintf(s, 90, "2 cm hole, 2 cm bump, %.2f m/s, wheels %s the hole", speed, wheels ? "drop into" : "miss");
      check(holeThenBump(v, 20), s);
    }
  Track base = t; base.speed = 0.3f; base.things[0].wheelsToo = true;
  t = base; t.things = {{0.6f, 0.05f, -0.015f, true}, {1.3f, 0.05f, 0.015f, true}};
  auto v = push(t); show(v); check(holeThenBump(v, 15), "1.5 cm deep and 5 cm long");
  t = base; t.every = 2; v = push(t); show(v); check(holeThenBump(v, 20), "laser gives only 25 readings a second");
  for (float wb : {0.10f, 0.18f}) { t = base; t.wheelbase = wb; v = push(t); show(v); check(holeThenBump(v, 20), wb < 0.15f ? "wheels 10 cm apart" : "wheels 18 cm apart"); }
  t = base; t.things = {{1.3f, 0.06f, 0.02f, true}}; v = push(t); show(v);
  check(v.size() == 1 && v[0].kind == BREAKER, "bump alone is never called a pothole");
  t = base; t.things = {{1.3f, 0.25f, 0.02f, true}}; v = push(t); show(v);
  check(v.size() == 1 && v[0].kind == BREAKER, "bump longer than the cart");
  t.things = {{1.3f, 0.18f, 0.02f, true}}; v = push(t); show(v); check(v.size() == 1 && v[0].kind == BREAKER, "bump of 18 cm");
  t.things = {{1.3f, 0.25f, -0.02f, true}}; v = push(t); show(v); check(v.size() == 1 && v[0].kind == POTHOLE && abs(v[0].depthMm - 20) <= 6, "hole longer than the cart");
  t.things = {{1.3f, 0.12f, -0.02f, true}}; v = push(t); show(v); check(v.size() == 1 && v[0].kind == POTHOLE && abs(v[0].depthMm - 20) <= 5, "hole of 12 cm");
  t = base; t.things = {{0.6f, 0.05f, -0.01f, true}, {1.3f, 0.05f, 0.01f, true}}; v = push(t); show(v); puts("      (1 cm is the limit: this one is for information)");
  t = base; t.things = {}; t.seconds = 300; check(push(t).empty(), "5 minutes of flat track: nothing");
  t = base; t.things = {}; t.noiseMm = 6; t.seconds = 300; check(push(t).empty(), "flat track with a noisy laser: nothing");
  t = base; t.where = [](float s) { s -= 3; return s < 0 ? 0 : s < 2 ? s * 0.32f : s < 5 ? 0.64f : 0.64f + (s - 5) * 0.3f; }; t.seconds = 12;
  v = push(t); show(v); check(holeThenBump(v, 20), "stops for 3 s right above the hole, then goes on");
  t = base; t.where = [](float s) { s -= 3; return s < 0 ? 0 : s < 4 ? s * 0.25f : s < 8 ? 1 - (s - 4) * 0.25f : 0; }; t.seconds = 15;
  v = push(t); show(v); check(v.size() == 2 && v[0].kind == POTHOLE && v[1].kind == POTHOLE, "over the hole and back: 2 detections");
  t = base; t.things = {}; t.seconds = 20; t.spoil = [](Sample& s, float q) { if (q > 6 && q < 9) s.mm = 70 + (int)((q - 6) * 300), s.a[2] += 0.3f; };
  check(push(t).empty(), "someone picks the cart up and puts it back: nothing");
  t = base; t.things = {}; t.seconds = 30; t.spoil = [](Sample& s, float q) { if (s.mm > 0 && q > 8) s.mm += 25; };
  check(push(t).empty(), "moved to another floor height: learns it, nothing logged");
  t = base; t.spoil = [](Sample& s, float) { if (rand() % 50 == 0) s.mm = rand() % 200; }; v = push(t); show(v);
  check(holeThenBump(v, 20, 8), "2% nonsense readings from the laser");
  printf("\n%s\n", failed ? "SOME TESTS FAILED" : "all passed");
  return failed;
}
