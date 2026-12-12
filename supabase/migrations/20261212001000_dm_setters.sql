-- DM setters: a new role with its own end-of-day report (WhatsApp / Instagram) and the same
-- second step as phone setters: one lead for every call they booked.

alter table public.reps drop constraint reps_roles_valid;
alter table public.reps add constraint reps_roles_valid check (
  cardinality(roles) > 0 and roles <@ array['setter', 'dm_setter', 'triager', 'closer', 'manager']::text[]);

alter table public.leads drop constraint leads_booked_role_check;
alter table public.leads add constraint leads_booked_role_check check (booked_role in ('setter', 'dm_setter', 'triager'));

create table public.dm_setter_eod (
  id             uuid primary key default gen_random_uuid(),
  rep_id         uuid not null references public.reps (id),
  report_date    date not null,
  new_messages   integer not null check (new_messages >= 0),
  follow_ups     integer not null check (follow_ups >= 0),
  quality_convos integer not null check (quality_convos >= 0),
  links_sent     integer not null check (links_sent >= 0),
  calls_booked   integer not null check (calls_booked >= 0),
  submitted_at   timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (rep_id, report_date)
);
create trigger dm_setter_eod_touch before update on public.dm_setter_eod
  for each row execute function public.touch_updated_at();
create trigger dm_setter_eod_date before insert or update on public.dm_setter_eod
  for each row execute function public.check_report_date();
create trigger dm_setter_eod_history after update or delete on public.dm_setter_eod
  for each row execute function public.log_edit();

alter table public.dm_setter_eod enable row level security;
create policy dm_setter_eod_read on public.dm_setter_eod for select to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager());
create policy dm_setter_eod_insert on public.dm_setter_eod for insert to authenticated
  with check ((rep_id = public.current_rep_id() and public.has_role('dm_setter')) or public.is_manager());
create policy dm_setter_eod_update on public.dm_setter_eod for update to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager())
  with check (rep_id = public.current_rep_id() or public.is_manager());
create policy dm_setter_eod_delete on public.dm_setter_eod for delete to authenticated
  using (public.is_manager());
grant select, insert, update, delete on public.dm_setter_eod to authenticated;

-- A DM setter's lead puts them on the call as the setter responsible.
create or replace function public.leads_sync_call() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id)
    values (new.closer_id, new.call_date, new.name,
            case when new.booked_role in ('setter', 'dm_setter') then new.booked_by end,
            case when new.booked_role = 'triager' then new.booked_by end,
            new.id);
  else
    update public.closer_calls
    set prospect_name = new.name
    where lead_id = new.id and prospect_name is distinct from new.name;
    update public.closer_calls
    set closer_id = new.closer_id, report_date = new.call_date
    where lead_id = new.id and follow_up_of is null and outcome is null
      and (closer_id, report_date) is distinct from (new.closer_id, new.call_date);
  end if;
  return new;
end $$;

create or replace function public.closer_calls_rules() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.outcome is distinct from 'closed_won' then
    new.cash_collected := null;
  end if;
  if new.setter_id is not null and not exists (
       select 1 from public.reps where id = new.setter_id and roles && array['setter', 'dm_setter']) then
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
  -- A DQ says why; a follow-up says when; a reschedule may say when.
  if new.outcome = 'disqualified' then
    if new.dq_reason_id is null then
      raise exception 'Pick the reason this lead was disqualified';
    end if;
  else
    new.dq_reason_id := null;
  end if;
  if new.outcome = 'follow_up_scheduled' and new.next_call_date is null then
    raise exception 'Enter the date the follow-up is scheduled for';
  end if;
  if new.outcome is null or new.outcome not in ('follow_up_scheduled', 'rescheduled') then
    new.next_call_date := null;
  end if;
  if new.next_call_date is not null and new.next_call_date < new.report_date then
    raise exception 'The next call date cannot be before this call';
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
    if new.lead_id is distinct from old.lead_id then
      raise exception 'Only a manager can change the lead on a call' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- DM setters show on the submitted / missing list and in the Discord alerts.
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
      when 'dm_setter' then (select e.updated_at from dm_setter_eod e where e.rep_id = r.id and e.report_date = p_date)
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
    and rl.role in ('setter', 'triager', 'dm_setter')
    and (r.created_at at time zone (select time_zone from settings))::date <= p_date
    and not (rl.role = 'setter' and exists (
      select 1 from setter_eod e where e.rep_id = r.id and e.report_date = p_date))
    and not (rl.role = 'dm_setter' and exists (
      select 1 from dm_setter_eod e where e.rep_id = r.id and e.report_date = p_date))
    and not (rl.role = 'triager' and exists (
      select 1 from triager_eod e where e.rep_id = r.id and e.report_date = p_date))
  order by r.name, rl.role
$$;

-- Per-day DM setter numbers for the performance page (p_rep null = all DM setters).
create function public.perf_dm_daily(p_rep uuid, p_from date, p_to date)
returns table (day date, new_messages bigint, follow_ups bigint, quality_convos bigint, links_sent bigint,
  calls_reported bigint, calls_booked bigint)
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
  with e as (
    select report_date, sum(new_messages) nm, sum(follow_ups) fu, sum(quality_convos) qc, sum(links_sent) ls, sum(calls_booked) cb
    from dm_setter_eod where (p_rep is null or rep_id = p_rep) and report_date between p_from and p_to group by 1),
  l as (
    select booked_on, count(*) n from leads
    where booked_role = 'dm_setter' and (p_rep is null or booked_by = p_rep) and booked_on between p_from and p_to group by 1)
  select d::date, coalesce(e.nm, 0)::bigint, coalesce(e.fu, 0)::bigint, coalesce(e.qc, 0)::bigint, coalesce(e.ls, 0)::bigint,
    coalesce(e.cb, 0)::bigint, coalesce(l.n, 0)::bigint
  from generate_series(p_from, p_to, interval '1 day') d
  left join e on e.report_date = d::date
  left join l on l.booked_on = d::date
  order by 1;
end $$;
revoke execute on function public.perf_dm_daily(uuid, date, date) from public, anon;
grant execute on function public.perf_dm_daily(uuid, date, date) to authenticated;

-- Tracker: for every person and role, whether the EOD (or the closer's EOC) was filed each day.
-- Days before settings.leads_since (the day the team started on this version) are left out.
create function public.submission_tracker(p_from date, p_to date)
returns table (rep_id uuid, rep_name text, role text, day date, status text)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  if p_to - p_from > 62 then
    raise exception 'Pick a range of two months or less';
  end if;
  return query
  select s.rep_id, s.rep_name, s.role, d::date, s.status
  from generate_series(greatest(p_from, (select leads_since from settings)), p_to, interval '1 day') d
  cross join lateral public.submission_status(d::date) s
  order by s.role, s.rep_name, d;
end $$;
revoke execute on function public.submission_tracker(date, date) from public, anon;
grant execute on function public.submission_tracker(date, date) to authenticated;
