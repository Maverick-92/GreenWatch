-- Idempotent demo plantation drives for RNSIT Bengaluru (Course 1BCP308)
insert into public.plantation_drives (
  title,
  location_geom,
  geofence_radius_m,
  drive_date,
  target_count,
  status
)
select
  'RNSIT Campus NSS Plantation Drive 2026',
  st_setsrid(st_makepoint(77.5186, 12.9022), 4326)::geography,
  500,
  date '2026-12-20',
  150,
  'ongoing'
where not exists (
  select 1 from public.plantation_drives
  where title = 'RNSIT Campus NSS Plantation Drive 2026'
);

insert into public.plantation_drives (
  title,
  location_geom,
  geofence_radius_m,
  drive_date,
  target_count,
  status
)
select
  'Turahalli Buffer Zone Re-Greening',
  st_setsrid(st_makepoint(77.5234, 12.8855), 4326)::geography,
  800,
  date '2026-12-20',
  200,
  'ongoing'
where not exists (
  select 1 from public.plantation_drives
  where title = 'Turahalli Buffer Zone Re-Greening'
);

-- Verify seeded rows via the coordinate-friendly view
select id, title, lat, lng, geofence_radius_m, status
from public.drives_with_coords
order by id desc;
