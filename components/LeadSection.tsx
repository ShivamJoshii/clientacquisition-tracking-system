import type { SupabaseClient } from '@supabase/supabase-js'
import { addLead, deleteLead, setLeadFlag } from '@/lib/actions'
import { prettyTime } from '@/lib/leads'
import { prettyDate } from '@/lib/dates'

type Props = { supabase: SupabaseClient; repId: string; role: 'setter' | 'dm_setter' | 'triager'; date: string; expected?: number; step?: boolean }

// The leads a setter or triager booked on a day, and the form to add one.
// The "booked" number on the EOD is counted from this list.
export default async function LeadSection({ supabase, repId, role, date, expected, step }: Props) {
  const [{ data: leads }, { data: closers }, { data: sources }, { data: dmSetters }] = await Promise.all([
    supabase
      .from('leads')
      .select('id, name, call_date, call_time, group_chat_done, handoff_in_drive, closer:reps!leads_closer_id_fkey(name), source:lead_sources(name), dm:reps!leads_dm_setter_id_fkey(name)')
      .eq('booked_by', repId)
      .eq('booked_on', date)
      .eq('booked_role', role)
      .order('created_at'),
    supabase.from('reps').select('id, name').contains('roles', ['closer']).eq('active', true).order('name'),
    supabase.from('lead_sources').select('id, name').eq('active', true).order('sort').order('name'),
    // A phone setter can book a lead a DM setter started; both get credit.
    role === 'dm_setter' ? Promise.resolve({ data: [] }) : supabase.from('reps').select('id, name').contains('roles', ['dm_setter']).eq('active', true).order('name'),
  ])
  const dms = (dmSetters ?? []) as { id: string; name: string }[]
  const rows = (leads ?? []) as unknown as {
    id: string; name: string; call_date: string; call_time: string | null
    group_chat_done: boolean; handoff_in_drive: boolean; closer: { name: string } | null; source: { name: string } | null; dm: { name: string } | null
  }[]
  const FLAGS = [
    { key: 'handoff_done', label: 'Handoff done and WhatsApp group chat created' },
  ] as const
  // One tick covers both: the two columns are kept in step.
  const done = (l: { group_chat_done: boolean; handoff_in_drive: boolean }) => l.group_chat_done && l.handoff_in_drive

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
                  {l.dm?.name && ` · DM setter: ${l.dm.name}`}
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
                    <input type="hidden" name="value" value={String(!done(l))} />
                    <button className={`flag ${done(l) ? 'on' : ''}`} role="checkbox" aria-checked={done(l)} data-flag={f.key}>
                      <span className="box" aria-hidden="true">{done(l) ? '✓' : ''}</span>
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
        {dms.length > 0 && (
          <label>
            Did a DM setter start this lead?
            <select name="dm_setter_id" defaultValue="">
              <option value="">No</option>
              {dms.map((d) => <option key={d.id} value={d.id}>Yes, {d.name}</option>)}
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
          <input type="checkbox" name="handoff_done" />
          <span>Handoff done and WhatsApp group chat created</span>
        </label>
        <button className="secondary">Add lead</button>
      </form>
    </section>
  )
}
