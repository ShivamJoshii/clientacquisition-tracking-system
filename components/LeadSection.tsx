import type { SupabaseClient } from '@supabase/supabase-js'
import { addLead, deleteLead, setLeadFlag } from '@/lib/actions'
import { prettyTime } from '@/lib/leads'
import { prettyDate } from '@/lib/dates'

type Props = { supabase: SupabaseClient; repId: string; role: 'setter' | 'dm_setter' | 'triager'; date: string; expected?: number; step?: boolean }

// The leads a setter or triager booked on a day, and the form to add one.
// The "booked" number on the EOD is counted from this list.
export default async function LeadSection({ supabase, repId, role, date, expected, step }: Props) {
  const [{ data: leads }, { data: closers }, { data: sources }] = await Promise.all([
    supabase
      .from('leads')
      .select('id, name, call_date, call_time, group_chat_done, handoff_in_drive, closer:reps!leads_closer_id_fkey(name), source:lead_sources(name)')
      .eq('booked_by', repId)
      .eq('booked_on', date)
      .eq('booked_role', role)
      .order('created_at'),
    supabase.from('reps').select('id, name').contains('roles', ['closer']).eq('active', true).order('name'),
    supabase.from('lead_sources').select('id, name').eq('active', true).order('sort').order('name'),
  ])
  const rows = (leads ?? []) as unknown as {
    id: string; name: string; call_date: string; call_time: string | null
    group_chat_done: boolean; handoff_in_drive: boolean; closer: { name: string } | null; source: { name: string } | null
  }[]
  const FLAGS = [
    { key: 'group_chat_done', label: 'Group chat created and resources sent' },
    { key: 'handoff_in_drive', label: 'Handoff is in the Google Drive' },
  ] as const

  return (
    <section id="sets">
      <h2>
        {step ? 'Step 2: the people you set' : 'Calls booked with a closer'}{' '}
        <span className="tag">{expected === undefined ? rows.length : `${rows.length} of ${expected}`}</span>
      </h2>
      {expected !== undefined && rows.length < expected && (
        <p className="note warn" data-sets="missing">
          You reported {expected} {expected === 1 ? 'set' : 'sets'}. Add {expected - rows.length === 1 ? 'the 1 person' : `the ${expected - rows.length} people`} still missing below.
        </p>
      )}
      {expected !== undefined && rows.length > expected && (
        <p className="note warn" data-sets="extra">
          You added {rows.length} people but reported {expected} {expected === 1 ? 'set' : 'sets'}. Update the Sets number in step 1 or remove a lead.
        </p>
      )}
      {expected !== undefined && expected > 0 && rows.length === expected && (
        <p className="note ok" data-sets="done">All {expected} of your sets have a person. You are done for today.</p>
      )}
      <p className="muted small">
        Add every call you booked into a closer&apos;s calendar on {prettyDate(date)}, one person per set. The closer
        sees each lead before the call.
      </p>
      {rows.length > 0 && (
        <ul className="calls leads">
          {rows.map((l) => (
            <li key={l.id}>
              <div className="lead">
                <strong>{l.name}</strong>
                <span className="small muted">
                  Closer: {l.closer?.name} · Call {prettyDate(l.call_date)}{l.call_time && `, ${prettyTime(l.call_time)}`}
                  {l.source?.name && ` · Source: ${l.source.name}`}
                </span>
                <form action={deleteLead}>
                  <input type="hidden" name="lead_id" value={l.id} />
                  <input type="hidden" name="role" value={role} />
                  <input type="hidden" name="date" value={date} />
                  <button className="link small" aria-label={`Remove ${l.name}`}>Remove</button>
                </form>
              </div>
              <div className="lead-flags">
                {FLAGS.map((f) => (
                  <form action={setLeadFlag} key={f.key}>
                    <input type="hidden" name="lead_id" value={l.id} />
                    <input type="hidden" name="role" value={role} />
                    <input type="hidden" name="date" value={date} />
                    <input type="hidden" name="flag" value={f.key} />
                    <input type="hidden" name="value" value={String(!l[f.key])} />
                    <button className={`flag ${l[f.key] ? 'on' : ''}`} role="checkbox" aria-checked={l[f.key]} data-flag={f.key}>
                      <span className="box" aria-hidden="true">{l[f.key] ? '✓' : ''}</span>
                      {f.label}
                    </button>
                  </form>
                ))}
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
            <input name="lead_name" required maxLength={200} autoComplete="off" placeholder="Full name" />
            <button type="button" data-clear aria-label="Clear lead name" tabIndex={-1}>×</button>
          </span>
        </label>
        {(sources ?? []).length > 0 && (
          <label>
            Source
            <select name="source_id" required defaultValue="">
              <option value="" disabled>Where did this lead come from?</option>
              {sources!.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Closer
          <select name="closer_id" required defaultValue="">
            <option value="" disabled>Who is the call booked with?</option>
            {(closers ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <div className="pair">
          <label>
            Call date
            <input type="date" name="call_date" required min={date} defaultValue={date} />
          </label>
          <label>
            Call time
            <input type="time" name="call_time" required />
          </label>
        </div>
        <label className="tick">
          <input type="checkbox" name="group_chat_done" />
          <span>Group chat created and resources sent</span>
        </label>
        <label className="tick">
          <input type="checkbox" name="handoff_in_drive" />
          <span>Handoff is in the Google Drive</span>
        </label>
        <button className="secondary">Add lead</button>
      </form>
    </section>
  )
}
