-- Password sign-in: managers create each rep's login with a temporary password,
-- and the rep must choose their own password before using the app.

alter table public.reps add column must_change_password boolean not null default true;

-- A signed-in rep clears their own flag after choosing a new password.
create or replace function public.mark_password_changed() returns void
language sql security definer set search_path = public as $$
  update public.reps set must_change_password = false where id = public.current_rep_id()
$$;
revoke execute on function public.mark_password_changed() from public, anon;
grant execute on function public.mark_password_changed() to authenticated;
