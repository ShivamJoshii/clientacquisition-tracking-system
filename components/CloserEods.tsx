import type { SupabaseClient } from '@supabase/supabase-js'
import { prettyDate } from '@/lib/dates'
import { money, num, time } from '@/lib/format'
import { COMPLETED_OUTCOMES, OUTCOMES } from '@/lib/outcomes'
import { allRows } from '@/lib/rows'

type Call = { closer_id: string; report_date: string; outcome: string | null; cash_collected: number | null; closer: { name: string } | null }
type Eod = { closer_id: string; report_date: string; confirmed_at: string; cash_collected: number | null; notes: string | null; closer: { name: string } | null }
type Day = { name: string; date: string; calls: Call[]; eod?: Eod }

// A closer's end of day, one row per day: counted from their calls, with the cash and note they
// added when they confirmed it. A day with calls that was never confirmed is listed too.
export default async function CloserEods({ supabase, from, to, closer, timeZone }: {
  supabase: SupabaseClient; from: string; to: string; closer?: string | null; timeZone: string
}) {
  const [calls, eods] = await Promise.all([
    allRows<Call>((a, b) => {
      let q = supabase.from('closer_calls')
        .select('closer_id, report_date, outcome, cash_collected, closer:reps!closer_calls_closer_id_fkey(name)')
        .gte('report_date', from).lte('report_date', to)
      if (closer) q = q.eq('closer_id', closer)
      return q.order('id').range(a, b)
    }),
    allRows<Eod>((a, b) => {
      let q = supabase.from('closer_eod')
        .select('closer_id, report_date, confirmed_at, cash_collected, notes, closer:reps!closer_eod_closer_id_fkey(name)')
        .gte('report_date', from).lte('report_date', to)
      if (closer) q = q.eq('closer_id', closer)
      return q.order('report_date').order('closer_id').range(a, b)
    }),
  ])
  const days = new Map<string, Day>()
  const at = (r: Call | Eod) => {
    const key = `${r.report_date}-${r.closer_id}`
    if (!days.has(key)) days.set(key, { name: r.closer?.name ?? '', date: r.report_date, calls: [] })
    return days.get(key)!
  }
  for (const c of calls.rows) at(c).calls.push(c)
  for (const e of eods.rows) at(e).eod = e
  const rows = [...days.values()].sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name))
  const error = calls.error ?? eods.error
  return (
    <section id="closer-eods">
      <h2>Closer EODs <span className="tag">{rows.filter((r) => r.eod).length} confirmed</span></h2>
      {error && <p className="flash err">{error}</p>}
      {rows.length === 0 ? (
        <p className="muted">No closer EODs or calls in this period.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                {!closer && <th>Closer</th>}
                <th>EOD</th>
                <th>Cash on calls</th>
                <th>Other cash</th>
                <th>Notes</th>
                <th>Calls</th>
                <th>Showed</th>
                {OUTCOMES.map((o) => <th key={o.value}>{o.label}</th>)}
                <th>No result yet</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const n = (o: string | null) => r.calls.filter((c) => c.outcome === o).length
                return (
                  <tr key={`${r.date}-${r.name}`} data-eod={`${r.name} ${r.date}`}>
                    <td className="nowrap">{prettyDate(r.date)}</td>
                    {!closer && <td>{r.name}</td>}
                    <td className="nowrap">
                      {r.eod
                        ? <span className="tag submitted" title={`Confirmed ${time(r.eod.confirmed_at, timeZone)}`}>Confirmed</span>
                        : <span className="tag pending">Not confirmed</span>}
                    </td>
                    <td>{money(r.calls.reduce((s, c) => s + Number(c.cash_collected ?? 0), 0))}</td>
                    <td>{r.eod?.cash_collected != null ? money(r.eod.cash_collected) : '–'}</td>
                    <td className="eod-note small">{r.eod?.notes}</td>
                    <td>{num(r.calls.length)}</td>
                    <td>{num(r.calls.filter((c) => c.outcome && COMPLETED_OUTCOMES.includes(c.outcome)).length)}</td>
                    {OUTCOMES.map((o) => <td key={o.value}>{num(n(o.value))}</td>)}
                    <td>{num(n(null))}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Counted from each closer&apos;s calls. Other cash is money they collected outside a call; it is not part of the cash totals.</p>
    </section>
  )
}
