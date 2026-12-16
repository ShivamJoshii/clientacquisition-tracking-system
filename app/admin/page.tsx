import { redirect } from 'next/navigation'
import { getSettings, getToday, requireRep } from '@/lib/auth'
import { addDays, prettyDate } from '@/lib/dates'
import { q } from '@/lib/form'
import { outcomeLabel } from '@/lib/outcomes'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import AttributionForm from '@/components/AttributionForm'
import GhlAdmin from '@/components/GhlAdmin'
import { adminClient, changeLoginEmail, listLogins, MIN_PASSWORD, setLoginPassword } from '@/lib/supabase/admin'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
import { ROLES, roleLabel } from '@/lib/auth'
const back = (p: Record<string, string>): never => redirect(`/admin?${q(p)}`)

function readRep(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim()
  const email = String(formData.get('email') ?? '').trim().toLowerCase()
  const roles = ROLES.filter((r) => formData.getAll('roles').includes(r))
  if (!name) return { error: 'Enter a name.' }
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'Enter a valid work email.' }
  if (!roles.length) return { error: 'Tick at least one role.' }
  return { values: { name, email, roles } }
}

async function addRep(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const r = readRep(formData)
  if (r.error) back({ error: r.error })
  const password = String(formData.get('password') ?? '')
  if (password.length < MIN_PASSWORD) back({ error: `Temporary password needs at least ${MIN_PASSWORD} characters.` })
  const { error } = await supabase.from('reps').insert(r.values!)
  if (error) back({ error: error.code === '23505' ? 'That email is already on the list.' : error.message })
  const loginError = await setLoginPassword(r.values!.email, password)
  back(
    loginError
      ? { error: `Added ${r.values!.name}, but their login could not be created: ${loginError}. Use Set password below to try again.` }
      : { ok: `Added ${r.values!.name}. They can sign in with ${r.values!.email} and the temporary password, then choose their own.` },
  )
}

async function resetPassword(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const id = String(formData.get('id'))
  const password = String(formData.get('password') ?? '')
  if (password.length < MIN_PASSWORD) back({ error: `Temporary password needs at least ${MIN_PASSWORD} characters.` })
  const { data: rep } = await supabase.from('reps').select('name, email').eq('id', id).single()
  if (!rep) back({ error: 'Rep not found.' })
  const loginError = await setLoginPassword(rep!.email, password)
  if (loginError) back({ error: `Could not set the password: ${loginError}` })
  await supabase.from('reps').update({ must_change_password: true }).eq('id', id)
  back({ ok: `Temporary password set for ${rep!.name}. They will choose their own when they sign in.` })
}

async function updateRep(formData: FormData) {
  'use server'
  const { supabase, rep: me } = await requireRep('manager')
  const id = String(formData.get('id'))
  const r = readRep(formData)
  if (r.error) back({ error: r.error })
  const active = formData.get('active') === 'on'
  if (id === me.id && (!active || !r.values!.roles.includes('manager'))) back({ error: 'You cannot remove your own manager access.' })
  const { data: before } = await supabase.from('reps').select('email').eq('id', id).single()
  const { error } = await supabase.from('reps').update({ ...r.values!, active }).eq('id', id)
  if (!error && before && before.email.toLowerCase() !== r.values!.email) {
    const loginError = await changeLoginEmail(before.email, r.values!.email)
    if (loginError) back({ error: `Saved, but their login email could not be changed: ${loginError}` })
  }
  back(error ? { error: error.code === '23505' ? 'That email is already on the list.' : error.message } : { ok: `Saved ${r.values!.name}.` })
}

