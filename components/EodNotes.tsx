import type { SupabaseClient } from '@supabase/supabase-js'
import { prettyDate } from '@/lib/dates'

// The notes a setter or DM setter wrote on their EODs in a date range, newest first.
export default async function EodNotes({ supabase, repId, table, from, to }: {
  supabase: SupabaseClient; repId: string; table: 'setter_eod' | 'dm_setter_eod'; from: string; to: string
}) {
  const { data } = await supabase
    .from(table)
    .select('report_date, notes')
    .eq('rep_id', repId)
    .gte('report_date', from)
    .lte('report_date', to)
    .not('notes', 'is', null)
    .order('report_date', { ascending: false })
    .limit(60)
  if (!data?.length) return null
  return (
    <div className="card stack eod-notes">
      <h3>EOD notes</h3>
      <ul>
        {data.map((n) => (
          <li key={n.report_date}>
            <strong>{prettyDate(n.report_date)}</strong>
            <span className="eod-note">{n.notes}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
