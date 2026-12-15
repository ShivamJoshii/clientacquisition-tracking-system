import Link from 'next/link'
import { getToday, requireRep, type Role } from '@/lib/auth'
import { addDays, isDate, prettyDate, startOfMonth, startOfWeek } from '@/lib/dates'
import { money, num, pct } from '@/lib/format'
import Nav from '@/components/Nav'
import BarChart from '@/components/BarChart'

type Day = Record<string, number> & { day: string }
type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const PERIODS = [
  { key: '7', label: 'Last 7 days', days: 7 },
  { key: '30', label: 'Last 30 days', days: 30 },
  { key: '90', label: 'Last 90 days', days: 90 },
] as const

const sum = (rows: Day[], k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0)
const rate = (a: number, b: number) => (b > 0 ? a / b : null)

// Groups days into bars: days up to a month, weeks up to four months, months beyond.
function buckets(rows: Day[], by: 'day' | 'week' | 'month') {
  const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const groups = new Map<string, Day[]>()
  for (const r of rows) {
    const key = by === 'day' ? r.day : by === 'week' ? startOfWeek(r.day) : startOfMonth(r.day)
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  return [...groups.entries()].map(([key, days]) => ({
    days,
    label: by === 'month' ? new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }) : short(key),
    hint: by === 'day' ? prettyDate(key) : by === 'week' ? `Week of ${short(key)}` : new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  }))
}

function Stat({ label, value, team, note }: { label: string; value: string; team?: string; note?: string }) {
  return (
    <div className="tile">
      <span>{label}</span>
      <strong>{value}</strong>
      {team !== undefined && <span className="small">Team: {team}</span>}
      {note && <span className="small">{note}</span>}
    </div>
  )
}

