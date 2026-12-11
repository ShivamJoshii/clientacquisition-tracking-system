import Link from 'next/link'
import { getToday, requireRep } from '@/lib/auth'
import { addDays, isDate, prettyDate } from '@/lib/dates'
import { intentLabel } from '@/lib/leads'
import { outcomeLabel } from '@/lib/outcomes'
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
      'id, name, intent, finances, notes, booked_on, call_date, booked_role, booked_by, closer_id, source_id, ' +
        'source:lead_sources(name), booker:reps!leads_booked_by_fkey(name), closer:reps!leads_closer_id_fkey(name), ' +
        'calls:closer_calls(id, report_date, outcome, quality, follow_up_of, reason:dq_reasons(name))',
    )
    .gte('booked_on', from)
    .lte('booked_on', to)
    .order('booked_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500)
  if (sp.source) query = query.eq('source_id', sp.source)
  if (sp.booker) query = query.eq('booked_by', sp.booker)
  if (sp.closer) query = query.eq('closer_id', sp.closer)
  if (search) query = query.ilike('name', `%${search.replace(/[%_\\]/g, '\\$&')}%`)

  const [{ data, error }, { data: sources }, { data: reps }, { data: bySource }] = await Promise.all([
    query,
    supabase.from('lead_sources').select('id, name').order('sort').order('name'),
    supabase.from('reps').select('id, name, roles').order('name'),
    supabase.rpc('perf_sources', { p_from: from, p_to: to }),
  ])
  const rate = (a: number, b: number) => (Number(b) > 0 ? pct(Number(a) / Number(b)) : '–')
  const leads = (data ?? []) as Row[]
  const bookers = (reps ?? []).filter((r: Row) => r.roles.includes('setter') || r.roles.includes('triager'))
  const closers = (reps ?? []).filter((r: Row) => r.roles.includes('closer'))
  // The latest call on the lead tells where it stands.
  const latest = (l: Row) =>
    [...(l.calls ?? [])].sort((a: Row, b: Row) => (a.report_date < b.report_date ? 1 : -1))[0] as Row | undefined

  return (
    <>
      <Nav rep={rep} active="/leads" />
      <main className="wide">
        <h1>
          Leads <span className="tag">{leads.length}</span>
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
            Source
            <select name="source" defaultValue={sp.source ?? ''}>
              <option value="">All sources</option>
              {(sources ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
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
        {error && <p className="flash err">{error.message}</p>}
        {(bySource ?? []).length > 0 && (
          <>
            <h2>By source · leads booked {prettyDate(from)} to {prettyDate(to)}</h2>
            <div className="scroll sources">
              <table>
                <thead>
                  <tr><th>Source</th><th>Leads</th><th>Reported</th><th>Show rate</th><th>DQ rate</th><th>Closes</th><th>Close rate</th><th>Cash</th></tr>
                </thead>
                <tbody>
                  {(bySource as Row[]).map((s) => (
                    <tr key={s.source_id}>
                      <td>{s.source_name}</td>
                      <td>{num(s.leads)}</td>
                      <td>{num(s.reported)}</td>
                      <td>{rate(s.showed, s.reported)}</td>
                      <td>{rate(s.dqs, s.reported)}</td>
                      <td>{num(s.closes)}</td>
                      <td>{rate(s.closes, s.showed)}</td>
                      <td>{money(s.cash)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h2>All leads</h2>
          </>
        )}
        {leads.length === 0 ? (
          <p className="muted">No leads match. Setters and triagers add them on their EOD screens.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Lead</th>
                  <th>Source</th>
                  <th>Intent</th>
                  <th>Finances</th>
                  <th>Booked by</th>
                  <th>Booked</th>
                  <th>Closer</th>
                  <th>Call</th>
                  <th>Outcome</th>
                  <th>Quality</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => {
                  const c = latest(l)
                  return (
                    <tr key={l.id}>
                      <td>
                        <strong>{l.name}</strong>
                        {l.notes && <div className="small muted">{l.notes}</div>}
                      </td>
                      <td>{l.source?.name}</td>
                      <td><span className={`tag intent-${l.intent}`}>{intentLabel(l.intent)}</span></td>
                      <td>{l.finances}</td>
                      <td>
                        <Link href={`/dashboard/rep/${l.booked_by}`}>{l.booker?.name}</Link>{' '}
                        <span className="small muted cap">{l.booked_role}</span>
                      </td>
                      <td className="nowrap">{prettyDate(l.booked_on)}</td>
                      <td><Link href={`/dashboard/rep/${l.closer_id}`}>{l.closer?.name}</Link></td>
                      <td className="nowrap">{prettyDate(c?.report_date ?? l.call_date)}</td>
                      <td>
                        <span className={`tag ${c?.outcome ?? 'pending'}`}>{outcomeLabel(c?.outcome ?? null)}</span>
                        {c?.reason?.name && <div className="small muted">{c.reason.name}</div>}
                      </td>
                      <td>{c?.quality ? `${c.quality}/5` : '–'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {leads.length === 500 && <p className="muted small">Showing the latest 500. Narrow the dates to see the rest.</p>}
      </main>
    </>
  )
}
