import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getSettings, getToday, requireRep } from '@/lib/auth'
import { addDays, prettyDate, resolveRange } from '@/lib/dates'
import { money, num, pct, ratio, time } from '@/lib/format'
import { outcomeLabel } from '@/lib/outcomes'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import RangeFilter from '@/components/RangeFilter'
import AttributionForm from '@/components/AttributionForm'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const UUID = /^[0-9a-f-]{36}$/i

const SUMMARY: Record<string, { fn: string; idKey: string; stats: [string, (r: Row) => string][] }> = {
  setter: {
    fn: 'dash_setters',
    idKey: 'setter_id',
    stats: [
      ['Dials', (r) => num(r.dials)],
      ['Sets', (r) => num(r.sets_booked)],
      ['Dials / set', (r) => ratio(r.dials_per_set)],
      ['No-show rate', (r) => pct(r.no_show_rate)],
      ['DQ rate', (r) => pct(r.dq_rate)],
      ['Closes', (r) => num(r.closes)],
      ['Cash', (r) => money(r.cash)],
    ],
  },
  unassigned: {
    fn: 'dash_setters',
    idKey: 'setter_id',
    stats: [
      ['Calls', (r) => num(r.calls_attributed)],
      ['No-shows', (r) => num(r.no_shows)],
      ['DQs', (r) => num(r.dqs)],
      ['Closes', (r) => num(r.closes)],
      ['Cash', (r) => money(r.cash)],
    ],
  },
  closer: {
    fn: 'dash_closers',
    idKey: 'closer_id',
    stats: [
      ['Calls', (r) => num(r.calls_logged)],
      ['Completed', (r) => num(r.calls_completed)],
      ['Pitches', (r) => num(r.pitches)],
      ['Closes', (r) => num(r.closes)],
      ['Pitch-to-close', (r) => pct(r.pitch_to_close_rate)],
      ['Cash', (r) => money(r.cash)],
    ],
  },
  triager: {
    fn: 'dash_triagers',
    idKey: 'triager_id',
    stats: [
      ['On calendar', (r) => num(r.calls_on_calendar)],
      ['Held', (r) => num(r.calls_held)],
      ['Show rate', (r) => pct(r.show_rate)],
      ['Push rate', (r) => pct(r.push_rate)],
      ['DQ rate', (r) => pct(r.dq_rate)],
    ],
  },
}

