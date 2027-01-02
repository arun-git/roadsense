-- For the pothole dashboard: the photos, and what was done about each pothole.
-- Run this once in the Supabase SQL editor, after 002_depth_and_photos.sql.

-- key = 'BUS-A1/57' (photo 57 from that bus) or 'event/12' (added by hand to detection 12).
-- A photo can arrive before its pothole does, so there is no link to pothole_events here.
create table if not exists pothole_photos (
  key         text primary key,
  jpeg        text not null,                       -- the picture, as base64
  uploaded_at timestamptz not null default now()
);

create table if not exists pothole_status (
  event_id    bigint primary key references pothole_events(id) on delete cascade,
  status      text not null check (status in ('open', 'reported', 'fixed', 'hidden')),
  changed_at  timestamptz not null default now()
);

-- Only our own server reads and writes these, with the service_role key. No policy = nobody else can.
alter table pothole_photos enable row level security;
alter table pothole_status enable row level security;
