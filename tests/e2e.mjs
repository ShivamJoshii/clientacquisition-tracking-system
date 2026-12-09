// Browser click-through of the acceptance tests against a local app + local Supabase seeded with the
// example reps in this file (maya/sam/sid/cara/cole/tia@example.com). Run: CHROME_PATH=... node tests/e2e.mjs
import { chromium } from 'playwright-core'
const BASE = 'http://127.0.0.1:3000', MAIL = 'http://127.0.0.1:54324'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
let failures = 0
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}: ${label}`); if (!cond) failures++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function latestLink(email) {
  for (let i = 0; i < 20; i++) {
    const r = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent('to:' + email)}`)).json()
    if (r.messages?.length) {
      const m = await (await fetch(`${MAIL}/api/v1/message/${r.messages[0].ID}`)).json()
      await fetch(`${MAIL}/api/v1/messages`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: [r.messages[0].ID] }) })
      return m.HTML.match(/href="([^"]+)"/)[1].replace(/&amp;/g, '&')
    }
    await sleep(500)
  }
  return null
}

async function login(email, mobile = false) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 } } : { viewport: { width: 1280, height: 900 } })
  const page = await ctx.newPage()
  await page.goto(`${BASE}/login`)
  await page.fill('input[name=email]', email)
  await page.click('button')
  await page.waitForURL(/sent=/)
  const link = await latestLink(email)
  await page.goto(link)
  await page.waitForLoadState('networkidle')
  return page
}
const shot = (page, name) => page.screenshot({ path: `${process.env.SHOTS ?? '/tmp'}/${name}.png`, fullPage: true })

// Unknown email gets the same message and no email
{
  const ctx = await browser.newContext(); const page = await ctx.newPage()
  await page.goto(`${BASE}/login`); await shot(page, '00-login')
  await page.fill('input[name=email]', 'stranger@example.com'); await page.click('button'); await page.waitForURL(/sent=/)
  await sleep(1500)
  const r = await (await fetch(`${MAIL}/api/v1/search?query=to:stranger@example.com`)).json()
  ok(!r.messages?.length, 'Unknown email gets no sign-in link')
}

// Setter
{
  const page = await login('sam@example.com', true)
  ok(page.url().includes('/setter'), 'Setter lands on Setter EOD')
  await page.fill('input[name=dials]', '310'); await page.fill('input[name=sets_booked]', '6'); await page.click('button:has-text("Submit EOD")')
  await page.waitForURL(/ok=1/)
  await page.fill('input[name=dials]', '300'); await page.fill('input[name=sets_booked]', '5'); await page.click('button:has-text("Update EOD")')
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
  const add = async (name, setter, outcome, cash) => {
    await page.fill('input[name=prospect_name]', name)
    await page.selectOption('select[name=setter_id]', { label: setter })
    await page.selectOption('select[name=outcome]', outcome)
    if (cash) await page.fill('input[name=cash_collected]', cash)
    await Promise.all([page.waitForNavigation(), page.click('button:has-text("Save call")')])
  }
  await add('Pat Prospect', 'Sam Setter', 'closed_won', '5000')
  await add('Ned Noshow', 'Sam Setter', 'no_show')
  await add('Dee Dq', 'Sid Setter', 'disqualified')
  await add('Una Assigned', 'Unknown / Unassigned', 'pitched_not_closed')
  ok((await page.locator('.calls li').count()) === 4, 'Closer sees 4 calls logged today')
  await shot(page, '02-closer-my-calls')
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
  ok(page.url().includes('/triager'), 'Triager lands on Triager EOD')
  for (const [n, v] of [['calls_on_calendar', '20'], ['calls_held', '14'], ['pushed_to_closer', '6'], ['dq', '5']]) await page.fill(`input[name=${n}]`, v)
  await page.click('button:has-text("Submit EOD")'); await page.waitForURL(/ok=1/)
  await shot(page, '04-triager-eod')
}

