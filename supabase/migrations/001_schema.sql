-- RoadSense Bengaluru: database model (Supabase / Postgres)
-- Run this once in the Supabase SQL editor (or `supabase db push`).
--
-- The idea in one picture:
--
--   schools ──< buses ──< readings          (a GPS + speed sample every few seconds)
--                    └──< pothole_events    (a jolt the ESP32 detected)
--   buses ──< routes                        (the planned path a bus drives each morning)
--
-- Two views turn raw rows into things the map can draw:
--   pothole_spots     many jolts at the same place = one confirmed pothole
--   congestion_cells  readings grouped into ~110 m squares: how slow is it there?
--
-- Every row has is_simulated so the dashboard can always say which data is real.

-- ── Schools ────────────────────────────────────────────────────────────────
create table if not exists schools (
  id            text primary key,              -- short code, e.g. 'SCH-A'
  name          text not null,
  area          text,                          -- locality, e.g. 'Gunjur'
  lat           double precision not null,
  lng           double precision not null,
  start_time    time not null,                 -- when classes start, e.g. 08:00
  is_simulated  boolean not null default true
);

-- ── Buses (one RoadSense device per bus) ──────────────────────────────────
create table if not exists buses (
  id            text primary key,              -- also the ESP32's DEVICE_ID, e.g. 'BUS-A1'
  school_id     text not null references schools(id) on delete cascade,
  label         text,                          -- what is painted on the bus, e.g. 'Route 1'
  capacity      int  not null default 40,      -- seats
  students      int  not null default 0,       -- students who ride it each morning
  is_simulated  boolean not null default true
);

-- ── Routes (the planned morning trip of a bus) ────────────────────────────
-- path is a JSON list of points: [[lat, lng, minutes_after_departure], ...]
create table if not exists routes (
  id            text primary key,
  bus_id        text not null references buses(id) on delete cascade,
  school_id     text not null references schools(id) on delete cascade,
  name          text,
  depart_time   time not null,                 -- leaves the first stop
  length_km     real,
  path          jsonb not null,
  is_simulated  boolean not null default true
);

-- ── Readings (raw GPS samples sent by the ESP32) ──────────────────────────
create table if not exists readings (
  id            bigint generated always as identity primary key,
  bus_id        text not null references buses(id) on delete cascade,
  recorded_at   timestamptz not null,
  lat           double precision not null,
  lng           double precision not null,
  speed_kmh     real not null,
  accel_z_g     real,                          -- vertical acceleration in g (optional)
  is_simulated  boolean not null default false
);
create index if not exists readings_time_idx on readings (recorded_at desc);
create index if not exists readings_bus_idx  on readings (bus_id, recorded_at desc);

-- ── Pothole events (one row per jolt) ─────────────────────────────────────
create table if not exists pothole_events (
  id            bigint generated always as identity primary key,
  bus_id        text not null references buses(id) on delete cascade,
  recorded_at   timestamptz not null,
  lat           double precision not null,
  lng           double precision not null,
  peak_g        real not null,                 -- how hard the jolt was, in g above normal
  speed_kmh     real,
  is_simulated  boolean not null default false
);
create index if not exists pothole_events_time_idx on pothole_events (recorded_at desc);

-- ── View: pothole_spots ───────────────────────────────────────────────────
-- Round lat/lng to 4 decimals (about 11 m) so jolts at the same spot fall in
-- the same group. A spot hit by 2+ different buses or trips is "confirmed".
create or replace view pothole_spots as
select
  round(avg(lat)::numeric, 6)::float8              as lat,
  round(avg(lng)::numeric, 6)::float8              as lng,
  count(*)::int                                    as hits,
  count(distinct bus_id)::int                      as buses,
  round(max(peak_g)::numeric, 2)::float8           as max_g,
  case when max(peak_g) >= 1.2 then 'high'
       when max(peak_g) >= 0.8 then 'medium'
       else 'low' end                              as severity,
  max(recorded_at)                                 as last_seen,
  bool_and(is_simulated)                           as is_simulated
from pothole_events
group by round(lat::numeric, 4), round(lng::numeric, 4);

-- ── View: congestion_cells ────────────────────────────────────────────────
-- Round to 3 decimals (about 110 m). slow_share = fraction of samples under
-- 10 km/h. Only the morning rush (6:00 to 9:30 India time) is counted.
create or replace view congestion_cells as
select
  round(lat::numeric, 3)::float8                   as lat,
  round(lng::numeric, 3)::float8                   as lng,
  count(*)::int                                    as samples,
  round(avg(speed_kmh)::numeric, 1)::float8        as avg_speed_kmh,
  round(avg(case when speed_kmh < 10 then 1 else 0 end)::numeric, 2)::float8 as slow_share,
  bool_and(is_simulated)                           as is_simulated
from readings
where (recorded_at at time zone 'Asia/Kolkata')::time between '06:00' and '09:30'
group by round(lat::numeric, 3), round(lng::numeric, 3)
having count(*) >= 3;

-- ── Security (Row Level Security) ─────────────────────────────────────────
-- Anyone may READ (the dashboard is public). Nobody may WRITE with the public
-- anon key: the ESP32 posts to /api/ingest on Vercel, which checks the device
-- key and writes with the secret service-role key.
alter table schools        enable row level security;
alter table buses          enable row level security;
alter table routes         enable row level security;
alter table readings       enable row level security;
alter table pothole_events enable row level security;

drop policy if exists "public read" on schools;
drop policy if exists "public read" on buses;
drop policy if exists "public read" on routes;
drop policy if exists "public read" on readings;
drop policy if exists "public read" on pothole_events;
create policy "public read" on schools        for select using (true);
create policy "public read" on buses          for select using (true);
create policy "public read" on routes         for select using (true);
create policy "public read" on readings       for select using (true);
create policy "public read" on pothole_events for select using (true);

-- Views run with the permissions of the person asking (Postgres 15+).
alter view pothole_spots    set (security_invoker = on);
alter view congestion_cells set (security_invoker = on);
