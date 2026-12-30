import Link from 'next/link'
import { getToday, requireRep, roleLabel } from '@/lib/auth'
import { addDays, isDate, prettyDate } from '@/lib/dates'
import { prettyTime } from '@/lib/leads'
import { outcomeLabel } from '@/lib/outcomes'
import { triageLabel } from '@/lib/triage'
import { money, num, pct } from '@/lib/format'
import Nav from '@/components/Nav'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

// Every lead, for managers: who booked it, where it came from and what happened on the call.
export default async function Leads({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('manager')
  const today = await getToday()
  const from = isDate(sp.from) ? sp.from : addDays(today, -29)
  const to = isDate(sp.to) ? sp.to : today
  const search = (sp.q ?? '').trim()

  let query = supabase
    .from('leads')
    .select(
      'id, name, call_time, group_chat_done, handoff_in_drive, notes, booked_on, call_date, booked_role, booked_by, closer_id, source_id, dm:reps!leads_dm_setter_id_fkey(name), ' +
        'source:lead_sources(name), booker:reps!leads_booked_by_fkey(name), closer:reps!leads_closer_id_fkey(name), ' +
        'calls:closer_calls(id, report_date, outcome, follow_up_of, notes, reason:dq_reasons(name))',
    )
    .gte('booked_on', from)
    .lte('booked_on', to)
    .order('booked_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500)
  if (/^[0-9a-f-]{36}$/i.test(sp.booker ?? '')) query = query.or(`booked_by.eq.${sp.booker},dm_setter_id.eq.${sp.booker}`)
  if (sp.closer) query = query.eq('closer_id', sp.closer)
  if (search) query = query.ilike('name', `%${search.replace(/[%_\\]/g, '\\$&')}%`)

  // Calls a closer typed in by hand have no lead behind them. They are listed here too, so every
  // prospect the team spoke to is on one page.
  const callCols =
    'id, prospect_name, report_date, outcome, follow_up_of, notes, closer_id, setter_id, dm_setter_id, triager_id, ' +
    'source:lead_sources(name), closer:reps!closer_calls_closer_id_fkey(name), setter:reps!closer_calls_setter_id_fkey(name), ' +
    'dm:reps!closer_calls_dm_setter_id_fkey(name), triager:reps!closer_calls_triager_id_fkey(name), reason:dq_reasons(name)'
  let manual = supabase
    .from('closer_calls')
    .select(callCols)
    .is('lead_id', null)
    .is('follow_up_of', null)
    .gte('report_date', from)
    .lte('report_date', to)
    .order('report_date', { ascending: false })
    .limit(500)
  if (/^[0-9a-f-]{36}$/i.test(sp.booker ?? '')) manual = manual.or(`setter_id.eq.${sp.booker},dm_setter_id.eq.${sp.booker},triager_id.eq.${sp.booker}`)
  if (sp.closer) manual = manual.eq('closer_id', sp.closer)
  if (search) manual = manual.ilike('prospect_name', `%${search.replace(/[%_\\]/g, '\\$&')}%`)

  // Triage calls that did not go to a closer (DQ, Bad Fit, No Show, Nurture). The ones pushed to a
  // closer are already above as leads.
  let triage = supabase
    .from('triage_calls')
    .select('id, prospect_name, report_date, outcome, notes, follow_up_date, downsell_result, downsell_cash, triager_id, setter_id, source:lead_sources(name), ' +
      'triager:reps!triage_calls_triager_id_fkey(name), setter:reps!triage_calls_setter_id_fkey(name), reason:dq_reasons(name)')
    .neq('outcome', 'pushed')
    .gte('report_date', from)
    .lte('report_date', to)
    .order('report_date', { ascending: false })
    .limit(500)
  if (/^[0-9a-f-]{36}$/i.test(sp.booker ?? '')) triage = triage.or(`setter_id.eq.${sp.booker},triager_id.eq.${sp.booker}`)
  if (search) triage = triage.ilike('prospect_name', `%${search.replace(/[%_\\]/g, '\\$&')}%`)

  const [{ data, error }, { data: reps }, { data: typed, error: typedError }, { data: later }, { data: triaged }] = await Promise.all([
    query,
    supabase.from('reps').select('id, name, roles').order('name'),
    manual,
    supabase
      .from('closer_calls')
      .select('id, report_date, outcome, follow_up_of, notes, reason:dq_reasons(name)')
      .is('lead_id', null)
      .not('follow_up_of', 'is', null)
      .gte('report_date', from)
      .limit(2000),
    // A triage call never reached a closer, so it is left out when one closer is picked.
    sp.closer ? Promise.resolve({ data: [] }) : triage,
  ])
  const triageRows = (triaged ?? []) as unknown as Row[]
  // A follow-up on a hand-typed call replaces it as the lead's current standing.
  const next = new Map<string, Row>(((later ?? []) as Row[]).map((c) => [c.follow_up_of, c]))
  const current = (c: Row) => {
    let at = c
    for (let i = 0; i < 20 && next.has(at.id); i++) at = next.get(at.id) as Row
    return at
  }
  const manualRows = ((typed ?? []) as unknown as Row[]).map((c) => ({ call: c, now: current(c) }))
  const rate = (a: number, b: number) => (Number(b) > 0 ? pct(Number(a) / Number(b)) : '–')
  const leads = (data ?? []) as Row[]
  const bookers = (reps ?? []).filter((r: Row) => r.roles.includes('setter') || r.roles.includes('dm_setter') || r.roles.includes('triager'))
  const closers = (reps ?? []).filter((r: Row) => r.roles.includes('closer'))
  // The latest call on the lead tells where it stands.
  const latest = (l: Row) =>
    [...(l.calls ?? [])].sort((a: Row, b: Row) => (a.report_date < b.report_date ? 1 : -1))[0] as Row | undefined

  return (
    <>
      <Nav rep={rep} active="/leads" />
      <main className="wide">
        <h1>
          Leads <span className="tag">{leads.length + manualRows.length + triageRows.length}</span>
        </h1>
        <form className="card filters-form" method="get">
          <label>
            Booked from
            <input type="date" name="from" defaultValue={from} />
          </label>
          <label>
            To
            <input type="date" name="to" defaultValue={to} />
          </label>
          <label>
            Booked by
            <select name="booker" defaultValue={sp.booker ?? ''}>
              <option value="">Anyone</option>
              {bookers.map((r: Row) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <label>
            Closer
            <select name="closer" defaultValue={sp.closer ?? ''}>
              <option value="">Any closer</option>
              {closers.map((r: Row) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <label>
            Lead name
            <span className="clearable">
              <input name="q" defaultValue={search} placeholder="Search" />
              <button type="button" data-clear aria-label="Clear search" tabIndex={-1}>×</button>
            </span>
          </label>
          <button className="small-btn">Show</button>
        </form>
        {(error || typedError) && <p className="flash err">{(error ?? typedError)?.message}</p>}
        {leads.length + manualRows.length + triageRows.length === 0 ? (
          <p className="muted">No leads match. Setters add them on their EOD screens, triagers on every triage call, and closers when they add a call by hand.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Lead</th>
                  <th>Handoff + group chat</th>
                  <th>Booked by</th>
                  <th>Booked</th>
                  <th>Closer</th>
                  <th>Call</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => {
                  const c = latest(l)
                  return (
                    <tr key={l.id}>
                      <td>
                        <strong>{l.name}</strong>
                        {l.source?.name && <div className="small muted">Source: {l.source.name}</div>}
                        {l.notes && <div className="small muted">{l.notes}</div>}
                      </td>
                      <td><span className={`tag ${l.group_chat_done && l.handoff_in_drive ? 'submitted' : 'pending'}`}>{l.group_chat_done && l.handoff_in_drive ? 'Done' : 'Not yet'}</span></td>
                      <td>
                        <Link href={`/dashboard/rep/${l.booked_by}`}>{l.booker?.name}</Link>{' '}
                        <span className="small muted">{roleLabel(l.booked_role)}</span>
                        {l.dm?.name && <div className="small muted">DM setter: {l.dm.name}</div>}
                      </td>
                      <td className="nowrap">{prettyDate(l.booked_on)}</td>
                      <td><Link href={`/dashboard/rep/${l.closer_id}`}>{l.closer?.name}</Link></td>
                      <td className="nowrap">{prettyDate(c?.report_date ?? l.call_date)}{!c?.follow_up_of && l.call_time ? `, ${prettyTime(l.call_time)}` : ''}</td>
                      <td>
                        <span className={`tag ${c?.outcome ?? 'pending'}`}>{outcomeLabel(c?.outcome ?? null)}</span>
                        {c?.reason?.name && <div className="small muted">{c.reason.name}</div>}
                        {c?.notes && <div className="small muted eod-note">{c.notes}</div>}
                      </td>
                    </tr>
                  )
                })}
                {manualRows.map(({ call: c, now }) => {
                  const by = c.triager ? { id: c.triager_id, name: c.triager.name } : c.setter ? { id: c.setter_id, name: c.setter.name } : null
                  const dm = c.dm?.name ?? (c.triager ? c.setter?.name : null)
                  return (
                    <tr key={c.id} className="by-closer">
                      <td>
                        <strong>{c.prospect_name}</strong>
                        <div className="small muted">Added by closer{c.source?.name ? ` · Source: ${c.source.name}` : ''}</div>
                      </td>
                      <td>–</td>
                      <td>
                        {by ? (
                          <>
                            <Link href={`/dashboard/rep/${by.id}`}>{by.name}</Link> <span className="small muted">per closer</span>
                            {dm && <div className="small muted">DM setter: {dm}</div>}
                          </>
                        ) : (
                          <span className="muted">Nobody credited</span>
                        )}
                      </td>
                      <td className="nowrap">{prettyDate(c.report_date)}</td>
                      <td><Link href={`/dashboard/rep/${c.closer_id}`}>{c.closer?.name}</Link></td>
                      <td className="nowrap">{prettyDate(now.report_date)}</td>
                      <td>
                        <span className={`tag ${now.outcome ?? 'pending'}`}>{outcomeLabel(now.outcome ?? null)}</span>
                        {now.reason?.name && <div className="small muted">{now.reason.name}</div>}
                        {now.notes && <div className="small muted eod-note">{now.notes}</div>}
                      </td>
                    </tr>
                  )
                })}
                {triageRows.map((c) => (
                  <tr key={c.id} className="by-triager" data-triage-lead={c.prospect_name}>
                    <td>
                      <strong>{c.prospect_name}</strong>
                      <div className="small muted">Triage call · Source: {c.source?.name ?? 'Other'}</div>
                    </td>
                    <td>–</td>
                    <td>
                      {c.setter ? <Link href={`/dashboard/rep/${c.setter_id}`}>{c.setter.name}</Link> : <span className="muted">Self booked</span>}
                    </td>
                    <td className="nowrap">–</td>
                    <td><span className="muted">Triage: </span><Link href={`/dashboard/rep/${c.triager_id}`}>{c.triager?.name}</Link></td>
                    <td className="nowrap">{prettyDate(c.report_date)}</td>
                    <td>
                      <span className={`tag triage-${c.outcome}`}>{triageLabel(c.outcome)}</span>
                      {c.reason?.name && <div className="small muted">{c.reason.name}</div>}
                      {c.notes && <div className="small muted eod-note">{c.notes}</div>}
                      {c.follow_up_date && <div className="small muted">Downsell call {prettyDate(c.follow_up_date)}{c.downsell_result === 'closed' ? ` · Closed, ${money(c.downsell_cash)}` : c.downsell_result ? ' · Not closed' : ''}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {leads.length === 500 && <p className="muted small">Showing the latest 500. Narrow the dates to see the rest.</p>}
      </main>
    </>
  )
}
