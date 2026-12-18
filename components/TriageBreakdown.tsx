import Link from 'next/link'
import { num, pct } from '@/lib/format'
import { TRIAGE_OUTCOMES } from '@/lib/triage'

type Row = { triager_id: string; outcome: string; triager: { name: string } | null; source: { name: string } | null }

// Manager view of the triage calls in the chosen dates: what happened on them, per triager
// and per source. Counted straight from the calls triagers log.
export default async function TriageBreakdown({ supabase, from, to }: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any; from: string; to: string
}) {
  const { data } = await supabase
    .from('triage_calls')
    .select('triager_id, outcome, triager:reps!triage_calls_triager_id_fkey(name), source:lead_sources(name)')
    .gte('report_date', from).lte('report_date', to).limit(5000)
  const calls = (data ?? []) as Row[]
  const group = (key: (c: Row) => string, label: (c: Row) => string) => {
    const m = new Map<string, { key: string; label: string; total: number; by: Record<string, number> }>()
    for (const c of calls) {
      const k = key(c)
      const g = m.get(k) ?? { key: k, label: label(c), total: 0, by: {} }
      g.total++
      g.by[c.outcome] = (g.by[c.outcome] ?? 0) + 1
      m.set(k, g)
    }
    return [...m.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
  }
  const table = (id: string, head: string, rows: ReturnType<typeof group>, link: boolean) => (
    <div className="scroll">
      <table id={id}>
        <thead>
          <tr>
            <th>{head}</th>
            <th>Calls</th>
            {TRIAGE_OUTCOMES.map((o) => <th key={o.value}>{o.label}</th>)}
            <th>Show rate</th>
            <th>Pushed of held</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const held = r.total - (r.by.no_show ?? 0)
            return (
              <tr key={r.key} data-row={r.label}>
                <td>{link ? <Link href={`/dashboard/rep/${r.key}`}>{r.label}</Link> : r.label}</td>
                <td>{num(r.total)}</td>
                {TRIAGE_OUTCOMES.map((o) => <td key={o.value} data-outcome={o.value}>{num(r.by[o.value] ?? 0)}</td>)}
                <td>{r.total ? pct(held / r.total) : '–'}</td>
                <td>{held ? pct((r.by.pushed ?? 0) / held) : '–'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
  return (
    <section id="triage-calls" data-calls={calls.length}>
      <h2>Triage call outcomes <span className="tag">{calls.length}</span></h2>
      {calls.length === 0 ? (
        <p className="muted">No triage calls logged in these dates. Triagers add one entry per call on My triage calls.</p>
      ) : (
        <>
          <p className="muted small">Every triage call logged in these dates. Show rate = calls that were not a no show. Each call is also listed on <Link href={`/leads?from=${from}&to=${to}`}>Leads</Link>.</p>
          {table('triage-by-triager', 'Triager', group((c) => c.triager_id, (c) => c.triager?.name ?? ''), true)}
          <h3>By source</h3>
          {table('triage-by-source', 'Source', group((c) => c.source?.name ?? 'Other', (c) => c.source?.name ?? 'Other'), false)}
        </>
      )}
    </section>
  )
}
