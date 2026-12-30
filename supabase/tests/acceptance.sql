-- Acceptance tests from Sara's plan, plus the access and edit rules.
-- Each check raises an error (and stops the run) if it fails.
\set QUIET on
\pset tuples_only on

create function public.assert_eq(label text, actual anyelement, expected anyelement) returns void
language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL: % (got %, expected %)', label, actual, expected;
  end if;
  raise notice 'PASS: %', label;
end $$;
grant execute on function public.assert_eq(text, anyelement, anyelement) to authenticated;

create function public.expect_error(label text, stmt text) returns void
language plpgsql as $$
begin
  execute stmt;
  raise exception 'FAIL: % (statement succeeded)', label;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  raise notice 'PASS: % (blocked: %)', label, sqlerrm;
end $$;
grant execute on function public.expect_error(text, text) to authenticated;

create function public.login(email text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', md5(email)::uuid, 'email', email, 'role', 'authenticated')::text, false) $$;
grant execute on function public.login(text) to authenticated;

-- The original tests type booked counts by hand, as before leads existed.
update settings set leads_since = '2999-01-01' where id;

-- Rep list
insert into reps (name, email, roles) values
  ('Maya Manager', 'maya@example.com', '{manager}'),
  ('Sam Setter',   'sam@example.com',  '{setter}'),
  ('Sid Setter',   'sid@example.com',  '{setter}'),
  ('Cara Closer',  'cara@example.com', '{closer}'),
  ('Cole Closer',  'cole@example.com', '{closer}'),
  ('Tia Triager',  'tia@example.com',  '{triager,setter}');  -- two roles

-- Sign-ups: only emails on the rep list can create a login.
insert into auth.users (email) values ('sam@example.com');
select assert_eq('Rep on the list can create a login', (select count(*) from auth.users), 1::bigint);
select expect_error('Unknown email cannot create a login',
  $$insert into auth.users (email) values ('stranger@example.com')$$);

-- Test 1: a setter submits 300 dials and 5 sets.
select login('sam@example.com');
set role authenticated;
insert into setter_eod (rep_id, report_date, dials, sets_booked)
  values (current_rep_id(), team_today(), 300, 5);

-- Test 5: a second setter EOD on the same day updates the first one (app uses upsert).
insert into setter_eod (rep_id, report_date, dials, sets_booked)
  values (current_rep_id(), team_today(), 310, 6)
  on conflict (rep_id, report_date) do update set dials = excluded.dials, sets_booked = excluded.sets_booked;
select assert_eq('Second setter EOD same day leaves one row', (select count(*) from setter_eod), 1::bigint);
select assert_eq('Second setter EOD same day updates the numbers', (select dials from setter_eod), 310);
-- put it back to the test values
update setter_eod set dials = 300, sets_booked = 5;

-- Test 8 (part): a rep cannot open the dashboard.
select expect_error('Setter cannot open the dashboard', 'select * from dash_overview(team_today(), team_today())');
select expect_error('Setter cannot open the setters tab', 'select * from dash_setters(team_today(), team_today())');
select expect_error('Setter cannot see Submitted / Missing', 'select * from submission_status(team_today())');
select expect_error('Setter cannot file a setter EOD for someone else',
  $$insert into setter_eod (rep_id, report_date, dials, sets_booked)
    select id, team_today(), 1, 1 from reps where email = 'sid@example.com'$$);
select expect_error('Setter cannot log closer calls',
  $$insert into closer_calls (closer_id, report_date, prospect_name) values (current_rep_id(), team_today(), 'X')$$);
select expect_error('Setter cannot add reps',
  $$insert into reps (name, email, roles) values ('Eve', 'eve@example.com', '{manager}')$$);
select expect_error('Setter cannot file for a future date',
  $$update setter_eod set report_date = team_today() + 1$$);
reset role;

-- Pat and Ned below have a setter and a triager, like a call saved before the rule that the two
-- are never on the same call. Sam holds the DM setter role for a moment so they can be saved.
update reps set roles = '{setter,dm_setter}' where email = 'sam@example.com';
-- Test 2: closer logs three calls. Closed Won + No-Show for setter A (Sam), Disqualified for setter B (Sid).
select login('cara@example.com');
set role authenticated;
insert into closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, outcome, cash_collected, quality, dq_reason_id)
select current_rep_id(), team_today(), v.p, (select id from reps where email = v.s),
  (select id from reps where email = v.t), v.o, v.c, v.q,
  case when v.o = 'disqualified' then (select id from dq_reasons where name = 'Wrong fit') end
from (values
  ('Pat Prospect', 'sam@example.com', 'tia@example.com', 'closed_won', 5000.00, 5),
  ('Ned Noshow',   'sam@example.com', 'tia@example.com', 'no_show',    999.00, 3),  -- cash and rating ignored: no call happened
  ('Dee Dq',       'sid@example.com', null,              'disqualified', null, 1)
) v(p, s, t, o, c, q);
reset role;
update reps set roles = '{setter}' where email = 'sam@example.com';
select login('cara@example.com');
set role authenticated;
do $$ begin
  insert into closer_calls (closer_id, report_date, prospect_name, outcome) values (current_rep_id(), team_today(), 'No Rating', 'pitched_not_closed');
  raise exception 'undo';
exception when others then
  if sqlerrm <> 'undo' then raise exception 'FAIL: A call that happened saves without a rating (%)', sqlerrm; end if;
  raise notice 'PASS: A call that happened saves without a rating';
end $$;
select expect_error('Triager responsible must be a triager',
  $$insert into closer_calls (closer_id, report_date, prospect_name, triager_id) select current_rep_id(), team_today(), 'X', id from reps where email = 'sam@example.com'$$);
select assert_eq('Rating is dropped on a no-show', (select quality from closer_calls where prospect_name = 'Ned Noshow'), null::smallint);

-- Test 7: a call with no setter (Unassigned), and a pending call with no outcome yet.
insert into closer_calls (closer_id, report_date, prospect_name, setter_id, outcome, quality)
  values (current_rep_id(), team_today(), 'Una Assigned', null, 'pitched_not_closed', 3),
         (current_rep_id(), team_today(), 'Pen Ding', (select id from reps where email = 'sam@example.com'), null, null);

select assert_eq('Cash is dropped on a call that did not close',
  (select cash_collected from closer_calls where prospect_name = 'Ned Noshow'), null::numeric);
select assert_eq('Closer sees only their own calls', (select count(*) from closer_calls), 5::bigint);

-- Closers cannot change setter attribution; only managers can.
select expect_error('Closer cannot change setter attribution',
  $$update closer_calls set setter_id = (select id from reps where email = 'sid@example.com') where prospect_name = 'Una Assigned'$$);
select expect_error('Closer cannot change triager attribution',
  $$update closer_calls set triager_id = null where prospect_name = 'Pat Prospect'$$);
reset role;

-- Test 6: a closer with no calls confirms EOD.
select login('cole@example.com');
set role authenticated;
insert into closer_eod (closer_id, report_date) values (current_rep_id(), team_today());
select assert_eq('Closer cannot see another closer''s calls', (select count(*) from closer_calls), 0::bigint);
select assert_eq('Closer cannot see setter entries', (select count(*) from setter_eod), 0::bigint);
select expect_error('Closer cannot open the closers tab', 'select * from dash_closers(team_today(), team_today())');
reset role;

-- Test 10: a triager submits 20 on calendar, 14 held, 6 pushed and 5 DQ.
select login('tia@example.com');
set role authenticated;
insert into triager_eod (rep_id, report_date, calls_on_calendar, calls_held, pushed_to_closer, dq)
  values (current_rep_id(), team_today(), 20, 14, 6, 5);
select expect_error('Triager cannot report more held than on calendar',
  $$update triager_eod set calls_held = 21$$);
reset role;

-- Manager views ------------------------------------------------------------
select login('maya@example.com');
set role authenticated;

