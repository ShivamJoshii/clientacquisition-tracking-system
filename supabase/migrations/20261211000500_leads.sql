-- Leads: every call booked into a closer's calendar is a record, entered by the setter or
-- triager who booked it. Booking a lead puts a pending call on the closer's list for the call
-- date, so closers only record what happened. Booked counts on EODs are counted from leads.

-- ---------------------------------------------------------------------------
-- Pick lists managers can edit
-- ---------------------------------------------------------------------------

create table public.lead_sources (
  id     uuid primary key default gen_random_uuid(),
  name   text not null check (length(trim(name)) > 0),
  active boolean not null default true,
  sort   integer not null default 0
);
create unique index lead_sources_name_key on public.lead_sources (lower(name));
insert into public.lead_sources (name, sort) values
  ('Webinar', 1), ('Meta ads', 2), ('Organic', 3), ('Referral', 4), ('Other', 99);

create table public.dq_reasons (
  id     uuid primary key default gen_random_uuid(),
  name   text not null check (length(trim(name)) > 0),
  active boolean not null default true,
  sort   integer not null default 0
);
create unique index dq_reasons_name_key on public.dq_reasons (lower(name));
insert into public.dq_reasons (name, sort) values
  ('No money', 1), ('Not the decision maker', 2), ('Wrong fit', 3), ('Other', 99);

-- From this date on, "sets booked" and "pushed to closer" are counted from leads.
alter table public.settings add column leads_since date;
update public.settings set leads_since = (now() at time zone time_zone)::date where id;
alter table public.settings alter column leads_since set not null;

-- ---------------------------------------------------------------------------
-- Leads
-- ---------------------------------------------------------------------------

create table public.leads (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) > 0),
  source_id   uuid not null references public.lead_sources (id),
  intent      text not null check (intent in ('high', 'medium', 'low')),
  finances    text not null check (length(trim(finances)) > 0),
  notes       text,
  booked_by   uuid not null references public.reps (id),
  booked_role text not null check (booked_role in ('setter', 'triager')),
  closer_id   uuid not null references public.reps (id),
  booked_on   date not null,
  call_date   date not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (call_date >= booked_on)
);
create index leads_booked_idx on public.leads (booked_by, booked_on);
create index leads_closer_idx on public.leads (closer_id, call_date);
create index leads_source_idx on public.leads (source_id);

alter table public.closer_calls add column lead_id uuid references public.leads (id);
alter table public.closer_calls add column dq_reason_id uuid references public.dq_reasons (id);
alter table public.closer_calls add column next_call_date date;
-- The pending call created when this call ended in a follow-up or reschedule.
alter table public.closer_calls add column follow_up_of uuid unique references public.closer_calls (id) on delete set null;
create index closer_calls_lead_idx on public.closer_calls (lead_id);

create trigger leads_touch before update on public.leads
  for each row execute function public.touch_updated_at();
create trigger leads_history after update or delete on public.leads
  for each row execute function public.log_edit();

create or replace function public.leads_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.booked_on > public.team_today() then
    raise exception 'Booked date cannot be in the future';
  end if;
  if not exists (select 1 from public.reps where id = new.booked_by and new.booked_role = any(roles)) then
    raise exception 'The person booking must have the % role', new.booked_role;
  end if;
  if not exists (select 1 from public.reps where id = new.closer_id and 'closer' = any(roles)) then
    raise exception 'Pick a closer for this lead';
  end if;
  if tg_op = 'UPDATE' then
    if auth.uid() is not null and not public.is_manager()
       and (new.booked_by is distinct from old.booked_by or new.booked_role is distinct from old.booked_role
            or new.booked_on is distinct from old.booked_on) then
      raise exception 'Only a manager can change who booked a lead or when' using errcode = '42501';
    end if;
    if (new.closer_id is distinct from old.closer_id or new.call_date is distinct from old.call_date)
       and exists (select 1 from public.closer_calls
                   where lead_id = new.id and follow_up_of is null and outcome is not null) then
      raise exception 'This call already has an outcome, so its closer and date cannot change';
    end if;
  end if;
  return new;
end $$;
create trigger leads_rules before insert or update on public.leads
  for each row execute function public.leads_rules();

-- Booking a lead puts a pending call on the closer's list. Later edits keep it in step.
create or replace function public.leads_sync_call() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id)
    values (new.closer_id, new.call_date, new.name,
            case when new.booked_role = 'setter' then new.booked_by end,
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
create trigger leads_sync_call after insert or update on public.leads
  for each row execute function public.leads_sync_call();

-- A lead can be removed only while nothing has been reported on it.
create or replace function public.leads_before_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.closer_calls where lead_id = old.id and outcome is not null) then
    raise exception 'This lead already has a call outcome, so it cannot be deleted';
  end if;
  delete from public.closer_calls where lead_id = old.id;
  return old;
end $$;
create trigger leads_before_delete before delete on public.leads
  for each row execute function public.leads_before_delete();

-- ---------------------------------------------------------------------------
-- Booked counts on EODs come from leads (from settings.leads_since onward)
-- ---------------------------------------------------------------------------

do $$
declare c text;
begin
  select conname into c from pg_constraint
  where conrelid = 'public.triager_eod'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%pushed_to_closer + dq%';
  if c is not null then execute format('alter table public.triager_eod drop constraint %I', c); end if;
end $$;

alter table public.setter_eod alter column sets_booked set default 0;
alter table public.triager_eod alter column pushed_to_closer set default 0;

