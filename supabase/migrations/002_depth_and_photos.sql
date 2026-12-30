-- What the full box adds: depth from the laser, the photo number, and speed breakers.
-- Run this once in the Supabase SQL editor, after 001_schema.sql. Do it BEFORE deploying the new website code.

alter table pothole_events
  add column if not exists kind     text not null default 'pothole' check (kind in ('pothole', 'breaker')),
  add column if not exists sure     boolean not null default false,   -- jolt and laser agree
  add column if not exists depth_mm int,                              -- null = the laser could not tell
  add column if not exists photo    int;                              -- 57 = photos/57.jpg on the camera's card

-- The box resends when it is not certain that a batch arrived. Same bus + same moment = same row, kept once.
delete from readings a using readings b where a.id > b.id and a.bus_id = b.bus_id and a.recorded_at = b.recorded_at;
delete from pothole_events a using pothole_events b where a.id > b.id and a.bus_id = b.bus_id and a.recorded_at = b.recorded_at;
create unique index if not exists readings_once       on readings       (bus_id, recorded_at);
create unique index if not exists pothole_events_once on pothole_events (bus_id, recorded_at);

create or replace view pothole_spots as
select
  round(avg(lat)::numeric, 6)::float8              as lat,
  round(avg(lng)::numeric, 6)::float8              as lng,
  count(*)::int                                    as hits,
  count(distinct bus_id)::int                      as buses,
  round(max(peak_g)::numeric, 2)::float8           as max_g,
  case when max(peak_g) >= 1.2 or max(depth_mm) >= 80 then 'high'
       when max(peak_g) >= 0.8 or max(depth_mm) >= 50 then 'medium'
       else 'low' end                              as severity,
  max(recorded_at)                                 as last_seen,
  bool_and(is_simulated)                           as is_simulated,
  nullif(max(depth_mm), 0)                         as depth_mm,
  (count(*) filter (where sure))::int              as sure_hits,
  (array_agg(photo order by recorded_at desc) filter (where photo is not null))[1] as photo
from pothole_events
where kind = 'pothole'
group by round(lat::numeric, 4), round(lng::numeric, 4);
alter view pothole_spots set (security_invoker = on);
