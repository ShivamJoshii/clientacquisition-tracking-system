-- Discord: tag the person who missed (so Discord notifies them), an early reminder before the
-- cut-off, a nudge for closers with calls still missing an outcome, and a health check for Admin.

alter table public.reps add column discord_user_id text check (discord_user_id ~ '^[0-9]{15,22}$');
alter table public.settings add column reminder_minutes integer not null default 30
  check (reminder_minutes between 0 and 600); -- 0 = no early reminder

create table private.reminder_log (
  report_date date primary key,
  sent_at     timestamptz not null default now(),
  pending     integer not null,
  request_id  bigint
);

-- Setters and triagers with no EOD for the day, with their Discord ID when we have it.
create function private.missed_people(p_date date)
returns table (rep_name text, role text, discord_user_id text)
language sql stable set search_path = public as $$
  select r.name, rl.role, r.discord_user_id
  from reps r
  cross join lateral unnest(r.roles) as rl(role)
  where r.active
    and rl.role in ('setter', 'triager')
    and r.created_at::date <= p_date
    and not (rl.role = 'setter' and exists (
      select 1 from setter_eod e where e.rep_id = r.id and e.report_date = p_date))
    and not (rl.role = 'triager' and exists (
      select 1 from triager_eod e where e.rep_id = r.id and e.report_date = p_date))
  order by r.name, rl.role
$$;

-- Closers with calls from an earlier day (or today, after cut-off) that still have no outcome.
create function private.overdue_calls(p_date date)
returns table (rep_name text, discord_user_id text, calls bigint)
language sql stable set search_path = public as $$
  select r.name, r.discord_user_id, count(*)
  from closer_calls c join reps r on r.id = c.closer_id
  where c.outcome is null and c.report_date <= p_date and r.active
  group by r.id, r.name, r.discord_user_id
  order by r.name
$$;

create function private.tag(p_name text, p_discord_id text) returns text
language sql immutable as $$
  select case when p_discord_id is null then p_name else format('<@%s> %s', p_discord_id, p_name) end
$$;

-- Posts to the channel and pings only the listed people (never @everyone or roles).
create function private.discord_send(content text, user_ids text[]) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  url text;
begin
  select discord_webhook_url into url from private.alert_settings;
  if url is null then
    return null;
  end if;
  return net.http_post(
    url := url,
    body := jsonb_build_object('content', left(content, 1900), 'allowed_mentions',
      jsonb_build_object('parse', '[]'::jsonb,
        'users', to_jsonb(coalesce((select array_agg(distinct u) from unnest(user_ids) u where u is not null), '{}'::text[])))),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end $$;

-- Called every 10 minutes by pg_cron (same job as before).
-- Before the cut-off: one early reminder. After it: one message with who missed and who owes outcomes.
create or replace function private.send_missed_report_alert() returns text
language plpgsql security definer set search_path = public as $$
declare
  s record;
  today date := public.team_today();
  now_local time;
  missed text; overdue text;
  ids text[]; ids2 text[];
  n integer; m integer;
  req bigint;
begin
  select * into s from settings;
  now_local := (now() at time zone s.time_zone)::time;

  if now_local < s.cutoff_time then
    if s.reminder_minutes > 0
       and now_local >= greatest(s.cutoff_time - make_interval(mins => s.reminder_minutes), time '00:00')
       and s.cutoff_time - make_interval(mins => s.reminder_minutes) < s.cutoff_time
       and not exists (select 1 from private.reminder_log where report_date = today) then
      select count(*), string_agg(format('• %s (%s)', private.tag(rep_name, discord_user_id), role), E'\n'),
             array_agg(discord_user_id)
        into n, missed, ids from private.missed_people(today);
      if n > 0 then
        req := private.discord_send(format(
          E'**Reminder: daily report due by %s**\nNot in yet:\n%s',
          to_char(s.cutoff_time, 'FMHH12:MI AM'), missed), ids);
      end if;
      insert into private.reminder_log (report_date, pending, request_id) values (today, n, req);
      return format('reminder: %s pending', n);
    end if;
    return 'before cut-off';
  end if;

  if exists (select 1 from private.alert_log where report_date = today) then
    return 'already sent';
  end if;
  select count(*), string_agg(format('• %s (%s)', private.tag(rep_name, discord_user_id), role), E'\n'),
         array_agg(discord_user_id)
    into n, missed, ids from private.missed_people(today);
  select count(*), string_agg(format('• %s (%s)', private.tag(rep_name, discord_user_id), calls), E'\n'),
         array_agg(discord_user_id)
    into m, overdue, ids2 from private.overdue_calls(today);
  if n > 0 or m > 0 then
    req := private.discord_send(concat_ws(E'\n\n',
      case when n > 0 then format(E'**Missed daily report: %s**\n%s\n\nCut-off was %s (%s).',
        to_char(today, 'Dy, Mon FMDD'), missed, to_char(s.cutoff_time, 'FMHH12:MI AM'), s.time_zone) end,
      case when m > 0 then format(E'**Calls still missing an outcome**\n%s', overdue) end),
      ids || ids2);
  end if;
  insert into private.alert_log (report_date, missed_count, request_id) values (today, n, req);
  return format('%s missed, %s closers with open calls', n, m);
end $$;

-- What Admin shows under System health. Each check is true when healthy.
create function public.system_health()
returns table (item text, ok boolean, detail text)
language plpgsql stable security definer set search_path = public as $$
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
  where lead_id is null and (setter_id is null or triager_id is null) and report_date >= public.team_today() - 29;
  item := 'Calls without a lead'; ok := n = 0;
  detail := case when n = 0 then 'Every recent call is tied to who sent it.'
    else format('%s calls in the last 30 days were added by a closer with no setter or triager. See the list below.', n) end;
  return next;
end $$;
revoke execute on function public.system_health() from public, anon;
grant execute on function public.system_health() to authenticated;
