-- Enable PostGIS for GPS coordinates
create extension if not exists postgis;

-- 1. User profiles linked to Supabase Auth
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text unique not null,
  role text not null check (role in ('ngo_admin', 'volunteer', 'public')),
  org_or_usn text,
  created_at timestamptz default now()
);

-- 2. NGO plantation drives & college NSS campaigns
create table if not exists public.plantation_drives (
  id bigint generated always as identity primary key,
  title text not null,
  organizer_id uuid references public.users(id),
  location_geom geography(Point, 4326),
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

-- 4. Master tree registry with 64-bit visual fingerprint
create table if not exists public.trees (
  id bigint generated always as identity primary key,
  drive_id bigint references public.plantation_drives(id),
  planted_by uuid references public.users(id),
  species text not null,
  location_geom geography(Point, 4326) not null,
  photo_url text not null,
  image_phash text,
  planted_date date default current_date,
  status text default 'Alive' check (status in ('Alive', 'Dead'))
);

-- 5. Periodic Alive/Dead survival follow-ups
create table if not exists public.survival_logs (
  id bigint generated always as identity primary key,
  tree_id bigint references public.trees(id) on delete cascade,
  checked_by uuid references public.users(id),
  status text not null check (status in ('Alive', 'Dead')),
  photo_url text not null,
  image_phash text,
  duplicate_flag boolean default false,
  checked_at timestamptz default now()
);

-- 6. Free public illegal-cutting reports (reporter_id kept private)
create table if not exists public.cutting_reports (
  id bigint generated always as identity primary key,
  reporter_id uuid references public.users(id),
  location_geom geography(Point, 4326) not null,
  photo_url text not null,
  image_phash text,
  note text,
  created_at timestamptz default now()
);

-- Public-safe map view (hides reporter_id)
create or replace view public.public_cutting_reports as
select id, location_geom, photo_url, note, created_at
from public.cutting_reports;
