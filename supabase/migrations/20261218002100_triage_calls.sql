-- Triagers report call by call, like closers, instead of typing totals at the end of the day.
-- Each triage call has a prospect, a source and one of five outcomes; the day's totals in
-- triager_eod are counted from these calls when the triager confirms their EOD.
-- Additive only: one new table, new functions and triggers. Nothing existing is changed.

create table public.triage_calls (
  id            uuid primary key default gen_random_uuid(),
  triager_id    uuid not null references public.reps (id),
  report_date   date not null,
  prospect_name text not null check (length(trim(prospect_name)) between 1 and 200),
  source_id     uuid not null references public.lead_sources (id),
  -- The setter or DM setter who booked the triage call, when known: a no-show goes back to them.
  setter_id     uuid references public.reps (id),
  outcome       text not null check (outcome in ('pushed', 'dq', 'bad_fit', 'no_show', 'nurture')),
  dq_reason_id  uuid references public.dq_reasons (id),
  -- Pushed to Closer: the lead that was booked. Removing that lead removes this call too.
  lead_id       uuid unique references public.leads (id) on delete cascade,
  -- No Show and Nurture: the pipeline entry this call opened.
  pipeline_id   uuid references public.pipeline (id) on delete set null,
  ghl_updated   boolean,
  notes         text check (notes is null or length(notes) <= 4000),
  submitted_at  timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((outcome = 'dq') = (dq_reason_id is not null)),
  check ((outcome = 'pushed') = (lead_id is not null))
);
create index triage_calls_triager_idx on public.triage_calls (triager_id, report_date);
create index triage_calls_date_idx on public.triage_calls (report_date);

create trigger triage_calls_touch before update on public.triage_calls
  for each row execute function public.touch_updated_at();
create trigger triage_calls_date before insert or update on public.triage_calls
  for each row execute function public.check_report_date();
create trigger triage_calls_history after update or delete on public.triage_calls
  for each row execute function public.log_edit();

alter table public.triage_calls enable row level security;
create policy triage_calls_read on public.triage_calls for select to authenticated
  using (triager_id = public.current_rep_id() or public.is_manager());
create policy triage_calls_insert on public.triage_calls for insert to authenticated
  with check ((triager_id = public.current_rep_id() and public.has_role('triager')) or public.is_manager());
create policy triage_calls_update on public.triage_calls for update to authenticated
  using (triager_id = public.current_rep_id() or public.is_manager())
  with check (triager_id = public.current_rep_id() or public.is_manager());
create policy triage_calls_delete on public.triage_calls for delete to authenticated
  using (triager_id = public.current_rep_id() or public.is_manager());
grant select, insert, update, delete on public.triage_calls to authenticated;
revoke all on public.triage_calls from anon;

-- ---------------------------------------------------------------------------
-- Where the prospect goes next.
--   No Show: back to whoever booked the triage call for the response window (72 hours),
--            or to the triager when nobody is named. After that the usual rules apply.
--   Nurture: stays with the triager, clock stopped, until they mark it Rebooked, Lost or DQ.
--   Pushed to Closer: the lead that was booked already has its own pipeline entry.
--   DQ and Bad Fit: out, nothing to chase.
-- ---------------------------------------------------------------------------
create function private.triage_apply() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pid uuid;
  owner uuid;
  orole text;
  tname text;
begin
  if new.outcome not in ('no_show', 'nurture') then return new; end if;
  select name into tname from reps where id = new.triager_id;
  if new.outcome = 'no_show' and new.setter_id is not null
     and exists (select 1 from reps where id = new.setter_id and active) then
    owner := new.setter_id;
    select case when 'setter' = any(roles) then 'setter' else 'dm_setter' end into orole from reps where id = owner;
  else
    owner := new.triager_id;
    orole := 'triager';
  end if;
  insert into pipeline (name, stage, owner_id, owner_role, booked_by, booked_role, due_at, last_contact_at)
  values (new.prospect_name, 'rebook', owner, orole, owner, orole,
          case when new.outcome = 'no_show' then now() + make_interval(hours => (select rebook_hours from settings)) end,
          case when new.outcome = 'nurture' then now() end)
  returning id into pid;
  insert into pipeline_moves (pipeline_id, from_stage, to_stage, from_owner, to_owner, reason, by_rep, notified)
  values (pid, null, 'rebook', null, owner,
          case when new.outcome = 'nurture' then 'Nurture after a triage call with ' || coalesce(tname, 'a triager')
               else 'No-show on a triage call with ' || coalesce(tname, 'a triager') end,
          public.current_rep_id(), true);
  new.pipeline_id := pid;
  return new;
end $$;
create trigger triage_calls_apply before insert on public.triage_calls
  for each row execute function private.triage_apply();

-- Removing a triage call logged by mistake takes its pipeline entry with it, unless the
-- lead has moved on since (rebooked, handed over, closed).
create function private.triage_unapply() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.pipeline_id is not null then
    delete from pipeline p where p.id = old.pipeline_id and p.stage = 'rebook' and p.lead_id is null
      and not exists (select 1 from closer_calls c where c.pipeline_id = p.id);
  end if;
  return old;
end $$;
create trigger triage_calls_unapply after delete on public.triage_calls
  for each row execute function private.triage_unapply();

-- ---------------------------------------------------------------------------
-- The day's totals, counted from the calls. Held = every outcome except No Show.
-- triager_eod keeps its meaning (one row = that day's EOD was confirmed), so the dashboard,
-- the EOD tracker, the missed-report alert and the performance pages keep working unchanged.
-- ---------------------------------------------------------------------------
create function public.triage_day(p_triager uuid, p_date date)
returns table (calls bigint, held bigint, pushed bigint, dq bigint, bad_fit bigint, no_show bigint, nurture bigint, ghl_missing bigint)
language sql stable security invoker set search_path = public as $$
  select count(*), count(*) filter (where outcome <> 'no_show'),
         count(*) filter (where outcome = 'pushed'), count(*) filter (where outcome = 'dq'),
         count(*) filter (where outcome = 'bad_fit'), count(*) filter (where outcome = 'no_show'),
         count(*) filter (where outcome = 'nurture'), count(*) filter (where ghl_updated is not true)
  from triage_calls where triager_id = p_triager and report_date = p_date
$$;
revoke execute on function public.triage_day(uuid, date) from public, anon;
grant execute on function public.triage_day(uuid, date) to authenticated;

-- A call added, changed or removed after the EOD was confirmed refreshes that EOD.
create function private.triage_refresh_eod() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select o.triager_id, o.report_date from (select old.*) o where tg_op in ('UPDATE', 'DELETE')
    union
    select n.triager_id, n.report_date from (select new.*) n where tg_op in ('INSERT', 'UPDATE')
  loop
    update triager_eod e set
      calls_on_calendar = d.calls, calls_held = d.held, dq = d.dq, ghl_updated = (d.ghl_missing = 0)
    from (select count(*) calls, count(*) filter (where outcome <> 'no_show') held,
                 count(*) filter (where outcome = 'dq') dq, count(*) filter (where ghl_updated is not true) ghl_missing
          from triage_calls where triager_id = r.triager_id and report_date = r.report_date) d
    where e.rep_id = r.triager_id and e.report_date = r.report_date
      and (e.calls_on_calendar, e.calls_held, e.dq, e.ghl_updated) is distinct from (d.calls::int, d.held::int, d.dq::int, d.ghl_missing = 0);
  end loop;
  return null;
end $$;
create trigger triage_calls_refresh_eod after insert or update or delete on public.triage_calls
  for each row execute function private.triage_refresh_eod();
