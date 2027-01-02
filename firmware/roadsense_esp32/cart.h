// Finds small potholes and speed bumps for the box on little wheels, pushed by hand over a track.
// Used when SMALL_CART is true in config.h. No hardware in here, so tests/test_cart.cpp can check it on a laptop.
//
// On a small cart the laser decides, because the trained model only knows real vehicles:
//   road further away than normal = pothole, road closer = speed bump
// The cart itself also tips when its wheels go over something. When the front wheels climb a 2 cm bump, the
// middle of the box rises 1 cm, and for a moment that looks like a 1 cm hole. So we wait until the whole
// cart has passed and then take the biggest change. Something longer than the distance between the wheels
// gives two equal changes. Then the order tells: the tipping comes at the start and the end, the real thing
// in the middle.
// The motion sensor makes it "sure": a jolt was felt too.
#pragma once
#include "brain.h"

class CartBrain {
 public:
  float laserBehindWheel = 0, minSpeed = 0;         // not used on the cart: nobody pushes at a steady speed
  volatile float speed = 0;
  int dipMm = 10;                                   // smallest change that counts
  int moves = 0;
  bool level = false;                               // motion sensor has settled
  float upNow = 1;

  bool loose() const { return false; }
  int normalMm() const { return base; }
  float usualShaking() const { return shaking; }
  void start(uint32_t) {}

  void add(const Sample& s) {
    float g = sqrtf(s.a[0] * s.a[0] + s.a[1] * s.a[1] + s.a[2] * s.a[2]);
    if (isfinite(g) && g > 0.01f && g < 16) {
      if (!still) still = g;
      still += (g - still) / 250;                   // sensors are never exactly 1.00 when standing still
      float jolt = fabsf(g - still);
      shaking += (jolt - shaking) / 250;
      upNow = g;
      shake[shakeN % SHAKES] = {s.ms, jolt};
      if (++shakeN > 100) level = true;
    }
    if (s.mm >= 0) laser(s.mm, s.ms);
    if (open && s.ms - lastOdd > QUIET_MS) finish();
  }

  bool next(RoadEvent& e) {
    if (outTail == outHead) return false;
    e = out[outTail++ % OUTS];
    return true;
  }

 private:
  static const int OUTS = 8, SHAKES = 256, FLAT = 50;
  static const int LIFTED_MM = 80;                  // more than this is someone picking the cart up
  static const uint32_t QUIET_MS = 600, TOO_LONG_MS = 6000;
  struct Shake { uint32_t ms; float g; };
  Shake shake[SHAKES] = {};
  uint32_t shakeN = 0, outHead = 0, outTail = 0;
  float still = 0, shaking = 0;
  RoadEvent out[OUTS];

  int16_t flat[FLAT];                               // the last readings of ordinary track
  uint32_t flatN = 0, lastMs = 0;
  int base = -1;

  bool open = false, lifted = false;
  uint32_t began = 0, lastOdd = 0, dipMs = 0, riseMs = 0;
  int dip = 0, rise = 0, before = 0;
  struct Seen { uint32_t ms; int drop; };
  static const int SEEN = 320;
  Seen seen[SEEN];                                  // everything since it began
  int seenN = 0;

  void forget() { flatN = 0; base = -1; open = false; before = 0; }

  int recent[3];                                    // the middle of the last three: a single wild reading never gets through
  uint32_t recentN = 0;

  void laser(int newest, uint32_t ms) {
    if (lastMs && ms - lastMs > 3000) { forget(); recentN = 0; }
    lastMs = ms;
    recent[recentN++ % 3] = newest;
    if (recentN < 3) return;
    int a = recent[0], b = recent[1], c = recent[2];
    int mm = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);
    if (base < 0) { learn(mm); return; }
    int drop = mm - base;
    int weak = abs(before) < abs(drop) ? abs(before) : abs(drop);
    bool odd = 10 * weak >= 7 * dipMm && (before > 0) == (drop > 0);   // a bit under the limit, to see all of the cart's tipping
    if (odd) {
      if (!open) { open = true; lifted = false; began = ms; dip = rise = before = seenN = 0; }
      lastOdd = ms;
      if (abs(drop) > LIFTED_MM && abs(before) > LIFTED_MM) lifted = true;
      int d = drop < before ? drop : before, u = drop > before ? -drop : -before;   // two readings in a row have to agree
      if (d > dip) { dip = d; dipMs = ms; }
      if (u > rise) { rise = u; riseMs = ms; }
      if (ms - began > TOO_LONG_MS) { forget(); return; }      // other floor, or parked on the bump: learn again
    } else if (!open) learn(mm);
    if (open && seenN < SEEN) seen[seenN++] = {ms, drop};
    before = drop;
  }

  void learn(int mm) {
    flat[flatN++ % FLAT] = mm;
    if (flatN < FLAT || flatN % 10) return;
    int16_t v[FLAT];
    memcpy(v, flat, sizeof(v));
    for (int i = 1; i < FLAT; i++) {                // insertion sort, then the middle one
      int16_t x = v[i];
      int k = i;
      for (; k > 0 && v[k - 1] > x; k--) v[k] = v[k - 1];
      v[k] = x;
    }
    if (base < 0 && v[FLAT - 5] - v[4] > dipMm) return;        // still being put down: wait for a steady distance
    base = v[FLAT / 2];
  }

  // Are the "further away" readings closer to the middle than the "closer" ones?
  bool holeInMiddle() const {
    float middle = (lastOdd - began) / 2.0f, far[2] = {0, 0}, sum[2] = {0, 0};
    for (int i = 0; i < seenN; i++) {
      if (10 * abs(seen[i].drop) < 7 * dipMm || (int32_t)(seen[i].ms - lastOdd) > 0) continue;
      int k = seen[i].drop > 0;
      float w = abs(seen[i].drop);
      far[k] += w * fabsf((float)(seen[i].ms - began) - middle);
      sum[k] += w;
    }
    return sum[1] > 0 && (sum[0] == 0 || far[1] / sum[1] < far[0] / sum[0]);
  }

  void finish() {
    open = false;
    if (lifted || (dip < dipMm && rise < dipMm)) return;       // picked up, or a single odd reading
    int big = dip > rise ? dip : rise, small = dip > rise ? rise : dip;
    bool hole = dip >= rise;
    if (small >= 0.62f * big) {                     // about equal
      hole = holeInMiddle();
      dip = big + big * fmaxf(0, small - 0.7f * big) / (0.3f * big);   // each showed only a part of it, down to half
    }
    RoadEvent e = {};
    e.kind = hole ? POTHOLE : BREAKER;
    e.joltMs = e.holeMs = hole ? dipMs : riseMs;
    e.depthMm = hole ? dip : 0;
    for (const Shake& q : shake)
      if (q.ms && (int32_t)(q.ms - began) > -500 && (int32_t)(lastOdd - q.ms) > -500) e.peakG = fmaxf(e.peakG, q.g);
    e.sure = e.peakG > 0.08f;
    if (outHead - outTail == OUTS) outTail++;
    out[outHead++ % OUTS] = e;
  }
};