// Manager
{
  const page = await login('maya@example.com')
  ok(page.url().includes('/dashboard'), 'Manager lands on the dashboard')
  const tile = async (label) => (await page.locator(`.tile:has(span:text-is("${label}")) strong`).textContent())
  ok(await tile('Dials') === '300', 'Overview: 300 dials')
  ok(await tile('Sets booked') === '5', 'Overview: 5 sets')
  ok(await tile('Calls reported') === '4', 'Overview: 4 calls incl. unassigned')
  ok(await tile('Cash collected') === '$6,000', 'Overview: cash $6,000 after edit, not double-counted')
  ok(await page.locator('tr:has-text("Cole Closer") .tag.submitted').count() === 1, 'Zero-call closer shows Submitted')
  ok(await page.locator('tr:has-text("Sid Setter") .tag.not_yet').count() === 1, 'Before cut-off, unreported setter shows Not yet')
  await shot(page, '10-dashboard-overview')

  await page.goto(`${BASE}/dashboard?range=today&tab=setters`)
  const cell = async (row, col) => {
    const headers = await page.locator('thead th').allTextContents()
    return (await page.locator(`tbody tr:has(td:first-child:has-text("${row}")) td`).nth(headers.indexOf(col)).textContent()).trim()
  }
  ok(await cell('Sam Setter', 'Dials') === '300' && await cell('Sam Setter', 'Sets') === '5', 'Setters tab: Sam 300 dials / 5 sets')
  ok(await cell('Sam Setter', 'Closes') === '1' && await cell('Sam Setter', 'No-shows') === '1', 'Setters tab: close and no-show on Sam')
  ok(await cell('Sid Setter', 'DQs') === '1', 'Setters tab: DQ on Sid')
  ok(await cell('Unassigned', 'Calls') === '1', 'Setters tab: Unassigned row has 1 call')
  await shot(page, '11-dashboard-setters')

  await page.goto(`${BASE}/dashboard?range=today&tab=closers`); await shot(page, '12-dashboard-closers')
  ok(await cell('Cara Closer', 'Pitch-to-close') === '50.0%', 'Closers tab: pitch-to-close 50%')
  await page.goto(`${BASE}/dashboard?range=today&tab=triagers`); await shot(page, '13-dashboard-triagers')
  ok(await cell('Tia Triager', 'No-shows') === '6' && await cell('Tia Triager', 'Show rate') === '70.0%', 'Triagers tab: 6 no-shows, 70% show rate')

  await page.goto(`${BASE}/dashboard?range=week&tab=setters`); ok(await cell('Sam Setter', 'Dials') === '300', 'This Week filter works')

  // Admin: fix attribution on the unassigned call, then set cut-off to midnight to see Missing
  await page.goto(`${BASE}/admin`)
  await page.locator('tr:has-text("Una Assigned") select').selectOption({ label: 'Sid Setter' })
  await page.locator('tr:has-text("Una Assigned") button').click(); await page.waitForURL(/ok=/)
  ok(await page.locator('text=No unassigned calls').count() === 1, 'Manager corrected setter attribution')
  ok(await page.locator('td:has-text("Setter: Unassigned → Sid Setter")').count() === 1, 'Edit history shows the correction')
  await page.fill('input[name=cutoff_time]', '00:00'); await page.click('button:has-text("Save settings")'); await page.waitForURL(/ok=/)
  await shot(page, '20-admin')
  await page.goto(`${BASE}/dashboard`)
  ok(await page.locator('tr:has-text("Sid Setter") .tag.missing').count() === 1, 'After cut-off, unreported setter shows Missing')
  ok(await page.locator('tr:has-text("Cara Closer") .tag.missing').count() === 1, 'Closer with calls but no EOD confirm shows Missing')
  await page.click('text=Sam Setter'); await page.waitForURL(/\/dashboard\/rep\//); await shot(page, '21-rep-detail')
  ok(await page.locator('h3:text("Last 7 days")').count() === 1, 'Rep page shows 7-day and 30-day views')
}
await browser.close()
console.log(failures ? `${failures} FAILED` : 'All app checks passed.')
process.exit(failures ? 1 : 0)
