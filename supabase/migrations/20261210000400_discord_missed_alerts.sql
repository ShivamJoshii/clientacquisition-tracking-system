-- Discord alert: once a day, after the cut-off, post the setters and triagers who
-- did not file their EOD to a Discord channel (via a channel webhook).
-- Runs inside the database with pg_cron + pg_net, so it works even if nobody opens the app.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.alert_settings (
  id                  boolean primary key default true check (id),
  discord_webhook_url text,
  updated_at          timestamptz not null default now()
);
insert into private.alert_settings default values;

create table private.alert_log (
  report_date  date primary key,
  sent_at      timestamptz not null default now(),
  missed_count integer not null,
  request_id   bigint
);

-- Setters and triagers with no EOD for the day (one line per missing role).
create or replace function private.missed_reports(p_date date)
returns table (rep_name text, role text)
language sql stable set search_path = public as $$
  select r.name, rl.role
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

create or replace function private.discord_post(content text) returns bigint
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
    body := jsonb_build_object('content', left(content, 1900), 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb)),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end $$;

-- Called every 10 minutes by pg_cron. Sends at most one message per day, after the cut-off.
create or replace function private.send_missed_report_alert() returns text
language plpgsql security definer set search_path = public as $$
declare
  s record;
  today date := public.team_today();
  missed text;
  n integer;
  req bigint;
begin
  select * into s from settings;
  if (now() at time zone s.time_zone)::time < s.cutoff_time then
    return 'before cut-off';
  end if;
  if exists (select 1 from private.alert_log where report_date = today) then
    return 'already sent';
  end if;
  select count(*), string_agg(format('• %s (%s)', rep_name, role), E'\n')
    into n, missed from private.missed_reports(today);
  if n > 0 then
    req := private.discord_post(format(
      E'**Missed daily report: %s**\n%s\n\nCut-off was %s (%s).',
      to_char(today, 'Dy, Mon FMDD'), missed, to_char(s.cutoff_time, 'FMHH12:MI AM'), s.time_zone));
  end if;
  insert into private.alert_log (report_date, missed_count, request_id) values (today, n, req);
  return format('%s missed', n);
end $$;

select cron.schedule('missed-report-alert', '*/10 * * * *', 'select private.send_missed_report_alert()');

-- Manager controls (used by the Admin screen).
create or replace function public.discord_alert_status()
returns table (configured boolean, last_sent date, last_missed integer)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query
  select (select discord_webhook_url is not null from private.alert_settings),
         l.report_date, l.missed_count
  from (select 1) x
  left join lateral (select * from private.alert_log order by report_date desc limit 1) l on true;
end $$;

create or replace function public.set_discord_webhook(p_url text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_manager();
  if p_url is not null and p_url !~ '^https://(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$' then
    raise exception 'That is not a Discord webhook URL';
  end if;
  update private.alert_settings set discord_webhook_url = nullif(trim(p_url), ''), updated_at = now() where id;
end $$;

create or replace function public.send_discord_test() returns void
language plpgsql security definer set search_path = public as $$
declare
  n integer;
  missed text;
begin
  perform public.require_manager();
  if (select discord_webhook_url from private.alert_settings) is null then
    raise exception 'Add a Discord webhook first';
  end if;
  select count(*), coalesce(string_agg(format('• %s (%s)', rep_name, role), E'\n'), 'nobody')
    into n, missed from private.missed_reports(public.team_today());
  perform private.discord_post(format(
    E'**Test from the Sales EOD Tracker.** Missed-report alerts will post here after the daily cut-off.\nRight now, not yet reported today: %s',
    case when n = 0 then 'nobody' else E'\n' || missed end));
end $$;

revoke execute on function public.discord_alert_status(), public.set_discord_webhook(text), public.send_discord_test()
  from public, anon;
grant execute on function public.discord_alert_status(), public.set_discord_webhook(text), public.send_discord_test()
  to authenticated;
