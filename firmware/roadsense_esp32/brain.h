// Decides what each jolt was, from the motion sensor, the trained model and the laser.
// No hardware in here, so tests/test_brain.cpp can check it on a laptop.
//
//   jolt + road drops      = pothole, sure
//   jolt + road rises      = speed breaker
//   pothole jolt, no drop  = pothole, not sure ("possible": the map waits for a second hit)
//   road drops, no jolt    = pothole, not sure (the wheel missed it)
#pragma once
#include <math.h>
#include <stdint.h>
#include <string.h>
#include "pothole_model.h"

struct Sample {                          // 50 of these a second
  uint32_t ms;
  float a[3];                            // g
  float turn[3];                         // degrees a second
  int16_t mm;                            // laser distance, or -1 when there is no good reading
};

enum Kind : uint8_t { POTHOLE = 1, BREAKER = 2 };

struct RoadEvent {
  Kind kind;
  bool sure;
  uint32_t joltMs, holeMs;               // when the wheel hit it, when it was under the box
  float peakG;                           // size of the jolt, in g
  int depthMm;                           // -1 = the laser could not tell
  float tilt;                            // fastest sideways turn, saved for tuning only
};

class RoadBrain {
 public:
  float laserBehindWheel = 1.0f;         // metres
  int dipMm = 40;
  float minSpeed = 3;                    // km/h
  volatile float speed = 0;              // km/h, set from the GPS
  int moves = 0;                         // times the box has shifted since switching on
  bool level = false;                    // we know which way is up
  float upNow = 1;                       // latest up-down reading in g

  bool loose() const { return moves >= 3; }
  int normalMm() const { return base; }  // usual distance to the road, -1 = unknown
  float usualShaking() const { return road.usual; }

  void start(uint32_t ms) { lastMs = levelSince = ms; }

  void add(const Sample& s) {
    for (float v : s.a) if (!isfinite(v) || fabsf(v) > 16) return;
    if (s.a[0] == 0 && s.a[1] == 0 && s.a[2] == 0) return;     // the sensor lost power for a moment: not a 1 g jolt
    if (s.ms - lastMs > 200) road.reset();          // a gap would look like a jolt
    lastMs = s.ms;
    laser(s);
    if (!level) { findLevel(s); return; }
    watchMounting(s);

    float side1 = dot(s.a, e1), side2 = dot(s.a, e2);
    upNow = dot(s.a, up);
    float t = fabsf(dot(s.turn, e1)) > fabsf(dot(s.turn, e2)) ? dot(s.turn, e1) : dot(s.turn, e2);
    turns[turnN++ % TURNS] = fabsf(t);

    int what = road.push(side1, side2, upNow);
    if (what != ROAD_NOTHING && speed >= minSpeed && !slipping && !loose()) {
      Jolt& j = jolts[joltN++ % JOLTS];
      j.waiting = true;
      j.what = what;
      j.peakG = road.peakG;
      j.ms = s.ms - road.peakAgo * 20;
      float metresPerSecond = fmaxf(speed, 3) / 3.6f;
      j.delay = fminf(laserBehindWheel / metresPerSecond * 1000, 2500);
      j.slack = 200 + j.delay / 3;                  // GPS speed is never exact
      j.tilt = 0;
      for (float q : turns) j.tilt = fmaxf(j.tilt, q);
    }
    for (Jolt& j : jolts)                           // wait until the laser has passed the spot too
      if (j.waiting && s.ms - j.ms > j.delay + j.slack) { j.waiting = false; decide(j); }
    lonelyDip(s.ms);
  }

  // Take the next event. Returns false when there is none.
  bool next(RoadEvent& e) {
    if (outTail == outHead) return false;
    e = out[outTail++ % OUTS];
    return true;
  }

