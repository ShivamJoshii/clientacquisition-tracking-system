-- Who is on a call, following the team's rule:
--   a triager and a phone setter are never on the same call;
--   a DM setter can be on a call with either of them, or alone.
-- A triager's call is no longer counted as "unassigned" for having no setter, and a DM setter
-- keeps the credit when a phone setter or triager books the lead they started.
-- Additive: two columns and replaced functions. No existing row is changed.

-- setter_id is the setter responsible (phone or DM), as before. dm_setter_id is only filled when
-- a DM setter shares the call with a phone setter.
alter table public.closer_calls add column if not exists dm_setter_id uuid references public.reps (id);
create index if not exists closer_calls_dm_setter_idx on public.closer_calls (dm_setter_id);
-- The DM setter who started a lead that a phone setter or triager then booked.
alter table public.leads add column if not exists dm_setter_id uuid references public.reps (id);

create or replace view public.closer_calls_scored with (security_invoker = true) as
SELECT id,
   closer_id,
   report_date,
   prospect_name,
   setter_id,
   outcome,
   cash_collected,
   notes,
   submitted_at,
   updated_at,
   triager_id,
   quality,
   lead_id,
   dq_reason_id,
   next_call_date,
   follow_up_of,
   source_id,
   pipeline_id,
   outcome IS NOT NULL AS is_reported,
   outcome IS NULL AS is_pending,
   outcome IS NOT NULL AND outcome <> 'rescheduled'::text AS is_eligible,
   outcome = ANY (ARRAY['closed_won'::text, 'deposit'::text, 'pitched_not_closed'::text, 'follow_up_scheduled'::text, 'disqualified'::text, 'completed_not_pitched'::text]) AS is_completed,
   outcome = ANY (ARRAY['closed_won'::text, 'deposit'::text, 'pitched_not_closed'::text, 'follow_up_scheduled'::text]) AS is_pitched,
   outcome = 'closed_won'::text AS is_closed,
   outcome = 'no_show'::text AS is_no_show,
   outcome = 'disqualified'::text AS is_dq,
   outcome = 'cancelled'::text AS is_cancelled,
   outcome = 'rescheduled'::text AS is_rescheduled,
   quality <= 2 AS is_low_quality,
   dm_setter_id
  FROM closer_calls c;

create or replace function public.closer_calls_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $$
begin
  -- Cash is recorded on a close and on a deposit.
  if new.outcome is null or new.outcome not in ('closed_won', 'deposit') then
    new.cash_collected := null;
  end if;
  if new.setter_id is not null and not exists (
       select 1 from public.reps where id = new.setter_id and roles && array['setter', 'dm_setter']) then
    raise exception 'Setter responsible must have the setter role';
  end if;
  -- A DM setter on their own sits in the setter slot; the second slot is for sharing with a phone setter.
  if new.dm_setter_id is not null then
    if not exists (select 1 from public.reps where id = new.dm_setter_id and 'dm_setter' = any(roles)) then
      raise exception 'DM setter must have the DM setter role';
    end if;
    if new.setter_id is null then new.setter_id := new.dm_setter_id; end if;
    if new.setter_id = new.dm_setter_id then new.dm_setter_id := null; end if;
  end if;
  -- Checked when the people change, so a call saved earlier can still be edited.
  if new.triager_id is not null and new.setter_id is not null
     and (tg_op = 'INSERT' or new.triager_id is distinct from old.triager_id or new.setter_id is distinct from old.setter_id)
     and exists (select 1 from public.reps where id = new.setter_id and not 'dm_setter' = any(roles)) then
    raise exception 'A call cannot have both a triager and a phone setter. Take one of them off first.';
  end if;
  if new.triager_id is not null and not exists (
       select 1 from public.reps where id = new.triager_id and 'triager' = any(roles)) then
    raise exception 'Triager responsible must have the triager role';
  end if;
  -- The 1-5 prospect rating is no longer asked for. Old ratings stay on old calls.
  if new.outcome is null or new.outcome not in ('closed_won', 'deposit', 'pitched_not_closed', 'follow_up_scheduled',
                     'disqualified', 'completed_not_pitched') then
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
  -- Any call that did not end in a close or a DQ can say the person is booked again, and when.
  if new.outcome is null or new.outcome in ('closed_won', 'disqualified') then
    new.next_call_date := null;
  end if;
  if new.next_call_date is not null and new.next_call_date < new.report_date then
    raise exception 'The next call date cannot be before this call';
  end if;
  if tg_op = 'UPDATE' and auth.uid() is not null and not public.is_manager() then
    if new.setter_id is distinct from old.setter_id then
      raise exception 'Only a manager can change setter attribution' using errcode = '42501';
    end if;
    if new.dm_setter_id is distinct from old.dm_setter_id then
      raise exception 'Only a manager can change setter attribution' using errcode = '42501';
    end if;
    if new.triager_id is distinct from old.triager_id then
      raise exception 'Only a manager can change triager attribution' using errcode = '42501';
    end if;
    -- A closer may hand their own lead to another closer through pipeline_transfer().
    if new.closer_id is distinct from old.closer_id and coalesce(current_setting('app.transfer', true), '') <> '1' then
      raise exception 'Only a manager can move a call to another closer' using errcode = '42501';
    end if;
    if new.lead_id is distinct from old.lead_id then
      raise exception 'Only a manager can change the lead on a call' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- A follow-up call keeps everyone on it.
