-- Closers can hand a lead to another closer, and a closer's EOD can carry cash collected
-- outside of calls plus a note. Additive: two columns, one new function, one rule relaxed.

alter table public.closer_eod
  add column if not exists cash_collected numeric(12,2) check (cash_collected >= 0),
  add column if not exists notes text check (notes is null or length(notes) <= 4000);

create or replace function public.closer_calls_rules() returns trigger
language plpgsql set search_path = public as $$
begin
  -- Cash is recorded on a close and on a deposit.
  if new.outcome is null or new.outcome not in ('closed_won', 'deposit') then
    new.cash_collected := null;
  end if;
  if new.setter_id is not null and not exists (
       select 1 from public.reps where id = new.setter_id and roles && array['setter', 'dm_setter']) then
    raise exception 'Setter responsible must have the setter role';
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

-- Hands a lead a closer owns (a booked call, or a qualified lead they are working) to another
-- closer: the lead, its open calls and its place on the pipeline all move. Managers can do it
-- for anyone.
create function public.pipeline_transfer(p_id uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  p record;
  r record;
  me uuid := public.current_rep_id();
begin
  select * into p from pipeline where id = p_id for update;
  select * into r from reps where id = p_to and active and 'closer' = any(roles);
  if p.id is null then raise exception 'Lead not found'; end if;
  if p.owner_role is distinct from 'closer' or p.stage not in ('booked', 'closer') then
    raise exception 'Only a lead that is with a closer can be handed to another closer';
  end if;
  if not public.is_manager() and (p.owner_id is distinct from me or not public.has_role('closer')) then
    raise exception 'You can only hand over your own leads' using errcode = '42501';
  end if;
  if r.id is null then raise exception 'Pick an active closer'; end if;
  if r.id = p.owner_id then raise exception 'This lead is already with %', r.name; end if;

  perform private.pipeline_set(p_id, p.stage, p_to, 'closer', p.due_at,
    format('Handed over to %s by %s', r.name, coalesce((select name from reps where id = me), 'a manager')));
  perform set_config('app.transfer', '1', true);
  -- The lead itself follows only while its first call has no result yet (after that the lead
  -- record keeps the closer who took that call; the open follow-up and the pipeline still move).
  update leads l set closer_id = p_to where l.id = p.lead_id and l.closer_id is distinct from p_to
    and not exists (select 1 from closer_calls c where c.lead_id = l.id and c.follow_up_of is null and c.outcome is not null);
  update closer_calls set closer_id = p_to where pipeline_id = p_id and outcome is null and closer_id is distinct from p_to;
  perform set_config('app.transfer', '', true);
end $$;
revoke execute on function public.pipeline_transfer(uuid, uuid) from public, anon;
grant execute on function public.pipeline_transfer(uuid, uuid) to authenticated;
