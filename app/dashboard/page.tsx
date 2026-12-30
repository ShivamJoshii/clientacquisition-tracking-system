import Link from 'next/link'
import { getSettings, getToday, requireRep, roleLabel } from '@/lib/auth'
import { addDays, prettyDate, resolveRange } from '@/lib/dates'
import { money, num, pct, ratio, time } from '@/lib/format'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import RangeFilter from '@/components/RangeFilter'
import GhlCheck from '@/components/GhlCheck'
import CallStatus, { CALL_FILTERS } from '@/components/CallStatus'
import CloserEods from '@/components/CloserEods'
import SetsBySource from '@/components/SetsBySource'
import TriageBreakdown from '@/components/TriageBreakdown'

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'calls', label: 'Calls' },
  { key: 'setters', label: 'Setters' },
  { key: 'closers', label: 'Closers' },
  { key: 'triagers', label: 'Triagers' },
  { key: 'tracker', label: 'EOD tracker' },
] as const

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('manager')
  const [today, settings] = await Promise.all([getToday(), getSettings()])
  const range = resolveRange(today, sp.range, sp.from, sp.to)
  const tab = TABS.some((t) => t.key === sp.tab) ? sp.tab : 'overview'
  const args = { p_from: range.from, p_to: range.to }
  const rangeParams: Record<string, string> =
    range.key === 'custom' ? { range: 'custom', from: range.from, to: range.to } : { range: range.key }
  const repHref = (id: string | null) =>
    `/dashboard/rep/${id ?? 'unassigned'}?${new URLSearchParams(rangeParams)}`

  let body: React.ReactNode = null
  let loadError: string | undefined

  if (tab === 'tracker') {
    // One column per day. A single day or a long range falls back to the two weeks up to its end.
    const span = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 864e5) + 1
    const from = span >= 2 && span <= 31 ? range.from : addDays(range.to, -13)
    const { data, error } = await supabase.rpc('submission_tracker', { p_from: from, p_to: range.to })
    loadError = error?.message
    const days = [...new Set<string>(((data ?? []) as Row[]).map((r) => r.day as string))].sort()
    const people = new Map<string, { id: string; name: string; role: string; byDay: Map<string, string> }>()
    for (const r of (data ?? []) as Row[]) {
      const key = `${r.role}-${r.rep_id}`
      if (!people.has(key)) people.set(key, { id: r.rep_id, name: r.rep_name, role: r.role, byDay: new Map() })
      people.get(key)!.byDay.set(r.day, r.status)
    }
    const rows = [...people.values()].sort((a, b) => a.name.localeCompare(b.name) || a.role.localeCompare(b.role))
    const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).slice(0, 2)
    body = (
      <>
        <p className="muted small">
          {prettyDate(from)} to {prettyDate(range.to)} · closers count once they confirm their end of day · a day only
          turns Missing after the {settings.cutoff_time.slice(0, 5)} cut-off ({settings.time_zone}).
        </p>
        {rows.length === 0 ? (
          <p className="muted">Nobody was on the team in this period.</p>
        ) : (
          <div className="scroll">
            <table className="tracker">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Role</th>
                  <th>Filed</th>
                  {days.map((d) => (
                    <th key={d} title={prettyDate(d)}>
                      <span className="small muted">{short(d)}</span>
                      <br />
                      {Number(d.slice(8))}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const due = days.filter((d) => ['Submitted', 'Missing'].includes(p.byDay.get(d) ?? ''))
                  const done = due.filter((d) => p.byDay.get(d) === 'Submitted').length
                  return (
                    <tr key={`${p.role}-${p.id}`}>
                      <td><Link href={`/performance?rep=${p.id}`}>{p.name}</Link></td>
                      <td>{roleLabel(p.role)}</td>
                      <td className="nowrap">
                        <strong>{done} of {due.length}</strong>
                        {due.length - done > 0 && <span className="tag no_show">{due.length - done} missed</span>}
                      </td>
                      {days.map((d) => {
                        const st = p.byDay.get(d)
                        const cls = st === 'Submitted' ? 'yes' : st === 'Missing' ? 'no' : st === 'Not yet' ? 'wait' : 'na'
                        return (
                          <td key={d} className={`cell ${cls}`} title={`${prettyDate(d)}: ${st ?? 'Not on the team yet'}`}>
                            <span aria-label={st ?? 'Not on the team yet'}>{st === 'Submitted' ? '✓' : st === 'Missing' ? '✕' : st === 'Not yet' ? '·' : ''}</span>
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </>
    )
  }

  if (tab === 'overview') {
    // Submitted / Missing is for a single day: the chosen day, or today for longer ranges.
    const statusDate = range.from === range.to ? range.to : today
    const [{ data: o, error }, { data: status }] = await Promise.all([
      supabase.rpc('dash_overview', args).single<Row>(),
      supabase.rpc('submission_status', { p_date: statusDate }),
    ])
    loadError = error?.message
    const missing = (status ?? []).filter((s: Row) => s.status === 'Missing')
    const submitted = [...new Map((status ?? []).filter((s: Row) => s.status === 'Submitted').map((s: Row) => [s.rep_id, s])).values()] as Row[]
    const tiles = o
      ? [
          ['Dials', num(o.dials)],
          ['Sets booked', num(o.sets_booked)],
          ['Calls reported', num(o.calls_logged)],
          ['Calls completed', num(o.calls_completed)],
          ['No-shows', num(o.no_shows)],
          ['DQs', num(o.dqs)],
          ['Cancellations', num(o.cancellations)],
          ['Reschedules', num(o.reschedules)],
          ['Pitches', num(o.pitches)],
          ['Closes', num(o.closes)],
          ['Pitch-to-close', pct(o.pitch_to_close_rate)],
          ['Cash collected', money(o.cash)],
        ]
      : []
    body = (
      <>
        <div className="tiles">
          {tiles.map(([label, value]) => (
            <div key={label} className="tile">
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        {o && (
          <p className="muted small">
            {num(o.calls_pending)} call(s) pending an outcome · {num(o.unassigned_calls)} call(s) with nobody credited, counted in
            the totals above · Triage: {num(o.triage_on_calendar)} on calendar, {num(o.triage_held)} held,{' '}
            {num(o.triage_no_shows)} no-shows, {num(o.triage_pushed)} pushed, {num(o.triage_dqs)} DQ
          </p>
        )}
        <h2>
          Who has submitted · {prettyDate(statusDate)}
          {missing.length > 0 && <span className="tag no_show">{missing.length} missing</span>}
          {submitted.length > 0 && (
            <span className="avatars" aria-label={`${submitted.length} submitted: ${submitted.map((s) => s.rep_name).join(', ')}`}>
              {submitted.slice(0, 5).map((s, i) => (
                <span key={s.rep_id} className="avatar" title={s.rep_name} style={{ '--i': i } as React.CSSProperties}>
                  {String(s.rep_name).split(/\s+/).map((w: string) => w[0]).slice(0, 2).join('').toUpperCase()}
                </span>
              ))}
              {submitted.length > 5 && <span className="avatar more">+{submitted.length - 5}</span>}
            </span>
          )}
        </h2>
        <p className="muted small">
          Cut-off {settings.cutoff_time.slice(0, 5)} ({settings.time_zone}). Before the cut-off, anyone who has not
          reported shows as Not yet.
        </p>
        <div className="scroll"><table>
          <thead>
            <tr>
              <th>Rep</th>
              <th>Role</th>
              <th>Status</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {(status ?? []).map((s: Row) => (
              <tr key={`${s.rep_id}-${s.role}`}>
                <td>
                  <Link href={s.role === 'dm_setter' ? `/performance?rep=${s.rep_id}` : repHref(s.rep_id)}>{s.rep_name}</Link>
                </td>
                <td>{roleLabel(s.role)}</td>
                <td>
                  <span className={`tag ${s.status.replace(' ', '_').toLowerCase()}`}>{s.status}</span>
                </td>
                <td>{time(s.submitted_at, settings.time_zone)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </>
    )
  }

  if (tab === 'calls') {
    body = <CallStatus supabase={supabase} sp={sp} range={range} rangeParams={rangeParams} today={today} />
  }

  if (tab === 'setters') {
    const [{ data, error }, { data: dm, error: dmError }] = await Promise.all([
      supabase.rpc('dash_setters', args),
      supabase.rpc('dash_dm_setters', args),
    ])
    loadError = error?.message ?? dmError?.message
    body = (
      <>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Setter</th>
                <th>Dials</th>
                <th>Sets</th>
                <th>Dials / set</th>
                <th>Calls</th>
                <th>Pending</th>
                <th>No-shows</th>
                <th>No-show rate</th>
                <th>DQs</th>
                <th>DQ rate</th>
                <th>Cancels</th>
                <th>Cancel rate</th>
                <th>Resched.</th>
                <th>Closes</th>
                <th>Cash</th>
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((r: Row) => (
                <tr key={r.setter_id ?? 'unassigned'} className={r.setter_id ? '' : 'unassigned'}>
                  <td>
                    <Link href={repHref(r.setter_id)}>{r.setter_name}</Link>
                    {!r.active && <span className="small muted"> (inactive)</span>}
                  </td>
                  <td>{r.setter_id ? num(r.dials) : '–'}</td>
                  <td>{r.setter_id ? num(r.sets_booked) : '–'}</td>
                  <td>{ratio(r.dials_per_set)}</td>
                  <td>{num(r.calls_attributed)}</td>
                  <td>{num(r.calls_pending)}</td>
                  <td>{num(r.no_shows)}</td>
                  <td>{pct(r.no_show_rate)}</td>
                  <td>{num(r.dqs)}</td>
                  <td>{pct(r.dq_rate)}</td>
                  <td>{num(r.cancellations)}</td>
                  <td>{pct(r.cancellation_rate)}</td>
                  <td>{num(r.reschedules)}</td>
                  <td>{num(r.closes)}</td>
                  <td>{money(r.cash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h2>DM setters</h2>
        {(dm ?? []).length === 0 ? (
          <p className="muted">Nobody has the DM setter role yet. Tick it for a person on Admin.</p>
        ) : (
          <div className="scroll">
            <table className="dm-setters">
              <thead>
                <tr>
                  <th>DM setter</th>
                  <th>New messages</th>
                  <th>Follow ups</th>
                  <th>Quality convos</th>
                  <th>Links sent</th>
                  <th>Calls booked</th>
                  <th>Link to booking</th>
                  <th>Calls</th>
                  <th>Pending</th>
                  <th>No-shows</th>
                  <th>No-show rate</th>
                  <th>DQs</th>
                  <th>DQ rate</th>
                  <th>Closes</th>
                  <th>Cash</th>
                </tr>
              </thead>
              <tbody>
                {(dm ?? []).map((r: Row) => (
                  <tr key={r.setter_id}>
                    <td>
                      <Link href={`/performance?rep=${r.setter_id}`}>{r.setter_name}</Link>
                      {!r.active && <span className="small muted"> (inactive)</span>}
                    </td>
                    <td>{num(r.new_messages)}</td>
                    <td>{num(r.follow_ups)}</td>
                    <td>{num(r.quality_convos)}</td>
                    <td>{num(r.links_sent)}</td>
                    <td>{num(r.calls_booked)}</td>
                    <td>{Number(r.links_sent) > 0 ? pct(Number(r.calls_booked) / Number(r.links_sent)) : '–'}</td>
                    <td>{num(r.calls_attributed)}</td>
                    <td>{num(r.calls_pending)}</td>
                    <td>{num(r.no_shows)}</td>
                    <td>{pct(r.no_show_rate)}</td>
                    <td>{num(r.dqs)}</td>
                    <td>{pct(r.dq_rate)}</td>
                    <td>{num(r.closes)}</td>
                    <td>{money(r.cash)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <SetsBySource supabase={supabase} from={range.from} to={range.to} />
        <p className="muted small">
          Dials and sets come from setter EODs, and DM numbers from DM setter EODs; calls booked counts the people
          they added. Call outcomes come from what closers report, attributed to the setter
          they picked. Sets booked in this range are not the denominator for these outcomes. No-show and cancellation
          rates use reported eligible appointments (any outcome except Rescheduled); DQ rate uses all calls with a
          reported outcome. Pending calls are excluded from rates. Unassigned is calls with no setter and no triager; a
          triager&apos;s calls are on the Triagers tab. A DM setter who shares a call counts it too.
        </p>
      </>
    )
  }

  if (tab === 'closers') {
    const [{ data, error }, { data: bySource }] = await Promise.all([
      supabase.rpc('dash_closers', args),
      supabase.rpc('dash_call_sources', args),
    ])
    loadError = error?.message
    body = (
      <>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Closer</th>
                <th>Calls reported</th>
                <th>Pending</th>
                <th>Completed</th>
                <th>No-shows</th>
                <th>Pitches</th>
                <th>Closes</th>
                <th>Pitch-to-close</th>
                <th>Cash</th>
                <th>EODs confirmed</th>
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((r: Row) => (
                <tr key={r.closer_id}>
                  <td>
                    <Link href={repHref(r.closer_id)}>{r.closer_name}</Link>
                    {!r.active && <span className="small muted"> (inactive)</span>}
                  </td>
                  <td>{num(r.calls_logged)}</td>
                  <td>{num(r.calls_pending)}</td>
                  <td>{num(r.calls_completed)}</td>
                  <td>{num(r.no_shows)}</td>
                  <td>{num(r.pitches)}</td>
                  <td>{num(r.closes)}</td>
                  <td>{pct(r.pitch_to_close_rate)}</td>
                  <td>{money(r.cash)}</td>
                  <td>{num(r.eod_days)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Completed = the call happened (Closed Won, Pitched – Not Closed, Follow-Up Scheduled, Disqualified, Completed
          – Not Pitched). Pitches = Closed Won, Pitched – Not Closed and Follow-Up Scheduled.
        </p>
        <CloserEods supabase={supabase} from={range.from} to={range.to} timeZone={settings.time_zone} />
        <h2>Calls by source</h2>
        {(bySource ?? []).length === 0 ? (
          <p className="muted">No reported calls in this period.</p>
        ) : (
          <div className="scroll">
            <table className="call-sources">
              <thead>
                <tr><th>Source</th><th>Calls reported</th><th>Showed</th><th>Closes</th><th>Cash</th></tr>
              </thead>
              <tbody>
                {(bySource ?? []).map((r: Row) => (
                  <tr key={r.source_name}>
                    <td>{r.source_name}</td>
                    <td>{num(r.calls)}</td>
                    <td>{num(r.showed)}</td>
                    <td>{num(r.closes)}</td>
                    <td>{money(r.cash)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">Source comes from the lead the setter or triager added, or from the closer on calls they add by hand. Leads added before December 16 have no source.</p>
        <GhlCheck supabase={supabase} from={range.from} to={range.to} kind="closer" />
      </>
    )
  }

  if (tab === 'triagers') {
    const { data, error } = await supabase.rpc('dash_triagers', args)
    loadError = error?.message
    body = (
      <>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th></th>
                <th colSpan={6} className="group">Their triage EOD</th>
                <th colSpan={5} className="group">Prospects they sent to closers</th>
              </tr>
              <tr>
                <th>Triager</th>
                <th>On calendar</th>
                <th>Held</th>
                <th>Show rate</th>
                <th>Pushed</th>
                <th>Push rate</th>
                <th>DQ rate</th>
                <th>Calls</th>
                <th>No-show rate</th>
                <th>DQ rate</th>
                <th>Closes</th>
                <th>Cash</th>
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((r: Row) => (
                <tr key={r.triager_id ?? 'none'} className={r.triager_id ? '' : 'unassigned'}>
                  <td>
                    {r.triager_id ? <Link href={repHref(r.triager_id)}>{r.triager_name}</Link> : r.triager_name}
                    {!r.active && <span className="small muted"> (inactive)</span>}
                  </td>
                  <td>{r.triager_id ? num(r.calls_on_calendar) : '–'}</td>
                  <td>{r.triager_id ? num(r.calls_held) : '–'}</td>
                  <td>{pct(r.show_rate)}</td>
                  <td>{r.triager_id ? num(r.pushed_to_closer) : '–'}</td>
                  <td>{pct(r.push_rate)}</td>
                  <td>{pct(r.dq_rate)}</td>
                  <td>{num(r.closer_calls)}</td>
                  <td>{pct(r.closer_no_show_rate)}</td>
                  <td>{pct(r.closer_dq_rate)}</td>
                  <td>{num(r.closer_closes)}</td>
                  <td>{money(r.closer_cash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Left: each triager&apos;s confirmed EODs, counted from the calls they logged (no-shows = on calendar − held).
          Right: what closers reported on calls where they named this triager.
        </p>
        <TriageBreakdown supabase={supabase} from={range.from} to={range.to} />
        <GhlCheck supabase={supabase} from={range.from} to={range.to} kind="triager" />
      </>
    )
  }

  return (
    <>
      <Nav rep={rep} active="/dashboard" />
      <main className="wide">
        <h1>Dashboard</h1>
        <div className="tabs">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={`/dashboard?${new URLSearchParams({ ...rangeParams, tab: t.key })}`}
              className={tab === t.key ? 'tab on' : 'tab'}
            >
              {t.label}
            </Link>
          ))}
        </div>
        <RangeFilter path="/dashboard" extra={{ tab, ...(tab === 'calls' ? Object.fromEntries(CALL_FILTERS.filter((k) => sp[k]).map((k) => [k, sp[k]])) : {}) }} range={range} />
        <p className="muted">
          {range.from === range.to ? prettyDate(range.from) : `${prettyDate(range.from)} – ${prettyDate(range.to)}`}
        </p>
        <Flash error={loadError} />
        {body}
      </main>
    </>
  )
}
