-- Setter EOD funnel: dials, talk time, connects (pickups), conversations, qualified
-- (quality_convos), disqualified, and the number of sets the setter says they got.
-- sets_booked stays the number counted from the leads they add; sets_reported is what they typed,
-- so the app can ask for the people behind every set. Additive only: nothing is dropped.

alter table public.setter_eod add column talk_minutes integer check (talk_minutes >= 0 and talk_minutes <= 1440);
alter table public.setter_eod add column conversations integer check (conversations >= 0);
alter table public.setter_eod add column disqualified integer check (disqualified >= 0);
alter table public.setter_eod add column sets_reported integer check (sets_reported >= 0);
alter table public.setter_eod add constraint setter_eod_convos_le_pickups check (conversations <= pickups);
alter table public.setter_eod add constraint setter_eod_outcomes_le_convos
  check (coalesce(quality_convos, 0) + coalesce(disqualified, 0) <= conversations);

-- Per-day setter funnel numbers for the performance page (p_rep null = whole team).
create function public.perf_setter_funnel(p_rep uuid, p_from date, p_to date)
returns table (day date, talk_minutes bigint, conversations bigint, qualified bigint, disqualified bigint,
  connects bigint, sets_reported bigint)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if public.current_rep_id() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if p_rep is not null and p_rep <> public.current_rep_id() and not public.is_manager() then
    raise exception 'You can only see your own performance' using errcode = '42501';
  end if;
  if p_to - p_from > 400 then
    raise exception 'Pick a range of about a year or less';
  end if;
  return query
  select d::date,
    coalesce(sum(e.talk_minutes), 0)::bigint,
    coalesce(sum(e.conversations), 0)::bigint,
    coalesce(sum(e.quality_convos) filter (where e.conversations is not null), 0)::bigint,
    coalesce(sum(e.disqualified), 0)::bigint,
    coalesce(sum(e.pickups) filter (where e.conversations is not null), 0)::bigint,
    coalesce(sum(e.sets_reported), 0)::bigint
  from generate_series(p_from, p_to, interval '1 day') d
  left join setter_eod e on e.report_date = d::date and (p_rep is null or e.rep_id = p_rep)
  group by 1 order by 1;
end $$;
revoke execute on function public.perf_setter_funnel(uuid, date, date) from public, anon;
grant execute on function public.perf_setter_funnel(uuid, date, date) to authenticated;

-- Fix: a person counts from the day they were added in the team's time zone. It used the
-- database's clock (UTC), so someone added in the evening was left off that day's status and alerts.
create or replace function public.submission_status(p_date date)
returns table (rep_id uuid, rep_name text, role text, status text, submitted_at timestamptz)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
declare
  past_cutoff boolean;
begin
  perform public.require_manager();
  select p_date < public.team_today()
      or (p_date = public.team_today() and (now() at time zone s.time_zone)::time >= s.cutoff_time)
    into past_cutoff from settings s;
  return query
  select r.id, r.name, rl.role,
    case when x.at is not null then 'Submitted'
         when p_date > public.team_today() then 'Not yet'
         when past_cutoff then 'Missing' else 'Not yet' end,
    x.at
  from reps r
  cross join lateral unnest(r.roles) as rl(role)
  left join lateral (
    select case rl.role
      when 'setter'  then (select e.updated_at from setter_eod e where e.rep_id = r.id and e.report_date = p_date)
      when 'triager' then (select e.updated_at from triager_eod e where e.rep_id = r.id and e.report_date = p_date)
      when 'closer'  then (select e.confirmed_at from closer_eod e where e.closer_id = r.id and e.report_date = p_date)
    end as at
  ) x on true
  where r.active and rl.role <> 'manager' and (r.created_at at time zone (select time_zone from settings))::date <= p_date
  order by (x.at is not null), rl.role, r.name;
end $$;
create or replace function private.missed_people(p_date date)
returns table (rep_name text, role text, discord_user_id text)
language sql stable set search_path = public as $$
  select r.name, rl.role, r.discord_user_id
  from reps r
  cross join lateral unnest(r.roles) as rl(role)
  where r.active
    and rl.role in ('setter', 'triager')
    and (r.created_at at time zone (select time_zone from settings))::date <= p_date
    and not (rl.role = 'setter' and exists (
      select 1 from setter_eod e where e.rep_id = r.id and e.report_date = p_date))
    and not (rl.role = 'triager' and exists (
      select 1 from triager_eod e where e.rep_id = r.id and e.report_date = p_date))
  order by r.name, rl.role
$$;
