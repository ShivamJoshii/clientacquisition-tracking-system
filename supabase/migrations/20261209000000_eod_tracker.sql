-- Sales Team EOD Tracker: schema, access rules, edit history and dashboard maths.
-- Every total on the dashboard is calculated here from individual entries.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.settings (
  id          boolean primary key default true check (id), -- single row
  time_zone   text    not null default 'America/New_York',
  cutoff_time time    not null default '20:00',
  updated_at  timestamptz not null default now()
);
insert into public.settings default values;

create table public.reps (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  email      text not null,
  role       text not null check (role in ('setter', 'triager', 'closer', 'manager')),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index reps_email_key on public.reps (lower(email));

create table public.setter_eod (
  id           uuid primary key default gen_random_uuid(),
  rep_id       uuid not null references public.reps (id),
  report_date  date not null,
  dials        integer not null check (dials >= 0),
  sets_booked  integer not null check (sets_booked >= 0),
  submitted_at timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (rep_id, report_date)
);

create table public.triager_eod (
  id                uuid primary key default gen_random_uuid(),
  rep_id            uuid not null references public.reps (id),
  report_date       date not null,
  calls_on_calendar integer not null check (calls_on_calendar >= 0),
  calls_held        integer not null check (calls_held >= 0),
  pushed_to_closer  integer not null check (pushed_to_closer >= 0),
  dq                integer not null check (dq >= 0),
  submitted_at      timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (rep_id, report_date),
  check (calls_held <= calls_on_calendar),
  check (pushed_to_closer + dq <= calls_held)
);

-- outcome NULL = pending (call logged, result not reported yet)
create table public.closer_calls (
  id             uuid primary key default gen_random_uuid(),
  closer_id      uuid not null references public.reps (id),
  report_date    date not null,
  prospect_name  text not null check (length(trim(prospect_name)) > 0),
  setter_id      uuid references public.reps (id), -- NULL = Unknown / Unassigned
  outcome        text check (outcome in (
                   'closed_won', 'pitched_not_closed', 'follow_up_scheduled',
                   'disqualified', 'no_show', 'cancelled', 'rescheduled',
                   'completed_not_pitched')),
  cash_collected numeric(12, 2) check (cash_collected >= 0),
  notes          text,
  submitted_at   timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index closer_calls_date_idx on public.closer_calls (report_date);
create index closer_calls_setter_idx on public.closer_calls (setter_id);

create table public.closer_eod (
  id           uuid primary key default gen_random_uuid(),
  closer_id    uuid not null references public.reps (id),
  report_date  date not null,
  confirmed_at timestamptz not null default now(),
  unique (closer_id, report_date)
);

create table public.edit_history (
  id          bigint generated always as identity primary key,
  table_name  text not null,
  row_id      uuid not null,
  action      text not null check (action in ('update', 'delete')),
  changed_by  uuid references public.reps (id),
  changed_at  timestamptz not null default now(),
  changes     jsonb not null -- {"field": {"old": ..., "new": ...}}
);
create index edit_history_row_idx on public.edit_history (table_name, row_id);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The signed-in rep, matched on the verified login email.
create or replace function public.current_rep_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.reps
  where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and active
$$;

create or replace function public.current_rep_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.reps where id = public.current_rep_id()
$$;

create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_rep_role() = 'manager', false)
$$;

-- "Today" in the team's time zone.
create or replace function public.team_today() returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone time_zone)::date from public.settings
$$;

create or replace function public.require_manager() returns void
language plpgsql stable as $$
begin
  if not public.is_manager() then
    raise exception 'Managers only' using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Triggers: timestamps, entry rules, edit history
-- ---------------------------------------------------------------------------

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger reps_touch before update on public.reps
  for each row execute function public.touch_updated_at();
create trigger setter_eod_touch before update on public.setter_eod
  for each row execute function public.touch_updated_at();
create trigger triager_eod_touch before update on public.triager_eod
  for each row execute function public.touch_updated_at();
create trigger closer_calls_touch before update on public.closer_calls
  for each row execute function public.touch_updated_at();
create trigger settings_touch before update on public.settings
  for each row execute function public.touch_updated_at();

-- Reports cannot be filed for future dates.
create or replace function public.check_report_date() returns trigger
language plpgsql as $$
begin
  if new.report_date > public.team_today() then
    raise exception 'Report date cannot be in the future';
  end if;
  return new;
end $$;

create trigger setter_eod_date before insert or update on public.setter_eod
  for each row execute function public.check_report_date();
