-- Closers pick a source for calls they add by hand, and DM setters get their own table on the
-- manager dashboard. Additive only.

alter table public.closer_calls add column source_id uuid references public.lead_sources (id);
create index closer_calls_source_idx on public.closer_calls (source_id);

-- DM setters for the dashboard's Setters tab: their EOD numbers plus what closers reported on
-- the calls they booked.
create function public.dash_dm_setters(p_from date, p_to date)
returns table (
  setter_id uuid, setter_name text, active boolean,
  new_messages bigint, follow_ups bigint, quality_convos bigint, links_sent bigint, calls_booked bigint, days_reported bigint,
  calls_attributed bigint, calls_pending bigint, no_shows bigint, no_show_rate numeric, dqs bigint, dq_rate numeric,
  closes bigint, cash numeric, avg_quality numeric
)
language plpgsql stable set search_path = public as $$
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
    select cs.setter_id sid, count(*) n,
      count(*) filter (where is_pending) pend,
      count(*) filter (where is_reported) rep,
      count(*) filter (where is_eligible) elig,
      count(*) filter (where is_no_show) ns,
      count(*) filter (where is_dq) dq,
      count(*) filter (where is_closed) cl,
      coalesce(sum(cash_collected), 0) cash,
      round(avg(quality), 2) avgq
    from closer_calls_scored cs where report_date between p_from and p_to group by cs.setter_id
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
revoke execute on function public.dash_dm_setters(date, date) from public, anon;
grant execute on function public.dash_dm_setters(date, date) to authenticated;

-- Calls by source, for calls a closer added by hand.
create function public.dash_call_sources(p_from date, p_to date)
returns table (source_name text, calls bigint, showed bigint, closes bigint, cash numeric)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_manager();
  return query
  select coalesce(s.name, 'No source'), count(*), count(*) filter (where cs.is_completed),
    count(*) filter (where cs.is_closed), coalesce(sum(cs.cash_collected), 0)
  from closer_calls_scored cs
  join closer_calls cc on cc.id = cs.id
  left join lead_sources s on s.id = cc.source_id
  where cs.report_date between p_from and p_to and cs.is_reported
  group by 1 order by 2 desc, 1;
end $$;
revoke execute on function public.dash_call_sources(date, date) from public, anon;
grant execute on function public.dash_call_sources(date, date) to authenticated;

-- A follow-up call keeps the source of the call it follows.
create or replace function public.closer_calls_next() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.next_call_date is not null then
    update public.closer_calls set report_date = new.next_call_date
      where follow_up_of = new.id and outcome is null and report_date <> new.next_call_date;
    if not exists (select 1 from public.closer_calls where follow_up_of = new.id) then
      insert into public.closer_calls
        (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, follow_up_of, source_id)
      values (new.closer_id, new.next_call_date, new.prospect_name, new.setter_id, new.triager_id,
              new.lead_id, new.id, new.source_id);
    end if;
  elsif tg_op = 'UPDATE' and old.next_call_date is not null then
    delete from public.closer_calls where follow_up_of = new.id and outcome is null;
  end if;
  return null;
end $$;

-- A closer can record the outcome of a call that is booked for a later day (it happened early).
-- The call moves to today, the day it actually took place, so no result ever sits on a future date.
create or replace function public.check_call_date() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.outcome is not null and new.report_date > public.team_today() then
    new.report_date := public.team_today();
  end if;
  return new;
end $$;
