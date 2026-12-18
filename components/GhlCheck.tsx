import Link from 'next/link'
import { prettyDate } from '@/lib/dates'

// Manager view of "Did you update the disposition in GHL?": the answers that were "Not yet"
// in the chosen dates. Rows saved before the question existed have no answer and are left out.
export default async function GhlCheck({ supabase, from, to, kind }: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any; from: string; to: string; kind: 'closer' | 'triager'
}) {
  let rows: { key: string; who: string; what: string; href?: string }[] = []
  let answered = 0
  if (kind === 'closer') {
    const { data } = await supabase
      .from('closer_calls')
      .select('id, prospect_name, report_date, ghl_updated, closer:reps!closer_calls_closer_id_fkey(name)')
      .gte('report_date', from).lte('report_date', to).not('outcome', 'is', null).not('ghl_updated', 'is', null)
      .order('report_date', { ascending: false })
    answered = (data ?? []).length
    rows = (data ?? []).filter((c: { ghl_updated: boolean }) => !c.ghl_updated).map((c: { id: string; prospect_name: string; report_date: string; closer: { name: string } | null }) => ({
      key: c.id, who: c.closer?.name ?? '', what: `${c.prospect_name} · ${prettyDate(c.report_date)}`, href: `/calls/${c.id}`,
    }))
  } else {
    const { data } = await supabase
      .from('triage_calls')
      .select('id, prospect_name, report_date, ghl_updated, triager:reps!triage_calls_triager_id_fkey(name)')
      .gte('report_date', from).lte('report_date', to)
      .order('report_date', { ascending: false })
    answered = (data ?? []).length
    rows = (data ?? []).filter((c: { ghl_updated: boolean | null }) => !c.ghl_updated).map((c: { id: string; prospect_name: string; report_date: string; triager: { name: string } | null }) => ({
      key: c.id, who: c.triager?.name ?? '', what: `${c.prospect_name} · ${prettyDate(c.report_date)}`,
    }))
  }
  return (
    <section id="ghl-check" data-not-updated={rows.length}>
      <h2>GHL dispositions <span className={`tag ${rows.length ? 'pending' : 'submitted'}`}>{rows.length ? `${rows.length} not updated` : 'All updated'}</span></h2>
      <p className="muted small">
        {kind === 'closer' ? 'Closers answer' : 'Triagers answer'} &quot;Did you update the disposition in GHL?&quot; on every {kind === 'closer' ? 'call result' : 'triage call'}.
        {' '}{answered} answered in these dates{rows.length ? ', and these said Not yet:' : '.'}
      </p>
      {rows.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>{kind === 'closer' ? 'Closer' : 'Triager'}</th><th>Call</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}><td>{r.who}</td><td>{r.href ? <Link href={r.href}>{r.what}</Link> : r.what}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
