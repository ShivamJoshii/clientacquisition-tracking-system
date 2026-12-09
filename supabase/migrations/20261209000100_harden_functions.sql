-- Security advisor fixes: pin search_path on every function, and stop the
-- trigger functions and helpers from being callable over the public API by
-- signed-out visitors. Signed-in reps keep the helpers the access rules use.

alter function public.require_manager() set search_path = public;
alter function public.touch_updated_at() set search_path = public;
alter function public.check_report_date() set search_path = public;
alter function public.closer_calls_rules() set search_path = public;
alter function public.ratio(numeric, numeric) set search_path = public;

-- Trigger functions: never called directly.
revoke execute on function public.block_unknown_signups(), public.log_edit(),
  public.touch_updated_at(), public.check_report_date(), public.closer_calls_rules()
  from public, anon, authenticated;

-- Helpers used by the access rules: signed-in only.
revoke execute on function public.current_rep_id(), public.current_rep_role(),
  public.is_manager(), public.team_today(), public.require_manager()
  from public, anon;
grant execute on function public.current_rep_id(), public.current_rep_role(),
  public.is_manager(), public.team_today(), public.require_manager(), public.ratio(numeric, numeric)
  to authenticated;
