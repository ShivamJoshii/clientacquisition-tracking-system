-- A sixth triage outcome: Pushed to Downsell. The triager meets the prospect again to sell
-- a downsell plan, so the call carries the date of that next meeting and the lead stays on
-- the triager's pipeline (clock stopped) until they mark it Rebooked, Lost or DQ.
alter table public.triage_calls add column if not exists follow_up_date date;
alter table public.triage_calls drop constraint triage_calls_outcome_check;
alter table public.triage_calls add constraint triage_calls_outcome_check
  check (outcome in ('pushed', 'downsell', 'dq', 'bad_fit', 'no_show', 'nurture'));
alter table public.triage_calls add constraint triage_calls_downsell_date
  check (outcome <> 'downsell' or follow_up_date is not null);

create or replace function private.triage_apply() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pid uuid;
  owner uuid;
  orole text;
  tname text;
begin
  if new.outcome not in ('no_show', 'nurture', 'downsell') then return new; end if;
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
          case when new.outcome <> 'no_show' then now() end)
  returning id into pid;
  insert into pipeline_moves (pipeline_id, from_stage, to_stage, from_owner, to_owner, reason, by_rep, notified)
  values (pid, null, 'rebook', null, owner,
          case new.outcome
            when 'nurture' then 'Nurture after a triage call with ' || coalesce(tname, 'a triager')
            when 'downsell' then 'Downsell call' || coalesce(' on ' || to_char(new.follow_up_date, 'Mon FMDD'), '') || ' with ' || coalesce(tname, 'a triager')
            else 'No-show on a triage call with ' || coalesce(tname, 'a triager') end,
          public.current_rep_id(), true);
  new.pipeline_id := pid;
  return new;
end $$;
