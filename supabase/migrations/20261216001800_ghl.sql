-- GoHighLevel bookings flow into the app. A GHL workflow ("Appointment Status" trigger + the free
-- Webhook action) posts each appointment to /api/ghl?key=..., which hands the body to ghl_ingest().
--   * A new booking becomes a lead (and a pending call on the closer's list) when GHL says who booked
--     it. Otherwise it waits as "unclaimed" and the setter claims it in step 2 with one tap.
--   * The same GHL contact booking again is the same lead: the date moves, or the last call gets
--     "booked again" with the new date. Nothing is duplicated.
--   * Cancelled / no-show / showed are shown on the call as a hint. The closer still picks the outcome.
-- Additive only: new tables and functions, no changes to existing columns.

create table private.ghl_settings (
  id         boolean primary key default true check (id),
  secret     text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  updated_at timestamptz not null default now()
);
insert into private.ghl_settings default values;

create table public.ghl_bookings (
  appointment_id text primary key,
  contact_id     text,
  name           text not null,
  email          text,
  phone          text,
  closer_id      uuid references public.reps (id),
  closer_email   text,
  booker_id      uuid references public.reps (id),
  booker_email   text,
  source_text    text,
  source_id      uuid references public.lead_sources (id),
  starts_at      timestamptz,
  status         text not null default 'booked'
                 check (status in ('booked', 'confirmed', 'cancelled', 'no_show', 'showed', 'invalid')),
  lead_id        uuid references public.leads (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index ghl_bookings_contact_idx on public.ghl_bookings (contact_id);
create index ghl_bookings_lead_idx on public.ghl_bookings (lead_id);
create index ghl_bookings_unclaimed_idx on public.ghl_bookings (created_at) where lead_id is null;
create trigger ghl_bookings_touch before update on public.ghl_bookings
  for each row execute function public.touch_updated_at();

-- Every webhook received, kept 30 days, for the Admin page and for fixing mapping problems.
create table public.ghl_events (
  id          bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  appointment_id text,
  name        text,
  status      text,
  result      text not null,
  ok          boolean not null,
  body        jsonb not null
);
create index ghl_events_at_idx on public.ghl_events (received_at desc);

alter table public.ghl_bookings enable row level security;
alter table public.ghl_events enable row level security;
-- Anyone signed in may see bookings (setters claim them, closers see the GHL status). Only the
-- webhook (service role) and the claim function write them.
create policy ghl_bookings_read on public.ghl_bookings for select to authenticated using (true);
create policy ghl_events_read on public.ghl_events for select to authenticated using (public.is_manager());
revoke all on public.ghl_bookings, public.ghl_events from authenticated, anon;
grant select on public.ghl_bookings, public.ghl_events to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- First non-empty text among a few places a field can be in a GHL payload.
create function private.ghl_pick(p jsonb, paths text[]) returns text
language plpgsql immutable as $$
declare k text; v text;
begin
  foreach k in array paths loop
    v := nullif(trim(p #>> string_to_array(k, '.')), '');
    if v is not null then return v; end if;
  end loop;
  return null;
end $$;

create function private.ghl_status(s text) returns text
language sql immutable as $$
  select case
    when s is null then 'booked'
    when s ~* 'no.?show' then 'no_show'
    when s ~* 'cancel' then 'cancelled'
    when s ~* 'show' then 'showed'
    when s ~* 'invalid' then 'invalid'
    when s ~* 'confirm' then 'confirmed'
    else 'booked' end
$$;

-- GHL start times come with an offset (2026-12-17T10:00:00-05:00) or without one, in the calendar's
-- time zone. Anything that does not parse is left empty.
create function private.ghl_time(s text, tz text) returns timestamptz
language plpgsql stable as $$
begin
  if s is null then return null; end if;
  if s ~ '([+-]\d\d:?\d\d|Z)$' then return s::timestamptz; end if;
  return (s::timestamp) at time zone coalesce(tz, (select time_zone from public.settings));
exception when others then
  return null;
end $$;

-- The role a booker's lead counts under: phone setter first, then DM setter, then triager.
create function private.booker_role(p_rep uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when 'setter' = any(roles) then 'setter' when 'dm_setter' = any(roles) then 'dm_setter'
              when 'triager' = any(roles) then 'triager' end
  from reps where id = p_rep and active
$$;

-- Makes the lead for a booking, booked by p_rep on p_day. Returns the lead id.
create function private.ghl_make_lead(b public.ghl_bookings, p_rep uuid, p_role text, p_day date) returns uuid
language plpgsql security definer set search_path = public as $$
declare tz text := (select time_zone from settings); v_id uuid; v_date date;
begin
  v_date := greatest(coalesce((b.starts_at at time zone tz)::date, p_day), p_day);
  insert into leads (name, source_id, booked_by, booked_role, closer_id, booked_on, call_date, call_time)
  values (b.name, b.source_id, p_rep, p_role, b.closer_id, p_day, v_date,
          case when b.starts_at is not null then (b.starts_at at time zone tz)::time(0) end)
  returning id into v_id;
  update ghl_bookings set lead_id = v_id where appointment_id = b.appointment_id;
  return v_id;
end $$;

-- A new time for a lead that already exists: move the waiting call, or mark the last call
-- "booked again" with the new date.
create function private.ghl_move(p_lead uuid, p_at timestamptz) returns text
language plpgsql security definer set search_path = public as $$
declare
  tz text := (select time_zone from settings);
  v_date date := (p_at at time zone tz)::date;
  c closer_calls;
begin
  if p_at is null then return 'no start time'; end if;
  select * into c from closer_calls where lead_id = p_lead
  order by report_date desc, submitted_at desc limit 1;
  if c.id is null then return 'no call found'; end if;
  if c.outcome is null then
    if c.report_date = v_date then return 'same day'; end if;
    if c.follow_up_of is null then
      update leads set call_date = greatest(v_date, booked_on), call_time = (p_at at time zone tz)::time(0)
      where id = p_lead;
    else
      update closer_calls set next_call_date = greatest(v_date, report_date) where id = c.follow_up_of;
    end if;
    return 'call moved to ' || v_date;
  end if;
  if c.outcome in ('closed_won', 'disqualified') then return 'last call was ' || c.outcome || ', left alone'; end if;
  update closer_calls set next_call_date = greatest(v_date, c.report_date) where id = c.id;
  return 'booked again for ' || v_date;
end $$;

-- ---------------------------------------------------------------------------
-- The webhook
-- ---------------------------------------------------------------------------

create function public.ghl_ingest(p_key text, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_appt text; v_contact text; v_name text; v_status text; v_raw_status text; v_tz text;
  v_closer_email text; v_booker_email text; v_source text; v_start timestamptz;
  v_closer uuid; v_booker uuid; v_role text; v_src uuid;
  old_b ghl_bookings; b ghl_bookings; v_lead uuid; v_result text; v_ok boolean := true;
begin
  if p_key is null or p_key is distinct from (select secret from private.ghl_settings) then
    return jsonb_build_object('ok', false, 'error', 'bad key');
  end if;
  delete from ghl_events where received_at < now() - interval '30 days';

  v_appt := private.ghl_pick(p_body, array['customData.appointment_id', 'calendar.appointmentId',
    'calendar.appointment_id', 'appointment.id', 'appointment_id', 'calendar.id']);
  v_contact := private.ghl_pick(p_body, array['customData.contact_id', 'contact_id', 'contact.id', 'contactId']);
  v_name := coalesce(private.ghl_pick(p_body, array['customData.name', 'full_name', 'contact.name', 'name']),
    nullif(trim(concat_ws(' ', p_body ->> 'first_name', p_body ->> 'last_name')), ''));
  v_raw_status := private.ghl_pick(p_body, array['customData.status', 'calendar.appoinmentStatus',
    'calendar.appointmentStatus', 'calendar.status', 'appointment.status', 'appointment_status']);
  v_status := private.ghl_status(v_raw_status);
  v_tz := private.ghl_pick(p_body, array['calendar.selectedTimezone', 'location.timezone', 'timezone']);
  v_start := private.ghl_time(private.ghl_pick(p_body, array['customData.start_time', 'calendar.startTime',
    'appointment.startTime', 'appointment.start_time', 'start_time']), v_tz);
  v_closer_email := lower(private.ghl_pick(p_body, array['customData.closer_email', 'user.email',
    'calendar.assignedUser.email', 'appointment.user.email', 'assigned_user_email']));
  v_booker_email := lower(private.ghl_pick(p_body, array['customData.booked_by_email', 'calendar.created_by_email',
    'calendar.createdBy.email', 'booked_by_email']));
  v_source := private.ghl_pick(p_body, array['customData.source', 'contact_source', 'contact.source', 'source',
    'attributionSource.utmSource', 'contact.attributionSource.utmSource']);

  if v_appt is null or v_name is null then
    v_result := 'Skipped: no ' || case when v_appt is null then 'appointment id' else 'contact name' end || ' in the webhook.';
    insert into ghl_events (appointment_id, name, status, result, ok, body)
    values (v_appt, v_name, v_raw_status, v_result, false, p_body);
    return jsonb_build_object('ok', false, 'error', v_result);
  end if;

  select id into v_closer from reps where lower(email) = v_closer_email and 'closer' = any(roles) and active;
  select id into v_booker from reps where lower(email) = v_booker_email and active
    and roles && array['setter', 'dm_setter', 'triager'];
  v_role := private.booker_role(v_booker);
  select id into v_src from lead_sources where active and lower(name) = lower(v_source) limit 1;

  select * into old_b from ghl_bookings where appointment_id = v_appt;
  insert into ghl_bookings as g (appointment_id, contact_id, name, email, phone, closer_id, closer_email,
    booker_id, booker_email, source_text, source_id, starts_at, status)
  values (v_appt, v_contact, v_name,
    private.ghl_pick(p_body, array['email', 'contact.email']), private.ghl_pick(p_body, array['phone', 'contact.phone']),
    v_closer, v_closer_email, v_booker, v_booker_email, v_source, v_src, v_start, v_status)
  on conflict (appointment_id) do update set
    contact_id = coalesce(excluded.contact_id, g.contact_id), name = excluded.name,
    email = coalesce(excluded.email, g.email), phone = coalesce(excluded.phone, g.phone),
    closer_id = coalesce(excluded.closer_id, g.closer_id), closer_email = coalesce(excluded.closer_email, g.closer_email),
    booker_id = coalesce(g.booker_id, excluded.booker_id), booker_email = coalesce(g.booker_email, excluded.booker_email),
    source_text = coalesce(excluded.source_text, g.source_text), source_id = coalesce(excluded.source_id, g.source_id),
    starts_at = coalesce(excluded.starts_at, g.starts_at), status = excluded.status
  returning * into b;

  if b.lead_id is not null then
    -- A booking we already know: a new time moves the call.
    if v_start is not null and old_b.starts_at is distinct from v_start and v_status in ('booked', 'confirmed') then
      v_result := 'Rescheduled: ' || private.ghl_move(b.lead_id, v_start);
    else
      v_result := 'Status: ' || v_status;
    end if;
  elsif v_status in ('cancelled', 'invalid') then
    v_result := 'Cancelled before anyone claimed it.';
  else
    -- The same person booked before: same lead, new date.
    select g.lead_id into v_lead from ghl_bookings g
    where v_contact is not null and g.contact_id = v_contact and g.lead_id is not null and g.appointment_id <> v_appt
    order by g.created_at desc limit 1;
    -- Or a setter typed this lead in by hand already (same closer, same name, not linked yet).
    if v_lead is null then
      select l.id into v_lead from leads l
      where lower(trim(l.name)) = lower(trim(v_name)) and (b.closer_id is null or l.closer_id = b.closer_id)
        and l.booked_on >= public.team_today() - 14
        and not exists (select 1 from ghl_bookings g where g.lead_id = l.id)
      order by l.created_at desc limit 1;
      if v_lead is not null then
        update ghl_bookings set lead_id = v_lead where appointment_id = v_appt;
        v_result := 'Matched to the lead already added by hand.';
      end if;
    else
      update ghl_bookings set lead_id = v_lead where appointment_id = v_appt;
      v_result := 'Booked again: ' || private.ghl_move(v_lead, v_start);
    end if;
    if v_lead is null then
      if b.closer_id is null then
        v_result := 'Waiting: no closer in the app has the GHL email ' || coalesce(v_closer_email, '(none sent)') || '.';
        v_ok := false;
      elsif v_role is null then
        v_result := 'Unclaimed: the setter claims it in step 2'
          || case when v_booker_email is not null then ' (no rep has the email ' || v_booker_email || ')' else '' end || '.';
      else
        perform private.ghl_make_lead(b, v_booker, v_role, public.team_today());
        v_result := 'Lead created for ' || (select name from reps where id = v_booker) || '.';
      end if;
    end if;
  end if;

  insert into ghl_events (appointment_id, name, status, result, ok, body)
  values (v_appt, v_name, v_raw_status, v_result, v_ok, p_body);
  return jsonb_build_object('ok', true, 'result', v_result);
exception when others then
  insert into ghl_events (appointment_id, name, status, result, ok, body)
  values (v_appt, v_name, v_raw_status, 'Error: ' || sqlerrm, false, p_body);
  return jsonb_build_object('ok', false, 'error', sqlerrm);
end $$;

-- A setter, DM setter or triager says "this booking is mine" in step 2.
create function public.ghl_claim(p_appt text, p_role text, p_day date) returns uuid
language plpgsql security definer set search_path = public as $$
declare b ghl_bookings; me uuid := public.current_rep_id();
begin
  if me is null or not exists (select 1 from reps where id = me and p_role = any(roles) and active)
     or p_role not in ('setter', 'dm_setter', 'triager') then
    raise exception 'Only the person who booked the call can claim it' using errcode = '42501';
  end if;
  if p_day > public.team_today() then raise exception 'Booked date cannot be in the future'; end if;
  select * into b from ghl_bookings where appointment_id = p_appt for update;
  if b.appointment_id is null then raise exception 'That booking is not in the app'; end if;
  if b.lead_id is not null then raise exception 'Someone already claimed this booking'; end if;
  if b.closer_id is null then raise exception 'This booking has no closer in the app yet. Ask a manager.'; end if;
  if b.status in ('cancelled', 'invalid') then raise exception 'This booking was cancelled in GHL'; end if;
  return private.ghl_make_lead(b, me, p_role, p_day);
end $$;

-- A setter adding a lead by hand that is already waiting as a GHL booking: link the two, so the
-- booking is no longer offered as unclaimed.
create function private.leads_ghl_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update ghl_bookings g set lead_id = new.id
  where g.appointment_id = (
    select appointment_id from ghl_bookings
    where lead_id is null and closer_id = new.closer_id and lower(trim(name)) = lower(trim(new.name))
      and status not in ('cancelled', 'invalid')
    order by created_at desc limit 1);
  return null;
end $$;
create trigger leads_ghl_link after insert on public.leads
  for each row execute function private.leads_ghl_link();

-- Manager-only: the webhook link to paste in GHL, and making a new one.
create function public.ghl_secret(p_new boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  perform public.require_manager();
  if p_new then
    update private.ghl_settings set secret = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), updated_at = now()
    returning secret into v;
  else
    select secret into v from private.ghl_settings;
  end if;
  return v;
end $$;

revoke execute on function private.ghl_pick(jsonb, text[]), private.ghl_status(text), private.ghl_time(text, text),
  private.booker_role(uuid), private.ghl_make_lead(public.ghl_bookings, uuid, text, date),
  private.ghl_move(uuid, timestamptz), private.leads_ghl_link() from public, anon, authenticated;
revoke execute on function public.ghl_ingest(text, jsonb) from public, anon, authenticated;
grant execute on function public.ghl_ingest(text, jsonb) to service_role;
revoke execute on function public.ghl_claim(text, text, date), public.ghl_secret(boolean) from public, anon;
grant execute on function public.ghl_claim(text, text, date), public.ghl_secret(boolean) to authenticated;
