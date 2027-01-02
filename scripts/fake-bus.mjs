// fake-bus.mjs: pretends to be the ESP32 on a bus, so you can demo the live map
// before the hardware works (or as a backup on demo day).
//
//   node scripts/fake-bus.mjs                                   -> drives BUS-A1 against http://localhost:3000
//   node scripts/fake-bus.mjs BUS-B1 https://YOUR-APP.vercel.app YOUR_INGEST_KEY
//
// It drives the bus along its route 10x faster than real life and reports a pothole now and then.

import { readFileSync } from 'node:fs';
import { densify } from '../public/js/geo.js';

const [busId = 'BUS-A1', base = 'http://localhost:3000', key = 'roadsense-demo'] = process.argv.slice(2);
const demo = JSON.parse(readFileSync(new URL('../public/demo-data.json', import.meta.url)));
const route = demo.routes.find((r) => r.bus_id === busId);
if (!route) { console.error(`No route for ${busId}. Try one of: ${demo.buses.map((b) => b.id).join(', ')}`); process.exit(1); }

const points = densify(route.path.map(([a, b]) => [a, b]), 50);
console.log(`${busId} driving ${route.name} (${points.length} points) -> ${base}/api/ingest`);

let i = 0;
async function tick() {
  const readings = [], potholes = [];
  for (let k = 0; k < 5 && i < points.length; k++, i++) {
    const [lat, lng] = points[i];
    const speed = +(8 + Math.random() * 25).toFixed(1);
    readings.push({ lat, lng, speed_kmh: speed, recorded_at: new Date().toISOString() });
    if (Math.random() < 0.04) potholes.push({ lat, lng, peak_g: +(0.6 + Math.random() * 1.1).toFixed(2), speed_kmh: speed, recorded_at: new Date().toISOString() });
  }
  const res = await fetch(base + '/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Key': key },
    body: JSON.stringify({ bus_id: busId, simulated: true, readings, potholes }),
  });
  console.log(`${i}/${points.length}  sent ${readings.length} readings, ${potholes.length} potholes -> ${res.status} ${await res.text()}`);
  if (i < points.length) setTimeout(tick, 2000);
  else console.log('Arrived at school.');
}
tick().catch((e) => console.error('Could not reach the server:', e.message));