-- Test 1 result
select assert_eq('Test 1: dashboard shows 300 dials for the setter',
  (select dials from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 300::bigint);
select assert_eq('Test 1: dashboard shows 5 sets for the setter',
  (select sets_booked from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 5::bigint);
select assert_eq('Dials per set = 300 / 5',
  (select dials_per_set from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 60.0000::numeric);

-- Test 2 result
select assert_eq('Test 2: Closed Won lands on setter A',
  (select closes from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 1::bigint);
select assert_eq('Test 2: No-Show lands on setter A',
  (select no_shows from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 1::bigint);
select assert_eq('Test 2: Disqualified lands on setter B',
  (select dqs from dash_setters(team_today(), team_today()) where setter_name = 'Sid Setter'), 1::bigint);
select assert_eq('Test 2: setter B has no closes or no-shows',
  (select closes + no_shows from dash_setters(team_today(), team_today()) where setter_name = 'Sid Setter'), 0::bigint);
select assert_eq('Cash attributed to setter A',
  (select cash from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 5000.00::numeric);
select assert_eq('Pending call shows as pending, not a no-show',
  (select calls_pending from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 1::bigint);
select assert_eq('No-show rate for setter A = 1 no-show / 2 eligible (pending excluded)',
  (select no_show_rate from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 0.5000::numeric);

-- Test 7 result
select assert_eq('Test 7: call with no setter appears under Unassigned',
  (select calls_attributed from dash_setters(team_today(), team_today()) where setter_id is null), 1::bigint);
select assert_eq('Test 7: unassigned call counts in team totals',
  (select calls_logged from dash_overview(team_today(), team_today())), 5::bigint);
select assert_eq('Overview counts unassigned calls separately',
  (select unassigned_calls from dash_overview(team_today(), team_today())), 1::bigint);

-- Test 3: team totals equal the sum of individual entries.
select assert_eq('Test 3: team dials = sum of setter rows',
  (select dials from dash_overview(team_today(), team_today())),
  (select sum(dials)::bigint from dash_setters(team_today(), team_today())));
select assert_eq('Test 3: team calls = sum of setter rows incl. Unassigned',
  (select calls_logged from dash_overview(team_today(), team_today())),
  (select sum(calls_attributed)::bigint from dash_setters(team_today(), team_today())));
select assert_eq('Test 3: team calls = sum of closer rows',
  (select calls_logged from dash_overview(team_today(), team_today())),
  (select sum(calls_logged)::bigint from dash_closers(team_today(), team_today())));
select assert_eq('Test 3: team cash = sum of closer rows',
  (select cash from dash_overview(team_today(), team_today())),
  (select sum(cash) from dash_closers(team_today(), team_today())));
select assert_eq('Test 3: team closes = sum of setter rows',
  (select closes from dash_overview(team_today(), team_today())),
  (select sum(closes)::bigint from dash_setters(team_today(), team_today())));

-- Closer tab
select assert_eq('Closer pitches (Closed Won + Pitched-Not Closed)',
  (select pitches from dash_closers(team_today(), team_today()) where closer_name = 'Cara Closer'), 2::bigint);
select assert_eq('Pitch-to-close rate = 1 / 2',
  (select pitch_to_close_rate from dash_closers(team_today(), team_today()) where closer_name = 'Cara Closer'), 0.5000::numeric);

-- Test 10 result
select assert_eq('Test 10: triager calls on calendar', (select calls_on_calendar from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 20::bigint);
select assert_eq('Test 10: triager calls held', (select calls_held from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 14::bigint);
select assert_eq('Test 10: triager pushed', (select pushed_to_closer from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 6::bigint);
select assert_eq('Test 10: triager DQ', (select dqs from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 5::bigint);
select assert_eq('Test 10: triager no-shows = 20 - 14', (select no_shows from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 6::bigint);
select assert_eq('Triage show rate = 14 / 20', (select show_rate from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 0.7000::numeric);

-- Test 4: editing an entry changes numbers without duplicating or double-counting cash.
update closer_calls set cash_collected = 6000 where prospect_name = 'Pat Prospect';
update closer_calls set outcome = 'closed_won', cash_collected = 2500, quality = 4 where prospect_name = 'Ned Noshow';
select assert_eq('Test 4: edits do not duplicate calls', (select calls_logged from dash_overview(team_today(), team_today())), 5::bigint);
select assert_eq('Test 4: cash after edits = 6000 + 2500, not double-counted',
  (select cash from dash_overview(team_today(), team_today())), 8500.00::numeric);
select assert_eq('Test 4: no-show moved to close after edit',
  (select no_shows from dash_setters(team_today(), team_today()) where setter_name = 'Sam Setter'), 0::bigint);
update closer_calls set outcome = 'closed_won', cash_collected = 0 where prospect_name = 'Pat Prospect';
update closer_calls set outcome = 'no_show' where prospect_name = 'Ned Noshow';
select assert_eq('Turning a close into a no-show removes its cash',
  (select cash from dash_overview(team_today(), team_today())), 0.00::numeric);

-- Manager corrects setter attribution: the entry is edited, not duplicated, and logged.
update closer_calls set setter_id = (select id from reps where email = 'sid@example.com')
  where prospect_name = 'Una Assigned';
select assert_eq('Attribution correction moves the call to setter B',
  (select calls_attributed from dash_setters(team_today(), team_today()) where setter_name = 'Sid Setter'), 2::bigint);
select assert_eq('Attribution correction leaves Unassigned empty',
  (select calls_attributed from dash_setters(team_today(), team_today()) where setter_id is null), 0::bigint);
select assert_eq('Attribution correction does not duplicate the call',
  (select count(*) from closer_calls where prospect_name = 'Una Assigned'), 1::bigint);
select assert_eq('Edit history records who changed the attribution',
  (select r.name from edit_history h join reps r on r.id = h.changed_by
   where h.table_name = 'closer_calls' and h.changes ? 'setter_id'), 'Maya Manager');
select assert_eq('Edit history keeps the old value (unassigned)',
  (select h.changes -> 'setter_id' ->> 'old' from edit_history h
   where h.table_name = 'closer_calls' and h.changes ? 'setter_id'), null::text);

-- Test 9: Submitted / Missing. Before the cut-off nobody is Missing yet.
reset role;
update settings set cutoff_time = '23:59:59.999';
set role authenticated;
select assert_eq('Before cut-off, an unreported setter shows Not yet',
  (select status from submission_status(team_today()) where rep_name = 'Sid Setter'), 'Not yet');
reset role;
update settings set cutoff_time = '00:00';
set role authenticated;
select assert_eq('Test 9: after cut-off, an unreported setter shows Missing',
  (select status from submission_status(team_today()) where rep_name = 'Sid Setter'), 'Missing');
select assert_eq('Test 9: a closer who logged calls but did not confirm EOD shows Missing',
  (select status from submission_status(team_today()) where rep_name = 'Cara Closer'), 'Missing');
select assert_eq('Test 6: closer with no calls who confirmed EOD shows Submitted',
  (select status from submission_status(team_today()) where rep_name = 'Cole Closer'), 'Submitted');
select assert_eq('Setter who reported shows Submitted',
  (select status from submission_status(team_today()) where rep_name = 'Sam Setter'), 'Submitted');
select assert_eq('Triager who reported shows Submitted',
  (select status from submission_status(team_today()) where rep_name = 'Tia Triager' and role = 'triager'), 'Submitted');
select assert_eq('Same person, other role not yet reported: shows Missing for that role',
  (select status from submission_status(team_today()) where rep_name = 'Tia Triager' and role = 'setter'), 'Missing');
select assert_eq('Managers are not on the Submitted / Missing list',
  (select count(*) from submission_status(team_today()) where role = 'manager'), 0::bigint);
reset role;


-- Multiple roles and quality tracking
select login('tia@example.com');
set role authenticated;
insert into setter_eod (rep_id, report_date, dials, sets_booked) values (current_rep_id(), team_today(), 40, 2);
select assert_eq('A triager who is also a setter can file a setter EOD', (select count(*) from setter_eod), 1::bigint);
select expect_error('A triager who is not a closer cannot log closer calls',
  $$insert into closer_calls (closer_id, report_date, prospect_name) values (current_rep_id(), team_today(), 'X')$$);
with u as (update reps set roles = '{triager,setter,manager}' where id = current_rep_id() returning 1)
select assert_eq('A rep cannot give themselves another role', (select count(*) from u), 0::bigint);
reset role;
select login('maya@example.com');
set role authenticated;
select assert_eq('Someone with two reporting roles appears once per role on Submitted / Missing',
  (select count(*) from submission_status(team_today()) where rep_name = 'Tia Triager'), 2::bigint);
select assert_eq('Triager quality: calls sent to closers', (select closer_calls from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 2::bigint);
select assert_eq('Triager quality: closes from their prospects', (select closer_closes from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 1::bigint);
select assert_eq('Triager quality: no-shows from their prospects', (select closer_no_shows from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 1::bigint);
select assert_eq('Triager quality: average rating (only rated calls)', (select avg_quality from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 5.00::numeric);
select assert_eq('Calls with no triager are shown on their own row', (select closer_calls from dash_triagers(team_today(), team_today()) where triager_id is null), 3::bigint);
select assert_eq('Setter quality: Sid average rating (1 and 3)', (select avg_quality from dash_setters(team_today(), team_today()) where setter_name = 'Sid Setter'), 2.00::numeric);
select assert_eq('Setter quality: Sid low-quality rate (1 of 2 rated <= 2)', (select low_quality_rate from dash_setters(team_today(), team_today()) where setter_name = 'Sid Setter'), 0.5000::numeric);
update closer_calls set setter_id = null, triager_id = (select id from reps where email = 'tia@example.com') where prospect_name = 'Dee Dq';
select assert_eq('Manager can correct triager attribution', (select closer_calls from dash_triagers(team_today(), team_today()) where triager_name = 'Tia Triager'), 3::bigint);
update reps set roles = '{closer}' where email = 'cara@example.com';
update reps set roles = '{closer,setter}' where email = 'cara@example.com';
select assert_eq('Manager can give someone several roles', (select roles from reps where email = 'cara@example.com'), '{closer,setter}'::text[]);
select expect_error('Manager cannot remove their own manager role', $$update reps set roles = '{closer}' where email = 'maya@example.com'$$);
select expect_error('Roles must be from the list', $$update reps set roles = '{boss}' where email = 'cara@example.com'$$);
reset role;


-- Discord missed-report alert
select login('maya@example.com');
set role authenticated;
select expect_error('Only a Discord webhook URL is accepted', $$select set_discord_webhook('https://evil.example.com/x')$$);
select set_discord_webhook('https://discord.com/api/webhooks/123/abc_DEF-9');
select assert_eq('Manager can add the Discord webhook', (select configured from discord_alert_status()), true);
reset role;
select login('sam@example.com');
set role authenticated;
select expect_error('A rep cannot change the Discord webhook', $$select set_discord_webhook(null)$$);
select expect_error('A rep cannot send a test alert', $$select send_discord_test()$$);
select expect_error('A rep cannot read the webhook', $$select * from private.alert_settings$$);
reset role;
-- No reminder window here, so this holds at any hour of the day.
update settings set cutoff_time = '23:59:59.999', reminder_minutes = 0;
select assert_eq('No alert before the cut-off', private.send_missed_report_alert(), 'before cut-off');
update settings set reminder_minutes = 30;
update settings set cutoff_time = '00:00';
select assert_eq('Alert counts setters and triagers who missed (closers are not included)',
  (select count(*) from private.missed_reports(team_today()) where role = 'closer'), 0::bigint);
select private.send_missed_report_alert();
select assert_eq('One Discord message is sent after the cut-off', (select count(*) from net.sent), 1::bigint);
select assert_eq('Alert names who missed', (select body->>'content' from net.sent) like '%Sid Setter (setter)%', true);
select assert_eq('Alert leaves out people who reported', (select body->>'content' from net.sent) like '%Sam Setter%', false);
select assert_eq('A second run the same day sends nothing', private.send_missed_report_alert(), 'already sent');
select assert_eq('Still only one message', (select count(*) from net.sent), 1::bigint);
select assert_eq('The check runs every 10 minutes', (select schedule from cron.jobs where name = 'missed-report-alert'), '*/10 * * * *');

-- Anonymous visitors see nothing.
set role anon;
select expect_error('Anonymous visitor cannot read entries', 'select * from setter_eod');
reset role;

-- Deactivated reps lose access.
update reps set active = false where email = 'sam@example.com';
select login('sam@example.com');
set role authenticated;
select assert_eq('Deactivated rep sees none of their old entries', (select count(*) from setter_eod), 0::bigint);
reset role;


-- Password flag: a rep can clear only their own must-change-password flag.
select login('tia@example.com');
set role authenticated;
select assert_eq('New rep must change their password', (select must_change_password from reps where email = 'tia@example.com'), true);
select mark_password_changed();
select assert_eq('Rep clears their own must-change flag', (select must_change_password from reps where email = 'tia@example.com'), false);
select assert_eq('Other reps keep their flag', (select must_change_password from reps where email = 'sid@example.com'), true);
with u as (update reps set must_change_password = false where email = 'sid@example.com' returning 1)
select assert_eq('Rep cannot clear another rep''s flag by editing reps directly', (select count(*) from u), 0::bigint);
reset role;

-- ---------------------------------------------------------------------------
-- Leads
-- ---------------------------------------------------------------------------
update settings set leads_since = team_today() - 1 where id;
update reps set active = true where email = 'sam@example.com';
delete from setter_eod where report_date >= team_today() - 1;
delete from triager_eod where report_date >= team_today() - 1;

select login('sam@example.com');
set role authenticated;
insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date)
select v.n, (select id from lead_sources where name = v.src), v.i, '$5k available', current_rep_id(), 'setter',
  (select id from reps where email = 'cara@example.com'), team_today(), team_today() + v.d
from (values ('Lena Lead', 'Webinar', 'high', 0), ('Leo Later', 'Meta ads', 'low', 3)) v(n, src, i, d);
select assert_eq('Setter sees the leads they booked', (select count(*) from leads), 2::bigint);
insert into leads (name, call_time, group_chat_done, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Simple Sam', '14:30', true, current_rep_id(), 'setter', id, team_today(), team_today() from reps where email = 'cara@example.com';
select assert_eq('A lead needs only a name, a closer and a call time; checkboxes default to not done',
  (select call_time || '/' || group_chat_done || '/' || handoff_in_drive from leads where name = 'Simple Sam'), '14:30:00/true/false');
update leads set handoff_in_drive = true where name = 'Simple Sam';
select assert_eq('The person who booked a lead can tick its handoff checkbox later',
  (select handoff_in_drive from leads where name = 'Simple Sam'), true);
delete from leads where name = 'Simple Sam';
select expect_error('A lead needs finances',
  $$insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date) select 'X', (select id from lead_sources limit 1), 'high', ' ', current_rep_id(), 'setter', id, team_today(), team_today() from reps where email = 'cara@example.com'$$);
select expect_error('A setter cannot book a lead as a triager',
  $$insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date) select 'X', (select id from lead_sources limit 1), 'high', 'y', current_rep_id(), 'triager', id, team_today(), team_today() from reps where email = 'cara@example.com'$$);
select expect_error('A lead cannot be booked under someone else''s name',
  $$insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date) select 'X', (select id from lead_sources limit 1), 'high', 'y', (select id from reps where email = 'sid@example.com'), 'setter', id, team_today(), team_today() from reps where email = 'cara@example.com'$$);
select expect_error('The closer on a lead must be a closer',
  $$insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date) select 'X', (select id from lead_sources limit 1), 'high', 'y', current_rep_id(), 'setter', current_rep_id(), team_today(), team_today()$$);
select expect_error('Setter cannot add a lead source',
  $$insert into lead_sources (name) values ('Made up')$$);

-- Booked count comes from leads, whatever number is typed.
insert into setter_eod (rep_id, report_date, dials, sets_booked) values (current_rep_id(), team_today(), 80, 99);
select assert_eq('Sets booked is counted from leads', (select sets_booked from setter_eod where report_date = team_today()), 2);
insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Lou Late', (select id from lead_sources where name = 'Referral'), 'medium', 'Unknown', current_rep_id(), 'setter',
  (select id from reps where email = 'cole@example.com'), team_today(), team_today();
select assert_eq('A lead added after the EOD refreshes the count', (select sets_booked from setter_eod where report_date = team_today()), 3);
delete from leads where name = 'Lou Late';
select assert_eq('Deleting an unreported lead refreshes the count', (select sets_booked from setter_eod where report_date = team_today()), 2);

select login('sid@example.com');
select assert_eq('Another setter sees none of those leads', (select count(*) from leads), 0::bigint);

-- The closer finds the leads waiting as pending calls.
select login('cara@example.com');
select assert_eq('Closer sees leads booked with them', (select count(*) from leads), 2::bigint);
select assert_eq('Booking created a pending call for today',
  (select count(*) from closer_calls where lead_id is not null and outcome is null and report_date = team_today()), 1::bigint);
select assert_eq('The pending call carries the setter',
  (select r.name from closer_calls c join reps r on r.id = c.setter_id where c.prospect_name = 'Lena Lead'), 'Sam Setter');
select assert_eq('A call booked for later sits on its date',
  (select report_date from closer_calls where prospect_name = 'Leo Later'), team_today() + 3);
begin;
update closer_calls set outcome = 'no_show' where prospect_name = 'Leo Later';
select assert_eq('A result recorded early on a future call moves the call to today',
  (select report_date || '/' || outcome from closer_calls where prospect_name = 'Leo Later'), team_today() || '/no_show');
rollback;
select expect_error('A DQ needs a reason',
  $$update closer_calls set outcome = 'disqualified', quality = 1 where prospect_name = 'Lena Lead'$$);
select expect_error('A follow-up needs a date',
  $$update closer_calls set outcome = 'follow_up_scheduled', quality = 4 where prospect_name = 'Lena Lead'$$);
update closer_calls set outcome = 'follow_up_scheduled', quality = 4, next_call_date = team_today() + 2
  where prospect_name = 'Lena Lead' and follow_up_of is null;
select assert_eq('A follow-up puts the next call on the closer''s list',
  (select report_date from closer_calls where prospect_name = 'Lena Lead' and follow_up_of is not null), team_today() + 2);
update closer_calls set next_call_date = team_today() + 5 where prospect_name = 'Lena Lead' and follow_up_of is null;
select assert_eq('Changing the follow-up date moves the next call, without a duplicate',
  (select string_agg(report_date::text, ',') from closer_calls where prospect_name = 'Lena Lead' and follow_up_of is not null),
  (team_today() + 5)::text);
update closer_calls set outcome = 'disqualified', quality = 2, dq_reason_id = (select id from dq_reasons where name = 'No money')
  where prospect_name = 'Lena Lead' and follow_up_of is null;
select assert_eq('Changing the outcome away from follow-up removes the pending next call',
  (select count(*) from closer_calls where prospect_name = 'Lena Lead'), 1::bigint);
select assert_eq('Follow-up date is cleared on a DQ',
  (select next_call_date from closer_calls where prospect_name = 'Lena Lead'), null::date);
with u as (update leads set intent = 'low' where name = 'Lena Lead' returning 1)
select assert_eq('Closer cannot edit a lead', (select count(*) from u), 0::bigint);

select login('sam@example.com');
select expect_error('A lead with a reported call cannot be deleted', $$delete from leads where name = 'Lena Lead'$$);
select expect_error('A lead with a reported call cannot move to another date',
  $$update leads set call_date = team_today() + 1 where name = 'Lena Lead'$$);
update leads set name = 'Leo Laterson', call_date = team_today() + 4 where name = 'Leo Later';
reset role;
select assert_eq('Editing a lead keeps its pending call in step',
  (select report_date from closer_calls where prospect_name = 'Leo Laterson'), team_today() + 4);
select assert_eq('Lead edits are in the history',
  (select count(*) from edit_history where table_name = 'leads' and action = 'update' and changes ? 'name'), 1::bigint);

-- Triager: pushed to closer is counted from leads too.
select login('tia@example.com');
set role authenticated;
insert into leads (name, source_id, intent, finances, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Tara Triaged', (select id from lead_sources where name = 'Organic'), 'high', '$10k', current_rep_id(), 'triager',
  (select id from reps where email = 'cole@example.com'), team_today(), team_today();
insert into triager_eod (rep_id, report_date, calls_on_calendar, calls_held, pushed_to_closer, dq)
  values (current_rep_id(), team_today(), 5, 4, 0, 1);
select assert_eq('Pushed to closer is counted from leads',
  (select pushed_to_closer from triager_eod where report_date = team_today()), 1);
reset role;
select assert_eq('A triager''s lead carries the triager on the call',
  (select r.name from closer_calls c join reps r on r.id = c.triager_id where c.prospect_name = 'Tara Triaged'), 'Tia Triager');

-- ---------------------------------------------------------------------------
-- Individual performance
-- ---------------------------------------------------------------------------
select login('sam@example.com');
set role authenticated;
select expect_error('Pickups cannot be more than dials',
  $$update setter_eod set pickups = 500 where report_date = team_today()$$);
update setter_eod set pickups = 20, quality_convos = 8 where report_date = team_today();
select assert_eq('Setter sees their own day: dials, pickups, quality conversations, booked',
  (select dials || '/' || pickups || '/' || quality_convos || '/' || sets_booked from perf_daily(current_rep_id(), team_today(), team_today())),
  '80/20/8/2');
select expect_error('Conversations cannot be more than connects',
  $$update setter_eod set conversations = 21 where report_date = team_today()$$);
select expect_error('Qualified plus disqualified cannot be more than conversations',
  $$update setter_eod set conversations = 10, disqualified = 3 where report_date = team_today()$$);
update setter_eod set talk_minutes = 90, conversations = 12, disqualified = 3, sets_reported = 2 where report_date = team_today();
select assert_eq('Setter funnel: talk time, conversations, qualified, disqualified, connects, sets reported',
  (select talk_minutes || '/' || conversations || '/' || qualified || '/' || disqualified || '/' || connects || '/' || sets_reported
   from perf_setter_funnel(current_rep_id(), team_today(), team_today())),
  '90/12/8/3/20/2');
select expect_error('A setter cannot see another person''s funnel',
  $$select * from perf_setter_funnel((select id from reps where email = 'tia@example.com'), team_today(), team_today())$$);
-- Source on calls a closer adds by hand
reset role;
select login('cara@example.com');
set role authenticated;
insert into closer_calls (closer_id, report_date, prospect_name, outcome, quality, next_call_date, source_id)
values (current_rep_id(), team_today(), 'Sora Sourced', 'follow_up_scheduled', 4, team_today() + 2, (select id from lead_sources where name = 'Referral'));
reset role;
select assert_eq('A follow-up call keeps the source of the call it follows',
  (select s.name from closer_calls c join lead_sources s on s.id = c.source_id where c.prospect_name = 'Sora Sourced' and c.follow_up_of is not null), 'Referral');
select login('maya@example.com');
set role authenticated;
select assert_eq('Calls by source counts the reported call under its source',
  (select calls || '/' || showed from dash_call_sources(team_today(), team_today()) where source_name = 'Referral'), '1/1');
reset role;
delete from closer_calls where prospect_name = 'Sora Sourced' and follow_up_of is not null;
delete from closer_calls where prospect_name = 'Sora Sourced';

-- DM setters
reset role;
insert into reps (name, email, roles) values ('Dana DM', 'dana@example.com', '{dm_setter}');
select login('sam@example.com');
set role authenticated;
select expect_error('Only a manager can open the tracker', $$select * from submission_tracker(team_today(), team_today())$$);
select expect_error('A phone setter cannot file a DM setter EOD',
  $$insert into dm_setter_eod (rep_id, report_date, new_messages, follow_ups, quality_convos, links_sent, calls_booked) values (current_rep_id(), team_today(), 1, 1, 1, 1, 0)$$);
reset role;
select login('dana@example.com');
set role authenticated;
insert into dm_setter_eod (rep_id, report_date, new_messages, follow_ups, quality_convos, links_sent, calls_booked)
values (current_rep_id(), team_today(), 40, 25, 9, 5, 2);
insert into leads (name, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Dee Em', '10:00', current_rep_id(), 'dm_setter', id, team_today(), team_today() from reps where email = 'cara@example.com';
select assert_eq('DM setter numbers: messages, follow ups, quality, links, reported, booked from leads',
  (select new_messages || '/' || follow_ups || '/' || quality_convos || '/' || links_sent || '/' || calls_reported || '/' || calls_booked
   from perf_dm_daily(current_rep_id(), team_today(), team_today())), '40/25/9/5/2/1');
reset role;
select assert_eq('A DM setter''s lead puts them on the call as the setter',
  (select r.name from closer_calls c join reps r on r.id = c.setter_id where c.prospect_name = 'Dee Em'), 'Dana DM');
select login('maya@example.com');
set role authenticated;
select assert_eq('Setters tab function lists the DM setter with their numbers and booked calls',
  (select new_messages || '/' || follow_ups || '/' || links_sent || '/' || calls_booked || '/' || calls_attributed from dash_dm_setters(team_today(), team_today()) where setter_name = 'Dana DM'),
  '40/25/5/1/1');
select assert_eq('Tracker lists every person and role for each day in the range',
  (select count(*) from submission_tracker(team_today(), team_today())), (select count(*) from submission_status(team_today())));
select assert_eq('Tracker shows the DM setter as Submitted today',
  (select status from submission_tracker(team_today() - 1, team_today()) where rep_name = 'Dana DM' and day = team_today()), 'Submitted');
select assert_eq('DM setters are on the submitted / missing list',
  (select status from submission_status(team_today()) where rep_name = 'Dana DM'), 'Submitted');
reset role;
select assert_eq('A DM setter who reported is not on the missed list',
  (select count(*) from private.missed_people(team_today()) where rep_name = 'Dana DM'), 0::bigint);
delete from leads where name = 'Dee Em';
delete from dm_setter_eod;
select assert_eq('A DM setter with no report is on the missed list',
  (select count(*) from private.missed_people(team_today()) where rep_name = 'Dana DM' and role = 'dm_setter'), 1::bigint);
delete from edit_history where changed_by = (select id from reps where email = 'dana@example.com');
delete from reps where email = 'dana@example.com';
select login('sam@example.com');
set role authenticated;
select assert_eq('Setter sees what closers reported on the calls they sent (3 reported, 1 DQ)',
  (select sum(s_reported) || '/' || sum(s_dq) from perf_daily(current_rep_id(), team_today() - 400, team_today()) where day = team_today()),
  '3/1');
select assert_eq('One row per day, empty days included',
  (select count(*) from perf_daily(current_rep_id(), team_today() - 6, team_today())), 7::bigint);
select expect_error('A rep cannot open someone else''s performance',
  $$select * from perf_daily((select id from reps where email = 'sid@example.com'), team_today(), team_today())$$);
select assert_eq('Anyone signed in can see team totals for the averages',
  (select count(*) from perf_daily(null, team_today(), team_today())), 1::bigint);
select expect_error('Sources report is managers only', $$select * from perf_sources(team_today(), team_today())$$);

select login('cara@example.com');
select assert_eq('Closer sees who sent their DQs',
  (select sender_name || ':' || dqs from perf_senders(current_rep_id(), team_today(), team_today()) where sender_role = 'setter' and dqs > 0 order by dqs desc, sender_name limit 1),
  'Sam Setter:1');

select login('maya@example.com');
select assert_eq('Manager can open anyone''s performance',
  (select sum(dials) from perf_daily((select id from reps where email = 'sam@example.com'), team_today(), team_today())), 80::numeric);
select assert_eq('Sources: Webinar has 1 lead and 1 DQ',
  (select leads || '/' || dqs from perf_sources(team_today(), team_today()) where source_name = 'Webinar'), '1/1');
reset role;

-- ---------------------------------------------------------------------------
-- Discord tags, early reminder, health
-- ---------------------------------------------------------------------------
truncate net.sent; delete from private.alert_log; delete from private.reminder_log;
select expect_error('A Discord ID must be the numeric user ID', $$update reps set discord_user_id = '@sid' where email = 'sid@example.com'$$);
update reps set discord_user_id = '111111111111111111' where email = 'sid@example.com';
update reps set discord_user_id = '222222222222222222' where email = 'cara@example.com';
-- 5 minutes before the cut-off: the early reminder goes out once
update settings set cutoff_time = ((now() at time zone time_zone) + interval '5 minutes')::time, reminder_minutes = 30 where id;
select private.send_missed_report_alert();
select private.send_missed_report_alert();
select assert_eq('One early reminder before the cut-off', (select count(*) from net.sent), 1::bigint);
select assert_eq('Reminder tags the person with their Discord ID',
  (select body->>'content' from net.sent) like '%<@111111111111111111> Sid Setter%', true);
select assert_eq('Only the people listed are pinged, never everyone',
  (select body->'allowed_mentions'->'parse' = '[]'::jsonb and body->'allowed_mentions'->'users' ? '111111111111111111' from net.sent), true);
-- after the cut-off: missed list plus closers with open calls
truncate net.sent;
insert into closer_calls (closer_id, report_date, prospect_name) select id, team_today() - 1, 'Old Open' from reps where email = 'cara@example.com';
update settings set cutoff_time = '00:00' where id;
select private.send_missed_report_alert();
select private.send_missed_report_alert();
select assert_eq('One message after the cut-off', (select count(*) from net.sent), 1::bigint);
select assert_eq('It nudges closers with calls missing an outcome',
  (select body->>'content' from net.sent) like '%Calls still missing an outcome%<@222222222222222222> Cara Closer%', true);
update settings set reminder_minutes = 0, cutoff_time = '23:59:59' where id;
delete from private.reminder_log; truncate net.sent;
select private.send_missed_report_alert();
select assert_eq('Reminder can be turned off', (select count(*) from net.sent), 0::bigint);

select login('maya@example.com');
set role authenticated;
select assert_eq('Health check flags calls missing an outcome',
  (select ok from system_health() where item = 'Calls missing an outcome'), false);
select assert_eq('Health check lists people with no Discord ID',
  (select detail like '%Sam Setter%' and detail not like '%Sid Setter%' from system_health() where item = 'Discord IDs'), true);
select login('sam@example.com');
select expect_error('Health check is managers only', $$select * from system_health()$$);
reset role;

-- ---------------------------------------------------------------------------
-- Lead handoff and pipeline
-- ---------------------------------------------------------------------------
create function public.stage_of(p_name text) returns text language sql security definer set search_path = public as $$
  select p.stage || '/' || coalesce(r.name, 'nobody') from pipeline p left join reps r on r.id = p.owner_id where p.name = p_name $$;
grant execute on function public.stage_of(text) to authenticated;
insert into reps (name, email, roles) values ('Dana DM', 'dana@example.com', '{dm_setter}')
  on conflict do nothing;
update reps set active = true where email = 'dana@example.com';
update reps set roles = '{closer}' where email = 'cara@example.com';

select login('sam@example.com');
set role authenticated;
insert into leads (name, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Nora Noshow', '09:00', current_rep_id(), 'setter', id, team_today(), team_today() from reps where email = 'cara@example.com';
reset role;
select assert_eq('A booked lead sits with the closer', stage_of('Nora Noshow'), 'booked/Cara Closer');

select login('cara@example.com');
set role authenticated;
update closer_calls set outcome = 'no_show' where prospect_name = 'Nora Noshow';
reset role;
select assert_eq('A no-show goes back to the setter who booked it', stage_of('Nora Noshow'), 'rebook/Sam Setter');
select assert_eq('They get 72 hours to get a response',
  (select due_at between now() + interval '71 hours 59 minutes' and now() + interval '72 hours 1 minute' from pipeline where name = 'Nora Noshow'), true);
select assert_eq('The handoff is logged',
  (select string_agg(from_stage || '>' || to_stage, ',' order by m.id) from pipeline_moves m join pipeline p on p.id = m.pipeline_id where p.name = 'Nora Noshow'),
  'booked>rebook');

select login('cara@example.com');
set role authenticated;
select expect_error('The closer cannot work a lead that went back to the setter',
  $$select pipeline_contacted((select id from pipeline where name = 'Nora Noshow'))$$);
select assert_eq('The closer still sees nothing of it once it left their list', (select count(*) from pipeline where name = 'Nora Noshow'), 0::bigint);
select expect_error('Reps cannot edit the pipeline directly', $$update pipeline set stage = 'won'$$);
reset role;

select login('sam@example.com');
set role authenticated;
select assert_eq('The setter sees it on their list', (select count(*) from pipeline where name = 'Nora Noshow'), 1::bigint);
select pipeline_attempted((select id from pipeline where name = 'Nora Noshow'));
select pipeline_attempted((select id from pipeline where name = 'Nora Noshow'));
select assert_eq('Contacted with no response logs attempts but keeps the 72-hour clock running',
  (select attempts = 2 and last_attempt_at is not null and due_at is not null and last_contact_at is null from pipeline where name = 'Nora Noshow'), true);
select pipeline_contacted((select id from pipeline where name = 'Nora Noshow'));
select assert_eq('Getting a response stops the 72-hour clock',
  (select due_at is null and last_contact_at is not null from pipeline where name = 'Nora Noshow'), true);
reset role;

-- A DM setter's no-show, no response in 72 hours: to the phone setter with the fewest leads.
select login('dana@example.com');
set role authenticated;
insert into leads (name, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Dora Dialer', '11:00', current_rep_id(), 'dm_setter', id, team_today(), team_today() from reps where email = 'cara@example.com';
select login('cara@example.com');
update closer_calls set outcome = 'cancelled' where prospect_name = 'Dora Dialer';
reset role;
select assert_eq('A cancel goes back to the DM setter', stage_of('Dora Dialer'), 'rebook/Dana DM');
truncate net.sent;
select private.pipeline_tick();
select assert_eq('Pipeline Discord messages are off by default', (select count(*) from net.sent), 0::bigint);
update pipeline_moves set notified = false where pipeline_id = (select id from pipeline where name = 'Dora Dialer');
update settings set pipeline_discord = true where id;
select private.pipeline_tick();
select assert_eq('The person who gets a lead back is told in Discord',
  (select count(*) from net.sent where body->>'content' like '%New on your pipeline%Dana DM: Dora Dialer (Cancelled, not booked again: back to who booked it)%'), 1::bigint);
truncate net.sent;
select private.pipeline_tick();
select assert_eq('Under 12 hours left is not yet', (select count(*) from net.sent), 0::bigint);
update pipeline set due_at = now() + interval '3 hours' where name = 'Dora Dialer';
select private.pipeline_tick();
select private.pipeline_tick();
select assert_eq('One warning when under 12 hours are left',
  (select count(*) from net.sent where body->>'content' like '%Under 12 hours%Dora Dialer%'), 1::bigint);
update pipeline set due_at = now() - interval '1 minute' where name = 'Dora Dialer';
update pipeline set stage = 'dialer', owner_id = (select id from reps where email = 'sam@example.com'), owner_role = 'setter'
  where name in (select prospect_name from closer_calls where outcome = 'no_show' and prospect_name <> 'Nora Noshow');
truncate net.sent;
select private.pipeline_tick();
select assert_eq('No response in 72 hours: on the dialer list of the phone setter with the fewest leads',
  stage_of('Dora Dialer'), 'dialer/Sid Setter');
select assert_eq('The new owner is tagged in Discord',
  (select body->>'content' from net.sent) like '%New on your pipeline%<@111111111111111111> Sid Setter: Dora Dialer (No response in 72 hours)%', true);
truncate net.sent;
select private.pipeline_tick();
select assert_eq('A move is announced once', (select count(*) from net.sent), 0::bigint);

-- The dialer rebooks it with another closer and gets the credit.
select login('sid@example.com');
set role authenticated;
select expect_error('A rebook needs a closer',
  $$select pipeline_rebook((select id from pipeline where name = 'Dora Dialer'), current_rep_id(), team_today())$$);
select pipeline_rebook((select id from pipeline where name = 'Dora Dialer'), (select id from reps where email = 'cole@example.com'), team_today() + 1);
reset role;
select assert_eq('Rebooked: back on a closer''s calendar', stage_of('Dora Dialer'), 'booked/Cole Closer');
select assert_eq('The new call carries the dialer as the setter',
  (select r.name from closer_calls c join reps r on r.id = c.setter_id where c.prospect_name = 'Dora Dialer' and c.outcome is null), 'Sid Setter');
select assert_eq('The rebook keeps the lead tied to its call', (select count(*) from closer_calls c join leads l on l.id = c.lead_id where l.name = 'Dora Dialer'), 2::bigint);

-- Qualified on the call: the closer owns it for 30 days, then the dialers get it.
update closer_calls set report_date = team_today() where prospect_name = 'Dora Dialer' and outcome is null;
select login('cole@example.com');
set role authenticated;
update closer_calls set outcome = 'pitched_not_closed', quality = 4 where prospect_name = 'Dora Dialer' and outcome is null;
reset role;
select assert_eq('Qualified: the closer owns it', stage_of('Dora Dialer'), 'closer/Cole Closer');
select assert_eq('For 30 days',
  (select due_at::date - now()::date from pipeline where name = 'Dora Dialer'), 30);
update closer_calls set outcome = 'no_show', quality = null
  where prospect_name = 'Dora Dialer' and report_date < team_today() and outcome = 'cancelled';
select assert_eq('Editing an older call does not move the lead', stage_of('Dora Dialer'), 'closer/Cole Closer');
update pipeline set due_at = now() - interval '1 minute' where name = 'Dora Dialer';
select private.pipeline_tick();
select assert_eq('Not closed in 30 days: back to the phone setter who rebooked it', stage_of('Dora Dialer'), 'dialer/Sid Setter');

-- 30 days with no contact: out of the pipeline.
update pipeline set stage_at = now() - interval '31 days', last_contact_at = now() - interval '31 days', last_attempt_at = now() where name = 'Dora Dialer';
select private.pipeline_tick();
select assert_eq('Calling with no answer does not keep a lead alive past 30 days', stage_of('Dora Dialer'), 'dropped/Sid Setter');

-- Lost and DQ
select login('sam@example.com');
set role authenticated;
select expect_error('A DQ needs a reason', $$select pipeline_close((select id from pipeline where name = 'Nora Noshow'), 'dq')$$);
select pipeline_close((select id from pipeline where name = 'Nora Noshow'), 'lost');
select assert_eq('The owner can mark a lead lost', (select stage from pipeline where name = 'Nora Noshow'), 'lost');
select expect_error('A closed lead cannot be rebooked',
  $$select pipeline_rebook((select id from pipeline where name = 'Nora Noshow'), (select id from reps where email = 'cole@example.com'), team_today())$$);
select expect_error('Only managers move leads between people',
  $$select pipeline_assign((select id from pipeline where name = 'Nora Noshow'), current_rep_id())$$);
reset role;

-- Weekly cleanup counts leads with no contact in 7 days.
update pipeline set stage = 'dialer', stage_at = now() - interval '8 days', last_contact_at = null, last_attempt_at = null where name = 'Nora Noshow';
select assert_eq('A lead with no contact in 7 days is stale', pipeline_stale((select id from reps where email = 'sam@example.com')) >= 1, true);
select login('sam@example.com');
select pipeline_attempted((select id from pipeline where name = 'Nora Noshow'));
reset role;
select assert_eq('A no-response attempt counts as touching it for the weekly cleanup',
  (select count(*) from pipeline where name = 'Nora Noshow' and greatest(stage_at, coalesce(last_attempt_at, stage_at)) < now() - interval '7 days'), 0::bigint);
update pipeline set last_attempt_at = null where name = 'Nora Noshow';

-- Managers
select login('maya@example.com');
set role authenticated;
select pipeline_assign((select id from pipeline where name = 'Dora Dialer'), (select id from reps where email = 'sam@example.com'));
select assert_eq('A manager can bring a dropped lead back onto someone''s dialer list', stage_of('Dora Dialer'), 'dialer/Sam Setter');
select expect_error('A qualified lead only goes to a closer',
  $$select pipeline_assign((select id from pipeline where stage = 'closer' limit 1), (select id from reps where email = 'sam@example.com'))$$);
select assert_eq('The team view counts each rep''s open leads',
  (select dialer >= 2 and stale >= 1 from pipeline_team() where rep_name = 'Sam Setter'), true);
select login('sam@example.com');
select expect_error('The team view is managers only', $$select * from pipeline_team()$$);
reset role;

-- A call a closer types in by hand joins the pipeline too.
select login('cara@example.com');
set role authenticated;
insert into closer_calls (closer_id, report_date, prospect_name, setter_id)
select current_rep_id(), team_today(), 'Hank Hand', id from reps where email = 'sid@example.com';
select assert_eq('A hand-typed call is on the closer''s pipeline', stage_of('Hank Hand'), 'booked/Cara Closer');
update closer_calls set outcome = 'no_show' where prospect_name = 'Hank Hand';
select assert_eq('Its no-show goes to the setter the closer named', stage_of('Hank Hand'), 'rebook/Sid Setter');
update closer_calls set outcome = null where prospect_name = 'Hank Hand';
select assert_eq('Clearing the outcome puts it back with the closer', stage_of('Hank Hand'), 'booked/Cara Closer');
select login('maya@example.com');
delete from closer_calls where prospect_name = 'Hank Hand';
reset role;
select assert_eq('Removing the call removes it from the pipeline', (select count(*) from pipeline where name = 'Hank Hand'), 0::bigint);

-- Lead source travels to the closer's call
select login('sam@example.com');
set role authenticated;
insert into leads (name, source_id, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Sora Source', (select id from lead_sources where name = 'Referral'), '10:00', current_rep_id(), 'setter', id, team_today(), team_today()
from reps where email = 'cara@example.com';
reset role;
select assert_eq('A lead''s source is copied to the closer''s call',
  (select s.name from closer_calls c join lead_sources s on s.id = c.source_id where c.prospect_name = 'Sora Source'), 'Referral');
update leads set source_id = (select id from lead_sources where name = 'Organic') where name = 'Sora Source';
select assert_eq('Changing the lead''s source changes it on the call',
  (select s.name from closer_calls c join lead_sources s on s.id = c.source_id where c.prospect_name = 'Sora Source'), 'Organic');

-- "Has this person been booked again?"
select login('tia@example.com');
set role authenticated;
insert into leads (name, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Rita Rebooked', '10:00', current_rep_id(), 'triager', id, team_today(), team_today() from reps where email = 'cara@example.com';
select login('cara@example.com');
update closer_calls set outcome = 'no_show', next_call_date = team_today() + 3 where prospect_name = 'Rita Rebooked';
reset role;
select assert_eq('A no-show already booked again stays with the closer', stage_of('Rita Rebooked'), 'booked/Cara Closer');
select assert_eq('The new call is on the closer''s list for that day',
  (select count(*) from closer_calls where prospect_name = 'Rita Rebooked' and outcome is null and report_date = team_today() + 3), 1::bigint);
set role authenticated;
update closer_calls set next_call_date = null where prospect_name = 'Rita Rebooked' and outcome = 'no_show';
reset role;
select assert_eq('Taking the new date away sends it back to who booked it', stage_of('Rita Rebooked'), 'rebook/Tia Triager');
select assert_eq('and removes the call that was waiting',
  (select count(*) from closer_calls where prospect_name = 'Rita Rebooked' and outcome is null), 0::bigint);
set role authenticated;
update closer_calls set outcome = 'rescheduled' where prospect_name = 'Rita Rebooked' and outcome = 'no_show';
reset role;
select assert_eq('A reschedule that is not booked again also goes back to who booked it', stage_of('Rita Rebooked'), 'rebook/Tia Triager');
set role authenticated;
update closer_calls set outcome = 'pitched_not_closed', next_call_date = team_today() + 5 where prospect_name = 'Rita Rebooked' and outcome = 'rescheduled';
reset role;
select assert_eq('A pitched call can be booked again and stays the closer''s', stage_of('Rita Rebooked'), 'closer/Cara Closer');
select assert_eq('with its next call on the list',
  (select count(*) from closer_calls where prospect_name = 'Rita Rebooked' and outcome is null and report_date = team_today() + 5), 1::bigint);

-- Deposit outcome
select login('cara@example.com');
set role authenticated;
insert into closer_calls (closer_id, report_date, prospect_name, outcome, cash_collected, next_call_date)
values (current_rep_id(), team_today(), 'Dev Deposit', 'deposit', 500, team_today() + 4);
reset role;
select assert_eq('A deposit keeps the amount collected', (select cash_collected from closer_calls where prospect_name = 'Dev Deposit' and outcome = 'deposit'), 500::numeric);
select assert_eq('A deposit counts as pitched but not as a close',
  (select is_pitched and is_completed and not is_closed from closer_calls_scored where prospect_name = 'Dev Deposit' and outcome = 'deposit'), true);
select assert_eq('A deposit keeps the lead with the closer', stage_of('Dev Deposit'), 'closer/Cara Closer');
select assert_eq('and can book the next call',
  (select count(*) from closer_calls where prospect_name = 'Dev Deposit' and outcome is null and report_date = team_today() + 4), 1::bigint);

-- EOD notes
select login('dana@example.com');
set role authenticated;
insert into dm_setter_eod (rep_id, report_date, new_messages, follow_ups, quality_convos, links_sent, calls_booked, notes)
values (current_rep_id(), team_today() - 1, 1, 1, 1, 0, 0, 'Lots of price questions today')
on conflict (rep_id, report_date) do update set notes = excluded.notes;
reset role;
select assert_eq('A DM setter can save notes on an EOD',
  (select notes from dm_setter_eod e join reps r on r.id = e.rep_id where r.email = 'dana@example.com' and report_date = team_today() - 1), 'Lots of price questions today');

-- Triage calls: triagers report call by call
select login('tia@example.com');
set role authenticated;
select expect_error('A DQ triage call needs a reason',
  $$insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome) select current_rep_id(), team_today() - 1, 'X', (select id from lead_sources limit 1), 'dq'$$);
select expect_error('Pushed to Closer needs the booked lead',
  $$insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome) select current_rep_id(), team_today() - 1, 'X', (select id from lead_sources limit 1), 'pushed'$$);
select expect_error('A triage call needs a source',
  $$insert into triage_calls (triager_id, report_date, prospect_name, outcome) select current_rep_id(), team_today() - 1, 'X', 'bad_fit'$$);
select expect_error('Only the five outcomes are allowed',
  $$insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome) select current_rep_id(), team_today() - 1, 'X', (select id from lead_sources limit 1), 'maybe'$$);
insert into triage_calls (triager_id, report_date, prospect_name, source_id, setter_id, outcome, dq_reason_id, ghl_updated)
select current_rep_id(), team_today() - 1, v.n, (select id from lead_sources order by name limit 1),
       case when v.s then (select id from reps where email = 'sam@example.com') end, v.o,
       case when v.o = 'dq' then (select id from dq_reasons order by name limit 1) end, v.g
from (values ('Tess Noshow', true, 'no_show', true), ('Theo Noshow', false, 'no_show', true), ('Nell Nurture', true, 'nurture', false),
             ('Dirk Dq', false, 'dq', true), ('Bea Badfit', false, 'bad_fit', true)) v(n, s, o, g);
insert into leads (name, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Pia Pushed', '11:00', current_rep_id(), 'triager', id, team_today() - 1, team_today() from reps where email = 'cara@example.com';
insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome, lead_id, ghl_updated)
select current_rep_id(), team_today() - 1, 'Pia Pushed', (select id from lead_sources order by name limit 1), 'pushed', (select id from leads where name = 'Pia Pushed'), true;
reset role;
select assert_eq('A triage no-show goes back to the setter who booked it', stage_of('Tess Noshow'), 'rebook/Sam Setter');
select assert_eq('with the response window running',
  (select due_at > now() + interval '71 hours' and due_at <= now() + interval '72 hours' from pipeline where name = 'Tess Noshow'), true);
select assert_eq('A triage no-show with nobody named stays with the triager', stage_of('Theo Noshow'), 'rebook/Tia Triager');
select assert_eq('Nurture stays with the triager', stage_of('Nell Nurture'), 'rebook/Tia Triager');
select assert_eq('with no clock running', (select due_at is null and last_contact_at is not null from pipeline where name = 'Nell Nurture'), true);
select assert_eq('DQ and Bad Fit open nothing to chase', (select count(*) from pipeline where name in ('Dirk Dq', 'Bea Badfit')), 0::bigint);
select assert_eq('Pushed to Closer is the booked lead, with the closer', stage_of('Pia Pushed'), 'booked/Cara Closer');
select assert_eq('The move is on the handoff log',
  (select reason from pipeline_moves m join pipeline p on p.id = m.pipeline_id where p.name = 'Tess Noshow'), 'No-show on a triage call with Tia Triager');
select login('tia@example.com');
set role authenticated;
select assert_eq('The day is counted from the calls: calls/held/pushed/dq/bad fit/no show/nurture/GHL missing',
  (select calls || '/' || held || '/' || pushed || '/' || dq || '/' || bad_fit || '/' || no_show || '/' || nurture || '/' || ghl_missing
   from triage_day(current_rep_id(), team_today() - 1)), '6/4/1/1/1/2/1/1');
insert into triager_eod (rep_id, report_date, calls_on_calendar, calls_held, dq, ghl_updated)
select current_rep_id(), team_today() - 1, d.calls, d.held, d.dq, d.ghl_missing = 0 from triage_day(current_rep_id(), team_today() - 1) d
on conflict (rep_id, report_date) do update set calls_on_calendar = excluded.calls_on_calendar, calls_held = excluded.calls_held, dq = excluded.dq, ghl_updated = excluded.ghl_updated;
select assert_eq('Confirm EOD saves the counted totals',
  (select calls_on_calendar || '/' || calls_held || '/' || pushed_to_closer || '/' || dq || '/' || ghl_updated from triager_eod where rep_id = current_rep_id() and report_date = team_today() - 1), '6/4/1/1/false');
update triage_calls set ghl_updated = true where prospect_name = 'Nell Nurture';
select assert_eq('Ticking the last GHL box updates the confirmed EOD',
  (select ghl_updated from triager_eod where rep_id = current_rep_id() and report_date = team_today() - 1), true);
delete from triage_calls where prospect_name = 'Theo Noshow';
select assert_eq('Removing a call updates the confirmed EOD',
  (select calls_on_calendar || '/' || calls_held from triager_eod where rep_id = current_rep_id() and report_date = team_today() - 1), '5/4');
reset role;
select assert_eq('and takes its untouched pipeline entry with it', (select count(*) from pipeline where name = 'Theo Noshow'), 0::bigint);
select login('sam@example.com');
set role authenticated;
select assert_eq('A setter does not see triage calls', (select count(*) from triage_calls), 0::bigint);
select expect_error('A setter cannot log a triage call',
  $$insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome) select current_rep_id(), team_today(), 'X', (select id from lead_sources limit 1), 'bad_fit'$$);
reset role;
select login('maya@example.com');
set role authenticated;
select assert_eq('A manager sees every triage call', (select count(*) from triage_calls), 5::bigint);
select assert_eq('The dashboard reads the confirmed day',
  (select calls_on_calendar || '/' || calls_held || '/' || dqs from dash_triagers(team_today() - 1, team_today() - 1) where triager_name = 'Tia Triager'), '5/4/1');
reset role;
delete from leads where name = 'Pia Pushed';
select assert_eq('Removing the booked lead removes its triage call', (select count(*) from triage_calls where prospect_name = 'Pia Pushed'), 0::bigint);

-- Pushed to Downsell: the triager meets the prospect again
select login('tia@example.com');
set role authenticated;
select expect_error('A downsell needs the date of the next call',
  $$insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome) select current_rep_id(), team_today() - 1, 'X', (select id from lead_sources limit 1), 'downsell'$$);
insert into triage_calls (triager_id, report_date, prospect_name, source_id, outcome, follow_up_date, ghl_updated)
select current_rep_id(), team_today() - 1, 'Dawn Downsell', (select id from lead_sources order by name limit 1), 'downsell', team_today() + 3, true;
select assert_eq('A downsell counts as a held call (the only one not held is the no show)',
  (select calls || '/' || held from triage_day(current_rep_id(), team_today() - 1)), '5/4');
reset role;
select assert_eq('A downsell stays with the triager', stage_of('Dawn Downsell'), 'rebook/Tia Triager');
select assert_eq('with no clock running', (select due_at is null and last_contact_at is not null from pipeline where name = 'Dawn Downsell'), true);

-- The result of the downsell call
select login('tia@example.com');
set role authenticated;
select expect_error('A closed downsell needs the cash collected',
  $$update triage_calls set downsell_result = 'closed' where prospect_name = 'Dawn Downsell'$$);
select expect_error('Only a downsell call can carry a downsell result',
  $$update triage_calls set downsell_result = 'not_closed' where prospect_name = 'Bea Badfit'$$);
update triage_calls set downsell_result = 'not_closed', downsell_notes = 'Wants to think about it' where prospect_name = 'Dawn Downsell';
reset role;
select assert_eq('Not closed leaves the lead with the triager', stage_of('Dawn Downsell'), 'rebook/Tia Triager');
select login('tia@example.com');
set role authenticated;
update triage_calls set downsell_result = 'closed', downsell_cash = 1500 where prospect_name = 'Dawn Downsell';
reset role;
select assert_eq('A closed downsell is a win on the pipeline', stage_of('Dawn Downsell'), 'won/Tia Triager');
select assert_eq('and keeps the cash collected', (select downsell_cash from triage_calls where prospect_name = 'Dawn Downsell'), 1500::numeric);

-- Closers hand leads to each other
select login('tia@example.com');
set role authenticated;
insert into leads (name, call_time, booked_by, booked_role, closer_id, booked_on, call_date)
select 'Hal Handover', '10:00', current_rep_id(), 'triager', id, team_today(), team_today() from reps where email = 'cara@example.com';
reset role;
select login('cole@example.com');
set role authenticated;
select expect_error('A closer cannot take or move a lead that is not theirs',
  $$select pipeline_transfer((select id from pipeline where name = 'Hal Handover'), current_rep_id())$$);
reset role;
select login('sam@example.com');
set role authenticated;
select expect_error('A setter cannot transfer a closer''s lead',
  $$select pipeline_transfer((select id from pipeline where name = 'Hal Handover'), (select id from reps where email = 'cole@example.com'))$$);
reset role;
select login('cara@example.com');
set role authenticated;
select expect_error('A lead can only be handed to a closer',
  $$select pipeline_transfer((select id from pipeline where name = 'Hal Handover'), (select id from reps where email = 'sam@example.com'))$$);
select pipeline_transfer((select id from pipeline where name = 'Hal Handover'), (select id from reps where email = 'cole@example.com'));
reset role;
select assert_eq('A closer hands their booked lead to another closer', stage_of('Hal Handover'), 'booked/Cole Closer');
select assert_eq('The booked call moves with it',
  (select r.name from closer_calls c join reps r on r.id = c.closer_id where c.prospect_name = 'Hal Handover' and c.outcome is null), 'Cole Closer');
select assert_eq('and so does the lead', (select r.name from leads l join reps r on r.id = l.closer_id where l.name = 'Hal Handover'), 'Cole Closer');
select assert_eq('The handoff log says who handed it over',
  (select reason from pipeline_moves m join pipeline p on p.id = m.pipeline_id where p.name = 'Hal Handover' order by m.at desc, m.id desc limit 1), 'Handed over to Cole Closer by Cara Closer');
select login('cole@example.com');
set role authenticated;
update closer_calls set outcome = 'pitched_not_closed', ghl_updated = true where prospect_name = 'Hal Handover' and outcome is null;
select pipeline_transfer((select id from pipeline where name = 'Hal Handover'), (select id from reps where email = 'cara@example.com'));
reset role;
select assert_eq('A qualified lead can be handed back too', stage_of('Hal Handover'), 'closer/Cara Closer');
select login('cara@example.com');
set role authenticated;
select expect_error('Outside a transfer a closer still cannot move a call to another closer',
  $$update closer_calls set closer_id = (select id from reps where email = 'cole@example.com') where prospect_name = 'Dev Deposit'$$);
insert into closer_eod (closer_id, report_date, cash_collected, notes) values (current_rep_id(), team_today() - 2, 750, 'Instalment from an old deal')
on conflict (closer_id, report_date) do nothing;
reset role;

-- Who can be on a call: never a triager and a phone setter; a DM setter with either.
insert into reps (name, email, roles) values ('Drew DM', 'drew@example.com', '{dm_setter}');
create function rid(p text) returns uuid language sql security definer set search_path = public as $$ select id from reps where email = p $$;
create function on_call(p text) returns text language sql security definer set search_path = public as $$
  select concat_ws('/', coalesce(s.name, '-'), coalesce(d.name, '-'), coalesce(t.name, '-'))
  from closer_calls c left join reps s on s.id = c.setter_id left join reps d on d.id = c.dm_setter_id left join reps t on t.id = c.triager_id
  where c.prospect_name = p order by c.report_date desc, c.submitted_at desc limit 1 $$;
select login('cara@example.com');
set role authenticated;
select expect_error('A triager and a phone setter cannot be on the same call',
  $$insert into closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id) values (current_rep_id(), team_today(), 'Rule Break', rid('sam@example.com'), rid('tia@example.com'))$$);
insert into closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id) values (current_rep_id(), team_today(), 'Dm Triager', rid('drew@example.com'), rid('tia@example.com'));
insert into closer_calls (closer_id, report_date, prospect_name, setter_id, dm_setter_id) values (current_rep_id(), team_today(), 'Dm Phone', rid('sam@example.com'), rid('drew@example.com'));
insert into closer_calls (closer_id, report_date, prospect_name, dm_setter_id) values (current_rep_id(), team_today(), 'Dm Only', rid('drew@example.com'));
insert into closer_calls (closer_id, report_date, prospect_name, triager_id) values (current_rep_id(), team_today(), 'Triager Only', rid('tia@example.com'));
select expect_error('The DM setter slot is only for DM setters',
  $$insert into closer_calls (closer_id, report_date, prospect_name, dm_setter_id) values (current_rep_id(), team_today(), 'Bad Dm', rid('sam@example.com'))$$);
select expect_error('A closer cannot change the DM setter on a saved call',
  $$update closer_calls set dm_setter_id = null where prospect_name = 'Dm Phone'$$);
update closer_calls set outcome = 'cancelled' where prospect_name = 'Pat Prospect';
reset role;
select assert_eq('DM setter with a triager', on_call('Dm Triager'), 'Drew DM/-/Tia Triager');
select assert_eq('DM setter with a phone setter', on_call('Dm Phone'), 'Sam Setter/Drew DM/-');
select assert_eq('DM setter alone is the setter responsible', on_call('Dm Only'), 'Drew DM/-/-');
select assert_eq('With a DM setter and a triager, the triager is the one who booked it',
  (select r.name || '/' || p.booked_role from pipeline p join reps r on r.id = p.booked_by where p.name = 'Dm Triager'), 'Tia Triager/triager');
select login('maya@example.com');
set role authenticated;
select assert_eq('The DM setter is credited with all three calls',
  (select calls_attributed from dash_dm_setters(team_today(), team_today()) where setter_name = 'Drew DM'), 3::bigint);
select assert_eq('Unassigned counts only calls with nobody credited',
  (select unassigned_calls from dash_overview(team_today(), team_today())),
  (select count(*) from closer_calls where report_date = team_today() and setter_id is null and triager_id is null));
select assert_eq('The Unassigned row matches it',
  (select calls_attributed from dash_setters(team_today(), team_today()) where setter_id is null),
  (select unassigned_calls from dash_overview(team_today(), team_today())));
reset role;
-- Leads carry the DM setter who started them onto the closer's call.
insert into leads (name, closer_id, call_date, booked_by, booked_role, booked_on, dm_setter_id) values
  ('Lead Via Triager', rid('cara@example.com'), team_today(), rid('tia@example.com'), 'triager', team_today(), rid('drew@example.com')),
  ('Lead Via Phone', rid('cara@example.com'), team_today(), rid('sam@example.com'), 'setter', team_today(), rid('drew@example.com')),
  ('Lead No Dm', rid('cara@example.com'), team_today(), rid('tia@example.com'), 'triager', team_today(), null);
select assert_eq('A triager books a lead a DM setter started', on_call('Lead Via Triager'), 'Drew DM/-/Tia Triager');
select assert_eq('A phone setter books a lead a DM setter started', on_call('Lead Via Phone'), 'Sam Setter/Drew DM/-');
select assert_eq('A triager books their own lead', on_call('Lead No Dm'), '-/-/Tia Triager');
-- A phone setter's no-show, passed to a triager who rebooks it, keeps the rule and the DM setter.
update closer_calls set outcome = 'no_show', notes = 'x' where prospect_name = 'Lead Via Phone';
update pipeline set owner_id = rid('tia@example.com'), owner_role = 'triager' where name = 'Lead Via Phone';
select login('tia@example.com');
set role authenticated;
select pipeline_rebook((select id from pipeline where name = 'Lead Via Phone'), rid('cole@example.com'), team_today() + 1);
reset role;
select assert_eq('A triager who rebooks replaces the phone setter, and the DM setter stays', on_call('Lead Via Phone'), 'Drew DM/-/Tia Triager');

\echo 'All acceptance tests passed.'
