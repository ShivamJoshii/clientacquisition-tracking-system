// Browser click-through of the acceptance tests against a local app + local Supabase.
// Needs one manager on the rep list (maya@example.com) with no login yet; the test creates
// her login with the secret key (like "Add user" in the Supabase dashboard), then she adds
// the other reps from the Admin screen. Run: CHROME_PATH=... SUPABASE_SECRET_KEY=... node tests/e2e.mjs
// Start the app with MAKE_EOD_WEBHOOK_URL=http://127.0.0.1:3999 to also check what is sent to Discord.
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
const BASE = 'http://127.0.0.1:3000', MAIL = 'http://127.0.0.1:54324'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
let failures = 0
const sent = []
const hook = createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d }); req.on('end', () => { sent.push(JSON.parse(b)); res.end() }) }).listen(3999)
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}: ${label}`); if (!cond) failures++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const API = 'http://127.0.0.1:54321'
const SECRET = process.env.SUPABASE_SECRET_KEY
const PUBLISHABLE = process.env.SUPABASE_PUBLISHABLE_KEY
const TEMP = 'Temp-pass-123', MINE = 'My-own-pass-456'

async function signIn(email, password, mobile = false) {
  const ctx = await browser.newContext({ reducedMotion: process.env.MOTION ? 'no-preference' : 'reduce', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 } })
  const page = await ctx.newPage()
  // Screens with a skeleton loader stream in, so wait for the real content (and any redirect) to land.
  const settle = async () => {
    for (let i = 0, last = ''; i < 5 && last !== page.url(); i++) {
      last = page.url()
      await page.waitForLoadState('networkidle')
      await page.waitForFunction(() => !document.querySelector('main[aria-busy]'))
      await sleep(250)
    }
  }
  const goto = page.goto.bind(page)
  page.goto = async (...args) => { const r = await goto(...args); await settle(); return r }
  page.settle = settle
  await page.goto(`${BASE}/login`)
  await page.fill('input[name=email]', email)
  await page.fill('input[name=password]', password)
  await Promise.all([page.waitForNavigation(), page.click('button')])
  await settle()
  return page
}

// First sign-in: temporary password, then forced to choose their own.
async function login(email, mobile = false) {
  let page = await signIn(email, TEMP, mobile)
  if (page.url().includes('/login')) { await page.context().close(); page = await signIn(email, MINE, mobile) }
  if (page.url().includes('/account/password')) {
    await page.fill('input[name=password]', MINE)
    await page.fill('input[name=confirm]', MINE)
    await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save password")')])
    await page.settle()
  }
  return page
}
const shot = (page, name) => page.screenshot({ path: `${process.env.SHOTS ?? '/tmp'}/${name}.png`, fullPage: true })

// Bootstrap: create the first manager's login (what you do once in the Supabase dashboard)
{
  const r = await fetch(`${API}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: SECRET, authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'maya@example.com', password: TEMP, email_confirm: true }),
  })
  ok(r.ok, 'Bootstrap manager login created')
  const signup = await fetch(`${API}/auth/v1/signup`, {
    method: 'POST', headers: { apikey: PUBLISHABLE, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'stranger@example.com', password: 'Whatever-123' }),
  })
  ok(!signup.ok, 'Nobody can sign themselves up')
  const page = await signIn('maya@example.com', 'wrong-password')
  ok((await page.locator('.flash.err').textContent()).includes('do not match'), 'Wrong password is refused')
  await shot(page, '00-login')
}

// Manager: first sign-in forces a password change, then adds the team with temporary passwords
{
  const page = await signIn('maya@example.com', TEMP)
  ok(page.url().includes('/account/password'), 'First sign-in goes to Choose your own password')
  await shot(page, '00b-choose-password')
  await page.goto(`${BASE}/dashboard`)
  ok(page.url().includes('/account/password'), 'Cannot skip choosing a password')
  await page.fill('input[name=password]', MINE); await page.fill('input[name=confirm]', MINE)
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save password")')])
  ok(page.url().includes('/dashboard'), 'After choosing a password, manager lands on the dashboard')
  await page.goto(`${BASE}/admin`)
  for (const [name, email, role] of [
    ['Sam Setter', 'sam@example.com', 'setter'], ['Sid Setter', 'sid@example.com', 'setter'],
    ['Cara Closer', 'cara@example.com', 'closer'], ['Cole Closer', 'cole@example.com', 'closer'],
    ['Tia Triager', 'tia@example.com', 'triager,setter'],  // two roles
  ]) {
    const f = page.locator('form:has(button:has-text("Add rep"))')
    await f.locator('input[name=name]').fill(name); await f.locator('input[name=email]').fill(email)
    for (const r of role.split(',')) await f.locator(`input[name=roles][value=${r}]`).check(); await f.locator('input[name=password]').fill(TEMP)
    await Promise.all([page.waitForNavigation(), f.locator('button').click()])
    ok((await page.locator('.flash.ok').textContent()).includes(`Added ${name}`), `Manager added ${name} with a login`)
  }
  ok(await page.locator('tr:has-text("Sam Setter") .tag:text("Temporary password")').count() === 1, 'Admin shows new rep on a temporary password')
}

// Setter
{
  const page = await login('sam@example.com', true)
  ok(page.url().includes('/setter'), 'Setter lands on Setter EOD')
  await page.fill('input[name=dials]', '310'); await page.fill('input[name=talk_minutes]', '95'); await page.fill('input[name=pickups]', '60'); await page.fill('input[name=conversations]', '30'); await page.fill('input[name=quality_convos]', '20'); await page.fill('input[name=disqualified]', '5'); await page.fill('input[name=sets_reported]', '0')
  ok((await page.locator('[data-not-set]').textContent()).includes('20 people were a fit but were not set'), 'The notes box asks why the people who were a fit were not set')
  await page.click('button:has-text("Submit EOD")'); await page.waitForTimeout(500)
  ok(!page.url().includes('ok=1'), 'A setter EOD cannot be submitted without notes')
  await page.fill('textarea[name=notes]', 'Most had no budget until January'); await page.click('button:has-text("Submit EOD")')
  await page.waitForURL(/ok=1/)
  await page.fill('input[name=dials]', '300'); await page.click('button:has-text("Update EOD")')
  await page.waitForURL(/ok=1/)
  ok((await page.inputValue('input[name=dials]')) === '300', 'Reopening Setter EOD shows today\'s entry for editing')
  await shot(page, '01-setter-eod')
  await page.goto(`${BASE}/dashboard`); ok(page.url().includes('/setter'), 'Setter cannot open the dashboard')
  await page.goto(`${BASE}/admin`); ok(page.url().includes('/setter'), 'Setter cannot open Admin')
}

