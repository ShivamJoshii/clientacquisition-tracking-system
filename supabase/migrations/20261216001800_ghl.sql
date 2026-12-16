-- GoHighLevel sync. The team works in this app; what closers record here is written into GHL.
--
-- In (quiet): a GHL workflow ("Appointment Status" trigger + the free Webhook action) posts each
--   appointment to /api/ghl?key=... so the app learns the person's GHL contact and appointment ids.
--   Nothing is created or changed for reps: a booking is only linked to the lead a setter typed in
--   (same closer, same name), or to the earlier lead of the same GHL contact.
-- Out: when a closer saves an outcome, the call is queued in ghl_outbox. The app server sends it
--   with the GHL API (Private Integration token): the appointment status (showed / no-show /
--   cancelled) and a note on the contact. No tags, no stage moves.
-- Additive only: new tables, functions and triggers. No existing column changes.

create table private.ghl_settings (
  id           boolean primary key default true check (id),
  secret       text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  token        text,              -- GHL Private Integration token; never readable by signed-in users
  write_status boolean not null default true,  -- also set the appointment status, not only the note
  updated_at   timestamptz not null default now()
);
insert into private.ghl_settings default values;

create table public.ghl_bookings (
  appointment_id text primary key,
  contact_id     text,
  name           text not null,
  closer_id      uuid references public.reps (id),
  closer_email   text,
  starts_at      timestamptz,
  status         text,
  lead_id        uuid references public.leads (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index ghl_bookings_contact_idx on public.ghl_bookings (contact_id);
create index ghl_bookings_lead_idx on public.ghl_bookings (lead_id);
create index ghl_bookings_name_idx on public.ghl_bookings (lower(trim(name)));
create trigger ghl_bookings_touch before update on public.ghl_bookings
  for each row execute function public.touch_updated_at();

-- What came in from GHL, kept 30 days, for the Admin page.
create table public.ghl_events (
  id             bigint generated always as identity primary key,
  received_at    timestamptz not null default now(),
  appointment_id text,
  name           text,
  status         text,
  result         text not null,
  ok             boolean not null,
  body           jsonb not null
);
create index ghl_events_at_idx on public.ghl_events (received_at desc);

-- What goes out to GHL: one row per call, re-queued when its outcome or next date changes.
create table public.ghl_outbox (
  call_id     uuid primary key references public.closer_calls (id) on delete cascade,
  state       text not null default 'pending' check (state in ('pending', 'sent', 'skipped', 'failed')),
  attempts    integer not null default 0,
  result      text,
  queued_at   timestamptz not null default now(),
  sent_at     timestamptz
);
create index ghl_outbox_pending_idx on public.ghl_outbox (queued_at) where state in ('pending', 'failed');

alter table public.ghl_bookings enable row level security;
alter table public.ghl_events enable row level security;
alter table public.ghl_outbox enable row level security;
create policy ghl_bookings_read on public.ghl_bookings for select to authenticated using (public.is_manager());
create policy ghl_events_read on public.ghl_events for select to authenticated using (public.is_manager());
create policy ghl_outbox_read on public.ghl_outbox for select to authenticated using (public.is_manager());
revoke all on public.ghl_bookings, public.ghl_events, public.ghl_outbox from authenticated, anon;
grant select on public.ghl_bookings, public.ghl_events, public.ghl_outbox to authenticated;

-- ---------------------------------------------------------------------------
-- In: link GHL bookings to leads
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

-- GHL start times come with an offset or without one (then in the calendar's time zone).
create function private.ghl_time(s text, tz text) returns timestamptz
language plpgsql stable as $$
begin
  if s is null then return null; end if;
  if s ~ '([+-]\d\d:?\d\d|Z)$' then return s::timestamptz; end if;
  return (s::timestamp) at time zone coalesce(tz, (select time_zone from public.settings));
exception when others then
  return null;
end $$;

create function public.ghl_ingest(p_key text, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_appt text; v_contact text; v_name text; v_status text; v_email text; v_start timestamptz;
  v_closer uuid; b ghl_bookings; v_lead uuid; v_result text;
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
  v_status := private.ghl_pick(p_body, array['customData.status', 'calendar.appoinmentStatus',
    'calendar.appointmentStatus', 'calendar.status', 'appointment.status', 'appointment_status']);
  v_start := private.ghl_time(private.ghl_pick(p_body, array['customData.start_time', 'calendar.startTime',
    'appointment.startTime', 'start_time']),
    private.ghl_pick(p_body, array['calendar.selectedTimezone', 'location.timezone', 'timezone']));
  v_email := lower(private.ghl_pick(p_body, array['customData.closer_email', 'user.email',
    'calendar.assignedUser.email', 'appointment.user.email']));

  if v_appt is null or v_contact is null or v_name is null then
    v_result := 'Skipped: no ' || case when v_appt is null then 'appointment id' when v_contact is null then 'contact id'
      else 'contact name' end || ' in the webhook.';
    insert into ghl_events (appointment_id, name, status, result, ok, body) values (v_appt, v_name, v_status, v_result, false, p_body);
    return jsonb_build_object('ok', false, 'error', v_result);
  end if;

  select id into v_closer from reps where lower(email) = v_email and 'closer' = any(roles);

  insert into ghl_bookings as g (appointment_id, contact_id, name, closer_id, closer_email, starts_at, status)
  values (v_appt, v_contact, v_name, v_closer, v_email, v_start, v_status)
  on conflict (appointment_id) do update set
    contact_id = excluded.contact_id, name = excluded.name,
    closer_id = coalesce(excluded.closer_id, g.closer_id), closer_email = coalesce(excluded.closer_email, g.closer_email),
    starts_at = coalesce(excluded.starts_at, g.starts_at), status = coalesce(excluded.status, g.status)
  returning * into b;

  if b.lead_id is not null then
    v_result := 'Linked to ' || (select name from leads where id = b.lead_id) || '.';
  else
    -- The same person booked before: same lead.
    select g.lead_id into v_lead from ghl_bookings g
    where g.contact_id = v_contact and g.lead_id is not null and g.appointment_id <> v_appt
    order by g.created_at desc limit 1;
    -- Or the lead a setter typed in: same name and closer, not linked to another GHL contact.
    if v_lead is null then
      select l.id into v_lead from leads l
      where lower(trim(l.name)) = lower(trim(v_name)) and (v_closer is null or l.closer_id = v_closer)
        and l.booked_on >= public.team_today() - 30
        and not exists (select 1 from ghl_bookings g where g.lead_id = l.id and g.contact_id <> v_contact)
      order by l.created_at desc limit 1;
    end if;
    if v_lead is not null then
      update ghl_bookings set lead_id = v_lead where appointment_id = v_appt;
      v_result := 'Linked to ' || (select name from leads where id = v_lead) || '.';
    else
      v_result := 'Saved. It links when a setter adds this lead with the same name'
        || case when v_closer is null then ' (no closer in the app has the GHL email ' || coalesce(v_email, 'none sent') || ')' else '' end || '.';
    end if;
  end if;

  insert into ghl_events (appointment_id, name, status, result, ok, body)
  values (v_appt, v_name, v_status, v_result, v_closer is not null, p_body);
  return jsonb_build_object('ok', true, 'result', v_result);
exception when others then
  insert into ghl_events (appointment_id, name, status, result, ok, body)
  values (v_appt, v_name, v_status, 'Error: ' || sqlerrm, false, p_body);
  return jsonb_build_object('ok', false, 'error', sqlerrm);
end $$;

-- A lead typed in after the GHL booking arrived: link them.
create function private.leads_ghl_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update ghl_bookings g set lead_id = new.id
  where g.lead_id is null and lower(trim(g.name)) = lower(trim(new.name))
    and (g.closer_id is null or g.closer_id = new.closer_id)
    and g.created_at >= now() - interval '30 days';
  return null;
end $$;
create trigger leads_ghl_link after insert on public.leads
  for each row execute function private.leads_ghl_link();

-- ---------------------------------------------------------------------------
-- Out: queue outcomes for GHL
-- ---------------------------------------------------------------------------

-- The GHL contact and appointment for a call: through its lead, or (for a call a closer typed in)
-- a booking with the same name and closer. The appointment is the booking nearest the call's date.
create function private.ghl_target(c public.closer_calls, out contact_id text, out appointment_id text)
language sql stable security definer set search_path = public as $$
  select g.contact_id, g.appointment_id
  from ghl_bookings g
  where (c.lead_id is not null and g.lead_id = c.lead_id)
     or (g.closer_id = c.closer_id and lower(trim(g.name)) = lower(trim(c.prospect_name)))
  order by (c.lead_id is not null and g.lead_id = c.lead_id) desc,
           abs(coalesce((g.starts_at at time zone (select time_zone from settings))::date, c.report_date) - c.report_date),
           g.created_at desc
  limit 1
$$;

create function private.closer_calls_ghl() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.outcome is null or (select token from private.ghl_settings) is null then return null; end if;
  if tg_op = 'UPDATE' and new.outcome is not distinct from old.outcome
     and new.next_call_date is not distinct from old.next_call_date then
    return null;
  end if;
  insert into ghl_outbox (call_id) values (new.id)
  on conflict (call_id) do update set state = 'pending', attempts = 0, result = null, queued_at = now(), sent_at = null;
  return null;
end $$;
create trigger closer_calls_ghl after insert or update of outcome, next_call_date on public.closer_calls
  for each row execute function private.closer_calls_ghl();

-- For the app server (service key only): the token and the calls waiting to go out, ready to send.
create function public.ghl_outbox_next(p_limit integer default 20)
returns table (call_id uuid, token text, contact_id text, appointment_id text, appointment_status text, note text)
language plpgsql security definer set search_path = public as $$
declare tz text := (select time_zone from settings); s private.ghl_settings;
begin
  select * into s from private.ghl_settings;
  if s.token is null then return; end if;
  -- Calls that cannot be matched to anyone in GHL are marked once and left alone.
  update ghl_outbox o set state = 'skipped', result = 'Not in GHL: no booking with this name and closer.', sent_at = now()
  from closer_calls c
  where c.id = o.call_id and o.state = 'pending' and (private.ghl_target(c)).contact_id is null;
  return query
  select c.id, s.token, t.contact_id, t.appointment_id,
    case when not s.write_status then null
         when c.outcome = 'no_show' then 'noshow'
         when c.outcome = 'cancelled' then 'cancelled'
         when c.outcome = 'rescheduled' then null
         else 'showed' end,
    concat_ws(E'\n',
      'Sales tracker: ' || case c.outcome when 'closed_won' then 'Closed Won' when 'pitched_not_closed' then 'Pitched, not closed'
        when 'follow_up_scheduled' then 'Follow-up scheduled' when 'disqualified' then 'Disqualified' when 'no_show' then 'No-show'
        when 'cancelled' then 'Cancelled' when 'rescheduled' then 'Rescheduled' when 'completed_not_pitched' then 'Completed, not pitched'
        else c.outcome end,
      'Call: ' || to_char(c.report_date, 'Dy Mon FMDD, YYYY') || ' with ' || (select name from reps where id = c.closer_id),
      case when c.cash_collected is not null then 'Cash collected: $' || to_char(c.cash_collected, 'FM999,999,990.00') end,
      case when c.dq_reason_id is not null then 'DQ reason: ' || (select name from dq_reasons where id = c.dq_reason_id) end,
      case when c.next_call_date is not null then 'Booked again for ' || to_char(c.next_call_date, 'Dy Mon FMDD') end,
      case when nullif(trim(c.notes), '') is not null then 'Notes: ' || trim(c.notes) end)
  from ghl_outbox o
  join closer_calls c on c.id = o.call_id
  cross join lateral private.ghl_target(c) t
  where o.state in ('pending', 'failed') and o.attempts < 5 and c.outcome is not null
  order by o.queued_at
  limit p_limit;
end $$;

create function public.ghl_outbox_done(p_call uuid, p_ok boolean, p_result text) returns void
language sql security definer set search_path = public as $$
  update ghl_outbox set state = case when p_ok then 'sent' else 'failed' end,
    attempts = attempts + 1, result = left(p_result, 500), sent_at = case when p_ok then now() end
  where call_id = p_call
$$;

-- ---------------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------------

create function public.ghl_status()
returns table (secret text, token_set boolean, write_status boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select s.secret, s.token is not null, s.write_status from private.ghl_settings s;
end $$;

create function public.ghl_new_secret() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_manager();
  update private.ghl_settings set secret = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), updated_at = now();
end $$;

-- p_token: null leaves it as is, '' removes it (stops writing to GHL).
create function public.ghl_save(p_token text, p_write_status boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_manager();
  update private.ghl_settings set
    token = case when p_token is null then token else nullif(trim(p_token), '') end,
    write_status = coalesce(p_write_status, write_status), updated_at = now();
end $$;

-- Send failed calls again from Admin.
create function public.ghl_retry() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_manager();
  update ghl_outbox set state = 'pending', attempts = 0 where state = 'failed';
end $$;

revoke execute on function private.ghl_pick(jsonb, text[]), private.ghl_time(text, text), private.leads_ghl_link(),
  private.ghl_target(public.closer_calls), private.closer_calls_ghl() from public, anon, authenticated;
revoke execute on function public.ghl_ingest(text, jsonb), public.ghl_outbox_next(integer),
  public.ghl_outbox_done(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.ghl_ingest(text, jsonb), public.ghl_outbox_next(integer),
  public.ghl_outbox_done(uuid, boolean, text) to service_role;
revoke execute on function public.ghl_status(), public.ghl_new_secret(), public.ghl_save(text, boolean), public.ghl_retry()
  from public, anon;
grant execute on function public.ghl_status(), public.ghl_new_secret(), public.ghl_save(text, boolean), public.ghl_retry()
  to authenticated;
