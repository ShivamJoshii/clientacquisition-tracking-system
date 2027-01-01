import type { SupabaseClient } from '@supabase/supabase-js'
import { roleLabel } from '@/lib/auth'
import { num } from '@/lib/format'
import { allRows } from '@/lib/rows'

type Lead = { booked_by: string; booked_role: string; source: { name: string } | null; booker: { name: string } | null }

// Where each person's sets came from: one row per person who booked, one column per source.
export default async function SetsBySource({ supabase, from, to }: { supabase: SupabaseClient; from: string; to: string }) {
  const { rows: leads, error } = await allRows<Lead>((a, b) => supabase
    .from('leads')
    .select('booked_by, booked_role, source:lead_sources(name), booker:reps!leads_booked_by_fkey(name)')
    .gte('booked_on', from).lte('booked_on', to).order('id').range(a, b))
  const totals = new Map<string, number>()
  const people = new Map<string, { name: string; role: string; total: number; by: Map<string, number> }>()
  for (const l of leads) {
    const src = l.source?.name ?? 'No source'
    totals.set(src, (totals.get(src) ?? 0) + 1)
    const key = `${l.booked_by}-${l.booked_role}`
    const p = people.get(key) ?? { name: l.booker?.name ?? '', role: l.booked_role, total: 0, by: new Map<string, number>() }
    p.total++
    p.by.set(src, (p.by.get(src) ?? 0) + 1)
    people.set(key, p)
  }
  const sources = [...totals].sort((a, b) => Number(a[0] === 'No source') - Number(b[0] === 'No source') || b[1] - a[1]).map(([s]) => s)
  return (
    <section id="sets-by-source">
      <h2>Sets by source <span className="tag">{leads.length}</span></h2>
      {error && <p className="flash err">{error}</p>}
      {leads.length === 0 ? (
        <p className="muted">No sets booked in this period.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Booked by</th><th>Role</th><th>Sets</th>{sources.map((s) => <th key={s}>{s}</th>)}</tr>
            </thead>
            <tbody>
              {[...people].sort((a, b) => b[1].total - a[1].total).map(([key, p]) => (
                <tr key={key} data-row={p.name}>
                  <td>{p.name}</td>
                  <td>{roleLabel(p.role)}</td>
                  <td><strong>{num(p.total)}</strong></td>
                  {sources.map((s) => <td key={s} data-source={s}>{num(p.by.get(s) ?? 0)}</td>)}
                </tr>
              ))}
              <tr className="unassigned">
                <td>Everyone</td><td></td><td>{num(leads.length)}</td>
                {sources.map((s) => <td key={s}>{num(totals.get(s) ?? 0)}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
