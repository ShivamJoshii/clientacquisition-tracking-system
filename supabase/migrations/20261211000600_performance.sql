-- Individual performance: setters also report pickups and quality conversations, and one
-- function returns a person's numbers per day for the graphs (or the whole team's, for averages).

alter table public.setter_eod add column pickups integer check (pickups >= 0);
alter table public.setter_eod add column quality_convos integer check (quality_convos >= 0);
alter table public.setter_eod add constraint setter_eod_pickups_le_dials check (pickups <= dials);
alter table public.setter_eod add constraint setter_eod_quality_le_pickups check (quality_convos <= pickups);

-- p_rep = a person (themselves, or anyone for a manager); p_rep null = the whole team.
-- "sent" columns follow the calls a person booked for closers: show, no-show and DQ are judged
-- on the first call with each lead; closes and cash count on any call, follow-ups included.
create function public.perf_daily(p_rep uuid, p_from date, p_to date)
returns table (
  day date,
  dials bigint, pickups bigint, quality_convos bigint, sets_booked bigint, dials_tracked bigint,
  t_on_calendar bigint, t_held bigint, t_dq bigint, t_pushed bigint,
  s_reported bigint, s_showed bigint, s_no_show bigint, s_dq bigint, s_closed bigint, s_quality_sum bigint, s_rated bigint,
  g_reported bigint, g_showed bigint, g_no_show bigint, g_dq bigint, g_closed bigint, g_quality_sum bigint, g_rated bigint,
  c_reported bigint, c_showed bigint, c_no_show bigint, c_dq bigint, c_closed bigint, c_cash numeric, c_pending bigint
)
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
    from calls where setter_id is not null and (p_rep is null or setter_id = p_rep) group by 1),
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
revoke execute on function public.perf_daily(uuid, date, date) from public, anon;
grant execute on function public.perf_daily(uuid, date, date) to authenticated;

-- For a closer: who sent the calls they took, and how many of those were DQs.
create function public.perf_senders(p_rep uuid, p_from date, p_to date)
returns table (sender_id uuid, sender_name text, sender_role text, calls bigint, showed bigint, dqs bigint, closes bigint, avg_quality numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if p_rep is distinct from public.current_rep_id() and not public.is_manager() then
    raise exception 'You can only see your own performance' using errcode = '42501';
  end if;
  return query
  select r.id, r.name, x.role, count(*) filter (where c.is_eligible), count(*) filter (where c.is_completed),
    count(*) filter (where c.is_dq), count(*) filter (where c.is_closed), round(avg(c.quality), 1)
  from closer_calls_scored c
  cross join lateral (values ('setter', c.setter_id), ('triager', c.triager_id)) x(role, id)
  join reps r on r.id = x.id
  where c.closer_id = p_rep and c.report_date between p_from and p_to and c.follow_up_of is null
  group by r.id, r.name, x.role
  having count(*) filter (where c.is_eligible) > 0
  order by count(*) filter (where c.is_dq) desc, r.name;
end $$;
revoke execute on function public.perf_senders(uuid, date, date) from public, anon;
grant execute on function public.perf_senders(uuid, date, date) to authenticated;

-- Per lead source: what was booked and what became of it (managers).
create function public.perf_sources(p_from date, p_to date)
returns table (source_id uuid, source_name text, leads bigint, reported bigint, showed bigint, no_shows bigint, dqs bigint, closes bigint, cash numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  select s.id, s.name, count(distinct l.id),
    count(c.id) filter (where c.follow_up_of is null and c.is_eligible),
    count(c.id) filter (where c.follow_up_of is null and c.is_completed),
    count(c.id) filter (where c.follow_up_of is null and c.is_no_show),
    count(c.id) filter (where c.follow_up_of is null and c.is_dq),
    count(c.id) filter (where c.is_closed), coalesce(sum(c.cash_collected), 0)
  from lead_sources s
  join leads l on l.source_id = s.id and l.booked_on between p_from and p_to
  left join closer_calls_scored c on c.lead_id = l.id
  group by s.id, s.name
  order by count(distinct l.id) desc, s.name;
end $$;
revoke execute on function public.perf_sources(date, date) from public, anon;
grant execute on function public.perf_sources(date, date) to authenticated;
