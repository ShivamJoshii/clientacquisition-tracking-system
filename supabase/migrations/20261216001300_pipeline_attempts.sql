-- Two ways to log a touch on a lead:
--   Contacted, no response: an attempt. Counts for the weekly cleanup only.
--   Communicating: they replied. Stops the rebook clock and resets the no-contact clock.
-- Additive only.

alter table public.pipeline
  add column last_attempt_at timestamptz,
  add column attempts integer not null default 0;

-- Attempts count per owner: a move to someone else starts the count again.
create or replace function private.pipeline_set(p_id uuid, p_stage text, p_owner uuid, p_owner_role text,
                                                p_due timestamptz, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare p record;
begin
  select * into p from pipeline where id = p_id for update;
  if p.stage is distinct from p_stage or p.owner_id is distinct from p_owner then
    update pipeline set stage = p_stage, owner_id = p_owner, owner_role = p_owner_role, due_at = p_due,
      stage_at = now(), warned_at = null, attempts = 0 where id = p_id;
    insert into pipeline_moves (pipeline_id, from_stage, to_stage, from_owner, to_owner, reason, by_rep)
    values (p_id, p.stage, p_stage, p.owner_id, p_owner, p_reason, public.current_rep_id());
  elsif p.due_at is distinct from p_due or p.owner_role is distinct from p_owner_role then
    update pipeline set due_at = p_due, owner_role = p_owner_role where id = p_id;
  end if;
end $$;

create function public.pipeline_attempted(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p public.pipeline;
begin
  p := private.pipeline_mine(p_id);
  if p.stage not in ('rebook', 'dialer', 'closer') then
    raise exception 'Only open leads can be marked contacted';
  end if;
  update pipeline set last_attempt_at = now(), attempts = attempts + 1 where id = p_id;
end $$;

create or replace function public.pipeline_stale(p_rep uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select count(*) from pipeline p, settings s
  where p.owner_id = p_rep and p.stage in ('dialer', 'closer', 'rebook')
    and greatest(p.stage_at, coalesce(p.last_contact_at, p.stage_at), coalesce(p.last_attempt_at, p.stage_at))
        < now() - make_interval(days => s.stale_days)
$$;

revoke execute on function public.pipeline_attempted(uuid) from public, anon;
grant execute on function public.pipeline_attempted(uuid) to authenticated;
