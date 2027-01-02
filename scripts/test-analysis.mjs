// test-analysis.mjs: quick checks that the analysis still works after you change it.
//   npm test
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { analyse, mergeNearbySpots } from '../public/js/analysis.js';
import { potholeSpots } from '../public/js/aggregate.js';
import { readPlaces } from '../public/js/places.js';
import { buildSpots, readCard, photoNumber } from '../public/js/spots.js';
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
// ---- the pothole dashboard ----
const at = (min, sec = 0) => new Date(Date.UTC(2027, 0, 2, 4, min, sec)).toISOString();
const hit = (id, min, more = {}) => ({ id, bus_id: 'B1', recorded_at: at(min), lat: 12.9, lng: 77.7, peak_g: 0.8, is_simulated: false, ...more });
test('every new detection of the same pothole raises its priority', () => {
  const events = [];
  let last = -1;
  for (let i = 1; i <= 30; i++) {
    events.push(hit(i, i, { lat: 12.9 + (i % 3) * 0.00003 })); // GPS wobbles by a few metres
    const spots = buildSpots({ events });
    assert.equal(spots.length, 1);
    assert.equal(spots[0].hits, i);
    assert.ok(spots[0].priority.points > last, `${i}: ${spots[0].priority.points}`);
    last = spots[0].priority.points;
  }
});
test('front and back wheel count once, two buses count twice', () => {
  const [s] = buildSpots({ events: [hit(1, 1), { ...hit(2, 1), recorded_at: at(1, 2) }, hit(3, 1, { bus_id: 'B2' })] });
  assert.deepEqual([s.hits, s.buses], [2, 2]);
});
test('potholes 50 m apart, or real and simulated ones, stay separate', () => {
  assert.equal(buildSpots({ events: [hit(1, 1), hit(2, 2, { lat: 12.90045 })] }).length, 2);
  assert.equal(buildSpots({ events: [hit(1, 1), hit(2, 2, { is_simulated: true })] }).length, 2);
});
test('the distance setting works from 2 m to 40 m', () => {
  const events = [hit(1, 1), hit(2, 2, { lat: 12.90009 })]; // 10 m apart
  assert.equal(buildSpots({ events }, 2).length, 2);
  assert.equal(buildSpots({ events }, 15).length, 1);
  assert.equal(buildSpots({ events: [hit(1, 1), hit(2, 2, { lng: 77.70034 })] }, 40).length, 1); // 37 m
});
test('a fixed pothole that is hit again comes back, a late upload from before the repair does not', () => {
  const status = { 1: { status: 'fixed', at: at(10) } };
  assert.equal(buildSpots({ events: [hit(1, 1), hit(2, 5)], status })[0].status, 'fixed');
  const back = buildSpots({ events: [hit(1, 1), hit(2, 11)], status })[0];
  assert.equal(back.status, 'back');
  assert.ok(back.priority.why.some((w) => w.points === 25));
});
test('photos find their pothole by box and number', () => {
  const events = [hit(1, 1, { photo: 57 }), hit(2, 2, { photo: 58, bus_id: 'B2' }), hit(3, 3, { photo: 59 })];
  const [s] = buildSpots({ events, photos: { 'B1/57': '1', 'B1/58': '1', 'event/3': '2' } });
  assert.deepEqual(s.photos.map((p) => p.key), ['event/3', 'B1/57']);
  assert.deepEqual(s.missing_photos, [{ bus_id: 'B2', number: 58 }]);
  assert.deepEqual(['57.jpg', '57_2.JPG', 'start.jpg', '0.jpg', '57.png', 'IMG_57.jpg'].map(photoNumber), [57, 57, null, null, null, null]);
});
test('memory card files: good lines are read, damaged ones are counted', () => {
  const t = Date.UTC(2027, 0, 2, 4);
  const c = readCard([`R,${t},12.9,77.7,20.0,1.00`, `E,${t},12.900000,77.700000,18.0,0.95,pothole,1,62,57`, `E,${t + 9},12.9,77.7,18.0,0.95,breaker,0,-1,0`,
    'N,box moved', `E,0,12.9,77.7,18.0,0.95,pothole,1,62,58`, `E,${t},0,0,18.0,0.95,pothole,1,62,59`, `E,${t},12.9,77.`, '\u0000\u0000garbage', ''].join('\r\n'));
  assert.deepEqual(c.potholes[0], { recorded_at: new Date(t).toISOString(), lat: 12.9, lng: 77.7, speed_kmh: 18, peak_g: 0.95, kind: 'pothole', sure: true, depth_mm: 62, photo: 57 });
  assert.deepEqual([c.potholes.length, c.breakers, c.noClock, c.outside, c.broken], [2, 1, 1, 1, 2]);
});
test('20,000 detections are sorted out in under 3 seconds', () => {
  const events = Array.from({ length: 20000 }, (_, i) => hit(i + 1, i, { lat: 12.9 + (i % 200) * 0.0002, lng: 77.7 + (i % 7) * 0.0002 }));
  const start = Date.now();
  buildSpots({ events });
  assert.ok(Date.now() - start < 3000, Date.now() - start);
});
test('shops: named ones are read, odd answers do not crash', () => {
  const list = readPlaces({ elements: [{ lat: 12.9, lon: 77.7, tags: { name: 'A1 Bakery', shop: 'bakery', opening_hours: '8-20' } },
    { center: { lat: 12.9, lon: 77.7 }, tags: { name: 'City', amenity: 'place_of_worship' } }, { lat: 1, lon: 1, tags: { shop: 'yes' } }, { tags: { name: 'x', shop: 'y' } }, {}] });
  assert.deepEqual(list.map((p) => [p.name, p.type, p.icon]), [['A1 Bakery', 'Bakery', '🍴'], ['City', 'Place of worship', '🛕']]);
  for (const bad of [null, {}, { elements: 'no' }]) assert.deepEqual(readPlaces(bad), []);
});
test('files the Arduino sketches share are the same everywhere', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert.equal(read('firmware/roadsense_esp32/log.h'), read('firmware/roadsense_camera/log.h'));
  assert.equal(read('firmware/roadsense_esp32/imu.h'), read('firmware/roadsense_recorder/imu.h'));
  assert.equal(read('firmware/roadsense_esp32/pothole_model.h'), read('ml/pothole_model.h'));
});
console.log(`\n${passed} tests passed. Headline: ${result.headline}`);
