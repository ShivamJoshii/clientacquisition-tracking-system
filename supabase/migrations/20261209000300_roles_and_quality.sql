-- 1) A person can hold several roles (setter, triager, closer, manager). Only managers assign them.
-- 2) Closers record the triager responsible and rate prospect quality (1-5) on each call,
--    so setters and triagers are held accountable for what they send.

-- ---------------------------------------------------------------------------
-- Roles: reps.role (one) -> reps.roles (one or more)
-- ---------------------------------------------------------------------------

alter table public.reps add column roles text[];
update public.reps set roles = array[role];
alter table public.reps alter column roles set not null;
alter table public.reps add constraint reps_roles_valid check (
  cardinality(roles) > 0 and roles <@ array['setter', 'triager', 'closer', 'manager']::text[]);

-- Policies that used the single role go first, then the old helper and column.
drop policy setter_eod_insert on public.setter_eod;
drop policy triager_eod_insert on public.triager_eod;
drop policy closer_calls_insert on public.closer_calls;
drop policy closer_eod_insert on public.closer_eod;
drop function public.submission_status(date);
drop function public.dash_setters(date, date);
drop function public.dash_closers(date, date);
drop function public.dash_triagers(date, date);

create or replace function public.has_role(r text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r = any(roles) from public.reps where id = public.current_rep_id()), false)
$$;

create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_role('manager')
$$;

drop function public.current_rep_role();
alter table public.reps drop column role;

create policy setter_eod_insert on public.setter_eod for insert to authenticated
  with check ((rep_id = public.current_rep_id() and public.has_role('setter')) or public.is_manager());
create policy triager_eod_insert on public.triager_eod for insert to authenticated
  with check ((rep_id = public.current_rep_id() and public.has_role('triager')) or public.is_manager());
create policy closer_calls_insert on public.closer_calls for insert to authenticated
  with check ((closer_id = public.current_rep_id() and public.has_role('closer')) or public.is_manager());
create policy closer_eod_insert on public.closer_eod for insert to authenticated
  with check ((closer_id = public.current_rep_id() and public.has_role('closer')) or public.is_manager());

-- Only managers change anyone's roles (reps_update policy is already managers-only),
-- and a manager cannot remove their own manager role by accident.
create or replace function public.keep_own_manager_role() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.id = public.current_rep_id() and 'manager' = any(old.roles)
     and (not ('manager' = any(new.roles)) or not new.active) then
    raise exception 'You cannot remove your own manager access';
  end if;
  return new;
end $$;
create trigger reps_keep_own_manager before update on public.reps
  for each row execute function public.keep_own_manager_role();

-- ---------------------------------------------------------------------------
-- Closer calls: triager responsible and prospect quality
-- ---------------------------------------------------------------------------

alter table public.closer_calls add column triager_id uuid references public.reps (id); -- NULL = none / unknown
alter table public.closer_calls add column quality smallint check (quality between 1 and 5); -- NULL = not rated
create index closer_calls_triager_idx on public.closer_calls (triager_id);

create or replace function public.closer_calls_rules() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.outcome is distinct from 'closed_won' then
    new.cash_collected := null;
  end if;
  if new.setter_id is not null and not exists (
       select 1 from public.reps where id = new.setter_id and 'setter' = any(roles)) then
    raise exception 'Setter responsible must have the setter role';
  end if;
  if new.triager_id is not null and not exists (
       select 1 from public.reps where id = new.triager_id and 'triager' = any(roles)) then
    raise exception 'Triager responsible must have the triager role';
  end if;
  -- A call that happened must carry a quality rating; one that did not happen has none.
  if new.outcome in ('closed_won', 'pitched_not_closed', 'follow_up_scheduled',
                     'disqualified', 'completed_not_pitched') then
    if new.quality is null then
      raise exception 'Rate the prospect quality (1-5) for a call that happened';
    end if;
  else
    new.quality := null;
  end if;
  if tg_op = 'UPDATE' and auth.uid() is not null and not public.is_manager() then
    if new.setter_id is distinct from old.setter_id then
      raise exception 'Only a manager can change setter attribution' using errcode = '42501';
    end if;
    if new.triager_id is distinct from old.triager_id then
      raise exception 'Only a manager can change triager attribution' using errcode = '42501';
    end if;
    if new.closer_id is distinct from old.closer_id then
      raise exception 'Only a manager can move a call to another closer' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- The view picks up the new columns; low quality = rated 1 or 2.
