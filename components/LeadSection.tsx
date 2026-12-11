import type { SupabaseClient } from '@supabase/supabase-js'
import { addLead, deleteLead } from '@/lib/actions'
import { INTENTS, intentLabel } from '@/lib/leads'
import { prettyDate } from '@/lib/dates'

type Props = { supabase: SupabaseClient; repId: string; role: 'setter' | 'triager'; date: string }

// The leads a setter or triager booked on a day, and the form to add one.
// The "booked" number on the EOD is counted from this list.
export default async function LeadSection({ supabase, repId, role, date }: Props) {
  const [{ data: leads }, { data: sources }, { data: closers }] = await Promise.all([
    supabase
      .from('leads')
      .select('id, name, intent, finances, call_date, notes, source:lead_sources(name), closer:reps!leads_closer_id_fkey(name)')
      .eq('booked_by', repId)
      .eq('booked_on', date)
      .eq('booked_role', role)
      .order('created_at'),
    supabase.from('lead_sources').select('id, name').eq('active', true).order('sort').order('name'),
    supabase.from('reps').select('id, name').contains('roles', ['closer']).eq('active', true).order('name'),
  ])
  const rows = (leads ?? []) as unknown as {
    id: string; name: string; intent: string; finances: string; call_date: string; notes: string | null
    source: { name: string } | null; closer: { name: string } | null
  }[]

  return (
    <section>
      <h2>
        Calls booked with a closer <span className="tag">{rows.length}</span>
      </h2>
      <p className="muted small">
        Add every call you booked into a closer&apos;s calendar on {prettyDate(date)}. Your booked number is counted
        from this list, and the closer sees each lead before the call.
      </p>
      {rows.length > 0 && (
        <ul className="calls leads">
          {rows.map((l) => (
            <li key={l.id}>
              <div className="lead">
                <strong>{l.name}</strong>
                <span className={`tag intent-${l.intent}`}>{intentLabel(l.intent)} intent</span>
                <span className="small muted">
                  {l.source?.name} · Closer: {l.closer?.name} · Call {prettyDate(l.call_date)} · Finances: {l.finances}
                  {l.notes && ` · ${l.notes}`}
                </span>
                <form action={deleteLead}>
                  <input type="hidden" name="lead_id" value={l.id} />
                  <input type="hidden" name="role" value={role} />
                  <input type="hidden" name="date" value={date} />
                  <button className="link small" aria-label={`Remove ${l.name}`}>Remove</button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}
      <form action={addLead} className="card stack" id="add-lead" key={`${date}-${rows.length}`}>
        <h3>Add a lead</h3>
        <input type="hidden" name="role" value={role} />
        <input type="hidden" name="date" value={date} />
        <label>
          Lead name
          <span className="clearable">
            <input name="lead_name" required maxLength={200} autoComplete="off" />
            <button type="button" data-clear aria-label="Clear lead name" tabIndex={-1}>×</button>
          </span>
        </label>
        <label>
          Source
          <select name="source_id" required defaultValue="">
            <option value="" disabled>Where did this lead come from?</option>
            {(sources ?? []).map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <label>
          Intent
          <select name="intent" required defaultValue="">
            <option value="" disabled>How ready are they to buy?</option>
            {INTENTS.map((i) => (
              <option key={i.value} value={i.value}>{i.label}</option>
            ))}
          </select>
        </label>
        <label>
          Finances
          <input name="finances" required maxLength={300} placeholder="What can they afford?" autoComplete="off" />
        </label>
        <label>
          Closer
          <select name="closer_id" required defaultValue="">
            <option value="" disabled>Who is the call booked with?</option>
            {(closers ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label>
          Call date
          <input type="date" name="call_date" required min={date} defaultValue={date} />
        </label>
        <label>
          Notes for the closer (optional)
          <textarea name="lead_notes" rows={2} maxLength={2000} />
        </label>
        <button className="secondary">Add lead</button>
      </form>
    </section>
  )
}
