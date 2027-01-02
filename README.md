# RoadSense Bengaluru

School buses as road sensors. An ESP32 on each bus feels potholes and logs slow traffic. The dashboard maps them, finds where buses from different schools drive the same road at the same time, and works out what sharing buses would save.

**Stack:** ESP32 (Arduino) → Vercel (API + website) → Supabase (Postgres database). Map: Google Maps if you add a key, otherwise OpenStreetMap with Leaflet. Plain JavaScript, no build step.

> **Demo data is simulated.** Schools A to F, their 12 buses, routes, 5 days of GPS readings and pothole hits are made up by `scripts/generate-seed.mjs` and marked `is_simulated = true`. Road positions are hand-drawn and approximate. Say this clearly to the jury.

## What is where

| Folder / file | What it does | Who owns it |
| --- | --- | --- |
| `firmware/roadsense_esp32/` | Main board: motion, laser, GPS, memory card, model, upload ([wiring and first test](firmware/README.md)) | Hardware lead |
| `firmware/roadsense_camera/` | Camera board: saves a photo of each pothole | Hardware lead |
| `api/ingest.js` | `POST /api/ingest`: the ESP32 sends data here | Software lead |
| `api/data.js`, `api/config.js` | What the dashboard loads | Software lead |
| `lib/store.js` | Talks to Supabase, or uses demo data if Supabase is not set up | Software lead |
| `api/potholes.js`, `api/photo.js` | What the pothole dashboard loads and saves, and the photos | Software lead |
| `public/potholes.html`, `public/js/potholes.js`, `public/js/spots.js` | The pothole dashboard, and the priority rule | Software lead |
| `supabase/migrations/` | Database tables, two views, security rules. Run them in order | Software lead |
| `supabase/seed.sql` | Simulated demo rows (generated) | Data lead |
| `public/` | The dashboard (HTML, CSS, JS) | Software lead |
| `public/js/analysis.js` | Shared stretches, bus sharing plan, road health score | Data and pitch lead |
| `public/js/basemap.js`, `data/world.mjs` | Road sketch, simulated schools, buses and routes | Data and pitch lead |
| `ml/` | Trains the pothole vs speed-breaker model ([guide](ml/README.md)) | Data lead |
| `firmware/roadsense_recorder/` | Arduino sketch that records rides for training | Hardware lead |
| `scripts/` | Local server, seed generator, fake bus, tests | Everyone |

## Run it on your laptop (5 minutes, no accounts)

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm run dev          # open http://localhost:3000
```

With no Supabase settings it runs in **demo mode**: simulated data, plus anything posted to it. Potholes, photos and repair status are kept in the folder `local-data/`, so a restart loses nothing. To start empty again, stop the server and delete that folder.

In a second terminal, pretend to be a bus:

```bash
npm run fake-bus                 # BUS-A1 drives its route; watch the yellow dot and new potholes
node scripts/fake-bus.mjs BUS-F2 # another bus
npm test                         # checks the analysis still works
```

## The pothole dashboard

Open http://localhost:3000/potholes. Every pothole with its photo, depth, place, times and priority, on a map and in a list. New detections appear by themselves within about 5 seconds.

- **The same pothole again:** detections within 15 m are one pothole (GPS is not more exact than that). Each one adds 10 priority points. Depth adds 3 per cm up to 30, the jolt up to 20, each extra bus 5, and a pothole that comes back after a repair 25. Urgent is 100 or more, high 60, medium 35. The rule is in `public/js/spots.js`.
- **Photos** arrive over Wi-Fi if the camera board has a `secrets.h` too. Otherwise press *Load memory card or photos* and choose the camera card's `photos` folder: `57.jpg` finds pothole 57 by itself.
- **No Wi-Fi that day?** Load the main card's `rides` folder the same way. Loading a file twice does no harm.
- **Shops and places** (the switch on the map) shows what is around a pothole. With a Google Maps key these are Google's own shops, and there is a satellite view too. Without a key they come from OpenStreetMap, which knows fewer shops. Every pothole also links to Google Street View.
- **Try a pretend pothole** shows how it works. Pretend potholes are labelled simulated and never mix with real ones.
- Changing anything needs the team key (`INGEST_KEY`). Without one set on your laptop it works straight away. Anyone with the web address can see the photos, so check them for faces and number plates.

## Run everything locally with Supabase in Docker

This runs the real Supabase stack (Postgres, REST API, auth) on your laptop, so you can test without a cloud account.

1. Install and start [Docker Desktop](https://www.docker.com/products/docker-desktop/).
2. In this folder:

```bash
npm install
npm run db:start     # first time downloads Supabase images (a few GB, 5 to 15 minutes)
```

It creates the tables from `supabase/migrations/` and loads `supabase/seed.sql` automatically. At the end it prints `API_URL` and a `service_role` key (Supabase's standard local key, safe to use on your laptop only).

3. Create `.env.local`:

```
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_SERVICE_ROLE_KEY=<the SERVICE_ROLE_KEY that db:start printed>
INGEST_KEY=local-test-key
```

4. `npm run dev`, open http://localhost:3000. The pill at the top says "Live: Supabase".
5. In another terminal: `node scripts/fake-bus.mjs BUS-B1 http://localhost:3000 local-test-key`. The yellow bus moves and new potholes appear within 5 seconds.

