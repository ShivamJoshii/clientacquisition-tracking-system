-- Lead handoff and pipeline ownership.
--
-- Every prospect a closer has a call with (booked lead or a call typed in by hand) gets one
-- pipeline row that says who owns it right now and until when:
--   booked  a call is on a closer's calendar; the closer owns it
--   rebook  no-show or cancel: back with whoever booked it, who has rebook_hours to get a response
--   dialer  no response in time (or the closer's window ran out): on a phone setter's dialer list
--   closer  the call happened and the lead is qualified: the closer owns it for closer_days
--   won / lost / dq / dropped  out of the pipeline (dropped = no contact for no_contact_days)
-- Call outcomes move leads between stages; a job every 10 minutes applies the deadlines.
-- Additive only: no existing table, column or report changes meaning.

alter table public.settings
  add column rebook_hours     integer not null default 72 check (rebook_hours between 1 and 720),
  add column closer_days      integer not null default 30 check (closer_days between 1 and 365),
  add column no_contact_days  integer not null default 30 check (no_contact_days between 1 and 365),
  add column stale_days       integer not null default 7  check (stale_days between 1 and 60),
  add column pipeline_targets jsonb not null
    default '{"setter": [100, 150], "closer": [10, 15], "triager": [20, 25]}'::jsonb;

create table public.pipeline (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  lead_id         uuid unique references public.leads (id) on delete cascade,
  stage           text not null default 'booked'
                  check (stage in ('booked', 'rebook', 'dialer', 'closer', 'won', 'lost', 'dq', 'dropped')),
  owner_id        uuid references public.reps (id),
  owner_role      text check (owner_role in ('setter', 'dm_setter', 'triager', 'closer')),
  -- Whoever booked the latest call: a no-show goes back to them.
  booked_by       uuid references public.reps (id),
  booked_role     text check (booked_role in ('setter', 'dm_setter', 'triager')),
  due_at          timestamptz,
  stage_at        timestamptz not null default now(),
  last_contact_at timestamptz,
  warned_at       timestamptz,
  dq_reason_id    uuid references public.dq_reasons (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index pipeline_owner_idx on public.pipeline (owner_id, stage);
create index pipeline_due_idx on public.pipeline (stage, due_at);
create trigger pipeline_touch before update on public.pipeline
  for each row execute function public.touch_updated_at();

-- Every change of stage or owner, so a lead's full path can be shown.
create table public.pipeline_moves (
  id          bigserial primary key,
  pipeline_id uuid not null references public.pipeline (id) on delete cascade,
  from_stage  text,
  to_stage    text not null,
  from_owner  uuid references public.reps (id),
  to_owner    uuid references public.reps (id),
  reason      text not null,
  by_rep      uuid references public.reps (id),
  at          timestamptz not null default now(),
  notified    boolean not null default false
);
create index pipeline_moves_idx on public.pipeline_moves (pipeline_id, at);
create index pipeline_moves_unsent_idx on public.pipeline_moves (notified) where not notified;

alter table public.closer_calls add column pipeline_id uuid references public.pipeline (id) on delete set null;
create index closer_calls_pipeline_idx on public.closer_calls (pipeline_id);

create table private.cleanup_log (
  week_of    date primary key,
  sent_at    timestamptz not null default now(),
  request_id bigint
);

-- ---------------------------------------------------------------------------
-- Moving a lead
-- ---------------------------------------------------------------------------

create function private.pipeline_set(p_id uuid, p_stage text, p_owner uuid, p_owner_role text,
                                     p_due timestamptz, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare p record;
begin
  select * into p from pipeline where id = p_id for update;
  if p.stage is distinct from p_stage or p.owner_id is distinct from p_owner then
    update pipeline set stage = p_stage, owner_id = p_owner, owner_role = p_owner_role, due_at = p_due,
      stage_at = now(), warned_at = null where id = p_id;
    insert into pipeline_moves (pipeline_id, from_stage, to_stage, from_owner, to_owner, reason, by_rep)
    values (p_id, p.stage, p_stage, p.owner_id, p_owner, p_reason, public.current_rep_id());
  elsif p.due_at is distinct from p_due or p.owner_role is distinct from p_owner_role then
    update pipeline set due_at = p_due, owner_role = p_owner_role where id = p_id;
  end if;
end $$;

-- The phone setter whose dialer list takes a lead: the one who booked it if they are a phone
-- setter, otherwise the active phone setter with the fewest open leads. Null if there is none.
create function private.pick_dialer(p_prefer uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select id from reps where id = p_prefer and active and 'setter' = any(roles)),
    (select r.id from reps r
     left join pipeline p on p.owner_id = r.id and p.stage in ('rebook', 'dialer')
     where r.active and 'setter' = any(r.roles)
     group by r.id order by count(p.id), min(r.name) limit 1))
$$;

create function private.to_dialer(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare who uuid;
begin
  who := private.pick_dialer((select booked_by from pipeline where id = p_id));
  perform private.pipeline_set(p_id, 'dialer', who, case when who is not null then 'setter' end, null, p_reason);
end $$;

-- What one call's outcome does to its lead.
create function private.pipeline_apply(c public.closer_calls) returns void
language plpgsql security definer set search_path = public as $$
declare
  p record;
  s record;
  rname text := (select name from reps where id = c.closer_id);
begin
  select * into p from pipeline where id = c.pipeline_id;
  if p.id is null then return; end if;
  select * into s from settings;

  if c.outcome is null then
    if c.follow_up_of is null then
      perform private.pipeline_set(p.id, 'booked', c.closer_id, 'closer', null,
        format('Call booked with %s for %s', rname, to_char(c.report_date, 'Dy, Mon FMDD')));
    elsif p.stage in ('booked', 'closer') then
      perform private.pipeline_set(p.id, p.stage, c.closer_id, 'closer', p.due_at, 'Follow-up moved to ' || rname);
    end if;
    return;
  end if;

  case
    when c.outcome = 'closed_won' then
      perform private.pipeline_set(p.id, 'won', c.closer_id, 'closer', null, 'Closed won');
    when c.outcome = 'disqualified' then
      update pipeline set dq_reason_id = c.dq_reason_id where id = p.id;
      perform private.pipeline_set(p.id, 'dq', c.closer_id, 'closer', null, 'Disqualified on the call');
    when c.outcome in ('no_show', 'cancelled') then
      if p.booked_by is not null and exists (select 1 from reps where id = p.booked_by and active) then
        perform private.pipeline_set(p.id, 'rebook', p.booked_by, p.booked_role,
          now() + make_interval(hours => s.rebook_hours),
          case when c.outcome = 'no_show' then 'No-show' else 'Cancelled' end || ': back to who booked it');
      else
        perform private.to_dialer(p.id, case when c.outcome = 'no_show' then 'No-show' else 'Cancelled' end
          || ' with nobody to send it back to');
      end if;
    when c.outcome = 'rescheduled' then
      perform private.pipeline_set(p.id, 'booked', c.closer_id, 'closer', null, 'Rescheduled with ' || rname);
    else
      -- Pitched - Not Closed, Follow-Up Scheduled, Completed - Not Pitched: the closer keeps a qualified lead.
      update pipeline set last_contact_at = now() where id = p.id;
      perform private.pipeline_set(p.id, 'closer', c.closer_id, 'closer',
        case when p.stage = 'closer' and p.owner_id = c.closer_id then p.due_at
             else now() + make_interval(days => s.closer_days) end,
        'Qualified: ' || rname || ' owns it');
  end case;
end $$;

-- Every call belongs to a pipeline row: its lead's, the call it follows up on, or a new one
-- for a call a closer typed in by hand.
create function private.closer_calls_link() returns trigger
language plpgsql security definer set search_path = public as $$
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
    values (new.prospect_name, new.closer_id, 'closer', coalesce(new.setter_id, new.triager_id),
      case when new.setter_id is not null then
             (select case when 'setter' = any(roles) then 'setter' else 'dm_setter' end from reps where id = new.setter_id)
           when new.triager_id is not null then 'triager' end)
    returning id into new.pipeline_id;
  end if;
  return new;
end $$;
create trigger closer_calls_link before insert on public.closer_calls
  for each row execute function private.closer_calls_link();

-- Only the newest call on a lead moves it (a pending follow-up of this call does not count).
create function private.closer_calls_pipeline() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.pipeline_id is null then return null; end if;
  if exists (select 1 from closer_calls o
             where o.pipeline_id = new.pipeline_id and o.id <> new.id
               and (o.report_date, o.submitted_at) > (new.report_date, new.submitted_at)
               and not (o.outcome is null and o.follow_up_of = new.id)) then
    return null;
  end if;
  perform private.pipeline_apply(new);
  return null;
end $$;
create trigger closer_calls_pipeline after insert or update of outcome, closer_id on public.closer_calls
  for each row execute function private.closer_calls_pipeline();

-- A hand-typed call removed before anything happened takes its pipeline row with it.
create function private.closer_calls_unlink() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from pipeline p where p.id = old.pipeline_id and p.lead_id is null
    and not exists (select 1 from closer_calls where pipeline_id = p.id);
  return null;
end $$;
create trigger closer_calls_unlink after delete on public.closer_calls
  for each row execute function private.closer_calls_unlink();

create function private.leads_pipeline_name() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update pipeline set name = new.name where lead_id = new.id and name is distinct from new.name;
  return null;
end $$;
create trigger leads_pipeline_name after update of name on public.leads
  for each row execute function private.leads_pipeline_name();

-- ---------------------------------------------------------------------------
-- What reps do on My pipeline
-- ---------------------------------------------------------------------------

create function private.pipeline_mine(p_id uuid) returns public.pipeline
language plpgsql security definer set search_path = public as $$
declare p public.pipeline;
begin
  select * into p from pipeline where id = p_id for update;
  if p.id is null or (p.owner_id is distinct from public.current_rep_id() and not public.is_manager()) then
    raise exception 'This lead is not on your list' using errcode = '42501';
  end if;
  return p;
end $$;

-- Got a response / spoke to them. In the rebook window this stops the clock: the lead stays
-- with the person who reached them.
create function public.pipeline_contacted(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p public.pipeline;
begin
  p := private.pipeline_mine(p_id);
  if p.stage not in ('rebook', 'dialer', 'closer') then
    raise exception 'Only open leads can be marked contacted';
  end if;
  update pipeline set last_contact_at = now(),
    due_at = case when stage = 'rebook' then null else due_at end
  where id = p_id;
end $$;

create function public.pipeline_close(p_id uuid, p_stage text, p_reason uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare p public.pipeline;
begin
  p := private.pipeline_mine(p_id);
  if p_stage not in ('lost', 'dq') then raise exception 'Pick Lost or DQ'; end if;
  if p.stage not in ('rebook', 'dialer', 'closer') then
    raise exception 'Only open leads can be closed here. A booked call gets its outcome on My calls.';
  end if;
  if p_stage = 'dq' and p_reason is null then raise exception 'Pick the reason this lead was disqualified'; end if;
  update pipeline set dq_reason_id = case when p_stage = 'dq' then p_reason end where id = p_id;
  perform private.pipeline_set(p_id, p_stage, p.owner_id, p.owner_role, null,
    case when p_stage = 'lost' then 'Marked lost' else 'Marked DQ' end);
end $$;

-- Books the lead onto a closer's calendar again. The person who rebooked gets the credit and
-- gets it back if this call no-shows too.
create function public.pipeline_rebook(p_id uuid, p_closer uuid, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare
  p public.pipeline;
  who uuid;
  v_role text;
  prev record;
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
  if v_role is not null then
    update pipeline set booked_by = who, booked_role = v_role, last_contact_at = now() where id = p_id;
  else
    update pipeline set last_contact_at = now() where id = p_id;
  end if;
  insert into closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, source_id, pipeline_id)
  values (p_closer, p_date, p.name,
    case when v_role in ('setter', 'dm_setter') then who else prev.setter_id end,
    case when v_role = 'triager' then who when v_role is null then prev.triager_id end,
    p.lead_id, prev.source_id, p_id);
end $$;

-- Managers: hand a lead to someone else, or bring a closed one back onto a list.
create function public.pipeline_assign(p_id uuid, p_owner uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  p record;
  r record;
  s record;
  stg text;
  v_role text;
begin
  perform public.require_manager();
  select * into p from pipeline where id = p_id;
  select * into r from reps where id = p_owner and active;
  select * into s from settings;
  if p.id is null then raise exception 'Lead not found'; end if;
  if r.id is null then raise exception 'Pick an active rep'; end if;
  if p.stage = 'booked' then
    raise exception 'This lead has a call booked. Move the call to another closer instead.';
  end if;
  if p.stage = 'closer' then
    if not 'closer' = any(r.roles) then raise exception 'A qualified lead can only go to a closer'; end if;
    stg := 'closer'; v_role := 'closer';
  else
    v_role := case when 'setter' = any(r.roles) then 'setter' when 'dm_setter' = any(r.roles) then 'dm_setter'
                 when 'triager' = any(r.roles) then 'triager' end;
    if v_role is null then raise exception 'Pick a setter, DM setter or triager'; end if;
    stg := case when p.stage = 'rebook' then 'rebook' else 'dialer' end;
  end if;
  perform private.pipeline_set(p_id, stg, p_owner, v_role,
    case when stg = 'rebook' then now() + make_interval(hours => s.rebook_hours)
         when stg = 'closer' then coalesce(p.due_at, now() + make_interval(days => s.closer_days)) end,
    'Moved by a manager');
  if p.stage in ('won', 'lost', 'dq', 'dropped') then
    update pipeline set last_contact_at = null where id = p_id;
  end if;
end $$;

-- Leads with no contact in stale_days (weekly cleanup).
create function public.pipeline_stale(p_rep uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select count(*) from pipeline p, settings s
  where p.owner_id = p_rep and p.stage in ('dialer', 'closer', 'rebook')
    and greatest(p.stage_at, coalesce(p.last_contact_at, p.stage_at)) < now() - make_interval(days => s.stale_days)
$$;

-- Team view for managers: what each rep owns.
create function public.pipeline_team()
returns table (rep_id uuid, rep_name text, roles text[], booked bigint, rebook bigint, dialer bigint,
               qualified bigint, open bigint, stale bigint, due_soon bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query
  select r.id, r.name, r.roles,
    count(p.id) filter (where p.stage = 'booked'),
    count(p.id) filter (where p.stage = 'rebook'),
    count(p.id) filter (where p.stage = 'dialer'),
    count(p.id) filter (where p.stage = 'closer'),
    count(p.id) filter (where p.stage in ('booked', 'rebook', 'dialer', 'closer')),
    public.pipeline_stale(r.id),
    count(p.id) filter (where p.stage = 'rebook' and p.due_at < now() + interval '12 hours')
  from reps r
  left join pipeline p on p.owner_id = r.id
  where r.active and r.roles && array['setter', 'dm_setter', 'triager', 'closer']
  group by r.id, r.name, r.roles
  order by r.name;
end $$;

-- ---------------------------------------------------------------------------
-- Weekly cleanup: on Mondays, a rep's first EOD of the day waits until no lead on their list
-- has gone stale_days without contact.
-- ---------------------------------------------------------------------------

create function private.eod_cleanup_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rep uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
  n bigint;
begin
  if extract(isodow from new.report_date) = 1 and new.report_date = public.team_today()
     and rep = public.current_rep_id() and not public.is_manager() then
    n := public.pipeline_stale(rep);
    if n > 0 then
      raise exception 'Weekly cleanup first: % % on your pipeline had no contact in % days. Mark each one Contacted, Lost or DQ on My pipeline, then submit.',
        n, case when n = 1 then 'lead' else 'leads' end, (select stale_days from settings);
    end if;
  end if;
  return new;
end $$;
create trigger setter_eod_cleanup before insert on public.setter_eod
  for each row execute function private.eod_cleanup_check('rep_id');
create trigger triager_eod_cleanup before insert on public.triager_eod
  for each row execute function private.eod_cleanup_check('rep_id');
create trigger dm_setter_eod_cleanup before insert on public.dm_setter_eod
  for each row execute function private.eod_cleanup_check('rep_id');
create trigger closer_eod_cleanup before insert on public.closer_eod
  for each row execute function private.eod_cleanup_check('closer_id');

-- ---------------------------------------------------------------------------
-- The clock: every 10 minutes
-- ---------------------------------------------------------------------------

create function private.pipeline_tick() returns text
language plpgsql security definer set search_path = public as $$
declare
  s record;
  r record;
  moved integer := 0;
  dropped integer := 0;
  lines text[] := '{}';
  ids text[] := '{}';
  more_ids text[];
  msg text := '';
  req bigint;
  local_now timestamp;
begin
  select * into s from settings;
  local_now := now() at time zone s.time_zone;

  -- No response in the rebook window: to the dialer list.
  for r in select id from pipeline where stage = 'rebook' and due_at < now() loop
    perform private.to_dialer(r.id, format('No response in %s hours', s.rebook_hours));
    moved := moved + 1;
  end loop;
  -- The closer's window ran out without a close: to the dialer list.
  for r in select id from pipeline where stage = 'closer' and due_at < now() loop
    perform private.to_dialer(r.id, format('Not closed in %s days', s.closer_days));
    moved := moved + 1;
  end loop;
  -- No contact for no_contact_days: out of the pipeline.
  for r in select p.id, p.owner_id, p.owner_role from pipeline p
           where p.stage in ('rebook', 'dialer')
             and greatest(p.stage_at, coalesce(p.last_contact_at, p.stage_at)) < now() - make_interval(days => s.no_contact_days) loop
    perform private.pipeline_set(r.id, 'dropped', r.owner_id, r.owner_role, null,
      format('No contact in %s days', s.no_contact_days));
    dropped := dropped + 1;
  end loop;

  -- New on someone's list (moves they did not make themselves).
  for r in
    select m.to_owner, rp.name, rp.discord_user_id,
      string_agg(format('%s (%s)', p.name, m.reason), ', ' order by m.at) leads
    from pipeline_moves m join pipeline p on p.id = m.pipeline_id join reps rp on rp.id = m.to_owner
    where not m.notified and m.to_stage in ('rebook', 'dialer', 'closer', 'booked')
      and m.to_owner is distinct from m.by_rep and m.to_owner is distinct from m.from_owner
    group by m.to_owner, rp.name, rp.discord_user_id order by rp.name
  loop
    lines := lines || format('• %s: %s', private.tag(r.name, r.discord_user_id), r.leads);
    ids := ids || r.discord_user_id;
  end loop;
  if array_length(lines, 1) > 0 then
    msg := E'**New on your pipeline**\n' || array_to_string(lines, E'\n');
  end if;
  update pipeline_moves set notified = true where not notified;

  -- Under 12 hours left to get a response.
  with due as (
    update pipeline set warned_at = now()
    where stage = 'rebook' and warned_at is null and due_at < now() + interval '12 hours'
    returning owner_id, name, due_at
  ), g as (
    select rp.name, rp.discord_user_id,
      string_agg(format('%s (by %s)', d.name, to_char(d.due_at at time zone s.time_zone, 'Dy FMHH12:MI AM')), ', ') leads
    from due d join reps rp on rp.id = d.owner_id
    group by rp.name, rp.discord_user_id
  )
  select coalesce(array_agg(format('• %s: %s', private.tag(g.name, g.discord_user_id), g.leads) order by g.name), '{}'),
         coalesce(array_agg(g.discord_user_id), '{}')
    into lines, more_ids from g;
  ids := ids || more_ids;
  if array_length(lines, 1) > 0 then
    msg := concat_ws(E'\n\n', nullif(msg, ''),
      E'**Under 12 hours to get a response, then it goes to the dialers**\n' || array_to_string(lines, E'\n'));
  end if;

  -- Monday 9 AM: weekly cleanup list.
  if extract(isodow from local_now) = 1 and local_now::time >= time '09:00'
     and not exists (select 1 from private.cleanup_log where week_of = local_now::date) then
    lines := '{}';
    for r in
      select rp.name, rp.discord_user_id, public.pipeline_stale(rp.id) n from reps rp
      where rp.active and public.pipeline_stale(rp.id) > 0 order by rp.name
    loop
      lines := lines || format('• %s: %s', private.tag(r.name, r.discord_user_id), r.n);
      ids := ids || r.discord_user_id;
    end loop;
    if array_length(lines, 1) > 0 then
      msg := concat_ws(E'\n\n', nullif(msg, ''), format(
        E'**Weekly pipeline cleanup**\nLeads with no contact in %s days. Mark each one Contacted, Lost or DQ before today''s EOD.\n',
        s.stale_days) || array_to_string(lines, E'\n'));
    end if;
    insert into private.cleanup_log (week_of) values (local_now::date);
  end if;

  if msg <> '' then
    req := private.discord_send(msg, ids);
  end if;
  return format('%s moved, %s dropped', moved, dropped);
end $$;

select cron.schedule('pipeline-tick', '*/10 * * * *', 'select private.pipeline_tick()');

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.pipeline enable row level security;
alter table public.pipeline_moves enable row level security;
create policy pipeline_read on public.pipeline for select to authenticated
  using (owner_id = public.current_rep_id() or booked_by = public.current_rep_id() or public.is_manager());
create policy pipeline_moves_read on public.pipeline_moves for select to authenticated
  using (exists (select 1 from public.pipeline p where p.id = pipeline_id));
grant select on public.pipeline, public.pipeline_moves to authenticated;
revoke all on public.pipeline, public.pipeline_moves from anon;

revoke execute on function private.pipeline_set(uuid, text, uuid, text, timestamptz, text), private.pick_dialer(uuid),
  private.to_dialer(uuid, text), private.pipeline_apply(public.closer_calls), private.closer_calls_link(),
  private.closer_calls_pipeline(), private.closer_calls_unlink(), private.leads_pipeline_name(),
  private.pipeline_mine(uuid), private.eod_cleanup_check(), private.pipeline_tick()
  from public, anon, authenticated;
revoke execute on function public.pipeline_contacted(uuid), public.pipeline_close(uuid, text, uuid),
  public.pipeline_rebook(uuid, uuid, date), public.pipeline_assign(uuid, uuid), public.pipeline_stale(uuid),
  public.pipeline_team() from public, anon;
grant execute on function public.pipeline_contacted(uuid), public.pipeline_close(uuid, text, uuid),
  public.pipeline_rebook(uuid, uuid, date), public.pipeline_assign(uuid, uuid), public.pipeline_stale(uuid),
  public.pipeline_team() to authenticated;

-- ---------------------------------------------------------------------------
-- Existing leads and calls join the pipeline, as if their calls had just been reported.
-- Nothing is posted to Discord for this.
-- ---------------------------------------------------------------------------

alter table public.closer_calls disable trigger closer_calls_history;
alter table public.closer_calls disable trigger closer_calls_touch;

insert into public.pipeline (name, lead_id, owner_id, owner_role, booked_by, booked_role)
select l.name, l.id, l.closer_id, 'closer', l.booked_by, l.booked_role from public.leads l;
update public.closer_calls c set pipeline_id = p.id from public.pipeline p where p.lead_id = c.lead_id;

with src as (
  select c.id cid, gen_random_uuid() pid, c.prospect_name, c.closer_id,
    coalesce(c.setter_id, c.triager_id) booker,
    case when c.setter_id is not null then
           (select case when 'setter' = any(roles) then 'setter' else 'dm_setter' end from public.reps where id = c.setter_id)
         when c.triager_id is not null then 'triager' end brole
  from public.closer_calls c where c.lead_id is null and c.follow_up_of is null
), ins as (
  insert into public.pipeline (id, name, owner_id, owner_role, booked_by, booked_role)
  select pid, prospect_name, closer_id, 'closer', booker, brole from src returning id
)
update public.closer_calls c set pipeline_id = src.pid from src where c.id = src.cid and exists (select 1 from ins);

do $$
declare n integer;
begin
  loop
    update public.closer_calls c set pipeline_id = parent.pipeline_id
    from public.closer_calls parent
    where c.follow_up_of = parent.id and c.pipeline_id is null and parent.pipeline_id is not null;
    get diagnostics n = row_count;
    exit when n = 0;
  end loop;
end $$;

do $$
declare c public.closer_calls;
begin
  for c in select * from public.closer_calls where pipeline_id is not null order by pipeline_id, report_date, submitted_at loop
    perform private.pipeline_apply(c);
  end loop;
end $$;
update public.pipeline_moves set notified = true;

alter table public.closer_calls enable trigger closer_calls_history;
alter table public.closer_calls enable trigger closer_calls_touch;
