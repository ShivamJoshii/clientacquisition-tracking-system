# Sales EOD Tracker

One mobile-friendly web app where setters, triagers and closers file their end-of-day reports, and managers see the team's numbers on one dashboard. Built from *Sara's Plan: Sales Team EOD Tracker* (Dec 9, 2026).

- **Setters**: dials and sets booked, once a day. Reopening the day edits that day's entry.
- **Triagers**: calls on calendar, held, pushed to a closer, DQ. No-shows are calculated.
- **Closers**: one entry per call (prospect, setter responsible, outcome, cash on a close, notes), plus a one-tap "Confirm EOD", which also works on a zero-call day.
- **Managers**: dashboard with Overview, Setters, Closers and Triagers tabs; Today, Yesterday, This Week, This Month or a custom range; Submitted / Missing list; a page per rep with 7-day and 30-day views and every entry; an Admin page for reps, setter attribution, time zone, cut-off and the edit history.

Stack: Next.js 16 (App Router) · Supabase (Postgres, email-link login, row level security) · Netlify.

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
- **Submitted / Missing**: setters and triagers are Submitted once they file the day's EOD; closers once they tap Confirm EOD. Before the cut-off, anyone who has not reported shows as *Not yet*; after it, *Missing*. Managers are not on the list.

Rules enforced by the database, not just the screens:

- A rep sees and edits only their own entries. Managers see everything.
- Only managers can change setter attribution, add or change reps, or see the dashboard and edit history.
- Only emails on the active rep list can sign in; deactivated reps lose access straight away.
- Cash is stored only on Closed Won calls, so changing an outcome never leaves stray cash behind.
- One setter EOD and one triager EOD per rep per day; saving again updates it.
- No reports for future dates.
- Every edit or delete is written to `edit_history` with who, when, and old and new values.

## Set it up (about 30 minutes)

Use the company email for every account, so access survives if someone leaves.

### 1. Supabase (database and login)

1. Create a project at [supabase.com](https://supabase.com) under the company account. Pick the region closest to the team.
2. Open **SQL Editor**, paste the whole of `supabase/migrations/20261209000000_eod_tracker.sql`, and run it. (Or with the Supabase CLI: `npx supabase link` then `npx supabase db push`.)
3. Load the rep list: copy `supabase/seed-reps.example.sql`, fill in names, work emails and roles, and run it in the SQL Editor. Include at least one manager. More reps can be added later from the Admin screen.
4. **Authentication → URL Configuration**: set *Site URL* to the app's address (for example `https://eod.yourcompany.com`, or the Netlify address), and add `https://<that address>/auth/confirm` under *Redirect URLs*.
5. **Authentication → Emails → Magic Link** (and *Confirm signup*): replace the link in the template with the one in `supabase/templates/magic_link.html`:
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`
   This lets a rep open the link on any browser or phone, not just the one they requested it from.
6. **Authentication → SMTP**: connect a real email sender (Resend, Postmark, SendGrid or the company's own). Supabase's built-in sender is only for testing and allows very few emails per hour, which a whole team signing in will hit.
7. **Project Settings → API**: copy the *Project URL* and the *publishable* key for step 3.

### 2. GitHub

Create a private repository under the company account and push this folder to it.

### 3. Netlify (hosting)

1. **Add new site → Import from Git**, pick the repository. Netlify detects Next.js; `netlify.toml` sets the build command.
2. Under **Environment variables** add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from Supabase.
3. Deploy. Optionally connect a company subdomain under **Domain management**, then update the Supabase *Site URL* and *Redirect URLs* to match.

### 4. First sign-in

1. A manager opens the site, enters their work email and taps the link in the email.
2. In **Admin**, set the team **time zone** (decides what counts as "today") and the **daily cut-off** (after which a missing report shows as Missing).
3. Pilot with one setter and one closer for two days, then roll out and pin the link in the team chat.

## Develop locally

Needs Node 20+ and Docker.

```bash
npm install
npx supabase start          # local Postgres, auth and an email inbox at http://127.0.0.1:54324
cp .env.example .env.local  # use the API URL and publishable key printed by supabase start
npm run dev                 # http://127.0.0.1:3000
```

Add reps locally with `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f your-reps.sql`. Sign-in links land in the local inbox.

## Tests

`npm run test:db` runs the plan's acceptance tests, plus the access and edit rules, against a throwaway local Postgres (62 checks). It needs the PostgreSQL 16 server binaries (`PGBIN` points at them).

## Not in this version (on purpose)

No GHL, WAVV, calendar or WhatsApp integrations. Without an ID per appointment the dashboard reports outcomes *attributed* to each setter; it cannot prove every set got an outcome or give a true set-to-close rate. Triage outcomes, the closer handoff checklist and lead ownership come later as new tables and screens in this app.