drop view public.closer_calls_scored;
create view public.closer_calls_scored with (security_invoker = true) as
select c.*,
  (c.outcome is not null)                                            as is_reported,
  (c.outcome is null)                                                as is_pending,
  (c.outcome is not null and c.outcome <> 'rescheduled')             as is_eligible,
  (c.outcome in ('closed_won', 'pitched_not_closed', 'follow_up_scheduled',
                 'disqualified', 'completed_not_pitched'))           as is_completed,
  (c.outcome in ('closed_won', 'pitched_not_closed', 'follow_up_scheduled')) as is_pitched,
  (c.outcome = 'closed_won')                                         as is_closed,
  (c.outcome = 'no_show')                                            as is_no_show,
  (c.outcome = 'disqualified')                                       as is_dq,
  (c.outcome = 'cancelled')                                          as is_cancelled,
  (c.outcome = 'rescheduled')                                        as is_rescheduled,
  (c.quality <= 2)                                                   as is_low_quality
from public.closer_calls c;
grant select on public.closer_calls_scored to authenticated;

-- ---------------------------------------------------------------------------
-- Dashboard functions
-- ---------------------------------------------------------------------------

create function public.dash_setters(p_from date, p_to date)
returns table (
  setter_id uuid, setter_name text, active boolean,
  dials bigint, sets_booked bigint, dials_per_set numeric, days_reported bigint,
  calls_attributed bigint, calls_pending bigint, calls_reported bigint, eligible_appointments bigint,
  no_shows bigint, no_show_rate numeric, dqs bigint, dq_rate numeric,
  cancellations bigint, cancellation_rate numeric, reschedules bigint,
  closes bigint, cash numeric,
  rated_calls bigint, avg_quality numeric, low_quality bigint, low_quality_rate numeric
)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with people as (
    select r.id, r.name, r.active from reps r where 'setter' = any(r.roles)
    union all select null::uuid, 'Unassigned', true
  ), e as (
    select rep_id, sum(dials)::bigint d, sum(sets_booked)::bigint sb, count(*) days
    from setter_eod where report_date between p_from and p_to group by rep_id
  ), c as (
    select cs.setter_id sid, count(*) n,
      count(*) filter (where is_pending) pend,
      count(*) filter (where is_reported) rep,
      count(*) filter (where is_eligible) elig,
      count(*) filter (where is_no_show) ns,
      count(*) filter (where is_dq) dq,
      count(*) filter (where is_cancelled) canc,
      count(*) filter (where is_rescheduled) resch,
      count(*) filter (where is_closed) cl,
      coalesce(sum(cash_collected), 0) cash,
      count(quality) rated, round(avg(quality), 2) avgq,
      count(*) filter (where is_low_quality) lowq
    from closer_calls_scored cs where report_date between p_from and p_to group by cs.setter_id
  )
  select p.id, p.name, p.active,
    coalesce(e.d, 0), coalesce(e.sb, 0), ratio(e.d, e.sb), coalesce(e.days, 0),
    coalesce(c.n, 0), coalesce(c.pend, 0), coalesce(c.rep, 0), coalesce(c.elig, 0),
    coalesce(c.ns, 0), ratio(c.ns, c.elig), coalesce(c.dq, 0), ratio(c.dq, c.rep),
    coalesce(c.canc, 0), ratio(c.canc, c.elig), coalesce(c.resch, 0),
    coalesce(c.cl, 0), coalesce(c.cash, 0),
    coalesce(c.rated, 0), c.avgq, coalesce(c.lowq, 0), ratio(c.lowq, c.rated)
  from people p
  left join e on e.rep_id = p.id
  left join c on c.sid is not distinct from p.id
  where p.active or e.rep_id is not null or c.sid is not null or p.id is null
  order by (p.id is null), p.name;
end $$;

