-- 1) A new closer outcome, Deposit: the prospect paid a deposit but has not closed in full.
--    It carries the amount collected, counts as a call that happened and was pitched, and is not a close.
-- 2) Setters and DM setters can add notes to their EOD (patterns, important conversations).

alter table public.closer_calls drop constraint closer_calls_outcome_check;
alter table public.closer_calls add constraint closer_calls_outcome_check check (outcome in (
  'closed_won', 'deposit', 'pitched_not_closed', 'follow_up_scheduled',
  'disqualified', 'no_show', 'cancelled', 'rescheduled', 'completed_not_pitched'));

alter table public.setter_eod add column notes text check (length(notes) <= 4000);
alter table public.dm_setter_eod add column notes text check (length(notes) <= 4000);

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
    if new.closer_id is distinct from old.closer_id then
      raise exception 'Only a manager can move a call to another closer' using errcode = '42501';
    end if;
    if new.lead_id is distinct from old.lead_id then
      raise exception 'Only a manager can change the lead on a call' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- Deposit joins "completed" and "pitched". The view is rebuilt, which also picks up newer call columns.
drop view public.closer_calls_scored;
create view public.closer_calls_scored with (security_invoker = true) as
select c.*,
  (c.outcome is not null)                                            as is_reported,
  (c.outcome is null)                                                as is_pending,
  (c.outcome is not null and c.outcome <> 'rescheduled')             as is_eligible,
  (c.outcome in ('closed_won', 'deposit', 'pitched_not_closed', 'follow_up_scheduled',
                 'disqualified', 'completed_not_pitched'))           as is_completed,
  (c.outcome in ('closed_won', 'deposit', 'pitched_not_closed', 'follow_up_scheduled')) as is_pitched,
  (c.outcome = 'closed_won')                                         as is_closed,
  (c.outcome = 'no_show')                                            as is_no_show,
  (c.outcome = 'disqualified')                                       as is_dq,
  (c.outcome = 'cancelled')                                          as is_cancelled,
  (c.outcome = 'rescheduled')                                        as is_rescheduled,
  (c.quality <= 2)                                                   as is_low_quality
from public.closer_calls c;
grant select on public.closer_calls_scored to authenticated;
