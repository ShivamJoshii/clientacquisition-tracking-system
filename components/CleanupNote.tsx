import Link from 'next/link'
import type { SupabaseClient } from '@supabase/supabase-js'

// Monday is pipeline cleanup day: the EOD waits until every stale lead has been touched.
export default async function CleanupNote({ supabase, repId, today }: { supabase: SupabaseClient; repId: string; today: string }) {
  if (new Date(`${today}T12:00:00Z`).getUTCDay() !== 1) return null
  const { data } = await supabase.rpc('pipeline_stale', { p_rep: repId })
  const n = Number(data ?? 0)
  if (!n) return null
  return (
    <p className="note warn" data-cleanup={n}>
      Weekly cleanup: {n} {n === 1 ? 'lead' : 'leads'} on your pipeline had no contact this week. Mark each one Contacted,
      Lost or DQ on <Link href="/pipeline">My pipeline</Link> first, then submit today&apos;s EOD.
    </p>
  )
}
