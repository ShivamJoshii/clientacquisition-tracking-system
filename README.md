# Sales EOD Tracker

One mobile-friendly web app where setters, triagers and closers file their end-of-day reports, and managers see the team's numbers on one dashboard. Built from *Sara's Plan: Sales Team EOD Tracker* (Dec 9, 2026).

- **Setters**: dials and sets booked, once a day. Reopening the day edits that day's entry.
- **Triagers**: one entry per triage call on My triage calls (prospect, source, outcome: Pushed to Closer, Pushed to Downsell, DQ, Bad Fit, No Show or Nurture, and whether GHL was updated). Pushed to Closer books the lead with a closer; a No Show goes onto the triager's pipeline with 72 hours to get a response (triage calls are self booked); Nurture stays on the triager's pipeline, and so does Pushed to Downsell (the triager meets the prospect again to offer the downsell plan, with the date of that call; afterwards they pick the call under Downsell calls and record Closed or Not closed, the cash collected and notes). The day's totals are counted from the calls and sent with a one-tap Confirm EOD. Managers see every outcome per triager and per source on the Triagers tab, and every triage call on Leads.
- **Closers**: one entry per call (prospect, setter responsible, triager responsible, outcome, cash on a close, notes). Closers can search every call assigned to them on My calls, plus a one-tap "Confirm EOD", which also works on a zero-call day and can carry cash collected outside calls and a note. Days from the last two weeks with no confirmed EOD are listed at the top of My calls with a Confirm button each. A closer can transfer a lead to another closer from the call or from My pipeline.
- **Managers**: dashboard with Overview, Calls, Setters, Closers, Triagers and EOD tracker tabs; Calls lists every closer and triage call with its note, filtered by status (showed, no-show, follow-ups, closed, lost, DQ and so on), person and source; Setters shows sets by source; Closers shows each closer's EOD day by day; Today, Yesterday, This Week, This Month or a custom range; Submitted / Missing list; a page per rep with 7-day and 30-day views and every entry; an Admin page for reps, setter attribution, time zone, cut-off and the edit history.

Notes are required on setter and DM setter EODs, on every triage call and on every closer call that has a result. The question changes with the outcome, and a setter who reports more people who were a fit than sets is asked why. The questions are in `lib/notes.ts`.

Who is credited on a call follows one rule: a triager and a phone setter are never on the same call, and a DM setter can share a call with either. The database refuses a call that breaks it, and picking one on a form closes the other. A phone setter or triager can name the DM setter who started a lead. Calls with neither a setter nor a triager are Unassigned.

A person can hold several roles (for example triager and setter); managers assign roles on the Admin screen, and each person sees every form their roles allow. Setters and triagers are held accountable through the outcomes closers record against them. Every lead carries a source, picked from the Possible sources list on Admin.

Stack: Next.js 16 (App Router) · Supabase (Postgres, email + password login, row level security) · Netlify.

## Lead handoff and pipeline

Every prospect a closer has a call with (a booked lead or a call typed in by hand) has one owner at a time, shown on **Pipeline**:

| What happened | Who owns it next |
| --- | --- |
| Call booked | The closer |
| No-show or cancel | Whoever booked it, for 72 hours to get a response. **Communicating** (they replied) stops the clock; **Contacted, no response** only logs a try. |
| No response in 72 hours | A phone setter's dialer list (the booker if they are a phone setter, otherwise the one with the fewest leads) |
| Qualified on the call (pitched, follow-up, completed) | The closer, for 30 days, then the dialer list |
| Rebooked from the pipeline | The closer, with the person who rebooked it credited and getting it back on a no-show |
| Closed Won, DQ, or marked Lost or DQ on the pipeline (two separate buttons) | Out of the pipeline |
| 30 days with nobody communicating (tries with no answer do not count) | Dropped |

A database job runs every 10 minutes and applies the deadlines. If a manager turns on pipeline Discord messages on Admin (off by default), it also tags new owners, warns 12 hours before a response window ends, and on Monday at 9 AM lists everyone with leads untouched for 7 days. On Mondays a rep's first EOD is refused until each of those is marked Contacted, Lost or DQ. Managers see list sizes against each role's target (phone setters 100–150, closers 10–15, triagers 20–25, DM setters none) and every handoff, can move leads between people, and change all of these numbers on Admin.

## How the numbers work

Every total is calculated in the database (`supabase/migrations/…_eod_tracker.sql`) from individual entries. Nothing is typed in as a total.

| Measure | Formula |
| --- | --- |
| Dials per set | dials ÷ sets booked |
| No-show rate | no-shows ÷ reported eligible appointments |
| DQ rate | DQs ÷ calls with a reported outcome |
| Cancellation rate | cancellations ÷ reported eligible appointments |
| Pitch-to-close | Closed Won ÷ pitched calls |
| Triage show rate | calls held ÷ calls on calendar |
| Triage push rate | pushed to a closer ÷ calls held |
| Triage DQ rate | DQs ÷ calls held |