async function saveSettings(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const time_zone = String(formData.get('time_zone') ?? '')
  const cutoff_time = String(formData.get('cutoff_time') ?? '')
  if (!Intl.supportedValuesOf('timeZone').includes(time_zone)) back({ error: 'Pick a valid time zone.' })
  if (!/^\d{2}:\d{2}$/.test(cutoff_time)) back({ error: 'Enter a cut-off time.' })
  const reminder_minutes = Number(formData.get('reminder_minutes') ?? 30)
  if (!Number.isInteger(reminder_minutes) || reminder_minutes < 0 || reminder_minutes > 600) back({ error: 'Enter the reminder as minutes before the cut-off, or 0 for none.' })
  const { error } = await supabase.from('settings').update({ time_zone, cutoff_time, reminder_minutes }).eq('id', true)
  back(error ? { error: error.message } : { ok: 'Settings saved.' })
}

const PIPE_NUMBERS = [
  { name: 'rebook_hours', label: 'Hours to get a response after a no-show', min: 1, max: 720 },
  { name: 'closer_days', label: 'Days a closer owns a qualified lead', min: 1, max: 365 },
  { name: 'no_contact_days', label: 'Days with no contact before a lead drops out', min: 1, max: 365 },
  { name: 'stale_days', label: 'Weekly cleanup: days with no contact', min: 1, max: 60 },
] as const
const PIPE_TARGETS = [
  { key: 'setter', label: 'Phone setter list size' },
  { key: 'closer', label: 'Closer list size' },
  { key: 'triager', label: 'Triager list size' },
] as const

async function savePipelineRules(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const values: Record<string, number> = {}
  for (const f of PIPE_NUMBERS) {
    const n = Number(formData.get(f.name))
    if (!Number.isInteger(n) || n < f.min || n > f.max) back({ error: `${f.label}: enter a whole number from ${f.min} to ${f.max}.` })
    values[f.name] = n
  }
  const pipeline_targets: Record<string, [number, number]> = {}
  for (const t of PIPE_TARGETS) {
    const lo = Number(formData.get(`${t.key}_min`))
    const hi = Number(formData.get(`${t.key}_max`))
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi < lo || hi > 10000)
      back({ error: `${t.label}: enter a minimum and a maximum, with the maximum at least the minimum.` })
    pipeline_targets[t.key] = [lo, hi]
  }
  const pipeline_discord = formData.get('pipeline_discord') === 'on'
  const { error } = await supabase.from('settings').update({ ...values, pipeline_targets, pipeline_discord }).eq('id', true)
  back(error ? { error: error.message } : { ok: 'Pipeline rules saved.' })
}

const FIELD: Record<string, string> = {
  setter_id: 'Setter', triager_id: 'Triager', closer_id: 'Closer', rep_id: 'Rep', quality: 'Quality (retired)',
  must_change_password: 'Must change password', roles: 'Roles', outcome: 'Outcome', cash_collected: 'Cash',
  prospect_name: 'Prospect', report_date: 'Date', sets_booked: 'Sets', calls_on_calendar: 'On calendar',
  calls_held: 'Held', pushed_to_closer: 'Pushed', dq: 'DQ', source_id: 'Source', dq_reason_id: 'DQ reason',
  next_call_date: 'Next call', call_date: 'Call date', booked_on: 'Booked on', booked_by: 'Booked by', lead_id: 'Lead',
}
const label = (f: string) => FIELD[f] ?? f.charAt(0).toUpperCase() + f.slice(1).replace(/_/g, ' ')

async function saveDiscordId(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const raw = String(formData.get('discord_user_id') ?? '').trim()
  if (raw && !/^\d{15,22}$/.test(raw)) back({ error: 'A Discord user ID is a long number, for example 123456789012345678. In Discord: right-click the person, Copy User ID.' })
  const { error } = await supabase.from('reps').update({ discord_user_id: raw || null }).eq('id', String(formData.get('id')))
  back(error ? { error: error.message } : { ok: raw ? 'Discord ID saved. They will be tagged in reminders.' : 'Discord ID removed.' })
}

const LISTS = { lead_sources: 'Lead source', dq_reasons: 'DQ reason' } as const
const listTable = (formData: FormData) => (formData.get('list') === 'dq_reasons' ? 'dq_reasons' : 'lead_sources')

