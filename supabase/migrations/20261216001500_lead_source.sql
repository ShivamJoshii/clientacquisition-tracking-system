-- The person who books a lead picks where it came from. The source travels to the closer's call,
-- so the "calls by source" report counts booked leads as well as hand-added calls.
-- Additive only: one function replaced, no table or column changes.

create or replace function public.leads_sync_call() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, lead_id, source_id)
    values (new.closer_id, new.call_date, new.name,
            case when new.booked_role in ('setter', 'dm_setter') then new.booked_by end,
            case when new.booked_role = 'triager' then new.booked_by end,
            new.id, new.source_id);
  else
    update public.closer_calls
    set prospect_name = new.name
    where lead_id = new.id and prospect_name is distinct from new.name;
    update public.closer_calls
    set source_id = new.source_id
    where lead_id = new.id and new.source_id is distinct from old.source_id and source_id is distinct from new.source_id;
    update public.closer_calls
    set closer_id = new.closer_id, report_date = new.call_date
    where lead_id = new.id and follow_up_of is null and outcome is null
      and (closer_id, report_date) is distinct from (new.closer_id, new.call_date);
  end if;
  return new;
end $$;
