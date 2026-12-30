import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getSettings, getToday, requireRep, roleLabel } from '@/lib/auth'
import { addDays, prettyDate, resolveRange } from '@/lib/dates'
import { money, num, pct, ratio, time } from '@/lib/format'
import { outcomeLabel } from '@/lib/outcomes'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import RangeFilter from '@/components/RangeFilter'
import CloserEods from '@/components/CloserEods'
import type { Team } from '@/components/CreditFields'
import { fromStored, isDm } from '@/lib/credit'
import AttributionForm from '@/components/AttributionForm'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const UUID = /^[0-9a-f-]{36}$/i

const SUMMARY: Record<string, { title: string; fn: string; idKey: string; stats: [string, (r: Row) => string][] }> = {
  setter: {
    title: 'As setter',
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
    title: 'Calls with nobody credited',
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
    title: 'As closer',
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
    title: 'As triager',
    fn: 'dash_triagers',
    idKey: 'triager_id',
    stats: [
      ['On calendar', (r) => num(r.calls_on_calendar)],
      ['Show rate', (r) => pct(r.show_rate)],
      ['Push rate', (r) => pct(r.push_rate)],
      ['Sent to closers', (r) => num(r.closer_calls)],
      ['Closes', (r) => num(r.closer_closes)],
    ],
  },
}

