'use client'
import { useState } from 'react'
import { CALL_NOTE } from '@/lib/notes'
import BookedPicker from '@/components/BookedPicker'
import type { BookedCall } from '@/lib/booked'
import { CASH_OUTCOMES, OUTCOMES, REBOOK_OUTCOMES } from '@/lib/outcomes'

type Person = { id: string; name: string }
type Props = {
  action: (formData: FormData) => void | Promise<void>
  setters: Person[]
  triagers: Person[]
  reasons: Person[]
  sources?: Person[]
  booked?: string[]
  bookings?: BookedCall[]
  date: string
  submitLabel: string
  lockAttribution?: boolean
  call?: {
    id: string
    prospect_name: string
    setter_id: string | null
    triager_id: string | null
    outcome: string | null
    ghl_updated?: boolean | null
    cash_collected: number | null
    notes: string | null
    dq_reason_id?: string | null
    next_call_date?: string | null
    lead_id?: string | null
    source_id?: string | null
  }
}

function PersonPicker({ name, label, people, value, empty, locked }: {
  name: string; label: string; people: Person[]; value: string | null; empty: string; locked?: boolean
}) {
  if (locked) {
    return (
      <label>
        {label}
        <input value={people.find((p) => p.id === value)?.name ?? empty} disabled />
      </label>
    )
  }
  return (
    <label>
      {label}
      <select name={name} defaultValue={value ?? ''}>
        <option value="">{empty}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  )
}

export default function CallForm({ action, setters, triagers, reasons, sources, booked, bookings, date, submitLabel, lockAttribution, call }: Props) {
  const [outcome, setOutcome] = useState(call?.outcome ?? '')
  // On a saved call the answer is known: a next call date means yes. On a new result it must be picked.
  const [again, setAgain] = useState(call?.outcome && REBOOK_OUTCOMES.includes(call.outcome) ? (call.next_call_date ? 'yes' : 'no') : '')
  return (
    <form action={action} className="card stack">
      <input type="hidden" name="date" value={date} />
      {call && <input type="hidden" name="id" value={call.id} />}
      <BookedPicker calls={bookings ?? []}>
      <label>
        Prospect name
        <input name="prospect_name" required maxLength={200} defaultValue={call?.prospect_name} readOnly={!!call?.lead_id}
          list={booked?.length ? 'booked-names' : undefined} autoComplete="off" />
        {!!booked?.length && (
          <>
            <datalist id="booked-names">
              {booked.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <span className="small muted">Start typing: people already booked for you are suggested, and their result goes on that booking.</span>
          </>
        )}
      </label>
      </BookedPicker>
      <PersonPicker name="setter_id" label="Setter responsible" people={setters} value={call?.setter_id ?? null}
        empty="Unknown / Unassigned" locked={lockAttribution} />
      <PersonPicker name="triager_id" label="Triager responsible" people={triagers} value={call?.triager_id ?? null}
        empty="No triager / Unknown" locked={lockAttribution} />
      {sources && sources.length > 0 && (!call?.lead_id || !call.source_id) && (
        <label>
          Source
          <select name="source_id" defaultValue={call?.source_id ?? ''} required>
            <option value="" disabled>
              Where did this lead come from?
            </option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {lockAttribution && <span className="small muted">Only a manager can change who set or triaged this call.</span>}
      <label>
        Outcome
        <select name="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="">Pending (no result yet)</option>
          {OUTCOMES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {outcome === 'disqualified' && (
        <label>
          DQ reason
          <select name="dq_reason_id" defaultValue={call?.dq_reason_id ?? ''} required>
            <option value="" disabled>
              Why was this lead disqualified?
            </option>
            {reasons.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {REBOOK_OUTCOMES.includes(outcome) && (
        <label>
          Has this person been booked again?
          <select name="booked_again" value={again} onChange={(e) => setAgain(e.target.value)} required>
            <option value="" disabled>Pick yes or no</option>
            <option value="yes">Yes, a new call is booked</option>
            <option value="no">No, not booked again</option>
          </select>
          {again === 'no' && ['no_show', 'cancelled', 'rescheduled'].includes(outcome) && (
            <span className="small muted">This lead goes back to whoever booked it, to get them on the calendar again.</span>
          )}
        </label>
      )}
      {(outcome === 'follow_up_scheduled' || (REBOOK_OUTCOMES.includes(outcome) && again === 'yes')) && (
        <label>
          {outcome === 'follow_up_scheduled' ? 'Follow-up date' : 'New call date'}
          <input type="date" name="next_call_date" min={date} defaultValue={call?.next_call_date ?? ''} required />
          <span className="small muted">The next call is added to your list for that day.</span>
        </label>
      )}
      {CASH_OUTCOMES.includes(outcome) && (
        <label>
          {outcome === 'deposit' ? 'Deposit collected ($)' : 'Cash collected ($)'}
          <input name="cash_collected" type="number" inputMode="decimal" min={0} step="0.01" required
            defaultValue={call?.cash_collected ?? ''} />
        </label>
      )}
      {outcome !== '' && (
        <label>
          Did you update the disposition in GHL?
          <select name="ghl_updated" defaultValue={call?.outcome && call.ghl_updated != null ? (call.ghl_updated ? 'yes' : 'no') : ''} required>
            <option value="" disabled>Pick yes or not yet</option>
            <option value="yes">Yes, GHL is updated</option>
            <option value="no">Not yet</option>
          </select>
          <span className="small muted">After every call, mark what happened in GHL too.</span>
        </label>
      )}
      <label>
        {outcome ? 'Notes' : 'Notes (optional until there is a result)'}
        {outcome && <span className="small muted" data-note-question>{CALL_NOTE[outcome]}</span>}
        <textarea name="notes" rows={3} maxLength={2000} required={outcome !== ''} defaultValue={call?.notes ?? ''} />
      </label>
      <button>{submitLabel}</button>
    </form>
  )
}
