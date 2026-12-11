-- =========================================================
-- GreenWatch Analytics Views:
-- 1. Survival Rate per Species
-- 2. Volunteer Trust Score (duplicates, GPS, blur, bursts)
-- 3. 30 / 90 / 180-Day Follow-Up Reminders
-- 4. Volunteer & Area Leaderboards
-- =========================================================

-- 1. Survival rate per species
create or replace view public.species_survival_stats as
select
  coalesce(nullif(trim(species), ''), 'Unidentified Sapling') as species,
  count(*)::int as total_planted,
  count(*) filter (where admin_verified = true)::int as verified_count,
  count(*) filter (where status = 'Alive')::int as alive_count,
  count(*) filter (where status = 'Dead')::int as dead_count,
  round(
    (count(*) filter (where status = 'Alive')::numeric / nullif(count(*), 0)) * 100.0,
    1
  ) as survival_rate_pct
from public.trees
group by coalesce(nullif(trim(species), ''), 'Unidentified Sapling')
order by total_planted desc, survival_rate_pct desc;

-- 2. Volunteer trust score (0-100)
create or replace view public.volunteer_trust_scores as
with ordered_trees as (
  select
    t.id,
    t.planted_by,
    t.duplicate_flag,
    t.out_of_drive_zone,
    t.blur_score,
    t.admin_verified,
    t.status,
    t.created_at,
    case
      when extract(
        epoch from (
          t.created_at - lag(t.created_at) over (partition by t.planted_by order by t.created_at)
        )
      ) < 45
      then 1
      else 0
    end as is_burst
  from public.trees t
),
agg as (
  select
    u.id as user_id,
    u.name,
    u.email,
    u.org_or_usn,
    u.role,
    count(o.id)::int as total_uploads,
    count(o.id) filter (where o.admin_verified = true)::int as verified_uploads,
    count(o.id) filter (where o.duplicate_flag = true)::int as duplicate_hits,
    count(o.id) filter (where o.out_of_drive_zone = true)::int as geofence_flags,
    count(o.id) filter (where coalesce(o.blur_score, 150) < 120)::int as low_blur_hits,
    coalesce(sum(o.is_burst), 0)::int as burst_hits,
    round(coalesce(avg(o.blur_score), 0)::numeric, 1) as avg_blur_score
  from public.users u
  left join ordered_trees o on o.planted_by = u.id
  group by u.id, u.name, u.email, u.org_or_usn, u.role
)
select
  *,
  greatest(
    0,
    least(
      100,
      100
      - least(45, duplicate_hits * 18)
      - least(25, geofence_flags * 10)
      - least(15, low_blur_hits * 5)
      - least(15, burst_hits * 5)
    )
  )::int as trust_score
from agg
order by trust_score desc, verified_uploads desc;

-- 3. 30 / 90 / 180-day follow-up reminders due
create or replace view public.followup_reminders_due as
with last_checks as (
  select
    tree_id,
    max(checked_at) as last_checked_at,
    count(*)::int as checkin_count
  from public.survival_logs
  group by tree_id
),
base as (
  select
    t.id as tree_id,
    t.drive_id,
    d.title as drive_title,
    t.planted_by,
    u.name as volunteer_name,
    u.email as volunteer_email,
    t.species,
    t.status,
    coalesce(t.planted_date::date, t.created_at::date) as planted_on,
    (current_date - coalesce(t.planted_date::date, t.created_at::date))::int as days_since_planted,
    lc.last_checked_at,
    coalesce(lc.checkin_count, 0) as checkin_count
  from public.trees t
  left join public.plantation_drives d on d.id = t.drive_id
  left join public.users u on u.id = t.planted_by
  left join last_checks lc on lc.tree_id = t.id
  where t.status = 'Alive'
)
select
  *,
  case
    when days_since_planted >= 180
      and (last_checked_at is null or last_checked_at::date < planted_on + 180)
      then 180
    when days_since_planted >= 90
      and (last_checked_at is null or last_checked_at::date < planted_on + 90)
      then 90
    when days_since_planted >= 30
      and (last_checked_at is null or last_checked_at::date < planted_on + 30)
      then 30
    else null
  end as milestone_days_due
from base
where (
  (days_since_planted >= 180 and (last_checked_at is null or last_checked_at::date < planted_on + 180))
  or (days_since_planted >= 90 and (last_checked_at is null or last_checked_at::date < planted_on + 90))
  or (days_since_planted >= 30 and (last_checked_at is null or last_checked_at::date < planted_on + 30))
)
order by days_since_planted desc;

-- 4a. Volunteer leaderboard (ranked by verified saplings)
create or replace view public.volunteer_leaderboard as
select
  u.id as user_id,
  u.name,
  u.org_or_usn,
  count(t.id)::int as total_planted,
  count(t.id) filter (where t.admin_verified = true)::int as verified_saplings,
  count(t.id) filter (where t.admin_verified = true and t.status = 'Alive')::int as verified_alive,
  round(
    (count(t.id) filter (where t.status = 'Alive')::numeric / nullif(count(t.id), 0)) * 100.0,
    1
  ) as survival_rate_pct
from public.users u
join public.trees t on t.planted_by = u.id
group by u.id, u.name, u.org_or_usn
order by verified_saplings desc, verified_alive desc;

-- 4b. Area / Drive leaderboard
create or replace view public.drive_leaderboard as
select
  d.id as drive_id,
  d.title as area_name,
  st_y(d.location_geom::geometry) as lat,
  st_x(d.location_geom::geometry) as lng,
  d.target_count,
  count(t.id)::int as total_planted,
  count(t.id) filter (where t.admin_verified = true)::int as verified_saplings,
  count(t.id) filter (where t.status = 'Alive')::int as alive_count,
  round(
    (count(t.id) filter (where t.status = 'Alive')::numeric / nullif(count(t.id), 0)) * 100.0,
    1
  ) as survival_rate_pct
from public.plantation_drives d
left join public.trees t on t.drive_id = d.id
group by d.id, d.title, d.location_geom, d.target_count
order by verified_saplings desc, total_planted desc;