export default async function RepDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string>>
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  const { supabase, rep: me } = await requireRep('manager')
  const [today, settings] = await Promise.all([getToday(), getSettings()])
  const range = resolveRange(today, sp.range ?? 'month', sp.from, sp.to)

  const isUnassigned = id === 'unassigned'
  if (!isUnassigned && !UUID.test(id)) notFound()
  const { data: person } = isUnassigned
    ? { data: { id: null, name: 'Unassigned calls', role: 'unassigned', active: true } }
    : await supabase.from('reps').select('id, name, role, active').eq('id', id).maybeSingle()
  if (!person || person.role === 'manager') notFound()

  const summary = SUMMARY[person.role]
  const pick = (rows: Row[] | null) => (rows ?? []).find((r) => r[summary.idKey] === person.id)
  const [{ data: d7 }, { data: d30 }, { data: setters }] = await Promise.all([
    supabase.rpc(summary.fn, { p_from: addDays(today, -6), p_to: today }),
    supabase.rpc(summary.fn, { p_from: addDays(today, -29), p_to: today }),
    supabase.from('reps').select('id, name').eq('role', 'setter').order('name'),
  ])
  const windows = [
    { label: 'Last 7 days', row: pick(d7) },
    { label: 'Last 30 days', row: pick(d30) },
  ]

  const rangeParams: Record<string, string> =
    range.key === 'custom' ? { range: 'custom', from: range.from, to: range.to } : { range: range.key }
  const back = `/dashboard/rep/${id}?${new URLSearchParams(rangeParams)}`
  const nameOf = (rid: string | null, list: Row[] | null) => list?.find((r) => r.id === rid)?.name ?? 'Unassigned'

  // Entries in the chosen range
  let entries: React.ReactNode = null
  if (person.role === 'setter' || person.role === 'unassigned' || person.role === 'closer') {
    let callsQ = supabase
      .from('closer_calls')
      .select('id, report_date, prospect_name, closer_id, setter_id, outcome, cash_collected, notes, updated_at, submitted_at')
      .gte('report_date', range.from)
      .lte('report_date', range.to)
      .order('report_date', { ascending: false })
      .order('submitted_at', { ascending: false })
    callsQ =
      person.role === 'closer'
        ? callsQ.eq('closer_id', person.id)
        : person.id
          ? callsQ.eq('setter_id', person.id)
          : callsQ.is('setter_id', null)
    const [{ data: calls }, { data: closers }, { data: eods }] = await Promise.all([
      callsQ,
      supabase.from('reps').select('id, name').eq('role', 'closer'),
      person.role === 'setter'
        ? supabase
            .from('setter_eod')
            .select('report_date, dials, sets_booked, updated_at')
            .eq('rep_id', person.id)
            .gte('report_date', range.from)
            .lte('report_date', range.to)
            .order('report_date', { ascending: false })
        : person.role === 'closer'
          ? supabase
              .from('closer_eod')
              .select('report_date, confirmed_at')
              .eq('closer_id', person.id)
              .gte('report_date', range.from)
              .lte('report_date', range.to)
              .order('report_date', { ascending: false })
          : Promise.resolve({ data: null }),
    ])
    entries = (
      <>
        {person.role === 'setter' && (
          <>
            <h2>Setter EODs</h2>
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Dials</th>
                  <th>Sets</th>
                  <th>Last saved</th>
                </tr>
              </thead>
              <tbody>
                {(eods ?? []).map((e: Row) => (
                  <tr key={e.report_date}>
                    <td>{prettyDate(e.report_date)}</td>
                    <td>{num(e.dials)}</td>
                    <td>{num(e.sets_booked)}</td>
                    <td>{time(e.updated_at, settings.time_zone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!eods?.length && <p className="muted">No setter EODs in this range.</p>}
          </>
        )}
        {person.role === 'closer' && (
          <p className="muted">
            EOD confirmed on {eods?.length ?? 0} day(s) in this range
            {eods?.length ? `: ${eods.map((e: Row) => prettyDate(e.report_date)).join(', ')}` : ''}.
          </p>
        )}
        <h2>{person.role === 'closer' ? 'Calls' : 'Calls attributed by closers'}</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Prospect</th>
                <th>{person.role === 'closer' ? 'Setter (manager can correct)' : 'Closer'}</th>
                <th>Outcome</th>
                <th>Cash</th>
                <th>Notes</th>
                {person.role !== 'closer' && <th>Correct setter</th>}
              </tr>
            </thead>
            <tbody>
              {(calls ?? []).map((c: Row) => (
                <tr key={c.id}>
                  <td>{prettyDate(c.report_date)}</td>
                  <td>{c.prospect_name}</td>
                  <td>
                    {person.role === 'closer' ? (
                      <AttributionForm callId={c.id} setterId={c.setter_id} setters={setters ?? []} back={back} />
                    ) : (
                      nameOf(c.closer_id, closers)
                    )}
                  </td>
                  <td>
                    <span className={`tag ${c.outcome ?? 'pending'}`}>{outcomeLabel(c.outcome)}</span>
                  </td>
                  <td>{c.outcome === 'closed_won' ? money(c.cash_collected) : ''}</td>
                  <td className="small">{c.notes}</td>
                  {person.role !== 'closer' && (
                    <td>
                      <AttributionForm callId={c.id} setterId={c.setter_id} setters={setters ?? []} back={back} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!calls?.length && <p className="muted">No calls in this range.</p>}
      </>
    )
  }

  if (person.role === 'triager') {
    const { data: eods } = await supabase
      .from('triager_eod')
      .select('report_date, calls_on_calendar, calls_held, pushed_to_closer, dq, updated_at')
      .eq('rep_id', person.id)
      .gte('report_date', range.from)
      .lte('report_date', range.to)
      .order('report_date', { ascending: false })
    entries = (
      <>
        <h2>Triager EODs</h2>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>On calendar</th>
              <th>Held</th>
              <th>No-shows</th>
              <th>Pushed</th>
              <th>DQ</th>
            </tr>
          </thead>
          <tbody>
            {(eods ?? []).map((e: Row) => (
              <tr key={e.report_date}>
                <td>{prettyDate(e.report_date)}</td>
                <td>{num(e.calls_on_calendar)}</td>
                <td>{num(e.calls_held)}</td>
                <td>{num(e.calls_on_calendar - e.calls_held)}</td>
                <td>{num(e.pushed_to_closer)}</td>
                <td>{num(e.dq)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!eods?.length && <p className="muted">No triager EODs in this range.</p>}
      </>
    )
  }

  return (
    <>
      <Nav rep={me} active="/dashboard" />
      <main className="wide">
        <p>
          <Link href={`/dashboard?${new URLSearchParams(rangeParams)}`}>← Dashboard</Link>
        </p>
        <h1>
          {person.name} <span className="tag cap">{person.role}</span>
          {!person.active && <span className="tag">inactive</span>}
        </h1>
        <Flash ok={sp.ok} error={sp.error} />
        <div className="windows">
          {windows.map((w) => (
            <div key={w.label} className="card">
              <h3>{w.label}</h3>
              <dl>
                {summary.stats.map(([label, fmt]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{w.row ? fmt(w.row) : '–'}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        <RangeFilter path={`/dashboard/rep/${id}`} range={range} />
        {entries}
      </main>
    </>
  )
}
