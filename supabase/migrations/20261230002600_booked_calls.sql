-- Reps pick a booked call from a list instead of typing the name.
--
-- booked_calls holds the appointments on each rep's GoHighLevel calendar. It is filled from
-- outside with the service key; reps only read their own. A call reported here remembers which
-- booking it was (booking_id), so its result can go back to the right contact and appointment.
-- GHL moves an appointment instead of making a new one, so one booking can have several calls:
-- booked_for keeps the start time a result was given for, and a moved booking opens again.
-- Additive only: one table, two columns on each call table, new functions and triggers.

create table public.booked_calls (
  booking_id    text primary key,               -- GHL appointment id
  contact_id    text not null,                  -- GHL contact id
  kind          text not null check (kind in ('closer', 'triage')),
  rep_id        uuid not null references public.reps (id),
  prospect_name text not null check (length(trim(prospect_name)) between 1 and 200),
  email         text,
  starts_at     timestamptz not null,
  status        text not null default 'confirmed',  -- as GHL has it
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index booked_calls_rep_idx on public.booked_calls (rep_id, kind, starts_at);
create trigger booked_calls_touch before update on public.booked_calls
  for each row execute function public.touch_updated_at();

alter table public.booked_calls enable row level security;
create policy booked_calls_read on public.booked_calls for select to authenticated
  using (rep_id = public.current_rep_id() or public.is_manager());
revoke all on public.booked_calls from anon, authenticated;
grant select on public.booked_calls to authenticated;
grant select, insert, update, delete on public.booked_calls to service_role;

alter table public.closer_calls
  add column booking_id text references public.booked_calls (booking_id) on delete set null,
  add column booked_for timestamptz;
alter table public.triage_calls
  add column booking_id text references public.booked_calls (booking_id) on delete set null,
  add column booked_for timestamptz;
-- One report per booking and start time.
create unique index closer_calls_booking_idx on public.closer_calls (booking_id, booked_for);
create unique index triage_calls_booking_idx on public.triage_calls (booking_id, booked_for);

-- A booking still waiting for a result at its current start time.
create function private.booking_open(b public.booked_calls) returns boolean
language sql stable security definer set search_path = public as $$
  select lower(b.status) not in ('cancelled', 'invalid', 'deleted')
    and not exists (select 1 from closer_calls c where c.booking_id = b.booking_id and c.booked_for = b.starts_at and c.outcome is not null)
    and not exists (select 1 from triage_calls t where t.booking_id = b.booking_id and t.booked_for = b.starts_at)
$$;

-- Ties a call to its booking. Picked from the list: checked. Typed by hand: linked when exactly
-- one open booking of that rep has the same name within a day.
create function private.link_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  k text := case tg_table_name when 'triage_calls' then 'triage' else 'closer' end;
  who uuid := (case k when 'triage' then to_jsonb(new) ->> 'triager_id' else to_jsonb(new) ->> 'closer_id' end)::uuid;
  tz text := (select time_zone from settings);
  b booked_calls;
  ids text[];
begin
  if new.booking_id is null then
    select array_agg(x.booking_id) into ids from booked_calls x
    where x.rep_id = who and x.kind = k and lower(trim(x.prospect_name)) = lower(trim(new.prospect_name))
      and abs((x.starts_at at time zone tz)::date - new.report_date) <= 1 and private.booking_open(x)
      and not exists (select 1 from closer_calls c where c.booking_id = x.booking_id and c.booked_for = x.starts_at and c.id <> new.id);
    if cardinality(ids) = 1 then new.booking_id := ids[1]; else return new; end if;
    select * into b from booked_calls where booking_id = new.booking_id;
    new.booked_for := b.starts_at;
    return new;
  end if;
  if tg_op = 'INSERT' or new.booking_id is distinct from old.booking_id then
    select * into b from booked_calls where booking_id = new.booking_id;
    if b.booking_id is null then raise exception 'That booked call is no longer on the list'; end if;
    if b.kind <> k or b.rep_id <> who then
      raise exception 'That booked call belongs to someone else' using errcode = '42501';
    end if;
    new.booked_for := b.starts_at;
  elsif new.outcome is not null and old.outcome is null then
    -- The booking may have moved while this call was waiting for its result.
    select starts_at into new.booked_for from booked_calls where booking_id = new.booking_id;
  else
    new.booked_for := old.booked_for;
  end if;
  return new;
end $$;
create trigger closer_calls_booking before insert or update on public.closer_calls
  for each row execute function private.link_booking();
create trigger triage_calls_booking before insert or update on public.triage_calls
  for each row execute function private.link_booking();

-- The signed-in rep's list: the last two weeks still without a result, and the week ahead.
create function public.my_booked_calls(p_kind text)
returns table (booking_id text, prospect_name text, email text, starts_at timestamptz, day date)
language sql stable security definer set search_path = public as $$
  select b.booking_id, b.prospect_name, b.email, b.starts_at, (b.starts_at at time zone s.time_zone)::date
  from booked_calls b cross join settings s
  where b.rep_id = public.current_rep_id() and b.kind = p_kind
    and (b.starts_at at time zone s.time_zone)::date between public.team_today() - 14 and public.team_today() + 7
    and private.booking_open(b)
  order by b.starts_at
$$;

revoke execute on function private.booking_open(public.booked_calls), private.link_booking() from public, anon, authenticated;
revoke execute on function public.my_booked_calls(text) from public, anon;
grant execute on function public.my_booked_calls(text) to authenticated;
