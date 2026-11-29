-- Enable PostGIS for GPS coordinates
create extension if not exists postgis;

-- 1. User profiles linked to Supabase Auth
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text unique not null,
  role text not null check (role in ('ngo_admin', 'volunteer', 'public')) default 'volunteer',
  org_or_usn text,
  created_at timestamptz default now()
);

-- 2. NGO plantation drives & college NSS campaigns
create table if not exists public.plantation_drives (
  id bigint generated always as identity primary key,
  title text not null,
  organizer_id uuid references public.users(id),
  location_geom geography(Point, 4326),
  geofence_radius_m int default 500,
  drive_date date not null,
  target_count int default 0,
  status text default 'upcoming' check (status in ('upcoming', 'ongoing', 'completed'))
);

-- 3. Student / volunteer rosters for AICTE points
create table if not exists public.drive_participants (
  id bigint generated always as identity primary key,
  drive_id bigint references public.plantation_drives(id) on delete cascade,
  user_id uuid references public.users(id) on delete cascade,
  verified_by uuid references public.users(id),
  aicte_hours numeric(4,1) default 0,
  unique (drive_id, user_id)
);

-- 4. Master tree registry (idempotent offline client_id + CV scores + geofence + admin verification)
create table if not exists public.trees (
  id bigint generated always as identity primary key,
  client_id uuid unique not null default gen_random_uuid(),
  drive_id bigint references public.plantation_drives(id),
  planted_by uuid references public.users(id),
  species text not null,
  location_geom geography(Point, 4326) not null,
  location_source text not null default 'exif' check (location_source in ('exif', 'live_gps', 'manual')),
  out_of_drive_zone boolean not null default false,
  photo_url text not null,
  blur_score double precision,
  image_phash text,
  image_dhash text,
  duplicate_flag boolean not null default false,
  admin_verified boolean not null default false,
  planted_date date default current_date,
  status text default 'Alive' check (status in ('Alive', 'Dead')),
  created_at timestamptz default now()
);

-- 5. Periodic Alive/Dead survival follow-ups
create table if not exists public.survival_logs (
  id bigint generated always as identity primary key,
  client_id uuid unique not null default gen_random_uuid(),
  tree_id bigint references public.trees(id) on delete cascade,
  checked_by uuid references public.users(id),
  status text not null check (status in ('Alive', 'Dead')),
  photo_url text not null,
  blur_score double precision,
  image_phash text,
  duplicate_flag boolean default false,
  checked_at timestamptz default now()
);

-- 6. Free public illegal-cutting reports (reporter_id kept strictly private)
create table if not exists public.cutting_reports (
  id bigint generated always as identity primary key,
  client_id uuid unique not null default gen_random_uuid(),
  reporter_id uuid references public.users(id),
  location_geom geography(Point, 4326) not null,
  photo_url text not null,
  blur_score double precision,
  image_phash text,
  note text,
  status text default 'open' check (status in ('open', 'reviewed', 'resolved')),
  created_at timestamptz default now()
);

-- Spatial & hash indexes
create index if not exists idx_trees_geom on public.trees using gist (location_geom);
create index if not exists idx_trees_phash on public.trees (image_phash);
create index if not exists idx_cutting_geom on public.cutting_reports using gist (location_geom);

-- Public-safe map view (physically hides reporter_id)
create or replace view public.public_cutting_reports as
select
  id,
  st_y(location_geom::geometry) as lat,
  st_x(location_geom::geometry) as lng,
  photo_url,
  note,
  status,
  created_at
from public.cutting_reports;

-- Row Level Security (RLS)
alter table public.trees enable row level security;
alter table public.survival_logs enable row level security;
alter table public.cutting_reports enable row level security;

drop policy if exists "Public read trees" on public.trees;
create policy "Public read trees" on public.trees
  for select using (true);

drop policy if exists "Volunteers insert own trees" on public.trees;
create policy "Volunteers insert own trees" on public.trees
  for insert with check (auth.uid() = planted_by and admin_verified = false);

drop policy if exists "Admins verify trees" on public.trees;
create policy "Admins verify trees" on public.trees
  for update using (
    exists (select 1 from public.users where id = auth.uid() and role = 'ngo_admin')
  );

drop policy if exists "Public read survival" on public.survival_logs;
create policy "Public read survival" on public.survival_logs
  for select using (true);

drop policy if exists "Volunteers insert survival" on public.survival_logs;
create policy "Volunteers insert survival" on public.survival_logs
  for insert with check (auth.uid() = checked_by);

drop policy if exists "Anyone submit cutting alert" on public.cutting_reports;
create policy "Anyone submit cutting alert" on public.cutting_reports
  for insert with check (true);

drop policy if exists "Admins read raw cutting reports" on public.cutting_reports;
create policy "Admins read raw cutting reports" on public.cutting_reports
  for select using (
    exists (select 1 from public.users where id = auth.uid() and role = 'ngo_admin')
  );