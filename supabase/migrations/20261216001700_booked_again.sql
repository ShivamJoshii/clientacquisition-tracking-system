-- The closer's form asks "Has this person been booked again?" on every call that did not end in a
-- close or a DQ. Yes carries the new date: the next call goes on the closer's list and the lead stays
-- with the closer. No on a no-show, cancel or reschedule sends the lead back to whoever booked it.
-- Additive only: two functions replaced, one trigger added.

create or replace function public.closer_calls_rules() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.outcome is distinct from 'closed_won' then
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
  if new.outcome is null or new.outcome not in ('closed_won', 'pitched_not_closed', 'follow_up_scheduled',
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
    if new.closer_id is distinct from old.closer_id then
      raise exception 'Only a manager can move a call to another closer' using errcode = '42501';
    end if;
    if new.lead_id is distinct from old.lead_id then
      raise exception 'Only a manager can change the lead on a call' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create or replace function private.pipeline_apply(c public.closer_calls) returns void
language plpgsql security definer set search_path = public as $$
declare
  p record;
  s record;
  rname text := (select name from reps where id = c.closer_id);
  v_what text := case c.outcome when 'no_show' then 'No-show' when 'cancelled' then 'Cancelled' else 'Rescheduled' end;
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
    when c.outcome in ('no_show', 'cancelled', 'rescheduled') and c.next_call_date is not null then
      -- Already booked again: the closer keeps it, and the new call is on their list.
      perform private.pipeline_set(p.id, 'booked', c.closer_id, 'closer', null,
        format('%s, booked again with %s for %s', v_what, rname, to_char(c.next_call_date, 'Dy, Mon FMDD')));
    when c.outcome in ('no_show', 'cancelled', 'rescheduled') then
      if p.booked_by is not null and exists (select 1 from reps where id = p.booked_by and active) then
        perform private.pipeline_set(p.id, 'rebook', p.booked_by, p.booked_role,
          now() + make_interval(hours => s.rebook_hours),
          v_what || ', not booked again: back to who booked it');
      else
        perform private.to_dialer(p.id, v_what || ' with nobody to send it back to');
      end if;
    else
      -- Pitched - Not Closed, Follow-Up Scheduled, Completed - Not Pitched: the closer keeps a qualified lead.
      update pipeline set last_contact_at = now() where id = p.id;
      perform private.pipeline_set(p.id, 'closer', c.closer_id, 'closer',
        case when p.stage = 'closer' and p.owner_id = c.closer_id then p.due_at
             else now() + make_interval(days => s.closer_days) end,
        'Qualified: ' || rname || ' owns it');
  end case;
end $$;

-- Adding or removing the new date later, without changing the outcome, moves the lead too.
create trigger closer_calls_pipeline_next after update of next_call_date on public.closer_calls
  for each row when (old.next_call_date is distinct from new.next_call_date
    and old.outcome is not distinct from new.outcome and old.closer_id is not distinct from new.closer_id)
  execute function private.closer_calls_pipeline();