// Closer Cara: 3 calls + 1 unassigned, no EOD confirm
{
  const page = await login('cara@example.com', true)
  ok(page.url().includes('/calls'), 'Closer lands on My calls')
  const add = async (name, setter, outcome, cash, triager, quality) => {
    await page.fill('input[name=prospect_name]', name)
    await page.selectOption('select[name=setter_id]', { label: setter })
    await page.selectOption('select[name=source_id]', { label: name === 'Ned Noshow' ? 'Meta ads' : 'Webinar' })
    if (triager) await page.selectOption('select[name=triager_id]', { label: triager })
    await page.selectOption('select[name=outcome]', outcome)
    await page.selectOption('select[name=ghl_updated]', name === 'Ned Noshow' ? 'no' : 'yes')
    if (['no_show', 'pitched_not_closed'].includes(outcome)) await page.selectOption('select[name=booked_again]', 'no')
    if (outcome === 'disqualified') await page.selectOption('select[name=dq_reason_id]', { label: 'Wrong fit' })
    if (cash) await page.fill('input[name=cash_collected]', cash)
    if (name === 'Pat Prospect') {
      await page.click('button:has-text("Save call")'); await page.waitForTimeout(500)
      ok(!page.url().includes('ok=') && (await page.locator('[data-note-question]').textContent()).includes('What made them buy'), 'A call result cannot be saved without a note, and the question fits the outcome')
    }
    await page.fill('form.card textarea[name=notes]', `Note about ${name}`)
    await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save call")')])
  }
  await page.selectOption('select[name=triager_id]', { label: 'Tia Triager' })
  ok(await page.locator('select[name=setter_id]').isDisabled() && await page.locator('select[name=dm_setter_id]').isEnabled(), 'Picking a triager closes the phone setter box and leaves the DM setter open')
  await page.selectOption('select[name=triager_id]', '')
  await page.selectOption('select[name=setter_id]', { label: 'Sam Setter' })
  ok(await page.locator('select[name=triager_id]').isDisabled(), 'Picking a phone setter closes the triager box')
  await add('Pat Prospect', 'Sam Setter', 'closed_won', '5000', null, 5)
  await add('Ned Noshow', 'Sam Setter', 'no_show', null)
  await add('Dee Dq', 'Sid Setter', 'disqualified', null, null, 1)
  await add('Una Assigned', 'No phone setter', 'pitched_not_closed', null, null, 3)
  ok((await page.locator('.calls li').count()) === 4, 'Closer sees 4 calls logged today')
  ok((await page.locator('#all-calls').textContent()).includes('Every call assigned to you has a result'), 'All my calls is empty when nothing is waiting')
  await page.fill('#all-calls input[type=search]', 'ned n')
  ok(await page.locator('#all-calls .calls li').count() === 1 && (await page.locator('#all-calls .calls li').textContent()).includes('No-Show'), 'Searching All my calls finds a call that already has a result')
  await page.fill('#all-calls input[type=search]', '')
  await shot(page, '02-closer-my-calls')
  await page.selectOption('select[name=outcome]', 'deposit')
  ok(await page.locator('label:has-text("Deposit collected") input[name=cash_collected][required]').count() === 1 && await page.locator('select[name=booked_again]').count() === 1, 'Deposit asks for the amount and whether they are booked again')
  await page.selectOption('select[name=outcome]', '')
  // edit cash on the close
  await page.click('text=Pat Prospect'); await page.waitForURL(/\/calls\/[0-9a-f-]+/)
  ok(await page.locator('select[name=setter_id]').count() === 0, 'Closer cannot change setter on an existing call')
  await page.fill('input[name=cash_collected]', '6000'); await page.click('button:has-text("Save changes")'); await page.waitForURL(/ok=/)
  ok((await page.locator('.calls li').count()) === 4, 'Editing a call does not duplicate it')
}

// Closer Cole: confirm EOD with zero calls
{
  const page = await login('cole@example.com', true)
  await page.click('button:has-text("Confirm EOD")'); await page.waitForURL(/ok=/)
  ok(await page.locator('text=EOD confirmed for').count() === 1, 'Zero-call closer can confirm EOD')
  await shot(page, '03-closer-confirm')
}

