-- Pipeline Discord messages are off unless a manager turns them on. The clock still runs and
-- still marks each handoff and warning as handled, so turning it on later does not post a backlog.

alter table public.settings add column pipeline_discord boolean not null default false;

create or replace function private.pipeline_tick() returns text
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

  if msg <> '' and s.pipeline_discord then
    req := private.discord_send(msg, ids);
  end if;
  return format('%s moved, %s dropped', moved, dropped);
end $$;
