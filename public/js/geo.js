// geo.js: small map maths helpers shared by the dashboard and the scripts.
// Points are [lat, lng] arrays everywhere in this project.

const R = 6371000; // Earth radius in metres
const rad = (d) => (d * Math.PI) / 180;

/** Distance in metres between two [lat, lng] points (haversine formula). */
export function dist(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Compass bearing in degrees (0 = north, 90 = east) going from a to b. */
export function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Smallest angle between two bearings (0 to 180). */
export function angleDiff(b1, b2) {
  const d = Math.abs(b1 - b2) % 360;
  return d > 180 ? 360 - d : d;
}

/** Total length of a line of points, in km. */
export function lengthKm(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += dist(points[i - 1], points[i]);
  return m / 1000;
}

/** Add extra points so no two neighbours are more than stepM metres apart. */
export function densify(points, stepM = 40) {
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / stepM));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      // keep any extra values (like time) by interpolating them too
      out.push(a.map((v, j) => v + (b[j] - v) * f));
    }
  }
  return out;
}

/** Distance in metres from point p to the line segment a-b (flat-earth approximation, fine for < 1 km). */
export function distToSegment(p, a, b) {
  const kx = 111320 * Math.cos(rad(p[0])), ky = 110540;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
  const bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/** Grid cell key: rounds lat/lng so nearby points share a key. size 0.0015 deg is about 165 m. */
export function cellKey(p, size = 0.0015) {
  return Math.round(p[0] / size) + ':' + Math.round(p[1] / size);
}
export function cellCenter(key, size = 0.0015) {
  const [i, j] = key.split(':').map(Number);
  return [i * size, j * size];
}

/** "07:35" -> 455 (minutes after midnight), and back. */
export function toMin(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}
export function fmtMin(min) {
  const m = Math.round(min);
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${mm} ${h < 12 ? 'am' : 'pm'}`;
}

/** Repeatable random numbers (same seed = same "random" data every time). */
export function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
