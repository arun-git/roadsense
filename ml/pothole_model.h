// Made by ml/train.py. Do not edit by hand: run train.py again.
// Give it 64 samples (50 per second, in g, sensor flat so z is about 1) with the jolt in the middle.
#pragma once
#include <math.h>

enum RoadClass { ROAD_SMOOTH = 0, ROAD_POTHOLE = 1, ROAD_BREAKER = 2 };

const int RS_WIN = 64;
const int RS_FEATURES = 20;
const float RS_WEIGHTS[3][RS_FEATURES] = {
  {-2.079517f, 4.222875f, -1.702469f, -5.067275f, 2.607503f, -1.233682f, 23.14639f, -1.200421f, -1.123412f, 1.784719f, -0.2082239f, 0.3125341f, -4.073734f, 1.683413f, -4.181419f, 4.102315f, -2.390968f, 12.57078f, -17.396f, 0.3848295f},
  {1.359566f, -2.3027f, 0.8217207f, -0.02125351f, -3.137108f, -1.308203f, 5.620443f, -0.3598747f, -1.471572f, -1.454181f, -0.08689106f, 0.2190087f, 4.324696f, 0.1726698f, 5.203909f, -0.8696185f, 1.442301f, 0.254313f, 11.89792f, 0.162924f},
  {0.7199505f, -1.920175f, 0.8807483f, 5.088529f, 0.5296053f, 2.541885f, -28.76684f, 1.560296f, 2.594984f, -0.330538f, 0.2951149f, -0.5315428f, -0.2509623f, -1.856083f, -1.02249f, -3.232697f, 0.9486673f, -12.82509f, 5.498078f, -0.5477535f}
};
const float RS_BIAS[3] = {2.449724f, -2.578712f, 0.1289885f};

inline float rsStd(const float* v, int n) {
  float mean = 0, sum = 0;
  for (int i = 0; i < n; i++) mean += v[i] / n;
  for (int i = 0; i < n; i++) sum += (v[i] - mean) * (v[i] - mean);
  return sqrtf(sum / n);
}

// Same 20 numbers, same order, as features() in train.py
inline void rsFeatures(const float* ax, const float* ay, const float* az, float* f) {
  const int N = RS_WIN;
  float z[RS_WIN], slow[RS_WIN], fast[RS_WIN], h[RS_WIN];
  float mx = 0, my = 0;
  for (int i = 0; i < N; i++) { z[i] = az[i] - 1; mx += ax[i] / N; my += ay[i] / N; }

  int iMax = 0, iMin = 0;
  float absMax = 0, absSum = 0, stepMax = 0, stepSum = 0;
  int over15 = 0, over30 = 0, crossings = 0;
  for (int i = 0; i < N; i++) {
    if (z[i] > z[iMax]) iMax = i;
    if (z[i] < z[iMin]) iMin = i;
    float a = fabsf(z[i]);
    absSum += a;
    if (a > absMax) absMax = a;
    if (a > 0.15f) over15++;
    if (a > 0.30f) over30++;
    if (i > 0) {
      float step = fabsf(z[i] - z[i - 1]);
      stepSum += step;
      if (step > stepMax) stepMax = step;
      if (z[i] * z[i - 1] < 0) crossings++;
    }
  }

  float slowMax = -1e9f, slowMin = 1e9f, hMax = 0, hSum = 0;
  for (int i = 0; i < N; i++) {
    float s = 0;
    for (int k = i - 2; k <= i + 2; k++) if (k >= 0 && k < N) s += z[k];
    slow[i] = s / 5;
    fast[i] = z[i] - slow[i];
    if (slow[i] > slowMax) slowMax = slow[i];
    if (slow[i] < slowMin) slowMin = slow[i];
    h[i] = sqrtf((ax[i] - mx) * (ax[i] - mx) + (ay[i] - my) * (ay[i] - my));
    hSum += h[i];
    if (h[i] > hMax) hMax = h[i];
  }

  f[0] = z[iMax];  f[1] = z[iMin];  f[2] = absMax;  f[3] = rsStd(z, N);  f[4] = absSum / N;
  f[5] = stepMax;  f[6] = stepSum / (N - 1);
  f[7] = (float)over15 / N;  f[8] = (float)over30 / N;  f[9] = (float)crossings / (N - 1);
  f[10] = (float)(iMax - iMin) / N;  f[11] = z[iMax] + z[iMin];
  f[12] = slowMax;  f[13] = slowMin;  f[14] = rsStd(slow, N);  f[15] = rsStd(fast, N);
  f[16] = hMax;  f[17] = hSum / N;  f[18] = rsStd(h, N);  f[19] = hMax / (absMax + 0.05f);
}

inline RoadClass classifyJolt(const float* ax, const float* ay, const float* az) {
  float f[RS_FEATURES];
  rsFeatures(ax, ay, az, f);
  int best = 0;
  float bestScore = -1e9f;
  for (int c = 0; c < 3; c++) {
    float score = RS_BIAS[c];
    for (int i = 0; i < RS_FEATURES; i++) score += RS_WEIGHTS[c][i] * f[i];
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return (RoadClass)best;
}
