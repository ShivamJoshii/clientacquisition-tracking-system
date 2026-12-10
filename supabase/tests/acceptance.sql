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

-- Test 2: closer logs three calls. Closed Won + No-Show for setter A (Sam), Disqualified for setter B (Sid).
select login('cara@example.com');
set role authenticated;
insert into closer_calls (closer_id, report_date, prospect_name, setter_id, triager_id, outcome, cash_collected, quality)
select current_rep_id(), team_today(), v.p, (select id from reps where email = v.s),
  (select id from reps where email = v.t), v.o, v.c, v.q
from (values
  ('Pat Prospect', 'sam@example.com', 'tia@example.com', 'closed_won', 5000.00, 5),
  ('Ned Noshow',   'sam@example.com', 'tia@example.com', 'no_show',    999.00, 3),  -- cash and rating ignored: no call happened
  ('Dee Dq',       'sid@example.com', null,              'disqualified', null, 1)
) v(p, s, t, o, c, q);
select expect_error('A call that happened needs a quality rating',
  $$insert into closer_calls (closer_id, report_date, prospect_name, outcome) values (current_rep_id(), team_today(), 'No Rating', 'pitched_not_closed')$$);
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
update closer_calls set triager_id = (select id from reps where email = 'tia@example.com') where prospect_name = 'Dee Dq';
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
update settings set cutoff_time = '23:59:59.999';
select assert_eq('No alert before the cut-off', private.send_missed_report_alert(), 'before cut-off');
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

\echo 'All acceptance tests passed.'
