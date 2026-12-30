// test-analysis.mjs: quick checks that the analysis still works after you change it.
//   npm test
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { analyse, mergeNearbySpots } from '../public/js/analysis.js';
import { potholeSpots } from '../public/js/aggregate.js';
import { dist, toMin, fmtMin } from '../public/js/geo.js';

const demo = JSON.parse(readFileSync(new URL('../public/demo-data.json', import.meta.url)));
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok  ', name); };

test('distance: 0.01 deg of latitude is about 1.1 km', () => {
  const d = dist([12.9, 77.7], [12.91, 77.7]);
  assert.ok(d > 1100 && d < 1115, d);
});
test('times convert both ways', () => {
  assert.equal(toMin('07:35'), 455);
  assert.equal(toMin('07:35:00'), 455);
  assert.equal(fmtMin(455), '7:35 am');
});
test('two jolts 5 m apart are one pothole', () => {
  const s = mergeNearbySpots([
    { lat: 12.9, lng: 77.7, hits: 1, buses: 1, max_g: 0.6, severity: 'low', last_seen: 'a', is_simulated: true },
    { lat: 12.90004, lng: 77.7, hits: 1, buses: 1, max_g: 1.3, severity: 'high', last_seen: 'b', is_simulated: true },
  ]);
  assert.equal(s.length, 1);
  assert.equal(s[0].hits, 2);
  assert.equal(s[0].severity, 'high');
});

const result = analyse(demo);
test('finds shared stretches with 2+ schools', () => {
  assert.ok(result.stretches.length > 0);
  for (const s of result.stretches) assert.ok(s.schools.length >= 2);
});
test('buses going opposite ways never share (E2 drives west on Sarjapur Road)', () => {
  for (const s of result.stretches) assert.ok(!s.routes.includes('R-E2'), s.label);
});
test('merged buses always fit in one bus', () => {
  for (const m of result.plan.merges) assert.ok(m.students <= m.seats, m.text);
});
test('no bus is merged twice', () => {
  const ids = result.plan.merges.flatMap((m) => m.routes);
  assert.equal(ids.length, new Set(ids).size);
});
test('savings add up', () => {
  const t = result.plan.totals;
  const km = [...result.plan.merges, ...result.plan.shuttles].reduce((a, i) => a + i.kmSavedPerDay, 0);
  assert.ok(Math.abs(t.kmPerDay - km) < 0.2);
  assert.equal(t.litresPerYear, Math.round((t.kmPerDay * 220) / 4));
});
test('a bigger time window never finds fewer shared km', () => {
  const tight = analyse(demo, { windowMin: 5 }).kpis.sharedKm;
  const loose = analyse(demo, { windowMin: 40 }).kpis.sharedKm;
  assert.ok(loose >= tight, `${tight} vs ${loose}`);
});
test('road health scores stay between 0 and 100', () => {
  for (const h of result.health) assert.ok(h.score >= 0 && h.score <= 100);
});
test('one spot keeps the deepest reading, and ignores speed breakers', () => {
  const e = { bus_id: 'B', lat: 12.9, lng: 77.7, peak_g: 0.6 };
  const [s, ...rest] = potholeSpots([{ ...e, recorded_at: '1', depth_mm: 82, sure: true, photo: 57 }, { ...e, recorded_at: '2' }, { ...e, recorded_at: '3', kind: 'breaker', peak_g: 2 }]);
  assert.deepEqual([rest.length, s.hits, s.depth_mm, s.sure_hits, s.photo, s.severity], [0, 2, 82, 1, 57, 'high']);
});
test('files the Arduino sketches share are the same everywhere', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert.equal(read('firmware/roadsense_esp32/log.h'), read('firmware/roadsense_camera/log.h'));
  assert.equal(read('firmware/roadsense_esp32/imu.h'), read('firmware/roadsense_recorder/imu.h'));
  assert.equal(read('firmware/roadsense_esp32/pothole_model.h'), read('ml/pothole_model.h'));
});
console.log(`\n${passed} tests passed. Headline: ${result.headline}`);