create or replace function public.closer_calls_next()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
begin
  if new.next_call_date is not null then
    update public.closer_calls set report_date = new.next_call_date
      where follow_up_of = new.id and outcome is null and report_date <> new.next_call_date;
    if not exists (select 1 from public.closer_calls where follow_up_of = new.id) then
      insert into public.closer_calls
        (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, follow_up_of, source_id, dm_setter_id)
      values (new.closer_id, new.next_call_date, new.prospect_name, new.setter_id, new.triager_id,
              new.lead_id, new.id, new.source_id, new.dm_setter_id);
    end if;
  elsif tg_op = 'UPDATE' and old.next_call_date is not null then
    delete from public.closer_calls where follow_up_of = new.id and outcome is null;
  end if;
  return null;
end $$;

-- Rebooking follows the same rule: a triager who rebooks takes the place of the phone setter.
create or replace function public.pipeline_rebook(p_id uuid, p_closer uuid, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  p public.pipeline;
  who uuid;
  v_role text;
  prev record;
  prev_dm uuid;
begin
  p := private.pipeline_mine(p_id);
  if p.stage not in ('rebook', 'dialer', 'closer') then
    raise exception 'Only open leads can be rebooked';
  end if;
  if not exists (select 1 from reps where id = p_closer and active and 'closer' = any(roles)) then
    raise exception 'Pick a closer for this call';
  end if;
  if p_date is null or p_date < public.team_today() then
    raise exception 'The call date cannot be in the past';
  end if;
  who := coalesce(p.owner_id, public.current_rep_id());
  v_role := case when p.owner_role in ('setter', 'dm_setter', 'triager') then p.owner_role end;
  select * into prev from closer_calls where pipeline_id = p_id order by report_date desc, submitted_at desc limit 1;
  -- The DM setter who started the lead stays on it, whoever books the next call.
  prev_dm := coalesce(prev.dm_setter_id, (select id from reps where id = prev.setter_id and 'dm_setter' = any(roles)));
  if v_role is not null then
    update pipeline set booked_by = who, booked_role = v_role, last_contact_at = now() where id = p_id;
  else
    update pipeline set last_contact_at = now() where id = p_id;
  end if;
  insert into closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, source_id, pipeline_id, dm_setter_id)
  values (p_closer, p_date, p.name,
    case when v_role in ('setter', 'dm_setter') then who when v_role = 'triager' then prev_dm else prev.setter_id end,
    case when v_role = 'triager' then who when v_role is null then prev.triager_id end,
    p.lead_id, prev.source_id, p_id,
    case when v_role = 'setter' then prev_dm when v_role is null then prev.dm_setter_id end);
end $$;

-- A booked lead carries its DM setter onto the call.
create or replace function public.leads_sync_call()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
begin
  if tg_op = 'INSERT' then
    insert into public.closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, source_id, dm_setter_id)
    values (new.closer_id, new.call_date, new.name,
            case when new.booked_role = 'triager' then new.dm_setter_id else new.booked_by end,
            case when new.booked_role = 'triager' then new.booked_by end,
            new.id, new.source_id,
            case when new.booked_role = 'setter' then new.dm_setter_id end);
  else
    update public.closer_calls
    set prospect_name = new.name
    where lead_id = new.id and prospect_name is distinct from new.name;
    update public.closer_calls
    set source_id = new.source_id
    where lead_id = new.id and new.source_id is distinct from old.source_id and source_id is distinct from new.source_id;
    update public.closer_calls
    set closer_id = new.closer_id, report_date = new.call_date
    where lead_id = new.id and follow_up_of is null and outcome is null
      and (closer_id, report_date) is distinct from (new.closer_id, new.call_date);
  end if;
  return new;
end $$;