// Triager
{
  const page = await login('tia@example.com', true)
  ok(page.url().includes('/setter'), 'Person with setter + triager roles lands on their first form')
  ok(await page.locator('.nav a:has-text("Triage calls")').count() === 1 && await page.locator('.nav a:has-text("Setter EOD")').count() === 1, 'Nav shows both of their forms')
  await page.click('.nav a:has-text("Triage calls")'); await page.waitForURL(/\/triager/)
  ok(await page.locator('h1:has-text("My triage calls")').count() === 1 && await page.locator('input[name=calls_on_calendar]').count() === 0, 'Triagers log calls one by one instead of typing totals')
  const triage = async (name, outcome, { setter, closer, ghl = 'yes', source = 'Webinar' } = {}) => {
    await page.fill('#add-triage input[name=prospect_name]', name)
    await page.selectOption('#add-triage select[name=source_id]', { label: source })
    ok(await page.locator('#add-triage select[name=setter_id]').count() === 0 || name !== 'Gil Noghl', 'Triage calls are self booked, so the form does not ask who booked them')
    await page.selectOption('#add-triage select[name=outcome]', outcome)
    if (outcome === 'pushed') { await page.selectOption('#add-triage select[name=closer_id]', { label: closer }); await page.fill('#add-triage input[name=call_time]', '15:00')
      // Booked for tomorrow, so today's closer numbers in the checks below stay as they were.
      const day = new Date((await page.inputValue('#add-triage input[name=call_date]')) + 'T12:00:00Z'); day.setUTCDate(day.getUTCDate() + 1)
      await page.fill('#add-triage input[name=call_date]', day.toISOString().slice(0, 10)) }
    if (outcome === 'dq') await page.selectOption('#add-triage select[name=dq_reason_id]', { index: 1 })
    if (outcome === 'downsell') await page.fill('#add-triage input[name=follow_up_date]', await page.getAttribute('#add-triage input[name=follow_up_date]', 'min'))
    if (ghl) await page.selectOption('#add-triage select[name=ghl_updated]', ghl)
    if (outcome === 'nurture') ok((await page.locator('#add-triage [data-note-question]').textContent()).includes("aren't a DQ"), 'A triage call that is not a DQ and not pushed asks why')
    await page.fill('#add-triage textarea[name=notes]', `Note about ${name}`)
    await page.click('#add-triage button:has-text("Save call")')
  }
  await triage('Gil Noghl', 'bad_fit', { ghl: null }); await page.waitForTimeout(500)
  ok(await page.locator('li[data-triage]').count() === 0, 'A triage call is not saved until the GHL question is answered')
  await page.goto(`${BASE}/triager`)
  await triage('Tina Pushed', 'pushed', { setter: 'Sam Setter', closer: 'Cole Closer' }); await page.waitForURL(/ok=/)
  await triage('Dan Dq', 'dq'); await page.waitForURL(/ok=Saved%3A\+Dan/)
  await triage('Nick Noshow', 'no_show', { setter: 'Sam Setter', ghl: 'no', source: 'Meta ads' }); await page.waitForURL(/ok=Saved%3A\+Nick/)
  await triage('Nora Nurture', 'nurture'); await page.waitForURL(/ok=Saved%3A\+Nora/)
  await triage('Bob Badfit', 'bad_fit'); await page.waitForURL(/ok=Saved%3A\+Bob/)
  await triage('Dora Downsell', 'downsell'); await page.waitForURL(/ok=Saved%3A\+Dora/)
  ok((await page.locator('li[data-triage="Dora Downsell"]').textContent()).includes('Pushed to Downsell') && (await page.locator('li[data-triage="Dora Downsell"]').textContent()).includes('Downsell call on'), 'Pushed to Downsell is saved with the date of the downsell call')
  const dora = page.locator('li[data-downsell="Dora Downsell"]')
  ok(await dora.count() === 1 && (await dora.textContent()).includes('Needs a result'), 'The downsell call waits on the triager\'s screen for its result')
  await dora.locator('select[name=downsell_result]').selectOption('closed'); await dora.locator('textarea[name=downsell_notes]').fill('Took the starter plan')
  await dora.locator('button:has-text("Save result")').click(); await page.waitForURL(/error=/)
  ok((await page.locator('.flash.err').textContent()).includes('cash collected'), 'A closed downsell asks for the cash collected')
  await page.goto(`${BASE}/triager`)
  await dora.locator('select[name=downsell_result]').selectOption('closed'); await dora.locator('input[name=downsell_cash]').fill('1500'); await dora.locator('textarea[name=downsell_notes]').fill('Took the starter plan')
  await dora.locator('button:has-text("Save result")').click(); await page.waitForURL(/ok=Downsell/)
  ok(await page.locator('li[data-downsell="Dora Downsell"][data-result=closed]').count() === 1 && (await page.locator('li[data-downsell="Dora Downsell"]').textContent()).includes('$1,500'), 'The triager records the downsell as closed with the cash collected')
  await triage('Mia Mistake', 'no_show'); await page.waitForURL(/ok=Saved%3A\+Mia/)
  await Promise.all([page.waitForURL(/ok=Call\+removed/), page.click('button[aria-label="Remove Mia Mistake"]')])
  ok(await page.locator('li[data-triage]').count() === 6 && await page.locator('[data-triage-totals="6/5"]').count() === 1, 'The day shows 6 calls, 5 held, counted from the calls')
  const tina = page.locator('li[data-triage="Tina Pushed"]')
  ok((await tina.textContent()).includes('Pushed to Closer') && (await tina.textContent()).includes('Cole Closer') && (await tina.textContent()).includes('3:00 PM') && await tina.locator('[data-flag=handoff_done][aria-checked=false]').count() === 1,
    'A call pushed to a closer shows the closer, the time and the handoff checkbox')
  ok(await page.locator('li[data-triage="Nick Noshow"] [data-flag=ghl_updated][aria-checked=false]').count() === 1 && (await page.locator('#triage-day').textContent()).includes('1 of these is not updated in GHL'),
    'The triager is reminded which call is not updated in GHL yet')
  await page.click('button:has-text("Confirm EOD")'); await page.waitForURL(/ok=EOD/)
  ok(await page.locator('text=EOD confirmed for').count() === 1, 'Triager confirms the day without typing any totals')
  if (process.env.MAKE_EOD_WEBHOOK_URL) {
    const post = sent.findLast((b) => b.role === 'triager')
    ok(post?.notes?.split('\n').length === 7 && post.notes.includes('> Nora Nurture (Nurture): Note about Nora Nurture'), "The triager's note on every call is sent to Discord with their EOD")
  }
  await shot(page, '04-triager-eod')
}

