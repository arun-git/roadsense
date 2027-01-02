// places.js: shops, schools, hospitals and so on around the potholes, for when there is no Google Maps key.
// They come from OpenStreetMap through the free Overpass service, only after someone presses "Shops and places".
// OpenStreetMap is made by volunteers, so it knows fewer shops than Google.

const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const KINDS = ['shop', 'amenity', 'healthcare', 'office', 'tourism', 'leisure'];
const SKIP = new Set(['parking', 'parking_space', 'bench', 'waste_basket', 'bicycle_parking']);
const MAX = 400;

const ICONS = [
  ['🏥', /hospital|clinic|doctors|pharmacy|dentist|healthcare/], ['🏫', /school|college|university|kindergarten|library/],
  ['🍴', /restaurant|cafe|fast_food|food_court|bar|pub|bakery|ice_cream/], ['🏦', /bank|atm/], ['⛽', /fuel|charging/],
  ['🛕', /place_of_worship/], ['🔧', /car|motorcycle|bicycle|tyres|repair/], ['🌳', /leisure/], ['🏨', /hotel|guest_house|tourism/], ['🛍️', /shop/],
];

/** One Overpass answer -> a tidy list. Anything without a name or a place is left out. */
export function readPlaces(json) {
  const out = [];
  for (const e of Array.isArray(json?.elements) ? json.elements : []) {
    const t = e.tags || {}, lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon;
    const key = KINDS.find((k) => t[k]);
    if (!key || !t.name || SKIP.has(t[key]) || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const word = t[key] === 'yes' ? key : t[key];
    out.push({
      lat, lng, name: t['name:en'] || t.name, type: word.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
      icon: ICONS.find(([, test]) => test.test(`${key} ${word}`))?.[0] || '📍',
      address: [t['addr:housenumber'], t['addr:street'], t['addr:suburb']].filter(Boolean).join(', '),
      hours: t.opening_hours || '', phone: t.phone || t['contact:phone'] || '',
    });
  }
  return out;
}

/** box = [south, west, north, east] */
export async function loadPlaces(box, signal) {
  const b = box.map((x) => x.toFixed(5)).join(',');
  const query = `[out:json][timeout:15];(${KINDS.map((k) => `nwr["${k}"]["name"](${b});`).join('')});out center tags ${MAX};`;
  let problem;
  for (const server of SERVERS) {
    try {
      const r = await fetch(server, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
      if (!r.ok) throw new Error(`answer ${r.status}`);
      return readPlaces(await r.json());
    } catch (e) {
      if (signal.aborted) throw e;
      problem = e;
    }
  }
  throw problem;
}