create or replace function public.leads_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
  if new.booked_role = 'dm_setter' then new.dm_setter_id := null; end if;
  if new.dm_setter_id is not null and not exists (
       select 1 from public.reps where id = new.dm_setter_id and 'dm_setter' = any(roles)) then
    raise exception 'DM setter must have the DM setter role';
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

-- With a DM setter and a triager on a call typed in by hand, the triager booked it, so a no-show goes back to them.
create or replace function private.closer_calls_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare l record;
begin
  if new.pipeline_id is not null then return new; end if;
  if new.follow_up_of is not null then
    select pipeline_id into new.pipeline_id from closer_calls where id = new.follow_up_of;
  end if;
  if new.pipeline_id is null and new.lead_id is not null then
    select id into new.pipeline_id from pipeline where lead_id = new.lead_id;
    if new.pipeline_id is null then
      select * into l from leads where id = new.lead_id;
      insert into pipeline (name, lead_id, owner_id, owner_role, booked_by, booked_role)
      values (l.name, l.id, new.closer_id, 'closer', l.booked_by, l.booked_role)
      returning id into new.pipeline_id;
    end if;
  end if;
  if new.pipeline_id is null then
    insert into pipeline (name, owner_id, owner_role, booked_by, booked_role)
    values (new.prospect_name, new.closer_id, 'closer', coalesce(new.triager_id, new.setter_id),
      case when new.triager_id is not null then 'triager'
           when new.setter_id is not null then
             (select case when 'setter' = any(roles) then 'setter' else 'dm_setter' end from reps where id = new.setter_id) end)
    returning id into new.pipeline_id;
  end if;
  return new;
end $$;

