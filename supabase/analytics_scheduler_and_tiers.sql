do $$
declare
  v_tree_type text;
  v_drive_type text;
  v_user_type text;
begin
  select format_type(a.atttypid, a.atttypmod) into v_tree_type
  from pg_attribute a
  where a.attrelid = 'public.trees'::regclass and a.attname = 'id' and not a.attisdropped;

  select format_type(a.atttypid, a.atttypmod) into v_drive_type
  from pg_attribute a
  where a.attrelid = 'public.plantation_drives'::regclass and a.attname = 'id' and not a.attisdropped;

  select format_type(a.atttypid, a.atttypmod) into v_user_type
  from pg_attribute a
  where a.attrelid = 'public.users'::regclass and a.attname = 'id' and not a.attisdropped;

  execute format($f$
    create table if not exists public.followup_alerts (
      id bigserial primary key,
      tree_id %s not null references public.trees(id) on delete cascade,
      drive_id %s references public.plantation_drives(id) on delete set null,
      planted_by %s references public.users(id) on delete set null,
      milestone_days int not null check (milestone_days in (30, 90, 180)),
      status text not null default 'due' check (status in ('due', 'completed', 'dismissed')),
      flagged_at timestamptz not null default now(),
      resolved_at timestamptz,
      unique (tree_id, milestone_days)
    )
  $f$, v_tree_type, v_drive_type, v_user_type);
end $$;

alter table public.followup_alerts enable row level security;

drop policy if exists "volunteers_read_own_alerts" on public.followup_alerts;
create policy "volunteers_read_own_alerts"
  on public.followup_alerts
  for select
  to authenticated
  using (planted_by = auth.uid());

create or replace function public.run_followup_reminder_job()
returns jsonb
language plpgsql
security definer
as $$
declare
  inserted_count int := 0;
  resolved_count int := 0;
begin
  insert into public.followup_alerts (tree_id, drive_id, planted_by, milestone_days, status)
  select f.tree_id, f.drive_id, f.planted_by, f.milestone_days_due, 'due'
  from public.followup_reminders_due f
  where f.milestone_days_due is not null
  on conflict (tree_id, milestone_days) do nothing;

  get diagnostics inserted_count = row_count;

  update public.followup_alerts a
  set status = 'completed', resolved_at = now()
  where a.status = 'due'
    and not exists (
      select 1
      from public.followup_reminders_due f
      where f.tree_id = a.tree_id
        and f.milestone_days_due = a.milestone_days
    );

  get diagnostics resolved_count = row_count;

  return jsonb_build_object(
    'flagged_new', inserted_count,
    'auto_resolved', resolved_count,
    'ran_at', now()
  );
end;
$$;

create or replace view public.volunteer_trust_scores as
with ordered_trees as (
  select
    t.id, t.planted_by, t.duplicate_flag, t.out_of_drive_zone,
    t.blur_score, t.admin_verified, t.status, t.created_at,
    case
      when extract(epoch from (t.created_at - lag(t.created_at) over (partition by t.planted_by order by t.created_at))) < 45
      then 1 else 0
    end as is_burst
  from public.trees t
),
agg as (
  select
    u.id as user_id, u.name, u.email, u.org_or_usn, u.role,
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
),
scored as (
  select *,
    greatest(0, least(100,
      100 - least(45, duplicate_hits * 18)
          - least(25, geofence_flags * 10)
          - least(15, low_blur_hits * 5)
          - least(15, burst_hits * 5)
    ))::int as trust_score
  from agg
)
select *,
  case when trust_score >= 80 then 'high' when trust_score >= 55 then 'medium' else 'low' end as trust_tier,
  (trust_score < 55) as requires_manual_review
from scored
order by trust_score desc, verified_uploads desc;

create or replace view public.volunteer_leaderboard as
select
  u.id as user_id, u.name, u.org_or_usn,
  count(t.id)::int as total_planted,
  count(t.id) filter (where t.admin_verified = true)::int as verified_saplings,
  count(t.id) filter (where t.admin_verified = true and t.status = 'Alive')::int as verified_alive,
  round((count(t.id) filter (where t.status = 'Alive')::numeric / nullif(count(t.id), 0)) * 100.0, 1) as survival_rate_pct,
  min(coalesce(t.planted_date::date, t.created_at::date)) as first_planted_on,
  max(coalesce(t.planted_date::date, t.created_at::date)) as last_planted_on
from public.users u
join public.trees t on t.planted_by = u.id
group by u.id, u.name, u.org_or_usn
order by verified_saplings desc, verified_alive desc;

select public.run_followup_reminder_job();