const withExtra = (days: Row[] | null, extra: Row[] | null, prefix: string) => {
  const byDay = new Map((extra ?? []).map((f: Row) => [f.day, f]))
  return (days ?? []).map((d: Row) => {
    const f = byDay.get(d.day) ?? {}
    return { ...d, ...Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'day').map(([k, v]) => [`${prefix}${k}`, v])) }
  })
}
const hours = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`)
const quality = (s: number, n: number) => (n > 0 ? (s / n).toFixed(1) : '–')
type Total = (k: string) => number

// Side-by-side columns when several people are picked: one table per role.
const COMPARE: { role: Role; title: string; cols: [string, (t: Total) => string][]; charts: [string, string, boolean?][] }[] = [
  {
    role: 'setter', title: 'Setters',
    cols: [
      ['Dials', (t) => num(t('dials'))],
      ['Talk time', (t) => hours(t('f_talk_minutes'))],
      ['Connect rate', (t) => pct(rate(t('pickups'), t('dials_tracked')))],
      ['Conversation rate', (t) => pct(rate(t('f_conversations'), t('f_connects')))],
      ['Qualified rate', (t) => pct(rate(t('f_qualified'), t('f_conversations')))],
      ['Sets', (t) => num(t('sets_booked'))],
      ['Show rate', (t) => pct(rate(t('s_showed'), t('s_reported')))],
      ['DQ rate', (t) => pct(rate(t('s_dq'), t('s_reported')))],
      ['Closes', (t) => num(t('s_closed'))],
      ['Lead quality', (t) => quality(t('s_quality_sum'), t('s_rated'))],
    ],
    charts: [['Dials', 'dials'], ['Sets', 'sets_booked']],
  },
  {
    role: 'dm_setter', title: 'DM setters',
    cols: [
      ['New messages', (t) => num(t('m_new_messages'))],
      ['Follow ups', (t) => num(t('m_follow_ups'))],
      ['Quality conversations', (t) => num(t('m_quality_convos'))],
      ['Links sent', (t) => num(t('m_links_sent'))],
      ['Calls booked', (t) => num(t('m_calls_booked'))],
      ['Link to booking', (t) => pct(rate(t('m_calls_booked'), t('m_links_sent')))],
      ['Show rate', (t) => pct(rate(t('s_showed'), t('s_reported')))],
      ['Closes', (t) => num(t('s_closed'))],
    ],
    charts: [['New messages', 'm_new_messages'], ['Calls booked', 'm_calls_booked']],
  },
  {
    role: 'triager', title: 'Triagers',
    cols: [
      ['On calendar', (t) => num(t('t_on_calendar'))],
      ['No-show rate', (t) => pct(rate(t('t_on_calendar') - t('t_held'), t('t_on_calendar')))],
      ['DQ rate on own calls', (t) => pct(rate(t('t_dq'), t('t_held')))],
      ['Pushed to closers', (t) => num(t('t_pushed'))],
      ["Pushed leads the closer DQ'd", (t) => pct(rate(t('g_dq'), t('g_reported')))],
      ['Show rate with closer', (t) => pct(rate(t('g_showed'), t('g_reported')))],
      ['Closes', (t) => num(t('g_closed'))],
      ['Lead quality', (t) => quality(t('g_quality_sum'), t('g_rated'))],
    ],
    charts: [['Calls held', 't_held'], ['Pushed to closers', 't_pushed']],
  },
  {
    role: 'closer', title: 'Closers',
    cols: [
      ['Calls reported', (t) => num(t('c_reported'))],
      ['Show rate', (t) => pct(rate(t('c_showed'), t('c_reported')))],
      ['Close rate', (t) => pct(rate(t('c_closed'), t('c_showed')))],
      ['DQ rate', (t) => pct(rate(t('c_dq'), t('c_reported')))],
      ['Closes', (t) => num(t('c_closed'))],
      ['Cash collected', (t) => money(t('c_cash'))],
    ],
    charts: [['Closes', 'c_closed'], ['Cash collected', 'c_cash', true]],
  },
]

export default async function Performance({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const raw = await searchParams
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])) as Record<string, string>
  const picked = ([] as string[]).concat(raw.rep ?? [])
  const { supabase, rep: me } = await requireRep()
  const isManager = me.roles.includes('manager')
  const today = await getToday()

  const { data: people } = isManager
    ? await supabase.from('reps').select('id, name, roles, active').order('name')
    : { data: null }
  const reporting = (people ?? []).filter((p: Row) => p.roles.some((r: Role) => r !== 'manager'))
  // A manager can tick several people; up to 8 are compared side by side.
  const chosen: Row[] = isManager ? reporting.filter((p: Row) => picked.includes(p.id)).slice(0, 8) : []
  const person: Row | undefined = isManager
    ? (chosen[0] ?? (me.roles.some((r) => r !== 'manager') ? me : reporting[0]))
    : me
  const shown: Row[] = chosen.length > 1 ? chosen : person ? [person] : []

  const period = PERIODS.find((p) => p.key === sp.period)
  const custom = sp.period === 'custom' && isDate(sp.from) && isDate(sp.to) && sp.from <= sp.to
  const from = custom ? sp.from : addDays(today, -((period ?? PERIODS[1]).days - 1))
  const to = custom ? sp.to : today
  const periodKey = custom ? 'custom' : (period ?? PERIODS[1]).key
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1
  const by = span <= 31 ? 'day' : span <= 120 ? 'week' : 'month'
  const link = (p: Record<string, string>) => {
    const q = new URLSearchParams(p)
    if (isManager) for (const x of shown) q.append('rep', x.id)
    return `/performance?${q}`
  }

  if (!person) {
    return (
      <>
        <Nav rep={me} active="/performance" />
        <main className="wide">
          <h1>Performance</h1>
          <p className="muted">Add setters, triagers or closers on Admin to see their performance here.</p>
        </main>
      </>
    )
  }
  const roles: Role[] = person.roles
  // Setter funnel numbers ride along on each day with an f_ prefix, DM setter numbers with m_.
  const load = async (id: string | null) => {
    const args = { p_rep: id, p_from: from, p_to: to }
    const [{ data: daily, error }, { data: funnel }, { data: dm }] = await Promise.all([
      supabase.rpc('perf_daily', args),
      supabase.rpc('perf_setter_funnel', args),
      supabase.rpc('perf_dm_daily', args),
    ])
    return { rows: withExtra(withExtra(daily, funnel, 'f_'), dm, 'm_') as Day[], error }
  }
  const [team, senders, ...loaded] = await Promise.all([
    load(null),
    shown.length === 1 && roles.includes('closer')
      ? supabase.rpc('perf_senders', { p_rep: person.id, p_from: from, p_to: to }).then((r) => r.data as Row[] | null)
      : Promise.resolve([] as Row[]),
    ...shown.map((x) => load(x.id)),
  ])
  const error = loaded.find((l) => l.error)?.error ?? team.error
  const rows = loaded[0].rows
  const all = team.rows
  const groups = buckets(rows, by)
  const series = (k: string) => groups.map((g) => ({ label: g.label, hint: g.hint, value: sum(g.days, k) }))
  const t = (k: string) => sum(rows, k)
  const a = (k: string) => sum(all, k)
  const comparing = shown.length > 1

  return (
    <>
      <Nav rep={me} active="/performance" />
      <main className="wide">
        <h1>{!isManager ? 'My performance' : comparing ? `Comparing ${shown.length} people` : person.name}</h1>
        <div className="filters">
          <div className="pills">
            {PERIODS.map((p) => (
              <Link key={p.key} href={link({ period: p.key })} className={`pill ${periodKey === p.key ? 'on' : ''}`}>{p.label}</Link>
            ))}
          </div>
          <form className="custom" method="get">
            {isManager && (
              <details className="people" data-menu>
                <summary aria-label="People">
                  {comparing ? `${shown.length} people` : person.name}
                </summary>
                <div className="menu">
                  <span className="small muted">Tick one person, or several to compare.</span>
                  {reporting.map((p: Row) => (
                    <label key={p.id} className="tick">
                      <input type="checkbox" name="rep" value={p.id} defaultChecked={shown.some((x) => x.id === p.id)} />
                      <span>{p.name}{p.active ? '' : ' (inactive)'}</span>
                    </label>
                  ))}
                </div>
              </details>
            )}
            <input type="hidden" name="period" value="custom" />
            <input type="date" name="from" defaultValue={from} max={today} aria-label="From" />
            <input type="date" name="to" defaultValue={to} max={today} aria-label="To" />
            <button className="small-btn">Show</button>
          </form>
        </div>
        <p className="muted small">
          {prettyDate(from)} to {prettyDate(to)} · bars are per {by} · Team shows the same number for everyone combined.
        </p>
        {error && <p className="flash err">{error.message}</p>}

        {comparing && COMPARE.filter((c) => shown.some((x) => x.roles.includes(c.role))).map((c) => {
          const members = shown.map((x, i) => ({ x, t: ((k: string) => sum(loaded[i].rows, k)) as Total })).filter((m) => m.x.roles.includes(c.role))
          return (
            <section key={c.role} className="compare">
              <h2>{c.title}</h2>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Person</th>
                      {c.cols.map(([label]) => <th key={label}>{label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((m) => (
                      <tr key={m.x.id}>
                        <td><Link href={`/performance?${new URLSearchParams({ rep: m.x.id, period: periodKey, ...(custom ? { from, to } : {}) })}`}>{m.x.name}</Link></td>
                        {c.cols.map(([label, f]) => <td key={label}>{f(m.t)}</td>)}
                      </tr>
                    ))}
                    <tr className="unassigned">
                      <td>Whole team</td>
                      {c.cols.map(([label, f]) => <td key={label}>{f(a)}</td>)}
                    </tr>
                  </tbody>
                </table>
              </div>
              {members.length > 1 && (
                <div className="charts">
                  {c.charts.map(([title, key, isMoney]) => (
                    <BarChart key={key} title={`${title} by person`} format={isMoney ? money : undefined}
                      points={members.map((m) => ({ label: String(m.x.name).split(' ')[0], hint: m.x.name, value: m.t(key) }))} />
                  ))}
                </div>
              )}
            </section>
          )
        })}

        {!comparing && roles.includes('setter') && (
          <section>
            <h2>As a setter</h2>
            <div className="tiles">
              <Stat label="Dials" value={num(t('dials'))} />
              <Stat label="Talk time" value={hours(t('f_talk_minutes'))} />
              <Stat label="Connect rate" value={pct(rate(t('pickups'), t('dials_tracked')))} team={pct(rate(a('pickups'), a('dials_tracked')))} note="of dials" />
              <Stat label="Conversation rate" value={pct(rate(t('f_conversations'), t('f_connects')))} team={pct(rate(a('f_conversations'), a('f_connects')))} note="of connects" />
              <Stat label="Qualified rate" value={pct(rate(t('f_qualified'), t('f_conversations')))} team={pct(rate(a('f_qualified'), a('f_conversations')))} note={`${num(t('f_qualified'))} qualified, ${num(t('f_disqualified'))} disqualified`} />
              <Stat label="Sets" value={num(t('sets_booked'))} note={t('f_sets_reported') !== t('sets_booked') ? `${num(t('f_sets_reported'))} reported on EODs` : 'each with a lead'} />
              <Stat label="Show rate" value={pct(rate(t('s_showed'), t('s_reported')))} team={pct(rate(a('s_showed'), a('s_reported')))} note="of calls sent" />
              <Stat label="DQ rate" value={pct(rate(t('s_dq'), t('s_reported')))} team={pct(rate(a('s_dq'), a('s_reported')))} note={`${num(t('s_dq'))} sent to closers`} />
              <Stat label="Closes" value={num(t('s_closed'))} />
              <Stat label="Lead quality" value={quality(t('s_quality_sum'), t('s_rated'))} team={quality(a('s_quality_sum'), a('s_rated'))} note="closer rating, 1 to 5" />
            </div>
            <div className="charts">
              <BarChart title="Dials" points={series('dials')} />
              <BarChart title="Talk time (minutes)" points={series('f_talk_minutes')} />
              <BarChart title="Connects" points={series('pickups')} />
              <BarChart title="Conversations" points={series('f_conversations')} />
              <BarChart title="Qualified conversations" points={series('quality_convos')} />
              <BarChart title="Disqualified conversations" points={series('f_disqualified')} />
              <BarChart title="Sets" points={series('sets_booked')} />
              <BarChart title="DQs sent to closers" points={series('s_dq')} empty="No DQs on the calls sent in this period." />
            </div>
          </section>
        )}

        {!comparing && roles.includes('dm_setter') && (
          <section>
            <h2>As a DM setter</h2>
            <div className="tiles">
              <Stat label="New messages" value={num(t('m_new_messages'))} />
              <Stat label="Follow ups" value={num(t('m_follow_ups'))} />
              <Stat label="Quality conversations" value={num(t('m_quality_convos'))} />
              <Stat label="Booking links sent" value={num(t('m_links_sent'))} />
              <Stat label="Calls booked" value={num(t('m_calls_booked'))} note={t('m_calls_reported') !== t('m_calls_booked') ? `${num(t('m_calls_reported'))} reported on EODs` : 'each with a lead'} />
              <Stat label="Show rate" value={pct(rate(t('s_showed'), t('s_reported')))} note="of calls sent" />
              <Stat label="Closes" value={num(t('s_closed'))} />
              <Stat label="Link to booking rate" value={pct(rate(t('m_calls_booked'), t('m_links_sent')))} team={pct(rate(a('m_calls_booked'), a('m_links_sent')))} note="of links sent" />
            </div>
            <div className="charts">
              <BarChart title="New messages" points={series('m_new_messages')} />
              <BarChart title="Follow ups" points={series('m_follow_ups')} />
              <BarChart title="Quality conversations" points={series('m_quality_convos')} />
              <BarChart title="Booking links sent" points={series('m_links_sent')} />
              <BarChart title="Calls booked" points={series('m_calls_booked')} />
            </div>
          </section>
        )}

        {!comparing && roles.includes('triager') && (
          <section>
            <h2>As a triager</h2>
            <div className="tiles">
              <Stat label="Calls on calendar" value={num(t('t_on_calendar'))} />
              <Stat label="No-show rate" value={pct(rate(t('t_on_calendar') - t('t_held'), t('t_on_calendar')))} team={pct(rate(a('t_on_calendar') - a('t_held'), a('t_on_calendar')))} />
              <Stat label="DQ rate on own calls" value={pct(rate(t('t_dq'), t('t_held')))} team={pct(rate(a('t_dq'), a('t_held')))} note="of calls held" />
              <Stat label="Pushed to closers" value={num(t('t_pushed'))} />
              <Stat label="Pushed leads the closer DQ'd" value={pct(rate(t('g_dq'), t('g_reported')))} team={pct(rate(a('g_dq'), a('g_reported')))} note={`${num(t('g_dq'))} of ${num(t('g_reported'))} reported`} />
              <Stat label="Show rate with closer" value={pct(rate(t('g_showed'), t('g_reported')))} team={pct(rate(a('g_showed'), a('g_reported')))} />
              <Stat label="Closes" value={num(t('g_closed'))} />
              <Stat label="Lead quality" value={quality(t('g_quality_sum'), t('g_rated'))} team={quality(a('g_quality_sum'), a('g_rated'))} note="closer rating, 1 to 5" />
            </div>
            <div className="charts">
              <BarChart title="Calls held" points={series('t_held')} />
              <BarChart title="Pushed to closers" points={series('t_pushed')} />
              <BarChart title="DQs on own calls" points={series('t_dq')} empty="No DQs in this period." />
              <BarChart title="Pushed leads the closer DQ'd" points={series('g_dq')} empty="No closer DQs on pushed leads in this period." />
            </div>
          </section>
        )}

        {!comparing && roles.includes('closer') && (
          <section>
            <h2>As a closer</h2>
            <div className="tiles">
              <Stat label="Calls reported" value={num(t('c_reported'))} note={t('c_pending') ? `${num(t('c_pending'))} still pending` : undefined} />
              <Stat label="Show rate" value={pct(rate(t('c_showed'), t('c_reported')))} team={pct(rate(a('c_showed'), a('c_reported')))} />
              <Stat label="Close rate" value={pct(rate(t('c_closed'), t('c_showed')))} team={pct(rate(a('c_closed'), a('c_showed')))} note="of calls that happened" />
              <Stat label="DQ rate" value={pct(rate(t('c_dq'), t('c_reported')))} team={pct(rate(a('c_dq'), a('c_reported')))} note={`${num(t('c_dq'))} received`} />
              <Stat label="Cash collected" value={money(t('c_cash'))} />
            </div>
            <div className="charts">
              <BarChart title="Calls taken" points={series('c_showed')} />
              <BarChart title="Closes" points={series('c_closed')} empty="No closes in this period." />
              <BarChart title="Cash collected" points={series('c_cash')} format={money} empty="No cash collected in this period." />
              <BarChart title="DQs received" points={series('c_dq')} empty="No DQs in this period." />
            </div>
            <h3>Who sent these calls</h3>
            {(senders ?? []).length === 0 ? (
              <p className="muted">No reported calls with a setter or triager in this period.</p>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr><th>Sent by</th><th>Role</th><th>Calls</th><th>Showed</th><th>DQs</th><th>DQ rate</th><th>Closes</th><th>Avg quality</th></tr>
                  </thead>
                  <tbody>
                    {(senders as Row[]).map((s) => (
                      <tr key={`${s.sender_id}-${s.sender_role}`}>
                        <td>{isManager ? <Link href={`/performance?rep=${s.sender_id}&period=${periodKey}`}>{s.sender_name}</Link> : s.sender_name}</td>
                        <td className="cap">{s.sender_role}</td>
                        <td>{num(s.calls)}</td>
                        <td>{num(s.showed)}</td>
                        <td>{num(s.dqs)}</td>
                        <td>{pct(rate(Number(s.dqs), Number(s.calls)))}</td>
                        <td>{num(s.closes)}</td>
                        <td>{s.avg_quality ?? '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </>
  )
}