Useful: `npm run db:reset` wipes the database and reloads the seed. `npm run db:stop` stops the containers. Supabase Studio (a web table editor) is at http://127.0.0.1:54323. To let the ESP32 reach your laptop, put both on the same WiFi and use `http://<laptop IP>:3000/api/ingest` as `SERVER_URL`.

## Set up Supabase in the cloud

1. Create a free project at [supabase.com](https://supabase.com). Region: Mumbai (ap-south-1) is closest.
2. Open **SQL Editor**, paste all of `supabase/migrations/001_schema.sql`, press Run.
3. Do the same with `002_depth_and_photos.sql` and then `003_photos_and_status.sql`. Then paste all of `supabase/seed.sql` and Run (about 600 KB; if the editor complains, use `psql "<connection string>" -f supabase/seed.sql`).
4. **Project Settings → API**: copy the Project URL and the `service_role` key.
5. Make `.env.local` from `.env.example` and fill in `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and an `INGEST_KEY` (any long random word). Restart `npm run dev`. The pill at the top now says "Live: Supabase".

The `service_role` key can write anything. Keep it only in `.env.local` and Vercel, never in the ESP32 code, the browser or GitHub.

## Deploy to Vercel

1. Put this folder in a GitHub repo, then in Vercel: **Add New → Project → import the repo**. Framework preset: **Other**. Leave build command empty. Output directory is `public` (already set in `vercel.json`).
2. **Settings → Environment Variables**: add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `INGEST_KEY`, and optionally `GOOGLE_MAPS_API_KEY`. Redeploy.
3. Open `https://your-app.vercel.app`. Test the API:

```bash
curl -X POST https://your-app.vercel.app/api/ingest \
  -H "Content-Type: application/json" -H "X-Device-Key: YOUR_INGEST_KEY" \
  -d '{"bus_id":"BUS-A1","potholes":[{"lat":12.9106,"lng":77.6958,"peak_g":1.3,"speed_kmh":18}]}'
```

Without Supabase variables, the Vercel site still works in demo mode, but posted data may vanish between requests because each serverless function has its own memory.

## Google Maps (optional)

1. [Google Cloud Console](https://console.cloud.google.com): create a project, enable **Maps JavaScript API**, create an API key.
2. Restrict the key: **Application restrictions → Websites** → `your-app.vercel.app/*` and `localhost:3000/*`. This key is visible in the browser, so the restriction is what protects it.
3. Add it as `GOOGLE_MAPS_API_KEY` in Vercel (or `.env.local`). To try a key without saving it: `http://localhost:3000/?gmaps=YOUR_KEY`.

If the key is missing or Google rejects it, the dashboard falls back to OpenStreetMap by itself.

## The ESP32

Open `firmware/roadsense_esp32/roadsense_esp32.ino` in Arduino IDE. Install the libraries listed at the top, copy `secrets.example.h` to `secrets.h` and fill in Wi-Fi, `SERVER_URL`, `DEVICE_KEY` (= `INGEST_KEY`) and `BUS_ID`. Everything else you may want to change is in `config.h`. **Wiring, the first test part by part, and what each blink means: [firmware/README.md](firmware/README.md).**

`BUS_ID` must exist in the `buses` table. To add your own bus, run in Supabase:

```sql
insert into schools (id, name, area, lat, lng, start_time, is_simulated)
values ('SCH-OURS', 'Our School', 'Area', 12.90, 77.74, '08:00', false);
insert into buses (id, school_id, label, capacity, students, is_simulated)
values ('BUS-OURS-1', 'SCH-OURS', 'Route 1', 40, 30, false);
```

## The API

`POST /api/ingest`, header `X-Device-Key`, JSON body:

```json
{
  "bus_id": "BUS-A1",
  "readings": [{ "recorded_at": "2026-12-10T02:05:10Z", "lat": 12.91, "lng": 77.69, "speed_kmh": 18.5, "accel_z_g": 1.02 }],
  "potholes": [{ "recorded_at": "2026-12-10T02:05:12Z", "lat": 12.91, "lng": 77.69, "peak_g": 0.95, "speed_kmh": 17, "kind": "pothole", "sure": true, "depth_mm": 80, "photo": 57 }]
}
```

`recorded_at` is optional (server time is used). Up to 500 rows per list. `kind` (`pothole` or `breaker`), `sure`, `depth_mm` and `photo` are optional. Rows that make no sense, or lie outside a box around Bengaluru, are left out and counted in `skipped`. Sending the same row twice is harmless.

`"simulated": true` next to `bus_id` keeps pretend data labelled as simulated.

`POST /api/photo?key=BUS-A1/57` with a JPEG as the body (`Content-Type: application/octet-stream`) saves the photo of pothole 57 from BUS-A1. `GET` with the same key returns it. `GET /api/potholes` returns every detection, the photos we have and the repair status.

`GET /api/data` returns schools, buses, routes, `pothole_spots`, `congestion_cells`, `recent_events`, `live_buses`.

## How the analysis works

All in `public/js/analysis.js`; the numbers to play with are in `DEFAULTS`.

- **Pothole spot:** jolts within about 11 to 15 m are one pothole. Confirmed after 2 hits, or when jolt and laser agree. Severity: high from 1.2 g or 8 cm, medium from 0.8 g or 5 cm. Speed breakers are saved but not drawn.
- **Slow traffic:** share of GPS readings under 10 km/h in each ~110 m square, 6:00 to 9:30 am.
- **Shared stretch:** each route is turned into a chain of ~165 m grid squares. Buses from 2+ schools that cross the same squares in the same direction within 20 minutes share that stretch.
- **Merge:** two buses whose routes are at least half shared, schools ≤ 3 km apart by road, start times ≤ 25 minutes apart, and all students fit in the bigger bus. Saved km = shared km − drive between the schools.
- **Shared shuttle:** a stretch ≥ 2 km used by 3+ buses: students transfer so only `ceil(students / seats)` buses drive it.
- **Savings a year:** km × 2 trips × 220 days ÷ 4 km per litre × Rs 90 per litre; CO2 = 2.68 kg per litre. All editable on the Sharing plan tab.

To change the simulation (more schools, different timings), edit `data/world.mjs`, then run `npm run seed` and re-run `seed.sql` in Supabase. `node scripts/generate-seed.mjs --snap` snaps routes to real roads using the free OSRM demo server (needs internet; untested from our build machine).

## Ideas to extend

- Pothole vs speed-breaker classifier: a first version is in [`ml/`](ml/README.md) and runs in the main sketch. Next: record your own rides and retrain.
- Replay a real recorded ride on the map.
- Supabase Realtime instead of polling every 5 seconds.
- Flood / water-level sensor (deferred).