 private:
  static const int JOLTS = 6, OUTS = 8, LASER = 256, TURNS = 50;
  struct Jolt { bool waiting; int what; float peakG, tilt, delay, slack; uint32_t ms; };
  RoadModel road;
  Jolt jolts[JOLTS] = {};
  RoadEvent out[OUTS];
  uint32_t joltN = 0, outHead = 0, outTail = 0, turnN = 0, lastMs = 0;
  float turns[TURNS] = {0};

  void emit(const RoadEvent& e) {
    if (outHead - outTail == OUTS) outTail++;       // full: drop the oldest
    out[outHead++ % OUTS] = e;
  }

  static float dot(const float* a, const float* b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  // ---------- which way is up ----------
  float up[3] = {0, 0, 1}, e1[3] = {1, 0, 0}, e2[3] = {0, 1, 0};
  float sum[3] = {0}, sum2 = 0, slow[3] = {0};
  int count = 0;
  uint32_t levelSince = 0, tiltedSince = 0;
  bool tilted = false, slipping = false;

  void setUp(const float* g) {                      // gravity shows the way, however the box is mounted
    float n = sqrtf(dot(g, g));
    for (int i = 0; i < 3; i++) up[i] = g[i] / n;
    float x[3] = {fabsf(up[0]) < 0.8f ? 1.0f : 0.0f, fabsf(up[0]) < 0.8f ? 0.0f : 1.0f, 0};
    e1[0] = up[1] * x[2] - up[2] * x[1]; e1[1] = up[2] * x[0] - up[0] * x[2]; e1[2] = up[0] * x[1] - up[1] * x[0];
    float m = sqrtf(dot(e1, e1));
    for (float& v : e1) v /= m;
    e2[0] = up[1] * e1[2] - up[2] * e1[1]; e2[1] = up[2] * e1[0] - up[0] * e1[2]; e2[2] = up[0] * e1[1] - up[1] * e1[0];
  }

  void findLevel(const Sample& s) {
    for (int i = 0; i < 3; i++) sum[i] += s.a[i];
    sum2 += dot(s.a, s.a);
    if (++count < 100) return;                      // two seconds
    float g[3] = {sum[0] / count, sum[1] / count, sum[2] / count};
    float size = sqrtf(dot(g, g)), wobble = sum2 / count - dot(g, g);
    memset(sum, 0, sizeof(sum)); sum2 = 0; count = 0;
    bool calm = wobble < 0.01f;                     // shaking under 0.1 g
    if (size < 0.7f || size > 1.3f) return;         // not a believable gravity: try again
    if (!calm && s.ms - levelSince < 20000) return; // already driving: accept after 20 s
    setUp(g);
    memcpy(slow, g, sizeof(slow));
    level = true;
  }

  void watchMounting(const Sample& s) {
    for (int i = 0; i < 3; i++) slow[i] += (s.a[i] - slow[i]) / 1000;     // 20 second average
    float c = dot(slow, up) / sqrtf(dot(slow, slow) + 1e-6f);
    slipping = c < 0.940f;                          // 20 degrees: do not trust jolts now
    if (c > 0.990f) { tilted = false; return; }     // within 8 degrees: fine, hills are less than this
    if (!tilted) { tilted = true; tiltedSince = s.ms; }
    if (s.ms - tiltedSince > 60000) {               // a minute like this: the box has moved
      moves++;
      setUp(slow);
      road.reset();
      tilted = slipping = false;
    }
  }

  // ---------- laser ----------
  int16_t mm[LASER];
  uint32_t mmMs[LASER];
  uint32_t mmN = 0;
  int base = -1;                                    // median of the last few seconds
  bool dipOpen = false;
  uint32_t dipMs = 0, dipStart = 0;
  int dipDepth = 0, dipReads = 0, run = 0, lastDrop = 0;

  void laser(const Sample& s) {
    if (s.mm < 0) return;
    if (mmN && s.ms - mmMs[(mmN - 1) % LASER] > 3000) { mmN = 0; base = -1; dipOpen = false; }
    if (base > 0) {
      int drop = s.mm - base;
      if (drop >= dipMm && drop < MAX_DEPTH) {
        if (!dipOpen) { dipOpen = true; dipReads = dipDepth = run = 0; dipStart = s.ms; }
        if (s.ms - dipStart < 1500) {
          if (++run > dipReads) dipReads = run;     // a real hole gives several readings in a row
          int both = run > 1 ? (drop < lastDrop ? drop : lastDrop) : 0;
          if (both > dipDepth) dipDepth = both, dipMs = s.ms;
        }
        lastDrop = drop;
      } else run = 0;
    }
    mm[mmN % LASER] = s.mm;
    mmMs[mmN % LASER] = s.ms;
    if (++mmN >= 50 && mmN % 10 == 0) base = median();
  }

  int median() {
    int16_t v[64];
    int have = mmN < LASER ? mmN : LASER, n = 0;
    for (int i = 0; i < have && n < 64; i += have / 64 + 1) v[n++] = mm[(mmN - 1 - i) % LASER];
    for (int i = 1; i < n; i++) {                   // insertion sort
      int16_t x = v[i];
      int k = i;
      for (; k > 0 && v[k - 1] > x; k--) v[k] = v[k - 1];
      v[k] = x;
    }
    return v[n / 2];
  }

  static const int MAX_DEPTH = 500;                 // deeper than this is a bad reading, not a road

  void decide(const Jolt& j) {
    // The deepest and highest road the laser saw around the moment the spot was under the box.
    // At low speed a real hole gives many readings, so there two in a row have to agree.
    bool one = speed > 25;
    int dip = 0, rise = 0, seen = 0, newer = 0;
    uint32_t centre = j.ms + (uint32_t)j.delay, deepMs = centre;
    int have = mmN < LASER ? mmN : LASER;
    if (base > 0)
      for (int i = 0; i < have; i++) {
        int k = (mmN - 1 - i) % LASER;
        if (fabsf((float)(int32_t)(mmMs[k] - centre)) > j.slack) continue;
        int drop = mm[k] - base;
        if (abs(drop) >= MAX_DEPTH) { newer = 0; continue; }
        seen++;
        int d = one || drop < newer ? drop : newer, u = one || drop > newer ? -drop : -newer;
        if (d > dip) { dip = d; deepMs = mmMs[k]; }
        if (u > rise) rise = u;
        newer = drop;
      }
    bool laserWorks = seen >= 3;
    bool hole = laserWorks && dip >= dipMm && dip >= rise;
    bool bump = laserWorks && rise >= dipMm && rise > dip;
    if (j.what == ROAD_SMOOTH && !hole) return;     // rough road or a door slam
    if (laserWorks && !hole && !bump && j.peakG < 0.35f) return;     // small jolt on a road the laser says is flat

    RoadEvent e;
    e.joltMs = j.ms;
    e.holeMs = hole ? deepMs : centre;
    e.peakG = j.peakG;
    e.tilt = j.tilt;
    e.depthMm = laserWorks ? (hole ? dip : 0) : -1;
    if (hole) { e.kind = POTHOLE; e.sure = j.what != ROAD_SMOOTH; }
    else if (bump || j.what == ROAD_BREAKER) { e.kind = BREAKER; e.sure = bump && j.what == ROAD_BREAKER; }
    else { e.kind = POTHOLE; e.sure = false; }
    emit(e);
    if (dipOpen && fabsf((float)(int32_t)(dipMs - centre)) <= j.slack + 300) dipOpen = false;   // explained
  }

  void lonelyDip(uint32_t now) {
    if (!dipOpen || now - dipStart < 3500) return;  // every jolt that could explain it is decided by now
    dipOpen = false;
    int need = speed > 25 ? 2 : 3;
    if (dipReads < need || speed < minSpeed || slipping || loose()) return;
    RoadEvent e = {POTHOLE, false, dipMs, dipMs, 0, dipDepth, 0};
    emit(e);
  }
};