create trigger triager_eod_date before insert or update on public.triager_eod
  for each row execute function public.check_report_date();
create trigger closer_calls_date before insert or update on public.closer_calls
  for each row execute function public.check_report_date();
create trigger closer_eod_date before insert or update on public.closer_eod
  for each row execute function public.check_report_date();

-- Closer call rules: cash only on Closed Won; only managers re-attribute setters;
-- nobody moves a call to another closer except a manager.
create or replace function public.closer_calls_rules() returns trigger
language plpgsql as $$
begin
  if new.outcome is distinct from 'closed_won' then
    new.cash_collected := null;
  end if;
  if new.setter_id is not null and not exists (
       select 1 from public.reps where id = new.setter_id and role = 'setter') then
    raise exception 'Setter responsible must be a setter';
  end if;
  if tg_op = 'UPDATE' and auth.uid() is not null and not public.is_manager() then
    if new.setter_id is distinct from old.setter_id then
      raise exception 'Only a manager can change setter attribution' using errcode = '42501';
    end if;
    if new.closer_id is distinct from old.closer_id then
      raise exception 'Only a manager can move a call to another closer' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger closer_calls_rules before insert or update on public.closer_calls
  for each row execute function public.closer_calls_rules();

-- Edit history: one row per edit or delete with old and new values per field.
create or replace function public.log_edit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := to_jsonb(old);
  n jsonb := case when tg_op = 'UPDATE' then to_jsonb(new) else '{}'::jsonb end;
  diff jsonb := '{}'::jsonb;
  k text;
begin
  for k in select jsonb_object_keys(o) loop
    if k in ('updated_at') then continue; end if;
    if tg_op = 'DELETE' or (o -> k) is distinct from (n -> k) then
      diff := diff || jsonb_build_object(k, jsonb_build_object('old', o -> k, 'new', n -> k));
    end if;
  end loop;
  if diff <> '{}'::jsonb then
    insert into public.edit_history (table_name, row_id, action, changed_by, changes)
    values (tg_table_name, (o ->> 'id')::uuid, lower(tg_op), public.current_rep_id(), diff);
  end if;
  return coalesce(new, old);
end $$;

create trigger reps_history after update or delete on public.reps
  for each row execute function public.log_edit();
create trigger setter_eod_history after update or delete on public.setter_eod
  for each row execute function public.log_edit();
create trigger triager_eod_history after update or delete on public.triager_eod
  for each row execute function public.log_edit();
create trigger closer_calls_history after update or delete on public.closer_calls
  for each row execute function public.log_edit();
create trigger closer_eod_history after update or delete on public.closer_eod
  for each row execute function public.log_edit();

-- Only emails on the rep list can create a login.
create or replace function public.block_unknown_signups() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.reps where lower(email) = lower(new.email) and active) then
    raise exception 'This email is not on the rep list';
  end if;
  return new;
end $$;

create trigger block_unknown_signups before insert on auth.users
  for each row execute function public.block_unknown_signups();

-- ---------------------------------------------------------------------------
-- Access rules (row level security). Reps see and edit only their own rows;
-- managers see everything. Enforced in the database, not just the app.
-- ---------------------------------------------------------------------------

alter table public.settings     enable row level security;
alter table public.reps         enable row level security;
alter table public.setter_eod   enable row level security;
alter table public.triager_eod  enable row level security;
alter table public.closer_calls enable row level security;
alter table public.closer_eod   enable row level security;
alter table public.edit_history enable row level security;

create policy settings_read on public.settings for select to authenticated using (true);
create policy settings_write on public.settings for update to authenticated
  using (public.is_manager()) with check (public.is_manager());

-- Every signed-in rep can see the rep list (names for the setter dropdown).
create policy reps_read on public.reps for select to authenticated
  using (public.current_rep_id() is not null);
create policy reps_insert on public.reps for insert to authenticated
  with check (public.is_manager());
create policy reps_update on public.reps for update to authenticated
  using (public.is_manager()) with check (public.is_manager());

create policy setter_eod_read on public.setter_eod for select to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager());
create policy setter_eod_insert on public.setter_eod for insert to authenticated
  with check ((rep_id = public.current_rep_id() and public.current_rep_role() = 'setter') or public.is_manager());
create policy setter_eod_update on public.setter_eod for update to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager())
  with check (rep_id = public.current_rep_id() or public.is_manager());
create policy setter_eod_delete on public.setter_eod for delete to authenticated
  using (public.is_manager());

create policy triager_eod_read on public.triager_eod for select to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager());
create policy triager_eod_insert on public.triager_eod for insert to authenticated
  with check ((rep_id = public.current_rep_id() and public.current_rep_role() = 'triager') or public.is_manager());