async function addListItem(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const table = listTable(formData)
  const name = String(formData.get('name') ?? '').trim()
  if (!name) back({ error: 'Enter a name.' })
  const { error } = await supabase.from(table).insert({ name, sort: 50 })
  back(error ? { error: error.code === '23505' ? `"${name}" is already on the list.` : error.message } : { ok: `${LISTS[table]} added: ${name}.` })
}

async function updateListItem(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const table = listTable(formData)
  const name = String(formData.get('name') ?? '').trim()
  if (!name) back({ error: 'Enter a name.' })
  const { error } = await supabase
    .from(table)
    .update({ name, active: formData.get('active') === 'on' })
    .eq('id', String(formData.get('id')))
  back(error ? { error: error.message } : { ok: `${LISTS[table]} saved.` })
}

function PickList({ list, title, hint, items }: { list: keyof typeof LISTS; title: string; hint: string; items: Row[] }) {
  return (
    <>
      <h2>{title}</h2>
      <p className="muted small">{hint}</p>
      <div className="card stack">
        {items.map((it) => (
          <form action={updateListItem} className="inline" key={it.id}>
            <input type="hidden" name="list" value={list} />
            <input type="hidden" name="id" value={it.id} />
            <input name="name" defaultValue={it.name} required maxLength={80} style={{ flex: 1 }} aria-label={`${LISTS[list]} name`} />
            <label className="check">
              <input type="checkbox" name="active" defaultChecked={it.active} /> Active
            </label>
            <button className="small-btn">Save</button>
          </form>
        ))}
        <form action={addListItem} className="inline">
          <input type="hidden" name="list" value={list} />
          <input name="name" required maxLength={80} placeholder={`New ${LISTS[list].toLowerCase()}`} style={{ flex: 1 }} aria-label={`New ${LISTS[list].toLowerCase()}`} />
          <button className="small-btn">Add</button>
        </form>
      </div>
    </>
  )
}

async function saveWebhook(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const url = String(formData.get('webhook') ?? '').trim()
  const { error } = await supabase.rpc('set_discord_webhook', { p_url: url || null })
  back(error ? { error: error.message } : { ok: url ? 'Discord webhook saved. Use Send test message to check it.' : 'Discord alerts turned off.' })
}

async function testWebhook() {
  'use server'
  const { supabase } = await requireRep('manager')
  const { error } = await supabase.rpc('send_discord_test')
  back(error ? { error: error.message } : { ok: 'Test message sent. Check the Discord channel.' })
}

function describe(h: Row, names: Map<string, string>) {
  const show = (field: string, v: unknown) => {
    if (v === null || v === undefined) return field === 'setter_id' ? 'Unassigned' : '–'
    if (field.endsWith('_id') && names.has(String(v))) return names.get(String(v))
    if (field === 'outcome') return outcomeLabel(String(v))
    return String(v)
  }
  return Object.entries(h.changes as Record<string, { old: unknown; new: unknown }>)
    .filter(([f]) => !['id', 'submitted_at', 'confirmed_at', 'created_at'].includes(f))
    .map(([f, v]) => (h.action === 'delete' ? `${label(f)}: ${show(f, v.old)}` : `${label(f)}: ${show(f, v.old)} → ${show(f, v.new)}`))
    .join('; ')
}

function RoleBoxes({ selected }: { selected: string[] }) {
  return (
    <span className="roles">
      {ROLES.map((role) => (
        <label key={role} className="check">
          <input type="checkbox" name="roles" value={role} defaultChecked={selected.includes(role)} /> {roleLabel(role)}
        </label>
      ))}
    </span>
  )
}

