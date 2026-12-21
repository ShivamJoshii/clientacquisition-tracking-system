import Link from 'next/link'
import { getSettings, getToday, requireRep, roleLabel, type Rep } from '@/lib/auth'
import { addDays } from '@/lib/dates'
import { assignLead, closeLead, markAttempted, markContacted, rebookLead, transferLead } from '@/lib/pipeline'
import { STAGE_LABEL, OPEN_STAGES, targetFor, timeLeft, daysSince } from '@/lib/pipeline-rules'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'

type Row = {
  id: string; name: string; stage: string; due_at: string | null; stage_at: string; last_contact_at: string | null
  last_attempt_at: string | null; attempts: number
  owner_role: string | null; booked_role: string | null; booker: { name: string } | null
}
type Person = { id: string; name: string; roles: string[] }
type Settings = { stale_days: number; rebook_hours: number; closer_days: number; no_contact_days: number; pipeline_targets: Record<string, [number, number]> }

const COLS = 'id, name, stage, due_at, stage_at, last_contact_at, last_attempt_at, attempts, owner_role, booked_role, booker:reps!pipeline_booked_by_fkey(name)'

// Who owns which lead right now, and until when. Reps work their own list; managers see the team.
export default async function Pipeline({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep()
  const manager = rep.roles.includes('manager')
  const works = rep.roles.some((r) => r !== 'manager')
  const viewRep = manager && /^[0-9a-f-]{36}$/i.test(sp.rep ?? '') ? sp.rep : null
  const view = viewRep ? 'rep' : manager && (sp.view === 'team' || !works) ? 'team' : 'mine'
  const today = await getToday()

  const [{ data: settingsRow }, { data: people }, { data: reasons }] = await Promise.all([
    supabase.from('settings').select('stale_days, rebook_hours, closer_days, no_contact_days, pipeline_targets').single(),
    supabase.from('reps').select('id, name, roles').eq('active', true).order('name'),
    supabase.from('dq_reasons').select('id, name').eq('active', true).order('sort').order('name'),
  ])
  const settings = (settingsRow ?? { stale_days: 7, rebook_hours: 72, closer_days: 30, no_contact_days: 30, pipeline_targets: {} }) as Settings
  const team = (people ?? []) as Person[]
  const closers = team.filter((p) => p.roles.includes('closer'))

  const tabs = manager && works && (
    <div className="tabs">
      {works && <Link href="/pipeline" className={view === 'mine' ? 'tab on' : 'tab'}>My list</Link>}
      {manager && <Link href="/pipeline?view=team" className={view !== 'mine' ? 'tab on' : 'tab'}>Team</Link>}
    </div>
  )

  if (view === 'team') {
    return (
      <>
        <Nav rep={rep} active="/pipeline" />
        <main className="wide">
          <h1>Pipeline</h1>
          {tabs}
          <Flash ok={sp.ok} error={sp.error} />
          <TeamView supabase={supabase} settings={settings} team={team} />
        </main>
      </>
    )
  }

  const who = viewRep ? team.find((p) => p.id === viewRep) : rep
  if (!who) {
    return (
      <>
        <Nav rep={rep} active="/pipeline" />
        <main className="wide"><h1>Pipeline</h1>{tabs}<p className="muted">That rep is not active.</p></main>
      </>
    )
  }
  const backTo = viewRep ? `/pipeline?rep=${viewRep}` : '/pipeline'
  const { data } = await supabase.from('pipeline').select(COLS).eq('owner_id', who.id).in('stage', OPEN_STAGES)
    .order('due_at', { ascending: true, nullsFirst: false }).order('stage_at').limit(1000)
  const rows = (data ?? []) as unknown as Row[]
  const ids = rows.map((r) => r.id)
  const { data: moves } = ids.length
    ? await supabase.from('pipeline_moves').select('pipeline_id, reason, at').in('pipeline_id', ids.slice(0, 300)).order('at', { ascending: false })
    : { data: [] }
  const lastMove = new Map<string, string>()
  for (const m of moves ?? []) if (!lastMove.has(m.pipeline_id)) lastMove.set(m.pipeline_id, m.reason)

  const now = Date.now()
  const touched = (r: Row) => [r.stage_at, r.last_contact_at, r.last_attempt_at].filter(Boolean).sort().pop() as string
  const stale = (r: Row) => r.stage !== 'booked' && daysSince(touched(r), now) >= settings.stale_days
  const staleCount = rows.filter(stale).length
  const target = targetFor(who.roles, settings.pipeline_targets)
  const open = rows.length
  const isMonday = new Date(`${today}T12:00:00Z`).getUTCDay() === 1
  const groups = [
    { stage: 'rebook', title: 'Needs a response', hint: `These came back after a no-show or cancel. Get a response within ${settings.rebook_hours} hours or they move to the dialer list. Tap Communicating once they reply; that stops the clock. Contacted, no response logs a try without stopping it.` },
    { stage: 'dialer', title: 'Dialer list', hint: `Keep calling until they rebook. A lead with no contact for ${settings.no_contact_days} days drops out of the pipeline.` },
    { stage: 'closer', title: 'Qualified: yours to close', hint: `You own a qualified lead for ${settings.closer_days} days, then it goes to the dialers. Mark it Lost or DQ if it is not going anywhere.` },
    { stage: 'booked', title: 'Booked calls', hint: 'Calls on a closer’s calendar. The outcome is recorded on My calls.' },
  ]
  const others = team.filter((p) => p.id !== who.id && p.roles.some((r) => r !== 'manager'))

  return (
    <>
      <Nav rep={rep} active="/pipeline" />
      <main className="narrow">
        <h1>{viewRep ? `${who.name}’s pipeline` : 'My pipeline'} <span className="tag">{open}</span></h1>
        {tabs}
        <Flash ok={sp.ok} error={sp.error} />
        {target && (
          <div className="card target" data-target={`${open}/${target[0]}`}>
            <div className="target-top">
              <strong>{open} open {open === 1 ? 'lead' : 'leads'}</strong>
              <span className="small muted">Aim for {target[0]}–{target[1]}</span>
            </div>
            <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={target[1]} aria-valuenow={open} aria-label="Open leads against the target">
              <span style={{ width: `${Math.min(100, (open / target[1]) * 100)}%` }} className={open >= target[0] ? 'ok' : ''} />
              <i style={{ left: `${(target[0] / target[1]) * 100}%` }} aria-hidden="true" />
            </div>
            {open < target[0] && <p className="small muted">{target[0] - open} more to reach the minimum. Keep the inflow coming.</p>}
          </div>
        )}
        {staleCount > 0 && (
          <p className="note warn" data-stale={staleCount}>
            {staleCount} {staleCount === 1 ? 'lead has' : 'leads have'} had no contact in {settings.stale_days}+ days.{' '}
            {isMonday ? 'It is cleanup day: your EOD goes in once each one is marked Contacted, Lost or DQ.' : 'Every Monday, your EOD waits until these are cleaned up.'}
          </p>
        )}
        {open === 0 && <p className="muted">Nothing on {viewRep ? 'this' : 'your'} list right now.</p>}
        {groups.map((g) => {
          const list = rows.filter((r) => r.stage === g.stage)
          if (!list.length) return null
          if (g.stage === 'dialer') list.sort((a, b) => (a.last_contact_at ?? a.stage_at) < (b.last_contact_at ?? b.stage_at) ? -1 : 1)
          return (
            <section key={g.stage} data-stage={g.stage}>
              <h2>{g.title} <span className="tag">{list.length}</span></h2>
              <p className="muted small">{g.hint}</p>
              <ul className="calls pipe">
                {list.map((r) => (
                  <li key={r.id} className={stale(r) ? 'stale' : ''} data-lead={r.name}>
                    <div className="pipe-head">
                      <strong>{r.name}</strong>
                      <Clock row={r} now={now} />
                    </div>
                    <span className="small muted">
                      {lastMove.get(r.id) ?? STAGE_LABEL[r.stage]}
                      {r.booker && r.stage !== 'booked' && ` · Booked by ${r.booker.name}`}
                      {' · '}
                      {onList(r.stage_at, now)}
                    </span>
                    {r.stage !== 'booked' && <Status row={r} now={now} />}
                    {stale(r) && <span className="small"><span className="tag pending">Not touched in {daysSince(touched(r), now)} days</span></span>}
                    {r.owner_role === 'closer' && (r.stage === 'booked' || r.stage === 'closer') && closers.some((c) => c.id !== who.id) && (
                      <div className="pipe-actions">
                        <details>
                          <summary className="flag">Transfer to another closer</summary>
                          <form action={transferLead} className="stack">
                            <Hidden r={r} back={backTo} />
                            <label>
                              Hand this lead to
                              <select name="closer_id" required defaultValue="">
                                <option value="" disabled>Pick a closer</option>
                                {closers.filter((c) => c.id !== who.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                              </select>
                            </label>
                            <p className="muted small">The lead, its booked call and any follow-up move to them.</p>
                            <button className="small-btn" data-act="transfer">Transfer lead</button>
                          </form>
                        </details>
                      </div>
                    )}
                    {r.stage !== 'booked' && (
                      <div className="pipe-actions">
                        <form action={markAttempted}>
                          <Hidden r={r} back={backTo} />
                          <button className="flag" data-act="attempted">Contacted, no response</button>
                        </form>
                        <form action={markContacted}>
                          <Hidden r={r} back={backTo} />
                          <button className="flag" data-act="communicating">Communicating</button>
                        </form>
                        <details>
                          <summary className="flag">Rebooked</summary>
                          <form action={rebookLead} className="stack">
                            <Hidden r={r} back={backTo} />
                            <label>
                              Closer
                              <select name="closer_id" required defaultValue="">
                                <option value="" disabled>Who is the call booked with?</option>
                                {closers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                              </select>
                            </label>
                            <label>
                              Call date
                              <input type="date" name="call_date" required min={today} defaultValue={today} max={addDays(today, 365)} />
                            </label>
                            <button className="small-btn">Book the call</button>
                          </form>
                        </details>
                        <details>
                          <summary className="flag">Lost</summary>
                          <form action={closeLead} className="stack">
                            <Hidden r={r} back={backTo} />
                            <input type="hidden" name="stage" value="lost" />
                            <p className="muted small">A fit, but not going ahead. This takes the lead out of the pipeline.</p>
                            <button className="small-btn secondary" data-act="lost">Mark lost</button>
                          </form>
                        </details>
                        <details>
                          <summary className="flag">DQ</summary>
                          <form action={closeLead} className="stack">
                            <Hidden r={r} back={backTo} />
                            <input type="hidden" name="stage" value="dq" />
                            <label>
                              DQ reason
                              <select name="dq_reason_id" required defaultValue="">
                                <option value="" disabled>Why are they not a fit?</option>
                                {(reasons ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                              </select>
                            </label>
                            <button className="small-btn secondary" data-act="dq">Mark DQ</button>
                          </form>
                        </details>
                        {manager && (
                          <details>
                            <summary className="flag">Move</summary>
                            <form action={assignLead} className="stack">
                              <Hidden r={r} back={backTo} />
                              <label>
                                Give it to
                                <select name="owner_id" required defaultValue="">
                                  <option value="" disabled>Pick a rep</option>
                                  {others
                                    .filter((p) => (r.stage === 'closer' ? p.roles.includes('closer') : p.roles.some((x) => x !== 'manager' && x !== 'closer')))
                                    .map((p) => <option key={p.id} value={p.id}>{p.name} ({p.roles.filter((x) => x !== 'manager').map(roleLabel).join(', ')})</option>)}
                                </select>
                              </label>
                              <button className="small-btn">Move lead</button>
                            </form>
                          </details>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </main>
    </>
  )
}

function Hidden({ r, back }: { r: Row; back: string }) {
  return (
    <>
      <input type="hidden" name="pipeline_id" value={r.id} />
      <input type="hidden" name="name" value={r.name} />
      <input type="hidden" name="back" value={back} />
    </>
  )
}

function Clock({ row, now }: { row: Row; now: number }) {
  if (row.stage === 'rebook') {
    if (!row.due_at) return <span className="tag submitted">Clock stopped</span>
    return <span className="tag pending" data-due>{timeLeft(row.due_at, now)}</span>
  }
  if (row.stage === 'closer' && row.due_at) return <span className="tag follow_up_scheduled">{timeLeft(row.due_at, now)}</span>
  return <span className="tag">{STAGE_LABEL[row.stage]}</span>
}

// Where the conversation stands: replying, or tried with no answer yet.
function Status({ row, now }: { row: Row; now: number }) {
  const replied = row.last_contact_at && (!row.last_attempt_at || row.last_contact_at >= row.last_attempt_at)
  if (replied) return <span className="small status-line" data-status="communicating"><span className="tag submitted">Communicating</span> last reply {ago(row.last_contact_at!, now)}</span>
  if (row.attempts > 0 && row.last_attempt_at)
    return <span className="small status-line" data-status="no-response"><span className="tag pending">No response</span> {row.attempts} {row.attempts === 1 ? 'try' : 'tries'}, last {ago(row.last_attempt_at, now)}</span>
  return <span className="small muted status-line" data-status="none">Not contacted yet</span>
}

const onList = (iso: string, now: number) => {
  const d = daysSince(iso, now)
  return d === 0 ? 'On this list since today' : d === 1 ? 'On this list since yesterday' : `On this list for ${d} days`
}

const ago = (iso: string, now: number) => {
  const d = daysSince(iso, now)
  return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`
}

async function TeamView({ supabase, settings, team }: {
  supabase: Awaited<ReturnType<typeof requireRep>>['supabase']; settings: Settings; team: Person[]
}) {
  const { time_zone } = await getSettings()
  const [{ data: rows, error }, { data: loose }, { data: moves }] = await Promise.all([
    supabase.rpc('pipeline_team'),
    supabase.from('pipeline').select(COLS).is('owner_id', null).in('stage', OPEN_STAGES).limit(200),
    supabase.from('pipeline_moves')
      .select('id, at, reason, to_stage, lead:pipeline(name), to:reps!pipeline_moves_to_owner_fkey(name), from:reps!pipeline_moves_from_owner_fkey(name)')
      .order('at', { ascending: false }).limit(25),
  ])
  type T = { rep_id: string; rep_name: string; roles: string[]; booked: number; rebook: number; dialer: number; qualified: number; open: number; stale: number; due_soon: number }
  const list = (rows ?? []) as T[]
  const unassigned = (loose ?? []) as unknown as Row[]
  const setters = team.filter((p) => p.roles.some((r) => r !== 'manager' && r !== 'closer'))
  return (
    <>
      <p className="muted small">
        No-shows go back to whoever booked them for {settings.rebook_hours} hours, then to the phone setters&apos; dialer lists.
        Closers keep a qualified lead for {settings.closer_days} days. {settings.no_contact_days} days with no contact drops a lead.
        Change these on Admin.
      </p>
      {error && <p className="flash err">{error.message}</p>}
      <div className="scroll">
        <table data-table="pipeline-team">
          <thead>
            <tr>
              <th>Rep</th><th>Role</th><th>Booked calls</th><th>Needs a response</th><th>Dialer list</th><th>Qualified</th>
              <th>Open</th><th>Target</th><th>No contact {settings.stale_days}+ days</th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const t = targetFor(r.roles as Rep['roles'], settings.pipeline_targets)
              const under = t && Number(r.open) < t[0]
              return (
                <tr key={r.rep_id}>
                  <td><Link href={`/pipeline?rep=${r.rep_id}`}>{r.rep_name}</Link></td>
                  <td className="small muted">{r.roles.filter((x) => x !== 'manager').map(roleLabel).join(', ')}</td>
                  <td>{r.booked}</td>
                  <td>{r.rebook}{Number(r.due_soon) > 0 && <span className="small muted"> ({r.due_soon} due soon)</span>}</td>
                  <td>{r.dialer}</td>
                  <td>{r.qualified}</td>
                  <td><strong>{r.open}</strong></td>
                  <td>{t ? <span className={`tag ${under ? 'pending' : 'submitted'}`}>{t[0]}–{t[1]}</span> : <span className="muted">–</span>}</td>
                  <td>{Number(r.stale) > 0 ? <span className="tag missing">{r.stale}</span> : '0'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {unassigned.length > 0 && (
        <section>
          <h2>Nobody to send these to <span className="tag pending">{unassigned.length}</span></h2>
          <p className="muted small">There was no active phone setter when these needed a dialer. Give each one to someone.</p>
          <ul className="calls pipe">
            {unassigned.map((r) => (
              <li key={r.id} data-lead={r.name}>
                <div className="pipe-head"><strong>{r.name}</strong><span className="tag">{STAGE_LABEL[r.stage]}</span></div>
                <form action={assignLead} className="row-form">
                  <Hidden r={r} back="/pipeline?view=team" />
                  <select name="owner_id" required defaultValue="" aria-label={`Give ${r.name} to`}>
                    <option value="" disabled>Give it to</option>
                    {setters.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <button className="small-btn">Move</button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2>Latest handoffs</h2>
      {(moves ?? []).length === 0 ? (
        <p className="muted">No handoffs yet.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead><tr><th>When</th><th>Lead</th><th>From</th><th>To</th><th>Why</th></tr></thead>
            <tbody>
              {(moves as unknown as { id: number; at: string; reason: string; to_stage: string; lead: { name: string } | null; to: { name: string } | null; from: { name: string } | null }[]).map((m) => (
                <tr key={m.id}>
                  <td className="nowrap">{new Date(m.at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: time_zone })}</td>
                  <td>{m.lead?.name}</td>
                  <td>{m.from?.name ?? '–'}</td>
                  <td>{m.to?.name ?? 'Nobody'} <span className="small muted">{STAGE_LABEL[m.to_stage]}</span></td>
                  <td className="small">{m.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