create function public.dash_closers(p_from date, p_to date)
returns table (
  closer_id uuid, closer_name text, active boolean,
  calls_logged bigint, calls_pending bigint, calls_reported bigint, calls_completed bigint,
  no_shows bigint, pitches bigint, closes bigint, pitch_to_close_rate numeric, cash numeric,
  eod_days bigint
)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with c as (
    select cs.closer_id cid, count(*) n,
      count(*) filter (where is_pending) pend,
      count(*) filter (where is_reported) rep,
      count(*) filter (where is_completed) comp,
      count(*) filter (where is_no_show) ns,
      count(*) filter (where is_pitched) pit,
      count(*) filter (where is_closed) cl,
      coalesce(sum(cash_collected), 0) cash
    from closer_calls_scored cs where report_date between p_from and p_to group by cs.closer_id
  ), q as (
    select ce.closer_id cid, count(*) days from closer_eod ce
    where report_date between p_from and p_to group by ce.closer_id
  )
  select r.id, r.name, r.active,
    coalesce(c.n, 0), coalesce(c.pend, 0), coalesce(c.rep, 0), coalesce(c.comp, 0),
    coalesce(c.ns, 0), coalesce(c.pit, 0), coalesce(c.cl, 0), ratio(c.cl, c.pit), coalesce(c.cash, 0),
    coalesce(q.days, 0)
  from reps r left join c on c.cid = r.id left join q on q.cid = r.id
  where 'closer' = any(r.roles) and (r.active or c.cid is not null)
  order by r.name;
end $$;

-- Triager activity (their EOD) plus the quality of what they pushed to closers
-- (from closer calls attributed to them). One extra "No triager" row.
create function public.dash_triagers(p_from date, p_to date)
returns table (
  triager_id uuid, triager_name text, active boolean,
  calls_on_calendar bigint, calls_held bigint, no_shows bigint, show_rate numeric,
  pushed_to_closer bigint, push_rate numeric, dqs bigint, dq_rate numeric, days_reported bigint,
  closer_calls bigint, closer_pending bigint, closer_no_shows bigint, closer_no_show_rate numeric,
  closer_dqs bigint, closer_dq_rate numeric, closer_closes bigint, closer_cash numeric,
  rated_calls bigint, avg_quality numeric, low_quality bigint, low_quality_rate numeric
)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with people as (
    select r.id, r.name, r.active from reps r where 'triager' = any(r.roles)
    union all select null::uuid, 'No triager', true
  ), t as (
    select rep_id, sum(te.calls_on_calendar)::bigint cal, sum(te.calls_held)::bigint held,
      sum(te.pushed_to_closer)::bigint push, sum(te.dq)::bigint dq, count(*) days
    from triager_eod te where report_date between p_from and p_to group by rep_id
  ), c as (
    select cs.triager_id tid, count(*) n,
      count(*) filter (where is_pending) pend,
      count(*) filter (where is_reported) rep,
      count(*) filter (where is_eligible) elig,
      count(*) filter (where is_no_show) ns,
      count(*) filter (where is_dq) dq,
      count(*) filter (where is_closed) cl,
      coalesce(sum(cash_collected), 0) cash,
      count(quality) rated, round(avg(quality), 2) avgq,
      count(*) filter (where is_low_quality) lowq
    from closer_calls_scored cs where report_date between p_from and p_to group by cs.triager_id
  )
  select p.id, p.name, p.active,
    coalesce(t.cal, 0), coalesce(t.held, 0), coalesce(t.cal - t.held, 0), ratio(t.held, t.cal),
    coalesce(t.push, 0), ratio(t.push, t.held), coalesce(t.dq, 0), ratio(t.dq, t.held),
    coalesce(t.days, 0),
    coalesce(c.n, 0), coalesce(c.pend, 0), coalesce(c.ns, 0), ratio(c.ns, c.elig),
    coalesce(c.dq, 0), ratio(c.dq, c.rep), coalesce(c.cl, 0), coalesce(c.cash, 0),
    coalesce(c.rated, 0), c.avgq, coalesce(c.lowq, 0), ratio(c.lowq, c.rated)
  from people p
  left join t on t.rep_id = p.id
  left join c on c.tid is not distinct from p.id
  where (p.id is not null and (p.active or t.rep_id is not null or c.tid is not null))
     or (p.id is null and c.tid is null and c.n is not null)
  order by (p.id is null), p.name;
end $$;

-- Submitted / Missing: one line per person per reporting role (setter, triager, closer).
create function public.submission_status(p_date date)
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
  where r.active and rl.role <> 'manager' and r.created_at::date <= p_date
  order by (x.at is not null), rl.role, r.name;
end $$;

grant execute on function public.dash_setters(date, date), public.dash_closers(date, date),
  public.dash_triagers(date, date), public.submission_status(date), public.has_role(text) to authenticated;
revoke execute on function public.dash_setters(date, date), public.dash_closers(date, date),
  public.dash_triagers(date, date), public.submission_status(date), public.has_role(text) from public, anon;
revoke execute on function public.keep_own_manager_role() from public, anon, authenticated;