create policy triager_eod_update on public.triager_eod for update to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager())
  with check (rep_id = public.current_rep_id() or public.is_manager());
create policy triager_eod_delete on public.triager_eod for delete to authenticated
  using (public.is_manager());

create policy closer_calls_read on public.closer_calls for select to authenticated
  using (closer_id = public.current_rep_id() or public.is_manager());
create policy closer_calls_insert on public.closer_calls for insert to authenticated
  with check ((closer_id = public.current_rep_id() and public.current_rep_role() = 'closer') or public.is_manager());
create policy closer_calls_update on public.closer_calls for update to authenticated
  using (closer_id = public.current_rep_id() or public.is_manager())
  with check (closer_id = public.current_rep_id() or public.is_manager());
create policy closer_calls_delete on public.closer_calls for delete to authenticated
  using (public.is_manager());

create policy closer_eod_read on public.closer_eod for select to authenticated
  using (closer_id = public.current_rep_id() or public.is_manager());
create policy closer_eod_insert on public.closer_eod for insert to authenticated
  with check ((closer_id = public.current_rep_id() and public.current_rep_role() = 'closer') or public.is_manager());
create policy closer_eod_delete on public.closer_eod for delete to authenticated
  using (public.is_manager());

create policy edit_history_read on public.edit_history for select to authenticated
  using (public.is_manager());

grant select, insert, update, delete on public.reps, public.setter_eod, public.triager_eod,
  public.closer_calls, public.closer_eod to authenticated;
grant select, update on public.settings to authenticated;
grant select on public.edit_history to authenticated;
revoke all on all tables in schema public from anon;

-- ---------------------------------------------------------------------------
-- Dashboard maths. Outcome groups (one place to change them):
--   completed (call held) = closed_won, pitched_not_closed, follow_up_scheduled,
--                           disqualified, completed_not_pitched
--   pitched               = closed_won, pitched_not_closed, follow_up_scheduled
--   reported              = any outcome (NULL outcome = pending)
--   eligible appointments = reported, excluding rescheduled (not resolved yet)
-- ---------------------------------------------------------------------------

create or replace view public.closer_calls_scored with (security_invoker = true) as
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
  (c.outcome = 'rescheduled')                                        as is_rescheduled
from public.closer_calls c;
grant select on public.closer_calls_scored to authenticated;

create or replace function public.ratio(n numeric, d numeric) returns numeric
language sql immutable as $$ select case when d is null or d = 0 then null else round(n / d, 4) end $$;

create or replace function public.dash_overview(p_from date, p_to date)
returns table (
  dials bigint, sets_booked bigint, dials_per_set numeric,
  calls_logged bigint, calls_pending bigint, calls_reported bigint, calls_completed bigint,
  no_shows bigint, dqs bigint, cancellations bigint, reschedules bigint,
  pitches bigint, closes bigint, pitch_to_close_rate numeric, cash numeric,
  unassigned_calls bigint,
  triage_on_calendar bigint, triage_held bigint, triage_no_shows bigint,
  triage_pushed bigint, triage_dqs bigint
)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with s as (
    select coalesce(sum(e.dials), 0)::bigint d, coalesce(sum(e.sets_booked), 0)::bigint sb
    from setter_eod e where e.report_date between p_from and p_to
  ), c as (
    select count(*) n,
      count(*) filter (where is_pending) pend,
      count(*) filter (where is_reported) rep,
      count(*) filter (where is_completed) comp,
      count(*) filter (where is_no_show) ns,
      count(*) filter (where is_dq) dq,
      count(*) filter (where is_cancelled) canc,
      count(*) filter (where is_rescheduled) resch,
      count(*) filter (where is_pitched) pit,
      count(*) filter (where is_closed) cl,
      coalesce(sum(cash_collected), 0) cash,
      count(*) filter (where setter_id is null) unas
    from closer_calls_scored where report_date between p_from and p_to
  ), t as (
    select coalesce(sum(calls_on_calendar), 0)::bigint cal, coalesce(sum(calls_held), 0)::bigint held,
      coalesce(sum(pushed_to_closer), 0)::bigint push, coalesce(sum(dq), 0)::bigint dq
    from triager_eod where report_date between p_from and p_to
  )
  select s.d, s.sb, ratio(s.d, s.sb),
    c.n, c.pend, c.rep, c.comp, c.ns, c.dq, c.canc, c.resch, c.pit, c.cl, ratio(c.cl, c.pit), c.cash, c.unas,
    t.cal, t.held, t.cal - t.held, t.push, t.dq
  from s, c, t;