function CallsTable({ calls, names, team, back }: {
  calls: Row[] | null; names: Map<string, string>; team: Team; back: string
}) {
  const dmIds = new Set(team.dm.map((p) => p.id))
  if (!calls?.length) return <p className="muted">No calls in this range.</p>
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Prospect</th>
            <th>Source</th>
            <th>Closer</th>
            <th>Outcome</th>
            <th>Cash</th>
            <th>Triager</th>
            <th>Phone setter</th>
            <th>DM setter</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.id}>
              <td className="nowrap">{prettyDate(c.report_date)}</td>
              <td>{c.prospect_name}</td>
              <td>{c.source?.name ?? <span className="muted">No source</span>}</td>
              <td>{names.get(c.closer_id)}</td>
              <td>
                <span className={`tag ${c.outcome ?? 'pending'}`}>{outcomeLabel(c.outcome)}</span>
              </td>
              <td>{c.cash_collected != null ? money(c.cash_collected) : ''}</td>
              {(['triager', 'phone', 'dm'] as const).map((slot) => (
                <td key={slot}>
                  <AttributionForm callId={c.id} slot={slot} personId={fromStored(c as any, dmIds)[slot]} people={team[slot]} back={back} /> {/* eslint-disable-line @typescript-eslint/no-explicit-any */}
                </td>
              ))}
              <td className="small">{c.notes}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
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
    ? { data: { id: null, name: 'Unassigned calls', roles: ['unassigned'], active: true } }
    : await supabase.from('reps').select('id, name, roles, active').eq('id', id).maybeSingle()
  if (!person) notFound()
  const roles = (person.roles as string[]).filter((r) => r in SUMMARY)
  if (!roles.length) notFound()

  const { data: everyone } = await supabase.from('reps').select('id, name, roles').order('name')
  const names = new Map((everyone ?? []).map((r: Row) => [r.id, r.name]))
  const all = (everyone ?? []) as { id: string; name: string; roles: string[] }[]
  const team: Team = {
    phone: all.filter((r) => r.roles.includes('setter') && !isDm(r.roles)),
    dm: all.filter((r) => isDm(r.roles)),
    triager: all.filter((r) => r.roles.includes('triager')),
  }

  // 7-day and 30-day views for each of the person's roles
  const windows = await Promise.all(
    roles.map(async (role) => {
      const s = SUMMARY[role]
      const [{ data: d7 }, { data: d30 }] = await Promise.all([
        supabase.rpc(s.fn, { p_from: addDays(today, -6), p_to: today }),
        supabase.rpc(s.fn, { p_from: addDays(today, -29), p_to: today }),
      ])
      const pick = (rows: Row[] | null) => (rows ?? []).find((r) => r[s.idKey] === person.id)
      return { role, s, rows: [{ label: 'Last 7 days', row: pick(d7) }, { label: 'Last 30 days', row: pick(d30) }] }
    }),
  )

  const rangeParams: Record<string, string> =
    range.key === 'custom' ? { range: 'custom', from: range.from, to: range.to } : { range: range.key }
  const back = `/dashboard/rep/${id}?${new URLSearchParams(rangeParams)}`

  const callsWhere = async (col: 'closer_id' | 'setter_id' | 'triager_id', value: string | null) => {
    let query = supabase
      .from('closer_calls')
      .select('id, report_date, prospect_name, closer_id, setter_id, dm_setter_id, triager_id, outcome, cash_collected, notes, submitted_at, source:lead_sources(name)')
      .gte('report_date', range.from)
      .lte('report_date', range.to)
      .order('report_date', { ascending: false })
      .order('submitted_at', { ascending: false })
    // Nobody credited means no triager either. A DM setter may be in the second setter slot.
    if (!value) query = query.is('setter_id', null).is('triager_id', null)
    else query = col === 'setter_id' ? query.or(`setter_id.eq.${value},dm_setter_id.eq.${value}`) : query.eq(col, value)
    return (await query).data as Row[] | null
  }
  const eodsFor = async (table: string, col: string, select: string) =>
    (
      await supabase
        .from(table)
        .select(select)
        .eq(col, person.id)
        .gte('report_date', range.from)
        .lte('report_date', range.to)
        .order('report_date', { ascending: false })
    ).data as Row[] | null

  const sections: React.ReactNode[] = []
  for (const role of roles) {
    if (role === 'unassigned') {
      sections.push(
        <section key={role}>
          <h2>Calls with nobody credited</h2>
          <CallsTable calls={await callsWhere('setter_id', null)} names={names} team={team} back={back} />
        </section>,
      )
    }
    if (role === 'setter') {
      const eods = await eodsFor('setter_eod', 'rep_id', 'report_date, dials, sets_booked, notes, updated_at')
      sections.push(
        <section key={role}>
          <h2>Setter EODs</h2>
          {eods?.length ? (
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Dials</th>
                  <th>Sets</th>
                  <th>Notes</th>
                  <th>Last saved</th>
                </tr>
              </thead>
              <tbody>
                {eods.map((e) => (
                  <tr key={e.report_date}>
                    <td>{prettyDate(e.report_date)}</td>
                    <td>{num(e.dials)}</td>
                    <td>{num(e.sets_booked)}</td>
                    <td className="eod-note">{e.notes}</td>
                    <td>{time(e.updated_at, settings.time_zone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No setter EODs in this range.</p>
          )}
          <h2>Calls closers attributed to {person.name} as setter</h2>
          <CallsTable calls={await callsWhere('setter_id', person.id)} names={names} team={team} back={back} />
        </section>,
      )
    }
    if (role === 'triager') {
      const eods = await eodsFor('triager_eod', 'rep_id', 'report_date, calls_on_calendar, calls_held, pushed_to_closer, dq')
      sections.push(
        <section key={role}>
          <h2>Triager EODs</h2>
          {eods?.length ? (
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
                {eods.map((e) => (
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
          ) : (
            <p className="muted">No triager EODs in this range.</p>
          )}
          <h2>Prospects {person.name} sent to closers</h2>
          <CallsTable calls={await callsWhere('triager_id', person.id)} names={names} team={team} back={back} />
        </section>,
      )
    }
    if (role === 'closer') {
      sections.push(
        <section key={role}>
          <CloserEods supabase={supabase} from={range.from} to={range.to} closer={person.id} timeZone={settings.time_zone} />
          <h2>Calls {person.name} logged as closer</h2>
          <CallsTable calls={await callsWhere('closer_id', person.id)} names={names} team={team} back={back} />
        </section>,
      )
    }
  }

  return (
    <>
      <Nav rep={me} active="/dashboard" />
      <main className="wide">
        <p>
          <Link href={`/dashboard?${new URLSearchParams(rangeParams)}`}>← Dashboard</Link>
        </p>
        <h1>
          {person.name}
          {roles
            .filter((r) => r !== 'unassigned')
            .map((r) => (
              <span key={r} className="tag">
                {roleLabel(r)}
              </span>
            ))}
          {!person.active && <span className="tag">inactive</span>}
        </h1>
        <Flash ok={sp.ok} error={sp.error} />
        {windows.map((w) => (
          <div key={w.role}>
            {windows.length > 1 && <h3>{w.s.title}</h3>}
            <div className="windows">
              {w.rows.map((x) => (
                <div key={x.label} className="card">
                  <h3>{x.label}</h3>
                  <dl>
                    {w.s.stats.map(([label, fmt]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{x.row ? fmt(x.row) : '–'}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          </div>
        ))}
        <RangeFilter path={`/dashboard/rep/${id}`} range={range} />
        {sections}
        <p className="muted small">Managers can correct who brought in any call here. Picking a triager takes the phone setter off, and the other way round; each change is kept in the edit history.</p>
      </main>
    </>
  )
}