-- Unassigned means nobody is credited: no setter and no triager.
create or replace function public.dash_overview(p_from date, p_to date)
 RETURNS TABLE(dials bigint, sets_booked bigint, dials_per_set numeric, calls_logged bigint, calls_pending bigint, calls_reported bigint, calls_completed bigint, no_shows bigint, dqs bigint, cancellations bigint, reschedules bigint, pitches bigint, closes bigint, pitch_to_close_rate numeric, cash numeric, unassigned_calls bigint, triage_on_calendar bigint, triage_held bigint, triage_no_shows bigint, triage_pushed bigint, triage_dqs bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $$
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
      count(*) filter (where setter_id is null and triager_id is null) unas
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

create or replace function public.dash_setters(p_from date, p_to date)
 RETURNS TABLE(setter_id uuid, setter_name text, active boolean, dials bigint, sets_booked bigint, dials_per_set numeric, days_reported bigint, calls_attributed bigint, calls_pending bigint, calls_reported bigint, eligible_appointments bigint, no_shows bigint, no_show_rate numeric, dqs bigint, dq_rate numeric, cancellations bigint, cancellation_rate numeric, reschedules bigint, closes bigint, cash numeric, rated_calls bigint, avg_quality numeric, low_quality bigint, low_quality_rate numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $$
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
    from closer_calls_scored cs where report_date between p_from and p_to
      and (cs.setter_id is not null or cs.triager_id is null) group by cs.setter_id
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

create or replace function public.system_health()
 RETURNS TABLE(item text, ok boolean, detail text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  url_set boolean;
  last_alert record;
  http_status integer;
  job_on boolean;
  n bigint;
  names text;
begin
  perform public.require_manager();
  select discord_webhook_url is not null into url_set from private.alert_settings;
  select * into last_alert from private.alert_log order by report_date desc limit 1;

  item := 'Discord webhook'; ok := url_set;
  detail := case when url_set then 'Connected.' else 'No webhook saved, so nothing is posted to Discord.' end;
  return next;

  if to_regclass('cron.job') is not null then
    execute $q$select bool_or(active) from cron.job where jobname = 'missed-report-alert'$q$ into job_on;
    item := 'Daily check'; ok := coalesce(job_on, false);
    detail := case when coalesce(job_on, false) then 'Runs every 10 minutes.' else 'The scheduled check is not running.' end;
    return next;
  end if;

  item := 'Last missed-report check'; ok := last_alert.report_date is not null and last_alert.report_date >= public.team_today() - 1;
  detail := case when last_alert.report_date is null then 'Has not run yet. It runs after the first cut-off.'
    else format('%s: %s missed.', to_char(last_alert.report_date, 'Dy, Mon FMDD'), last_alert.missed_count) end;
  if last_alert.report_date is null then ok := true; end if;
  return next;

  if last_alert.request_id is not null and to_regclass('net._http_response') is not null then
    execute 'select status_code from net._http_response where id = $1' into http_status using last_alert.request_id;
    if http_status is not null then
      item := 'Last Discord delivery'; ok := http_status between 200 and 299;
      detail := case when http_status between 200 and 299 then 'Delivered.'
        else format('Discord answered with error %s. Check the webhook URL.', http_status) end;
      return next;
    end if;
  end if;

  select count(*), string_agg(r.name, ', ' order by r.name) into n, names
  from reps r where r.active and r.discord_user_id is null and r.roles && array['setter', 'triager', 'closer'];
  item := 'Discord IDs'; ok := n = 0;
  detail := case when n = 0 then 'Everyone can be tagged.' else format('No Discord ID for: %s. They are named but not notified.', names) end;
  return next;

  select count(*) into n from closer_calls where outcome is null and report_date < public.team_today();
  item := 'Calls missing an outcome'; ok := n = 0;
  detail := case when n = 0 then 'None from earlier days.' else format('%s from earlier days still have no result.', n) end;
  return next;

  select count(*) into n from closer_calls
  where lead_id is null and setter_id is null and triager_id is null and report_date >= public.team_today() - 29;
  item := 'Calls without a lead'; ok := n = 0;
  detail := case when n = 0 then 'Every recent call is tied to who sent it.'
    else format('%s calls in the last 30 days were added by a closer with nobody credited. See the list below.', n) end;
  return next;
end $$;

-- A shared call counts for its DM setter too.
create or replace function public.dash_dm_setters(p_from date, p_to date)
 RETURNS TABLE(setter_id uuid, setter_name text, active boolean, new_messages bigint, follow_ups bigint, quality_convos bigint, links_sent bigint, calls_booked bigint, days_reported bigint, calls_attributed bigint, calls_pending bigint, no_shows bigint, no_show_rate numeric, dqs bigint, dq_rate numeric, closes bigint, cash numeric, avg_quality numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  with people as (
    select r.id, r.name, r.active from reps r where 'dm_setter' = any(r.roles)
  ), e as (
    select rep_id, sum(new_messages)::bigint nm, sum(follow_ups)::bigint fu, sum(quality_convos)::bigint qc,
      sum(links_sent)::bigint ls, count(*) days
    from dm_setter_eod where report_date between p_from and p_to group by rep_id
  ), l as (
    select booked_by, count(*) n from leads
    where booked_role = 'dm_setter' and booked_on between p_from and p_to group by booked_by
  ), c as (
    select w.sid, count(*) n,
      count(*) filter (where is_pending) pend,
      count(*) filter (where is_reported) rep,
      count(*) filter (where is_eligible) elig,
      count(*) filter (where is_no_show) ns,
      count(*) filter (where is_dq) dq,
      count(*) filter (where is_closed) cl,
      coalesce(sum(cash_collected), 0) cash,
      round(avg(quality), 2) avgq
    from closer_calls_scored cs
    cross join lateral (select cs.setter_id sid union select cs.dm_setter_id) w
    where report_date between p_from and p_to and w.sid is not null group by w.sid
  )
  select p.id, p.name, p.active,
    coalesce(e.nm, 0), coalesce(e.fu, 0), coalesce(e.qc, 0), coalesce(e.ls, 0), coalesce(l.n, 0), coalesce(e.days, 0),
    coalesce(c.n, 0), coalesce(c.pend, 0), coalesce(c.ns, 0), ratio(c.ns, c.elig), coalesce(c.dq, 0), ratio(c.dq, c.rep),
    coalesce(c.cl, 0), coalesce(c.cash, 0), c.avgq
  from people p
  left join e on e.rep_id = p.id
  left join l on l.booked_by = p.id
  left join c on c.sid = p.id
  where p.active or e.rep_id is not null or c.sid is not null
  order by p.name;
end $$;

create or replace function public.perf_daily(p_rep uuid, p_from date, p_to date)
 RETURNS TABLE(day date, dials bigint, pickups bigint, quality_convos bigint, sets_booked bigint, dials_tracked bigint, t_on_calendar bigint, t_held bigint, t_dq bigint, t_pushed bigint, s_reported bigint, s_showed bigint, s_no_show bigint, s_dq bigint, s_closed bigint, s_quality_sum bigint, s_rated bigint, g_reported bigint, g_showed bigint, g_no_show bigint, g_dq bigint, g_closed bigint, g_quality_sum bigint, g_rated bigint, c_reported bigint, c_showed bigint, c_no_show bigint, c_dq bigint, c_closed bigint, c_cash numeric, c_pending bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
  with days as (select d::date as day from generate_series(p_from, p_to, interval '1 day') d),
  se as (
    select report_date, sum(dials)::bigint dials, sum(pickups)::bigint pickups, sum(quality_convos)::bigint qc,
      sum(sets_booked)::bigint sets, sum(dials) filter (where pickups is not null)::bigint tracked
    from setter_eod where (p_rep is null or rep_id = p_rep) and report_date between p_from and p_to group by 1),
  te as (
    select report_date, sum(calls_on_calendar)::bigint cal, sum(calls_held)::bigint held, sum(dq)::bigint dq,
      sum(pushed_to_closer)::bigint pushed
    from triager_eod where (p_rep is null or rep_id = p_rep) and report_date between p_from and p_to group by 1),
  calls as (
    select c.*, (follow_up_of is null) as first_call
    from closer_calls_scored c where report_date between p_from and p_to),
  sc as (
    select report_date,
      count(*) filter (where first_call and is_eligible) reported, count(*) filter (where first_call and is_completed) showed,
      count(*) filter (where first_call and is_no_show) no_show, count(*) filter (where first_call and is_dq) dq,
      count(*) filter (where is_closed) closed,
      coalesce(sum(quality) filter (where first_call), 0)::bigint qsum, count(quality) filter (where first_call) rated
    from calls where setter_id is not null and (p_rep is null or p_rep in (setter_id, dm_setter_id)) group by 1),
  gc as (
    select report_date,
      count(*) filter (where first_call and is_eligible) reported, count(*) filter (where first_call and is_completed) showed,
      count(*) filter (where first_call and is_no_show) no_show, count(*) filter (where first_call and is_dq) dq,
      count(*) filter (where is_closed) closed,
      coalesce(sum(quality) filter (where first_call), 0)::bigint qsum, count(quality) filter (where first_call) rated
    from calls where triager_id is not null and (p_rep is null or triager_id = p_rep) group by 1),
  cc as (
    select report_date,
      count(*) filter (where is_eligible) reported, count(*) filter (where is_completed) showed,
      count(*) filter (where is_no_show) no_show, count(*) filter (where is_dq) dq,
      count(*) filter (where is_closed) closed, coalesce(sum(cash_collected), 0) cash,
      count(*) filter (where is_pending) pending
    from calls where (p_rep is null or closer_id = p_rep) group by 1)
  select days.day,
    coalesce(se.dials, 0), coalesce(se.pickups, 0), coalesce(se.qc, 0), coalesce(se.sets, 0), coalesce(se.tracked, 0),
    coalesce(te.cal, 0), coalesce(te.held, 0), coalesce(te.dq, 0), coalesce(te.pushed, 0),
    coalesce(sc.reported, 0), coalesce(sc.showed, 0), coalesce(sc.no_show, 0), coalesce(sc.dq, 0), coalesce(sc.closed, 0), coalesce(sc.qsum, 0), coalesce(sc.rated, 0),
    coalesce(gc.reported, 0), coalesce(gc.showed, 0), coalesce(gc.no_show, 0), coalesce(gc.dq, 0), coalesce(gc.closed, 0), coalesce(gc.qsum, 0), coalesce(gc.rated, 0),
    coalesce(cc.reported, 0), coalesce(cc.showed, 0), coalesce(cc.no_show, 0), coalesce(cc.dq, 0), coalesce(cc.closed, 0), coalesce(cc.cash, 0), coalesce(cc.pending, 0)
  from days
  left join se on se.report_date = days.day
  left join te on te.report_date = days.day
  left join sc on sc.report_date = days.day
  left join gc on gc.report_date = days.day
  left join cc on cc.report_date = days.day
  order by days.day;
end $$;

create or replace function public.perf_senders(p_rep uuid, p_from date, p_to date)
 RETURNS TABLE(sender_id uuid, sender_name text, sender_role text, calls bigint, showed bigint, dqs bigint, closes bigint, avg_quality numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
#variable_conflict use_column
begin
  if p_rep is distinct from public.current_rep_id() and not public.is_manager() then
    raise exception 'You can only see your own performance' using errcode = '42501';
  end if;
  return query
  select r.id, r.name, x.role, count(*) filter (where c.is_eligible), count(*) filter (where c.is_completed),
    count(*) filter (where c.is_dq), count(*) filter (where c.is_closed), round(avg(c.quality), 1)
  from closer_calls_scored c
  cross join lateral (values ('setter', c.setter_id), ('setter', c.dm_setter_id), ('triager', c.triager_id)) x(role, id)
  join reps r on r.id = x.id
  where c.closer_id = p_rep and c.report_date between p_from and p_to and c.follow_up_of is null
  group by r.id, r.name, x.role
  having count(*) filter (where c.is_eligible) > 0
  order by count(*) filter (where c.is_dq) desc, r.name;
end $$;