create or replace function public.eod_count_leads() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if new.report_date >= (select leads_since from public.settings) then
    select count(*) into n from public.leads
    where booked_by = new.rep_id and booked_on = new.report_date and booked_role = tg_argv[0];
    if tg_argv[0] = 'setter' then new.sets_booked := n; else new.pushed_to_closer := n; end if;
  end if;
  return new;
end $$;
create trigger setter_eod_count_leads before insert or update on public.setter_eod
  for each row execute function public.eod_count_leads('setter');
create trigger triager_eod_count_leads before insert or update on public.triager_eod
  for each row execute function public.eod_count_leads('triager');

-- A lead added, moved or removed after the EOD was submitted refreshes that EOD's count.
create or replace function public.leads_refresh_eod() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select o.booked_by, o.booked_on from (select old.*) o where tg_op in ('UPDATE', 'DELETE')
    union
    select n.booked_by, n.booked_on from (select new.*) n where tg_op in ('INSERT', 'UPDATE')
  loop
    update public.setter_eod set sets_booked = sets_booked
      where rep_id = r.booked_by and report_date = r.booked_on;
    update public.triager_eod set pushed_to_closer = pushed_to_closer
      where rep_id = r.booked_by and report_date = r.booked_on;
  end loop;
  return null;
end $$;
create trigger leads_refresh_eod after insert or delete or update of booked_by, booked_on, booked_role
  on public.leads for each row execute function public.leads_refresh_eod();

-- ---------------------------------------------------------------------------
-- Closer calls: DQ reason, follow-up date, and pending calls on future dates
-- ---------------------------------------------------------------------------

-- A pending call may sit on a future date (it is booked); an outcome cannot be reported early.
create or replace function public.check_call_date() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.outcome is not null and new.report_date > public.team_today() then
    raise exception 'This call is booked for a later date, so it cannot have an outcome yet';
  end if;
  return new;
end $$;
drop trigger closer_calls_date on public.closer_calls;
create trigger closer_calls_date before insert or update on public.closer_calls
  for each row execute function public.check_call_date();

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

-- A follow-up or reschedule with a date puts the next pending call on the closer's list.
create or replace function public.closer_calls_next() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.next_call_date is not null then
    update public.closer_calls set report_date = new.next_call_date
      where follow_up_of = new.id and outcome is null and report_date <> new.next_call_date;
    if not exists (select 1 from public.closer_calls where follow_up_of = new.id) then
      insert into public.closer_calls
        (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, follow_up_of)
      values (new.closer_id, new.next_call_date, new.prospect_name, new.setter_id, new.triager_id,
              new.lead_id, new.id);
    end if;
  elsif tg_op = 'UPDATE' and old.next_call_date is not null then
    delete from public.closer_calls where follow_up_of = new.id and outcome is null;
  end if;
  return null;
end $$;
create trigger closer_calls_next after insert or update of outcome, next_call_date on public.closer_calls
  for each row execute function public.closer_calls_next();

-- ---------------------------------------------------------------------------
-- Access rules
-- ---------------------------------------------------------------------------

alter table public.lead_sources enable row level security;
alter table public.dq_reasons   enable row level security;
alter table public.leads        enable row level security;

create policy lead_sources_read on public.lead_sources for select to authenticated
  using (public.current_rep_id() is not null);
create policy lead_sources_insert on public.lead_sources for insert to authenticated
  with check (public.is_manager());
create policy lead_sources_update on public.lead_sources for update to authenticated
  using (public.is_manager()) with check (public.is_manager());
create policy dq_reasons_read on public.dq_reasons for select to authenticated
  using (public.current_rep_id() is not null);
create policy dq_reasons_insert on public.dq_reasons for insert to authenticated
  with check (public.is_manager());
create policy dq_reasons_update on public.dq_reasons for update to authenticated
  using (public.is_manager()) with check (public.is_manager());

-- Closers see a lead when one of its calls is theirs (checked without recursing into policies).
create or replace function public.has_call_on_lead(p_lead uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.closer_calls
                 where lead_id = p_lead and closer_id = public.current_rep_id())
$$;

create policy leads_read on public.leads for select to authenticated
  using (booked_by = public.current_rep_id() or closer_id = public.current_rep_id()
         or public.has_call_on_lead(id) or public.is_manager());
create policy leads_insert on public.leads for insert to authenticated
  with check ((booked_by = public.current_rep_id() and public.has_role(booked_role)) or public.is_manager());
create policy leads_update on public.leads for update to authenticated
  using (booked_by = public.current_rep_id() or public.is_manager())
  with check (booked_by = public.current_rep_id() or public.is_manager());
create policy leads_delete on public.leads for delete to authenticated
  using (booked_by = public.current_rep_id() or public.is_manager());

grant select, insert, update on public.lead_sources, public.dq_reasons to authenticated;
grant select, insert, update, delete on public.leads to authenticated;
revoke all on public.lead_sources, public.dq_reasons, public.leads from anon;

revoke execute on function public.leads_rules(), public.leads_sync_call(), public.leads_before_delete(),
  public.eod_count_leads(), public.leads_refresh_eod(), public.check_call_date(),
  public.closer_calls_next() from public, anon, authenticated;
revoke execute on function public.has_call_on_lead(uuid) from public, anon;
grant execute on function public.has_call_on_lead(uuid) to authenticated;

-- The scored view picks up the new call columns.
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