export default async function Admin({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep: me } = await requireRep('manager')
  const [today, settings] = await Promise.all([getToday(), getSettings()])
  const [{ data: reps }, { data: unassigned }, { data: history }, { data: alert }, { data: sources }, { data: reasons }, { data: health }, { data: extra }] = await Promise.all([
    supabase.from('reps').select('id, name, email, roles, active, must_change_password, discord_user_id').order('active', { ascending: false }).order('name'),
    supabase
      .from('closer_calls')
      .select('id, report_date, prospect_name, closer_id, setter_id, triager_id, outcome')
      .or('setter_id.is.null,triager_id.is.null')
      .is('lead_id', null)
      .gte('report_date', addDays(today, -29))
      .order('report_date', { ascending: false })
      .limit(100),
    supabase.from('edit_history').select('*').order('changed_at', { ascending: false }).limit(50),
    supabase.rpc('discord_alert_status').maybeSingle<{ configured: boolean; last_sent: string | null; last_missed: number | null }>(),
    supabase.from('lead_sources').select('id, name, active').order('sort').order('name'),
    supabase.from('dq_reasons').select('id, name, active').order('sort').order('name'),
    supabase.rpc('system_health'),
    supabase.from('settings').select('reminder_minutes, rebook_hours, closer_days, no_contact_days, stale_days, pipeline_targets, pipeline_discord').single(),
  ])
  const problems = ((health ?? []) as Row[]).filter((h) => !h.ok).length
  const names = new Map([...(reps ?? []), ...(sources ?? []), ...(reasons ?? [])].map((r: Row) => [r.id, r.name]))
  let loginEmails: Set<string> | null = null
  try {
    loginEmails = new Set((await listLogins(adminClient())).map((u) => (u.email ?? '').toLowerCase()))
  } catch {
    loginEmails = null // secret key missing: shown as a warning below
  }
  const loginStatus = (r: Row) =>
    !loginEmails ? '?' : !loginEmails.has(r.email.toLowerCase()) ? 'No login yet' : r.must_change_password ? 'Temporary password' : 'Password set'
  const setters = (reps ?? []).filter((r: Row) => (r.roles.includes('setter') || r.roles.includes('dm_setter')) && r.active)
  const triagers = (reps ?? []).filter((r: Row) => r.roles.includes('triager') && r.active)
  const zones = Intl.supportedValuesOf('timeZone')

  return (
    <>
      <Nav rep={me} active="/admin" />
      <main className="wide">
        <h1>Admin</h1>
        <Flash ok={sp.ok} error={sp.error} />

        <h2>
          System health{' '}
          {problems ? <span className="tag missing">{problems} to look at</span> : <span className="tag submitted">All good</span>}
        </h2>
        <ul className="card health">
          {((health ?? []) as Row[]).map((h) => (
            <li key={h.item}>
              <span className={`dot ${h.ok ? 'ok' : 'bad'}`} aria-hidden="true" />
              <strong>{h.item}</strong>
              <span className="muted">{h.ok ? 'OK' : 'Needs attention'} · {h.detail}</span>
            </li>
          ))}
        </ul>

        <h2>Reps</h2>
        <p className="muted small">
          Reps sign in with the email listed here and a password. New reps need a temporary password, which they replace on first sign-in. Deactivating a rep blocks their sign-in and hides them from the
          Missing list; their past entries stay in the numbers.
        </p>
        <div className="scroll">
          <table className="edit">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Roles</th>
                <th>Active</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {(reps ?? []).map((r: Row) => (
                <tr key={r.id} className={r.active ? '' : 'inactive'}>
                  <td colSpan={5}>
                    <form action={updateRep} className="row-form">
                      <input type="hidden" name="id" value={r.id} />
                      <input name="name" defaultValue={r.name} required aria-label="Name" />
                      <input name="email" type="email" defaultValue={r.email} required aria-label="Email" />
                      <RoleBoxes selected={r.roles} />
                      <label className="check">
                        <input type="checkbox" name="active" defaultChecked={r.active} /> Active
                      </label>
                      <button className="small-btn">Save</button>
                    </form>
                  </td>
                </tr>
              ))}
              <tr>
                <td colSpan={5}>
                  <form action={addRep} className="row-form">
                    <input name="name" placeholder="New rep name" required aria-label="Name" />
                    <input name="email" type="email" placeholder="work@company.com" required aria-label="Email" />
                    <RoleBoxes selected={[]} />
                    <input name="password" type="text" placeholder="Temporary password" minLength={MIN_PASSWORD} required aria-label="Temporary password" autoComplete="off" />
                    <button className="small-btn">Add rep</button>
                  </form>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Logins and passwords</h2>
        {!loginEmails && (
          <p className="flash err">The server is missing SUPABASE_SECRET_KEY, so logins cannot be created or reset.</p>
        )}
        <p className="muted small">
          Set a temporary password and share it with the rep. They choose their own the next time they sign in. Use
          this for new reps without a login and for forgotten passwords.
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Rep</th>
                <th>Login</th>
                <th>Set a temporary password</th>
              </tr>
            </thead>
            <tbody>
              {(reps ?? [])
                .filter((r: Row) => r.active)
                .map((r: Row) => (
                  <tr key={r.id}>
                    <td>
                      {r.name} <span className="small muted">{r.email}</span>
                    </td>
                    <td>
                      <span className={`tag ${loginStatus(r) === 'Password set' ? 'submitted' : 'not_yet'}`}>{loginStatus(r)}</span>
                    </td>
                    <td>
                      <form action={resetPassword} className="inline">
                        <input type="hidden" name="id" value={r.id} />
                        <input name="password" type="text" placeholder="Temporary password" minLength={MIN_PASSWORD} required autoComplete="off" aria-label={`Temporary password for ${r.name}`} />
                        <button className="small-btn">Set password</button>
                      </form>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        <h2>Calls missing a setter or triager · last 30 days</h2>
        {unassigned?.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Prospect</th>
                  <th>Closer</th>
                  <th>Outcome</th>
                  <th>Setter responsible</th>
                  <th>Triager responsible</th>
                </tr>
              </thead>
              <tbody>
                {unassigned.map((c: Row) => (
                  <tr key={c.id}>
                    <td>{prettyDate(c.report_date)}</td>
                    <td>{c.prospect_name}</td>
                    <td>{names.get(c.closer_id)}</td>
                    <td>
                      <span className={`tag ${c.outcome ?? 'pending'}`}>{outcomeLabel(c.outcome)}</span>
                    </td>
                    <td>
                      <AttributionForm callId={c.id} personId={c.setter_id} people={setters} back="/admin" />
                    </td>
                    <td>
                      <AttributionForm callId={c.id} field="triager_id" personId={c.triager_id} people={triagers} back="/admin" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Every call in the last 30 days has a setter and a triager.</p>
        )}
        <p className="muted small">Some calls really have no triager; leave those as No triager. To correct a call that already has both, open the closer from the dashboard.</p>

        <PickList list="lead_sources" title="Possible sources" items={sources ?? []}
          hint="Where a lead can come from. Setters, DM setters and triagers pick one for every lead they add, and closers for every call they add by hand. Add new ones here any time. Untick Active to retire a source without losing its history." />
        <PickList list="dq_reasons" title="DQ reasons" items={reasons ?? []}
          hint="Closers pick one of these when they mark a call Disqualified." />

        <h2>Team settings</h2>
        <form action={saveSettings} className="card row-form settings">
          <label>
            Time zone (decides what counts as today)
            <select name="time_zone" defaultValue={settings.time_zone}>
              {zones.map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
          <label>
            Daily cut-off (after this, no report = Missing)
            <input type="time" name="cutoff_time" defaultValue={settings.cutoff_time.slice(0, 5)} required />
          </label>
          <label>
            Early reminder (minutes before cut-off, 0 = none)
            <input type="number" name="reminder_minutes" min={0} max={600} step={5} defaultValue={extra?.reminder_minutes ?? 30} required />
          </label>
          <button className="small-btn">Save settings</button>
        </form>

        <h2>Pipeline rules</h2>
        <p className="muted small">
          How long each person owns a lead before it moves on, and the list size each role works towards. Targets are
          goals shown on each person&apos;s pipeline, not caps. DM setters have no target.
        </p>
        <form action={savePipelineRules} className="card row-form settings" data-form="pipeline-rules">
          {PIPE_NUMBERS.map((f) => (
            <label key={f.name}>
              {f.label}
              <input type="number" name={f.name} min={f.min} max={f.max} step={1} required defaultValue={extra?.[f.name] ?? ''} />
            </label>
          ))}
          {PIPE_TARGETS.map((t) => (
            <label key={t.key}>
              {t.label} (min to max)
              <span className="pair">
                <input type="number" name={`${t.key}_min`} min={0} step={1} required aria-label={`${t.label} minimum`} defaultValue={extra?.pipeline_targets?.[t.key]?.[0] ?? ''} />
                <input type="number" name={`${t.key}_max`} min={0} step={1} required aria-label={`${t.label} maximum`} defaultValue={extra?.pipeline_targets?.[t.key]?.[1] ?? ''} />
              </span>
            </label>
          ))}
          <label className="tick">
            <input type="checkbox" name="pipeline_discord" defaultChecked={!!extra?.pipeline_discord} />
            <span>Post handoffs, 12-hour warnings and the Monday cleanup list to Discord</span>
          </label>
          <button className="small-btn">Save pipeline rules</button>
        </form>

        <GhlAdmin supabase={supabase} tz={settings.time_zone} />

        <h2>Discord missed-report alert</h2>
        <p className="muted small">
          Every day at the cut-off ({settings.cutoff_time.slice(0, 5)}, {settings.time_zone}), setters and triagers who
          have not filed their EOD are posted to your Discord channel and tagged, along with closers who have calls still missing an outcome. An early reminder goes out before the cut-off. Nothing is posted if everyone reported. To get a
          webhook URL in Discord: Channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.
        </p>
        <div className="card stack">
          <p>
            Status:{' '}
            {alert?.configured ? <span className="tag submitted">On</span> : <span className="tag not_yet">Off, no webhook yet</span>}
            {alert?.last_sent && (
              <span className="small muted">
                {' '}· last check {prettyDate(alert.last_sent)}: {alert.last_missed} missed
              </span>
            )}
          </p>
          <form action={saveWebhook} className="inline">
            <input name="webhook" type="url" placeholder={alert?.configured ? 'Paste a new webhook URL to replace it, or leave empty to turn off' : 'https://discord.com/api/webhooks/…'} autoComplete="off" style={{ flex: 1 }} aria-label="Discord webhook URL" />
            <button className="small-btn">Save</button>
          </form>
          {alert?.configured && (
            <form action={testWebhook}>
              <button className="small-btn">Send test message</button>
            </form>
          )}
        </div>

        <h3>Discord IDs</h3>
        <p className="muted small">
          With a Discord ID, the person is tagged and gets a notification. Without one they are only named. To copy an ID:
          in Discord turn on Settings → Advanced → Developer Mode, then right-click the person → Copy User ID.
        </p>
        <div className="card stack">
          {(reps ?? []).filter((r: Row) => r.active).map((r: Row) => (
            <form action={saveDiscordId} className="inline discord-id" key={r.id}>
              <input type="hidden" name="id" value={r.id} />
              <span>{r.name}</span>
              <input name="discord_user_id" defaultValue={r.discord_user_id ?? ''} inputMode="numeric" placeholder="Discord user ID" aria-label={`Discord user ID for ${r.name}`} autoComplete="off" />
              <button className="small-btn">Save</button>
            </form>
          ))}
        </div>

        <h2>Edit history · latest 50</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {(history ?? []).map((h: Row) => (
                <tr key={h.id}>
                  <td className="nowrap">
                    {new Date(h.changed_at).toLocaleString('en-US', {
                      timeZone: settings.time_zone,
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </td>
                  <td>{h.changed_by ? names.get(h.changed_by) : 'System'}</td>
                  <td>
                    {h.action === 'delete' ? 'Deleted ' : ''}
                    {h.table_name.replace('_', ' ')}
                  </td>
                  <td className="small">{describe(h, names)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!history?.length && <p className="muted">No edits yet.</p>}
      </main>
    </>
  )
}
