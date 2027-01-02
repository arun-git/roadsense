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
  float wheelbase = 0.15f, laserMm = 70, speed = 0.3f, noiseMm = 6, every = 2;     // a VL53L0X: 25 to 30 readings a second, 2 mm spread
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
std::vector<RoadEvent> push(Track t, int seed = 3) {
  srand(seed);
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
    float spot = 0, sum = 0, radius = t.laserMm / 1000 * 0.2217f;   // it sees a 25 degree cone: 3 cm wide from 7 cm away
    for (int k = -8; k <= 8; k++) { float w = sqrtf(1 - k * k / 81.0f); spot += w * ground(t, x + k * radius / 8, false); sum += w; }
    spot /= sum;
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
  t = base; t.every = 1; t.noiseMm = 3; v = push(t); show(v); check(holeThenBump(v, 20), "a better laser: 50 readings a second, 1 mm spread");
  for (float h : {60.f, 80.f, 100.f}) {
    int right = 0;
    t = base; t.laserMm = h; t.noiseMm = 7.5f; t.things = {{0.6f, 0.10f, -0.02f, true}, {1.3f, 0.06f, 0.02f, true}};
    for (int seed = 1; seed <= 50; seed++) right += holeThenBump(push(t, seed), 20, 9);
    char s[90]; snprintf(s, 90, "laser %.0f cm up, 50 pushes: %d right", h / 10, right);
    check(right >= 49, s);
  }
  for (float wb : {0.10f, 0.18f}) { t = base; t.wheelbase = wb; v = push(t); show(v); check(holeThenBump(v, 20), wb < 0.15f ? "wheels 10 cm apart" : "wheels 18 cm apart"); }
  t = base; t.things = {{1.3f, 0.06f, 0.02f, true}}; v = push(t); show(v);
  check(v.size() == 1 && v[0].kind == BREAKER, "bump alone is never called a pothole");
  t = base; t.things = {{1.3f, 0.25f, 0.02f, true}}; v = push(t); show(v);
  check(v.size() == 1 && v[0].kind == BREAKER, "bump longer than the cart");
  for (float h : {0.02f, -0.02f}) {                             // as long as the cart: the hardest to tell apart, build them shorter
    int right = 0;
    t.things = {{1.3f, 0.18f, h, true}};
    for (int seed = 1; seed <= 100; seed++) { v = push(t, seed); right += v.size() == 1 && (v[0].kind == POTHOLE) == (h < 0); }
    char s[90]; snprintf(s, 90, "%s of 18 cm, 100 pushes: %d right", h < 0 ? "hole" : "bump", right);
    check(right >= 90, s);
  }
  t.things = {{1.3f, 0.25f, -0.02f, true}}; v = push(t); show(v); check(v.size() == 1 && v[0].kind == POTHOLE && abs(v[0].depthMm - 20) <= 6, "hole longer than the cart");
  t.things = {{1.3f, 0.12f, -0.02f, true}}; v = push(t); show(v); check(v.size() == 1 && v[0].kind == POTHOLE && abs(v[0].depthMm - 20) <= 5, "hole of 12 cm");
  t = base; t.things = {{0.6f, 0.05f, -0.01f, true}, {1.3f, 0.05f, 0.01f, true}}; v = push(t); show(v); puts("      (1 cm is the limit: this one is for information)");
  t = base; t.things = {}; t.seconds = 300; check(push(t).empty(), "5 minutes of flat track: nothing");
  t = base; t.things = {}; t.noiseMm = 9; t.seconds = 300; check(push(t).empty(), "flat track with a noisy laser: nothing");
  t = base; t.where = [](float s) { s -= 3; return s < 0 ? 0 : s < 2 ? s * 0.32f : s < 5 ? 0.64f : 0.64f + (s - 5) * 0.3f; }; t.seconds = 12;
  v = push(t); show(v); check(holeThenBump(v, 20), "stops for 3 s right above the hole, then goes on");
  t = base; t.where = [](float s) { s -= 3; return s < 0 ? 0 : s < 4 ? s * 0.25f : s < 8 ? 1 - (s - 4) * 0.25f : 0; }; t.seconds = 15;
  v = push(t); show(v); check(v.size() == 2 && v[0].kind == POTHOLE && v[1].kind == POTHOLE, "over the hole and back: 2 detections");
  t = base; t.things = {}; t.seconds = 20; t.spoil = [](Sample& s, float q) { if (q > 6 && q < 9) s.mm = 70 + (int)((q - 6) * 300), s.a[2] += 0.3f; };
  check(push(t).empty(), "someone picks the cart up and puts it back: nothing");
  t = base; t.things = {}; t.seconds = 30; t.spoil = [](Sample& s, float q) { if (s.mm > 0 && q > 8) s.mm += 25; };
  check(push(t).empty(), "moved to another floor height: learns it, nothing logged");
  t = base; t.spoil = [](Sample& s, float) { if (rand() % 50 == 0) s.mm = rand() % 200; }; 
  int right = 0;
  for (int seed = 1; seed <= 100; seed++) right += holeThenBump(push(t, seed), 20, 12);
  char nonsense[90]; snprintf(nonsense, 90, "2%% nonsense readings from the laser, 100 pushes: %d right", right);
  check(right >= 90, nonsense);
  printf("\n%s\n", failed ? "SOME TESTS FAILED" : "all passed");
  return failed;
}