end $$;

-- One row per setter, plus one "Unassigned" row (setter_id NULL) for calls with no setter.
create or replace function public.dash_setters(p_from date, p_to date)
returns table (
  setter_id uuid, setter_name text, active boolean,
  dials bigint, sets_booked bigint, dials_per_set numeric, days_reported bigint,
  calls_attributed bigint, calls_pending bigint, calls_reported bigint, eligible_appointments bigint,
  no_shows bigint, no_show_rate numeric, dqs bigint, dq_rate numeric,
  cancellations bigint, cancellation_rate numeric, reschedules bigint,
  closes bigint, cash numeric
)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with people as (
    select r.id, r.name, r.active from reps r where r.role = 'setter'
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
      coalesce(sum(cash_collected), 0) cash
    from closer_calls_scored cs where report_date between p_from and p_to group by cs.setter_id
  )
  select p.id, p.name, p.active,
    coalesce(e.d, 0), coalesce(e.sb, 0), ratio(e.d, e.sb), coalesce(e.days, 0),
    coalesce(c.n, 0), coalesce(c.pend, 0), coalesce(c.rep, 0), coalesce(c.elig, 0),
    coalesce(c.ns, 0), ratio(c.ns, c.elig), coalesce(c.dq, 0), ratio(c.dq, c.rep),
    coalesce(c.canc, 0), ratio(c.canc, c.elig), coalesce(c.resch, 0),
    coalesce(c.cl, 0), coalesce(c.cash, 0)
  from people p
  left join e on e.rep_id = p.id
  left join c on c.sid is not distinct from p.id
  where p.active or e.rep_id is not null or c.sid is not null or p.id is null
  order by (p.id is null), p.name;
end $$;

create or replace function public.dash_closers(p_from date, p_to date)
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
  where r.role = 'closer' and (r.active or c.cid is not null)
  order by r.name;
end $$;

create or replace function public.dash_triagers(p_from date, p_to date)
returns table (
  triager_id uuid, triager_name text, active boolean,
  calls_on_calendar bigint, calls_held bigint, no_shows bigint, show_rate numeric,
  pushed_to_closer bigint, push_rate numeric, dqs bigint, dq_rate numeric, days_reported bigint
)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with t as (
    select rep_id, sum(te.calls_on_calendar)::bigint cal, sum(te.calls_held)::bigint held,
      sum(te.pushed_to_closer)::bigint push, sum(te.dq)::bigint dq, count(*) days
    from triager_eod te where report_date between p_from and p_to group by rep_id
  )
  select r.id, r.name, r.active,
    coalesce(t.cal, 0), coalesce(t.held, 0), coalesce(t.cal - t.held, 0), ratio(t.held, t.cal),
    coalesce(t.push, 0), ratio(t.push, t.held), coalesce(t.dq, 0), ratio(t.dq, t.held),
    coalesce(t.days, 0)
  from reps r left join t on t.rep_id = r.id
  where r.role = 'triager' and (r.active or t.rep_id is not null)
  order by r.name;
end $$;

-- Submitted / Missing for one day. Before the cut-off on the current day a rep
-- who has not reported yet shows as "Not yet" rather than Missing.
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
  select r.id, r.name, r.role,
    case when x.at is not null then 'Submitted'
         when p_date > public.team_today() then 'Not yet'
         when past_cutoff then 'Missing' else 'Not yet' end,
    x.at
  from reps r
  left join lateral (
    select case r.role
      when 'setter'  then (select e.updated_at from setter_eod e where e.rep_id = r.id and e.report_date = p_date)
      when 'triager' then (select e.updated_at from triager_eod e where e.rep_id = r.id and e.report_date = p_date)
      when 'closer'  then (select e.confirmed_at from closer_eod e where e.closer_id = r.id and e.report_date = p_date)
    end as at
  ) x on true
  where r.active and r.role <> 'manager' and r.created_at::date <= p_date
  order by (x.at is not null), r.role, r.name;
end $$;

grant execute on function public.dash_overview(date, date), public.dash_setters(date, date),
  public.dash_closers(date, date), public.dash_triagers(date, date),
  public.submission_status(date), public.team_today(), public.current_rep_id(),
  public.current_rep_role(), public.is_manager() to authenticated;
revoke execute on function public.dash_overview(date, date), public.dash_setters(date, date),
  public.dash_closers(date, date), public.dash_triagers(date, date),
  public.submission_status(date) from anon, public;
