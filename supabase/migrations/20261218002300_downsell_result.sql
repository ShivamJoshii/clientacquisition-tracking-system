-- What happened on the downsell call. The triager picks the call they pushed to downsell and
-- says whether it closed, how much was collected and any notes. Additive only.
alter table public.triage_calls
  add column if not exists downsell_result text check (downsell_result in ('closed', 'not_closed')),
  add column if not exists downsell_cash   numeric(12,2) check (downsell_cash >= 0),
  add column if not exists downsell_notes  text check (downsell_notes is null or length(downsell_notes) <= 4000),
  add column if not exists downsell_at     timestamptz;
alter table public.triage_calls add constraint triage_calls_downsell_result
  check (downsell_result is null or (outcome = 'downsell' and (downsell_result <> 'closed' or downsell_cash is not null)));

-- A closed downsell is a win on the pipeline. Not closed leaves the lead with the triager,
-- who marks it Rebooked, Lost or DQ from My pipeline.
create function private.triage_downsell_result() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if new.downsell_result is not distinct from old.downsell_result or new.pipeline_id is null then return null; end if;
  select * into p from pipeline where id = new.pipeline_id;
  if not found then return null; end if;
  if new.downsell_result = 'closed' and p.stage = 'rebook' then
    perform private.pipeline_set(p.id, 'won', p.owner_id, p.owner_role, null, 'Downsell closed');
  elsif new.downsell_result is distinct from 'closed' and old.downsell_result = 'closed' and p.stage = 'won' then
    perform private.pipeline_set(p.id, 'rebook', p.owner_id, p.owner_role, null, 'Downsell result corrected');
  end if;
  return null;
end $$;
revoke execute on function private.triage_downsell_result() from public, anon, authenticated;
create trigger triage_calls_downsell_result after update on public.triage_calls
  for each row execute function private.triage_downsell_result();