// Manager
{
  const page = await login('maya@example.com')
  ok(page.url().includes('/dashboard'), 'Manager lands on the dashboard')
  const tile = async (label) => (await page.locator(`.tile:has(span:text-is("${label}")) strong`).textContent())
  ok(await tile('Dials') === '300', 'Overview: 300 dials')
  ok(await tile('Sets booked') === '0', 'Overview: no sets until leads are added')
  ok(await tile('Calls reported') === '4', 'Overview: 4 calls incl. unassigned')
  ok(await tile('Cash collected') === '$6,000', 'Overview: cash $6,000 after edit, not double-counted')
  ok(await page.locator('tr:has-text("Cole Closer") .tag.submitted').count() === 1, 'Zero-call closer shows Submitted')
  // The default cut-off is 8 PM New York time, so the expected status depends on when the tests run.
  const nyHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
  ok(await page.locator(`tr:has-text("Sid Setter") .tag.${nyHour >= 20 ? 'missing' : 'not_yet'}`).count() === 1, 'An unreported setter shows Not yet before the cut-off and Missing after it')
  await shot(page, '10-dashboard-overview')

  await page.goto(`${BASE}/dashboard?range=today&tab=setters`)
  const cell = async (row, col) => {
    const headers = await page.locator('thead tr:last-child th').allTextContents()
    return (await page.locator(`tbody tr:has(td:first-child:has-text("${row}")) td`).nth(headers.indexOf(col)).textContent()).trim()
  }
  ok(await cell('Sam Setter', 'Dials') === '300' && await cell('Sam Setter', 'Sets') === '0', 'Setters tab: Sam 300 dials, no sets until leads are added')
  ok(await cell('Sam Setter', 'Closes') === '1' && await cell('Sam Setter', 'No-shows') === '1', 'Setters tab: close and no-show on Sam')
  ok(await cell('Sid Setter', 'DQs') === '1', 'Setters tab: DQ on Sid')
  ok(await cell('Unassigned', 'Calls') === '1', 'Setters tab: Unassigned row has 1 call')
  await shot(page, '11-dashboard-setters')

  await page.goto(`${BASE}/dashboard?range=today&tab=closers`); await shot(page, '12-dashboard-closers')
  ok(await page.locator('#ghl-check[data-not-updated="1"]').count() === 1 && (await page.locator('#ghl-check').textContent()).includes('Ned Noshow'), 'Managers see the call where the closer said GHL was not updated yet')
  ok(await cell('Cara Closer', 'Pitch-to-close') === '50.0%', 'Closers tab: pitch-to-close 50%')
  const caraEod = page.locator('#closer-eods tr[data-eod^="Cara Closer"]')
  ok(await caraEod.count() === 1 && (await caraEod.textContent()).includes('Not confirmed') && (await caraEod.textContent()).includes('$6,000'), 'Closers tab: a closer with calls but no confirmed EOD shows Not confirmed, with the cash')
  ok((await page.locator('#closer-eods tr[data-eod^="Cole Closer"]').textContent()).includes('Confirmed'), 'Closers tab: a confirmed zero-call EOD is listed')
  await page.goto(`${BASE}/dashboard?range=today&tab=calls`); await shot(page, '14-dashboard-calls')
  const chip = async (k) => (await page.locator(`[data-status=${k}]`).textContent()).replace(/\D/g, '')
  ok(await page.locator('#call-status[data-rows="10"]').count() === 1, 'Calls tab lists all 4 closer calls and 6 triage calls of the day')
  ok(await chip('showed') === '8' && await chip('no_show') === '2' && await chip('follow_up') === '2' && await chip('dq') === '3' && await chip('closed') === '1' && await chip('not_closed') === '1' && await chip('upcoming') === '1',
    'Calls tab counts showed, no-show, follow-ups, DQ, closed, not closed and upcoming')
  await page.click('[data-status=dq]'); await page.waitForURL(/status=dq/); await page.settle()
  ok((await page.locator('#call-status tbody tr').allTextContents()).length === 3 && (await page.locator('tr[data-call="Dee Dq"]').textContent()).includes('Note about Dee Dq'), 'Filtering by DQ shows only those calls, each with the note that says why')
  await page.selectOption('.filters-form select[name=type]', 'closer')
  await Promise.all([page.waitForURL(/type=closer/), page.click('.filters-form button')]); await page.settle()
  ok(page.url().includes('status=dq') && await page.locator('#call-status[data-rows="1"]').count() === 1, 'Status and call type filters combine')
  await page.goto(`${BASE}/dashboard?range=today&tab=triagers`); await shot(page, '13-dashboard-triagers')
  ok(await page.locator('#ghl-check[data-not-updated="1"]').count() === 1 && (await page.locator('#ghl-check').textContent()).includes('Nick Noshow'), 'Managers see the triage call that is not updated in GHL yet')
  ok(await cell('Tia Triager', 'Held') === '5' && await cell('Tia Triager', 'Show rate') === '83.3%' && await cell('Tia Triager', 'Pushed') === '1', 'Triagers tab: 5 held, 83% show rate, 1 pushed, counted from the calls')
  const byTriager = page.locator('#triage-by-triager tr[data-row="Tia Triager"]')
  ok(await page.locator('#triage-calls[data-calls="6"]').count() === 1 && (await byTriager.locator('td[data-outcome]').allTextContents()).join('/') === '1/1/1/1/1/1', 'Triagers tab: every outcome is counted per triager')
  ok((await page.locator('#triage-by-source tr[data-row="Webinar"] td[data-outcome]').allTextContents()).join('/') === '1/1/1/1/0/1' && (await page.locator('#triage-by-source tr[data-row="Meta ads"] td[data-outcome=no_show]').textContent()) === '1', 'Triagers tab: triage outcomes are broken down by source')
  await page.goto(`${BASE}/leads`)
  ok(await page.locator('tr[data-triage-lead]').count() === 5 && (await page.locator('tr[data-triage-lead="Nora Nurture"]').textContent()).includes('Nurture') && await page.locator('tbody tr:has-text("Tina Pushed")').count() === 1,
    'Every triage call is on the Leads page: the pushed one as a booked lead, the rest with their outcome')
  await page.goto(`${BASE}/dashboard?range=today&tab=triagers`)
  ok(await cell('Tia Triager', 'Calls') === '0', 'Triagers tab: a phone setter\'s calls are not counted for the triager')
  ok(await page.locator('th:has-text("quality")').count() === 0, 'Triagers tab no longer shows a quality rating')
  await page.goto(`${BASE}/dashboard?range=today&tab=setters`)
  ok(await page.locator('th:has-text("Avg quality"), th:has-text("Low quality")').count() === 0, 'Setters tab no longer shows a quality rating')
  await page.goto(`${BASE}/dashboard?range=today`)
  ok(await page.locator('tr:has-text("Tia Triager")').count() === 2, 'Person with two reporting roles has a line per role on Submitted / Missing')

  await page.goto(`${BASE}/dashboard?range=week&tab=setters`); ok(await cell('Sam Setter', 'Dials') === '300', 'This Week filter works')

  // Admin: fix attribution on the unassigned call, then set cut-off to midnight to see Missing
  await page.goto(`${BASE}/admin`)
  const una = page.locator('tr:has-text("Una Assigned")')
  ok(await page.locator('tr:has(select[aria-label="Triager"])').count() === 1, 'Admin lists only the call with nobody credited')
  await una.locator('select[aria-label="Triager"]').selectOption({ label: 'Tia Triager' })
  await Promise.all([page.waitForNavigation(), una.locator('form:has(select[aria-label="Triager"]) button').click()])
  ok((await page.locator('.flash.ok').textContent()).includes('Triager updated'), 'Manager credits a triager')
  await page.goto(`${BASE}/dashboard?range=today&tab=setters`)
  ok(await cell('Unassigned', 'Calls') === '0', 'A triager\'s call is not Unassigned for having no setter')
  await page.goto(`${BASE}/dashboard?range=today&tab=closers`)
  await page.click('td a:has-text("Cara Closer")'); await page.waitForURL(/\/dashboard\/rep\//); await page.settle()
  await una.locator('select[aria-label="Phone setter"]').selectOption({ label: 'Sid Setter' })
  await Promise.all([page.waitForNavigation(), una.locator('form:has(select[aria-label="Phone setter"]) button').click()]); await page.settle()
  ok((await page.locator('.flash.ok').textContent()).includes('The triager was taken off') && await una.locator('select[aria-label="Triager"]').inputValue() === '', 'Crediting a phone setter instead takes the triager off')
  await page.goto(`${BASE}/admin`)
  ok(await page.locator('td:has-text("Setter: Unassigned → Sid Setter")').count() === 1, 'Edit history shows the correction')
  await page.fill('input[name=webhook]', 'https://example.com/not-discord')
  await Promise.all([page.waitForNavigation(), page.click('form:has(input[name=webhook]) button')])
  ok((await page.locator('.flash.err').textContent()).includes('not a Discord webhook'), 'Admin rejects a non-Discord webhook URL')
  await page.fill('input[name=webhook]', 'https://discord.com/api/webhooks/123/abc')
  await Promise.all([page.waitForNavigation(), page.click('form:has(input[name=webhook]) button')])
  ok(await page.locator('.tag.submitted:text("On")').count() === 1, 'Admin saves the Discord webhook and shows alerts On')
  await page.fill('input[name=cutoff_time]', '00:00'); await page.click('button:has-text("Save settings")'); await page.waitForURL(/ok=/)
  await shot(page, '20-admin')
  await page.goto(`${BASE}/dashboard`)
  ok(await page.locator('tr:has-text("Sid Setter") .tag.missing').count() === 1, 'After cut-off, unreported setter shows Missing')
  ok(await page.locator('tr:has-text("Cara Closer") .tag.missing').count() === 1, 'Closer with calls but no EOD confirm shows Missing')
  await page.goto(`${BASE}/admin`)
  ok(await page.locator('tr:has-text("Sam Setter") .tag:text("Password set")').count() === 1, 'Admin shows rep who chose their own password')
  const resetForm = page.locator('tr:has-text("Sam Setter") form:has(button:has-text("Set password"))')
  await resetForm.locator('input[name=password]').fill('Reset-pass-789')
  await Promise.all([page.waitForNavigation(), resetForm.locator('button').click()])
  ok((await page.locator('.flash.ok').textContent()).includes('Temporary password set for Sam Setter'), 'Manager reset a forgotten password')
  await page.goto(`${BASE}/dashboard`)
  await page.click('text=Sam Setter'); await page.waitForURL(/\/dashboard\/rep\//); await page.settle(); await shot(page, '21-rep-detail')
  ok(await page.locator('h3:text("Last 7 days")').count() === 1, 'Rep page shows 7-day and 30-day views')
}
// Leads: a setter books a lead, the closer finds it waiting, a follow-up carries it forward
{
  const page = await login('tia@example.com', true)
  await page.fill('input[name=dials]', '40'); await page.fill('input[name=talk_minutes]', '75'); await page.fill('input[name=pickups]', '10'); await page.fill('input[name=conversations]', '8'); await page.fill('input[name=quality_convos]', '4'); await page.fill('input[name=disqualified]', '2'); await page.fill('input[name=sets_reported]', '2'); await page.fill('textarea[name=notes]', 'Most people asked about price first'); await page.click('button:has-text("Submit EOD")'); await page.waitForURL(/ok=1/)
  ok((await page.inputValue('textarea[name=notes]')) === 'Most people asked about price first', 'Setter EOD keeps the notes')
  const addLead = async (name, closer, chat = false) => {
    await page.fill('input[name=lead_name]', name)
    await page.selectOption('select[name=source_id]', { label: 'Referral' })
    await page.selectOption('select[name=closer_id]', { label: closer })
    await page.fill('input[name=call_time]', '14:30')
    if (chat) await page.check('input[name=handoff_done]')
    await Promise.all([page.waitForNavigation(), page.click('button:has-text("Add lead")')])
    await page.waitForLoadState('networkidle')
  }
  ok((await page.locator('[data-sets=missing]').textContent()).includes('the 2 people'), 'After the numbers, the setter is asked for the people behind each set')
  await page.fill('input[name=conversations]', '5'); await page.click('button:has-text("Update EOD")'); await page.waitForURL(/error=/)
  ok((await page.locator('.flash.err').textContent()).includes('Qualified plus disqualified'), 'Qualified plus disqualified cannot exceed conversations')
  await page.goto(`${BASE}/setter`)
  await page.click('button:has-text("Add lead")')
  ok(page.url().includes('/setter') && !page.url().includes('ok=Lead'), 'A lead cannot be added without its details')
  await addLead('Lena Lead', 'Cole Closer', true)
  await addLead('Mo Mistake', 'Cole Closer')
  ok(await page.locator('.leads li').count() === 2, 'Setter sees the leads they booked today')
  ok(await page.locator('[data-sets=done]').count() === 1, 'Setter is told when every set has a person')
  await Promise.all([page.waitForNavigation(), page.click('button[aria-label="Remove Mo Mistake"]')])
  await page.waitForLoadState('networkidle')
  ok(await page.locator('.leads li').count() === 1, 'Setter can remove a lead added by mistake')
  const lena = page.locator('.leads li:has-text("Lena Lead")')
  ok((await lena.textContent()).includes('2:30 PM') && await lena.locator('[data-flag]').count() === 1 && await lena.locator('[data-flag=handoff_done][aria-checked=true]').count() === 1,
    'A lead is just a name, a call time and one handoff checkbox')
  await Promise.all([page.waitForNavigation(), lena.locator('[data-flag=handoff_done]').click()])
  await page.waitForLoadState('networkidle')
  ok(await page.locator('.leads li:has-text("Lena Lead") [data-flag=handoff_done][aria-checked=false]').count() === 1, 'The handoff checkbox can be unticked')
  await Promise.all([page.waitForNavigation(), page.locator('.leads li:has-text("Lena Lead") [data-flag=handoff_done]').click()])
  await page.waitForLoadState('networkidle')
  ok(await page.locator('.leads li:has-text("Lena Lead") [data-flag=handoff_done][aria-checked=true]').count() === 1, 'And ticked again later, once the handoff is done')
  await shot(page, '30-setter-leads')
}
{
  const page = await login('tia@example.com', true)
  await page.goto(`${BASE}/performance`)
  ok(await page.locator('h1:text("My performance")').count() === 1 && await page.locator('details.people').count() === 0, 'A rep sees only their own performance')
  await page.goto(`${BASE}/performance?rep=anything`)
  ok(await page.locator('h1:text("My performance")').count() === 1, 'A rep cannot open someone else\'s performance')
}
{
  const page = await login('cole@example.com', true)
  ok(await page.locator('.card:not(#all-calls) .calls li:has-text("Lena Lead") .tag.pending').count() === 1, 'Closer finds the booked lead waiting as a pending call')
  ok(await page.locator('#all-calls .calls li:has-text("Lena Lead")').count() === 1, 'All my calls lists the open call without searching')
  await page.click('text=Lena Lead'); await page.waitForURL(/\/calls\/[0-9a-f-]+/)
  ok((await page.locator('.lead-info').textContent()).includes('2:30 PM') && (await page.locator('.lead-info').textContent()).includes('Handoff and WhatsApp group chat: done'),
    'Closer sees the call time and the handoff checkbox before the call')
  ok((await page.locator('.lead-info').textContent()).includes('Referral'), 'Closer sees where the lead came from before the call')
  await shot(page, '31-closer-lead-call')
  await page.selectOption('select[name=outcome]', 'disqualified')
  ok(await page.locator('select[name=dq_reason_id]').count() === 1, 'A DQ asks for the reason')
  await page.selectOption('select[name=outcome]', 'follow_up_scheduled')
  ok(await page.locator('select[name=ghl_updated][required]').count() === 1, 'A call result asks whether GHL was updated')
  await page.selectOption('select[name=ghl_updated]', 'yes')
  const d = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)
  await page.fill('input[name=next_call_date]', d)
  await page.fill('textarea[name=notes]', 'Wants to ask their partner')
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save changes")')])
  await page.goto(`${BASE}/calls?date=${d}`)
  ok(await page.locator('.card:not(#all-calls) .calls li:has-text("Lena Lead") .tag.pending').count() === 1, 'A follow-up puts the lead on the closer\'s list for that date')
  await shot(page, '32-closer-follow-up')
}
{
  const page = await login('maya@example.com')
  const tile = async (label) => (await page.locator(`.tile:has(span:text-is("${label}")) strong`).textContent())
  ok(await tile('Sets booked') === '1', 'Sets booked is counted from leads')
  await page.goto(`${BASE}/dashboard?range=today&tab=setters`)
  ok((await page.locator('#sets-by-source tr[data-row="Tia Triager"]:has-text("Setter") td[data-source=Referral]').textContent()) === '1', 'Setters tab shows the source of each person\'s sets')
  await page.goto(`${BASE}/dashboard`)
  await page.click('.nav a:has-text("Leads")'); await page.waitForURL(/\/leads/); await page.settle()
  const row = page.locator('tbody tr:has-text("Lena Lead")')
  ok(await row.count() === 1 && (await row.textContent()).includes('Done') && (await row.textContent()).includes('Tia Triager'),
    'Manager sees the lead with its handoff status and who booked it')
  const ned = page.locator('tbody tr.by-closer:has-text("Ned Noshow")')
  ok(await ned.count() === 1 && (await ned.textContent()).includes('Added by closer') && (await ned.textContent()).includes('Meta ads') && (await ned.textContent()).includes('Cara Closer'),
    'A call the closer typed in by hand is on the Leads page too, with its source')
  await shot(page, '33-leads')
  await page.goto(`${BASE}/performance`)
  const pick = async (...names) => {
    await page.click('details.people summary')
    for (const box of await page.locator('details.people input[type=checkbox]:checked').all()) await box.uncheck()
    for (const n of names) await page.locator(`details.people label:has-text("${n}") input`).check()
    await Promise.all([page.waitForNavigation(), page.click('form.custom button:has-text("Show")')]); await page.settle()
  }
  await pick('Tia Triager')
  const stat = async (section, label) => (await page.locator(`section:has(h2:text-is("${section}")) .tile:has(span:text-is("${label}")) strong`).textContent())
  ok(await stat('As a setter', 'Dials') === '40' && await stat('As a setter', 'Connect rate') === '25.0%' && await stat('As a setter', 'Conversation rate') === '80.0%' && await stat('As a setter', 'Qualified rate') === '50.0%' && await stat('As a setter', 'Talk time') === '1h 15m',
    'Performance: setter dials, talk time, connect, conversation and qualified rates')
  ok(await stat('As a setter', 'Sets') === '1', 'Performance: sets come from leads')
  ok(await page.locator('figure.chart:has-text("Dials") svg .bar path').count() === 1, 'Performance: dials are drawn as a bar graph')
  ok(await page.locator('h2:text-is("As a triager")').count() === 1, 'Performance: a person with two roles gets a section for each')
  await shot(page, '34-performance-setter')
  await pick('Cara Closer')
  ok(await stat('As a closer', 'Cash collected') === '$6,000', 'Performance: closer cash collected')
  const sender = page.locator('tbody tr:has-text("Sid Setter")')
  ok((await sender.textContent()).includes('50.0%'), 'Performance: closer sees which setter sent their DQs')
  await shot(page, '35-performance-closer')
  await pick('Cara Closer', 'Cole Closer', 'Sam Setter')
  ok(await page.locator('h1:text("Comparing 3 people")').count() === 1 && await page.locator('section.compare:has(h2:text-is("Closers")) .scroll tbody tr').count() === 3 && await page.locator('section.compare:has(h2:text-is("Setters")) .scroll tbody tr').count() === 2,
    'Performance: several people can be ticked and compared side by side, with a team row')
  ok((await page.locator('section.compare:has(h2:text-is("Closers")) .scroll tr:has-text("Cara Closer")').textContent()).includes('$6,000'), 'Comparison shows each closer\'s cash')
  await shot(page, '37-performance-compare')
  await page.goto(`${BASE}/admin`)
  ok(await page.locator('.health li').count() >= 4 && (await page.locator('.health').textContent()).includes('No Discord ID for'), 'Admin shows system health and who cannot be tagged yet')
  const idForm = page.locator('form.discord-id:has-text("Sid Setter")')
  await idForm.locator('input[name=discord_user_id]').fill('not-a-number')
  await Promise.all([page.waitForNavigation(), idForm.locator('button').click()])
  ok((await page.locator('.flash.err').textContent()).includes('long number'), 'A Discord ID must be the numeric ID')
  await page.locator('form.discord-id:has-text("Sid Setter") input[name=discord_user_id]').fill('123456789012345678')
  await Promise.all([page.waitForNavigation(), page.locator('form.discord-id:has-text("Sid Setter") button').click()])
  ok((await page.locator('.flash.ok').textContent()).includes('Discord ID saved'), 'Manager saves a Discord ID so the person gets tagged')
  await shot(page, '36-admin-health')
}
// DM setters: their own EOD, then the people behind each booked call
{
  const admin = await login('maya@example.com')
  await admin.goto(`${BASE}/admin`)
  const f = admin.locator('form:has(button:has-text("Add rep"))')
  await f.locator('input[name=name]').fill('Dina DM'); await f.locator('input[name=email]').fill('dina@example.com')
  await f.locator('input[name=roles][value=dm_setter]').check(); await f.locator('input[name=password]').fill(TEMP)
  await Promise.all([admin.waitForNavigation(), f.locator('button').click()])
  const page = await login('dina@example.com', true)
  ok(page.url().includes('/dm'), 'DM setter lands on the DM setter EOD')
  for (const [k, v] of [['new_messages', '40'], ['follow_ups', '25'], ['quality_convos', '9'], ['links_sent', '5'], ['calls_booked', '1']]) await page.fill(`input[name=${k}]`, v)
  ok((await page.locator('[data-not-set]').textContent()).includes('8 people were a fit'), 'The DM setter EOD asks why 8 people were not booked')
  await page.fill('textarea[name=notes]', 'Waiting on replies')
  await page.click('button:has-text("Submit EOD")'); await page.waitForURL(/ok=1/)
  ok((await page.locator('[data-sets=missing]').textContent()).includes('the 1 person'), 'DM setter is asked for the person behind the booked call')
  await page.fill('input[name=lead_name]', 'Dee Em'); await page.selectOption('select[name=source_id]', { label: 'Organic' }); await page.selectOption('select[name=closer_id]', { label: 'Cole Closer' }); await page.fill('input[name=call_time]', '09:15')
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Add lead")')]); await page.waitForLoadState('networkidle')
  ok(await page.locator('[data-sets=done]').count() === 1, 'DM setter is done once the booked call has a person')
  await shot(page, '40-dm-setter-eod')
  await page.goto(`${BASE}/performance`); await page.settle()
  const tile = async (label) => (await page.locator(`section:has(h2:text-is("As a DM setter")) .tile:has(span:text-is("${label}")) strong`).textContent())
  ok(await tile('New messages') === '40' && await tile('Calls booked') === '1' && await tile('Link to booking rate') === '20.0%', 'Performance: DM setter numbers')
  await admin.goto(`${BASE}/dashboard`); await admin.settle()
  ok(await admin.locator('tr:has-text("Dina DM"):has-text("DM setter") .tag:text("Submitted")').count() === 1, 'Dashboard shows the DM setter as Submitted')
  await admin.goto(`${BASE}/dashboard?range=today&tab=setters`); await admin.settle()
  const dmRow = await admin.locator('table.dm-setters tbody tr:has-text("Dina DM")').textContent()
  ok(dmRow.includes('40') && dmRow.includes('25') && dmRow.includes('20.0%'), 'Setters tab lists DM setters with their numbers')
  await admin.goto(`${BASE}/dashboard?range=today&tab=closers`); await admin.settle()
  ok(await admin.locator('table.call-sources tbody tr:has-text("Webinar")').count() === 1 && await admin.locator('table.call-sources tbody tr:has-text("Meta ads")').count() === 1,
    'Closers tab breaks reported calls down by the source the closer picked')
  await admin.goto(`${BASE}/dashboard?tab=tracker`); await admin.settle()
  ok(await admin.locator('table.tracker tr:has-text("Dina DM") td.cell.yes').count() === 1 && await admin.locator('table.tracker tr:has-text("Dina DM")').textContent().then((t) => t.includes('1 of 1')),
    'EOD tracker shows who filed each day')
  await shot(admin, '41-eod-tracker')
  ok(await admin.evaluate(() => getComputedStyle(document.querySelector('.nav')).width === `${document.documentElement.clientWidth}px`), 'Navigation is a bar across the top, not a side menu')
}
// A call booked for a later day can get its result early: it moves to today
{
  const page = await login('cole@example.com')
  const d = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)
  await page.goto(`${BASE}/calls?date=${d}`)
  await page.click('.calls li:has-text("Lena Lead") a'); await page.waitForURL(/\/calls\/[0-9a-f-]+/)
  await page.selectOption('select[name=outcome]', 'no_show')
  await page.selectOption('select[name=ghl_updated]', 'yes')
  ok(await page.locator('input[name=next_call_date]').count() === 0, 'A no-show asks if the person is booked again before any date')
  await page.selectOption('select[name=booked_again]', 'yes')
  ok(await page.locator('input[name=next_call_date][required]').count() === 1, 'Booked again: yes asks for the new date')
  await page.selectOption('select[name=booked_again]', 'no')
  await page.fill('form.card textarea[name=notes]', 'Called and texted twice, no answer')
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save changes")')]); await page.settle()
  ok(!page.url().includes(d) && (await page.locator('body').textContent()).includes('moved to today'), 'A result on a call booked for a later day is accepted and moves the call to today')
  ok(await page.locator('.calls li:has-text("Lena Lead")').count() >= 1 && await page.locator('.card:not(#all-calls) .calls li:has-text("Lena Lead") .tag.pending').count() === 0, 'The early call shows on today\'s list with its result')
  await page.goto(`${BASE}/calls?date=${d}`)
  ok(await page.locator('.calls li:has-text("Lena Lead")').count() === 0, 'The later day no longer lists that call')
}
// Typing the name of someone already booked fills that booking instead of adding a second call
{
  const page = await login('cole@example.com')
  ok(await page.locator('datalist#booked-names option[value="Dee Em"]').count() === 1, 'People already booked for the closer are suggested as they type')
  await page.fill('input[name=prospect_name]', 'dee em')
  await page.selectOption('select[name=source_id]', { label: 'Webinar' })
  await page.selectOption('select[name=outcome]', 'no_show')
  await page.selectOption('select[name=ghl_updated]', 'yes')
  await page.selectOption('select[name=booked_again]', 'no')
  await page.fill('form.card textarea[name=notes]', 'Called and texted twice, no answer')
  await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save call")')]); await page.settle()
  ok((await page.locator('body').textContent()).includes('already booked for you') && await page.locator('.calls li:has-text("Dee Em")').count() === 1
    && await page.locator('.calls li:has-text("Dee Em") .tag.pending').count() === 0, 'A typed name that matches a booked lead puts the result on that lead, not on a new call')
  const admin = await login('maya@example.com')
  await admin.goto(`${BASE}/leads`); await admin.settle()
  ok(await admin.locator('tbody tr:has-text("Dee Em")').count() === 1 && await admin.locator('tbody tr.by-closer:has-text("Dee Em")').count() === 0, 'The Leads page shows that lead once')
}
// Pipeline: a no-show goes back to the setter, who gets a response and rebooks it
{
  const page = await login('tia@example.com')
  await page.goto(`${BASE}/pipeline`)
  await shot(page, '50-pipeline-setter')
  const row = page.locator('[data-stage=rebook] li[data-lead="Lena Lead"]')
  ok(await row.count() === 1, 'A no-show comes back to the setter who booked it, under Needs a response')
  { const t = await row.locator('.tag').first().textContent(); ok(/\d+h left/.test(t), 'It shows how long is left to get a response') }
  ok(await page.locator('.target').count() === 1 && (await page.locator('.target').textContent()).includes('Aim for 100–150'), 'A phone setter sees their list size against 100 to 150')
  await Promise.all([page.waitForNavigation(), row.locator('button[data-act=attempted]').click()]); await page.settle()
  const tried = page.locator('[data-stage=rebook] li[data-lead="Lena Lead"]')
  ok(await tried.locator('[data-status=no-response]').count() === 1 && /\d+h left/.test(await tried.locator('.tag').first().textContent()), 'Contacted, no response logs a try and the 72-hour clock keeps running')
  await Promise.all([page.waitForNavigation(), tried.locator('button[data-act=communicating]').click()]); await page.settle()
  const talking = page.locator('[data-stage=rebook] li[data-lead="Lena Lead"]')
  ok((await talking.locator('.tag').first().textContent()).includes('Clock stopped') && await talking.locator('[data-status=communicating]').count() === 1, 'Communicating stops the 72-hour clock')
  const r2 = page.locator('[data-stage=rebook] li[data-lead="Lena Lead"]')
  await r2.locator('summary:text-is("Rebooked")').click()
  await r2.locator('select[name=closer_id]').selectOption({ label: 'Cara Closer' })
  await Promise.all([page.waitForNavigation(), r2.locator('button:has-text("Book the call")').click()]); await page.settle()
  ok((await page.locator('body').textContent()).includes('booked with a closer again') && await page.locator('li[data-lead="Lena Lead"]').count() === 0, 'Rebooking moves it off their list')
  const cara = await login('cara@example.com')
  ok(await cara.locator('.card:not(#all-calls) .calls li:has-text("Lena Lead") .tag.pending').count() === 1, 'The closer finds the rebooked call on today\'s list')
  await cara.goto(`${BASE}/pipeline`)
  ok(await cara.locator('[data-stage=booked] li[data-lead="Lena Lead"]').count() === 1 && (await cara.locator('.target').textContent()).includes('Aim for 10–15'), 'It is on the closer\'s pipeline as a booked call, against a 10 to 15 target')
}
// A DM setter marks a lead DQ; no target for DM setters
{
  const page = await login('dina@example.com')
  await page.goto(`${BASE}/pipeline`)
  ok(await page.locator('.target').count() === 0, 'DM setters have no list-size target')
  const row = page.locator('li[data-lead="Dee Em"]')
  ok(await row.count() === 1, 'The DM setter gets their no-show back')
  ok(await row.locator('summary:text-is("Lost")').count() === 1 && await row.locator('summary:text-is("DQ")').count() === 1 && await row.locator('summary:has-text("Lost / DQ")').count() === 0, 'Lost and DQ are two separate buttons')
  await row.locator('summary:text-is("DQ")').click()
  await row.locator('select[name=dq_reason_id]').selectOption({ label: 'No money' })
  await Promise.all([page.waitForNavigation(), row.locator('button[data-act=dq]').click()]); await page.settle()
  ok(await page.locator('li[data-lead="Dee Em"]').count() === 0 && (await page.locator('body').textContent()).includes('marked DQ'), 'Marking DQ takes it out of the pipeline')
}
// Managers see every rep's list size and the latest handoffs, and set the rules
{
  const admin = await login('maya@example.com')
  await admin.goto(`${BASE}/pipeline`)
  await shot(admin, '51-pipeline-team')
  ok(await admin.locator('table[data-table=pipeline-team] tr:has-text("Tia Triager")').count() === 1, 'The team view lists each rep with their pipeline')
  ok(await admin.locator('tr:has-text("Lena Lead"):has-text("Cara Closer")').count() >= 1, 'Latest handoffs show where each lead went')
  await admin.goto(`${BASE}/admin`)
  await admin.fill('form[data-form=pipeline-rules] input[name=rebook_hours]', '48')
  await Promise.all([admin.waitForNavigation(), admin.click('button:has-text("Save pipeline rules")')]); await admin.settle()
  ok((await admin.locator('body').textContent()).includes('Pipeline rules saved') && await admin.inputValue('input[name=rebook_hours]') === '48', 'A manager can change the response window')
  await admin.fill('form[data-form=pipeline-rules] input[name=rebook_hours]', '72')
  await Promise.all([admin.waitForNavigation(), admin.click('button:has-text("Save pipeline rules")')]); await admin.settle()
}
// Reset password works and forces a new choice; the old one stops working
{
  const old = await signIn('sam@example.com', MINE)
  ok(old.url().includes('/login'), 'Old password no longer works after reset')
  const page = await signIn('sam@example.com', 'Reset-pass-789', true)
  ok(page.url().includes('/account/password'), 'Reset password forces choosing a new one')
}
// A closer hands a lead to another closer; the EOD takes cash collected outside calls
{
  const cara = await login('cara@example.com')
  await cara.goto(`${BASE}/pipeline`); await cara.settle()
  const lead = cara.locator('li[data-lead]:has(button[data-act=transfer])').first()
  const who = await lead.getAttribute('data-lead')
  await lead.locator('summary:text-is("Transfer to another closer")').click()
  await lead.locator('form:has(button[data-act=transfer]) select[name=closer_id]').selectOption({ label: 'Cole Closer' })
  await Promise.all([cara.waitForNavigation(), lead.locator('button[data-act=transfer]').click()]); await cara.settle()
  ok((await cara.locator('body').textContent()).includes('handed over') && await cara.locator(`li[data-lead="${who}"]`).count() === 0, 'A closer transfers one of their leads to another closer and it leaves their list')
  const cole = await login('cole@example.com')
  await cole.goto(`${BASE}/pipeline`); await cole.settle()
  ok(await cole.locator(`li[data-lead="${who}"]`).count() === 1 && (await cole.locator(`li[data-lead="${who}"]`).textContent()).includes('Handed over to Cole Closer by Cara Closer'), 'The other closer now owns the lead, with who handed it over')
  await cole.goto(`${BASE}/calls`); await cole.settle()
  if (await cole.locator('button:has-text("Confirm EOD for")').count()) {
    await cole.fill('input[name=eod_cash]', '750'); await cole.fill('textarea[name=eod_notes]', 'Instalment from an older deal')
    await cole.click('button:has-text("Confirm EOD for")'); await cole.waitForURL(/ok=EOD/); await cole.settle()
  }
  ok((await cole.locator('.flash.ok').last().textContent()).includes('EOD confirmed'), 'A closer confirms the day, with cash collected outside calls when there is any')
}
// A DM setter starts a lead, a triager pushes it to a closer: both are credited
{
  const page = await login('tia@example.com')
  await page.goto(`${BASE}/triager`)
  await page.fill('#add-triage input[name=prospect_name]', 'Sue Shared'); await page.selectOption('#add-triage select[name=source_id]', { label: 'Organic' })
  await page.selectOption('#add-triage select[name=outcome]', 'pushed')
  await page.selectOption('#add-triage select[name=dm_setter_id]', { label: 'Yes, Dina DM' })
  await page.selectOption('#add-triage select[name=closer_id]', { label: 'Cara Closer' }); await page.fill('#add-triage input[name=call_time]', '16:00')
  await page.selectOption('#add-triage select[name=ghl_updated]', 'yes'); await page.fill('#add-triage textarea[name=notes]', 'Ready to start in January')
  await page.click('#add-triage button:has-text("Save call")'); await page.waitForURL(/ok=Saved%3A\+Sue/)
  const admin = await login('maya@example.com')
  await admin.goto(`${BASE}/dashboard?range=today&tab=calls&q=Sue&type=closer`)
  const sue = await admin.locator('tr[data-call="Sue Shared"]').textContent()
  ok(sue.includes('Triager: Tia Triager') && sue.includes('DM setter: Dina DM'), 'A lead a DM setter started and a triager pushed credits both of them')
}
await browser.close()
hook.close()
console.log(failures ? `${failures} FAILED` : 'All app checks passed.')
process.exit(failures ? 1 : 0)