Definitions the plan left open, set in one place in the migration (`closer_calls_scored` view) so they are easy to change:

- **Pending**: a call saved with no outcome yet. It counts as a call, but not as a no-show and not in any rate.
- **Eligible appointment**: any reported outcome except Rescheduled (a rescheduled call has not been resolved yet).
- **Completed** (the call happened): Closed Won, Pitched – Not Closed, Follow-Up Scheduled, Disqualified, Completed – Not Pitched.
- **Pitched**: Closed Won, Pitched – Not Closed, Follow-Up Scheduled.
- **Submitted / Missing**: setters are Submitted once they file the day's EOD; triagers and closers once they tap Confirm EOD. Before the cut-off, anyone who has not reported shows as *Not yet*; after it, *Missing*. Managers are not on the list.

Rules enforced by the database, not just the screens:

- A rep sees and edits only their own entries. Managers see everything.
- Only managers can change setter attribution, add or change reps, or see the dashboard and edit history.
- Nobody can sign themselves up. A manager creates each login on the Admin screen with a temporary password, and the rep must choose their own password before they can use the app. Deactivated reps lose access straight away.
- Cash is stored only on Closed Won calls, so changing an outcome never leaves stray cash behind.
- One setter EOD and one triager EOD per rep per day; saving again updates it.
- No reports for future dates.
- Every edit or delete is written to `edit_history` with who, when, and old and new values.

## Set it up (about 30 minutes)

Use the company email for every account, so access survives if someone leaves.

### 1. Supabase (database and login)

1. Create a project at [supabase.com](https://supabase.com) under the company account.
2. Run the files in `supabase/migrations/` in order, in **SQL Editor** (or `npx supabase link` then `npx supabase db push`).
3. Add the managers to the rep list in SQL Editor:
   `insert into reps (name, email, role) values ('Sara', 'sara@yourcompany.com', 'manager');`
   Everyone else can be added later on the Admin screen.
4. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up". Keep Email enabled. Logins are only created by managers.
5. **Authentication → Users → Add user → Create new user**: create a login for each manager with a temporary password and "Auto confirm user" ticked. They choose their own password on first sign-in.
6. **Project Settings → API Keys**: copy the *Project URL*, the *publishable* key and the *secret* key for step 3.

No email sender is needed: there are no sign-in emails, and forgotten passwords are reset by a manager.

### 2. GitHub

Push this folder to a private repository under the company account.

### 3. Netlify (hosting)

1. **Add new site → Import from Git**, pick the repository. `netlify.toml` sets the build command.
2. Under **Environment variables** add:
   - `NEXT_PUBLIC_SUPABASE_URL`: the Project URL
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: the publishable key
   - `SUPABASE_SECRET_KEY`: the secret key. Mark it secret. Only the server uses it, to create logins and reset passwords; it never reaches the browser.
3. Deploy. Optionally connect a company subdomain under **Domain management**.

### 4. First sign-in and adding the team

1. A manager signs in with their email and temporary password, then chooses their own.
2. In **Admin**, set the team **time zone** and **daily cut-off**.
3. Add each rep with name, work email, role and a temporary password. Send them the link, their email and the temporary password. On first sign-in they choose their own password, and they stay signed in on that phone.
4. Forgotten password: in **Admin → Logins and passwords**, set a new temporary password and send it to them.
5. Pilot with one setter and one closer for two days, then roll out and pin the link in the team chat (tip: "Add to Home Screen").

## Discord missed-report alert

Every day at the cut-off, setters and triagers who have not filed their EOD are posted to a Discord channel. Nothing is posted when everyone reported. It runs inside Supabase (pg_cron checks every 10 minutes, pg_net sends the message), so it works even if nobody opens the app. Turn it on in **Admin → Discord missed-report alert** by pasting a channel webhook URL (Discord: Channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL), then use **Send test message**.

## Develop locally

Needs Node 20+ and Docker.

```bash
npm install
npx supabase start          # local Postgres and auth
cp .env.example .env.local  # use the API URL, publishable key and secret key printed by supabase start
npm run dev                 # http://127.0.0.1:3000
```

Add a manager locally with psql (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`), create their login with the secret key or Supabase Studio, then add everyone else from Admin.

## Tests

`npm run test:db` runs the plan's acceptance tests, plus the access and edit rules, against a throwaway local Postgres (165 checks). It needs the PostgreSQL 16 server binaries (`PGBIN` points at them).

`tests/e2e.mjs` clicks through the real app in Chrome against a local Supabase (96 checks, including sign-in, forced password change and password reset). See the top of the file for how to run it.

## Not in this version (on purpose)

No GHL, WAVV, calendar or WhatsApp integrations. Without an ID per appointment the dashboard reports outcomes *attributed* to each setter; it cannot prove every set got an outcome or give a true set-to-close rate. Triage outcomes, the closer handoff checklist and lead ownership come later as new tables and screens in this app.
