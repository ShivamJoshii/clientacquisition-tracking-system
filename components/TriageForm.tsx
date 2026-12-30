'use client'
import { useState } from 'react'
import { TRIAGE_NOTE } from '@/lib/notes'
import { TRIAGE_OUTCOMES } from '@/lib/triage'

type Person = { id: string; name: string }
type Props = {
  action: (formData: FormData) => void | Promise<void>
  date: string
  maxDate: string
  sources: Person[]
  closers: Person[]
  dms: Person[]
  reasons: Person[]
}

// One triage call: who it was, where they came from and what happened. The extra fields
// depend on the outcome, the same way the closer's call form works.
export default function TriageForm({ action, date, maxDate, sources, closers, dms, reasons }: Props) {
  const [outcome, setOutcome] = useState('')
  return (
    <form action={action} className="card stack" id="add-triage">
      <input type="hidden" name="date" value={date} />
      <label>
        Prospect name
        <input name="prospect_name" required maxLength={200} autoComplete="off" placeholder="Full name" />
      </label>
      <label>
        Source
        <select name="source_id" required defaultValue="">
          <option value="" disabled>Where did this lead come from?</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <label>
        What happened?
        <select name="outcome" required value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="" disabled>Pick the outcome</option>
          {TRIAGE_OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {outcome === 'no_show' && <span className="small muted">This lead goes onto your pipeline. You have 72 hours to get a response and rebook them.</span>}
        {outcome === 'downsell' && <span className="small muted">You meet this prospect again to offer the downsell plan. They stay on your pipeline until you mark them Rebooked, Lost or DQ.</span>}
        {outcome === 'nurture' && <span className="small muted">This lead stays on your pipeline until you mark it Rebooked, Lost or DQ.</span>}
      </label>
      {outcome === 'pushed' && (
        <>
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
              {closers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <div className="pair">
            <label>
              Call date
              <input type="date" name="call_date" required min={date} max={maxDate} defaultValue={date} />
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
        </>
      )}
      {outcome === 'downsell' && (
        <label>
          Downsell call date
          <input type="date" name="follow_up_date" required min={date} max={maxDate} />
        </label>
      )}
      {outcome === 'dq' && (
        <label>
          DQ reason
          <select name="dq_reason_id" required defaultValue="">
            <option value="" disabled>Why was this lead disqualified?</option>
            {reasons.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
      )}
      <label>
        Did you update the disposition in GHL?
        <select name="ghl_updated" required defaultValue="">
          <option value="" disabled>Pick yes or not yet</option>
          <option value="yes">Yes, GHL is updated</option>
          <option value="no">Not yet</option>
        </select>
        <span className="small muted">After every call, mark what happened in GHL too.</span>
      </label>
      <label>
        Notes
        {outcome && <span className="small muted" data-note-question>{TRIAGE_NOTE[outcome]}</span>}
        <textarea name="notes" rows={3} maxLength={4000} required />
      </label>
      <button>Save call</button>
    </form>
  )
}
