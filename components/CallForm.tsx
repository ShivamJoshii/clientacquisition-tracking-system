'use client'
import { useState } from 'react'
import { COMPLETED_OUTCOMES, OUTCOMES, QUALITY } from '@/lib/outcomes'

type Person = { id: string; name: string }
type Props = {
  action: (formData: FormData) => void | Promise<void>
  setters: Person[]
  triagers: Person[]
  date: string
  submitLabel: string
  lockAttribution?: boolean
  call?: {
    id: string
    prospect_name: string
    setter_id: string | null
    triager_id: string | null
    outcome: string | null
    cash_collected: number | null
    quality: number | null
    notes: string | null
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

export default function CallForm({ action, setters, triagers, date, submitLabel, lockAttribution, call }: Props) {
  const [outcome, setOutcome] = useState(call?.outcome ?? '')
  return (
    <form action={action} className="card stack">
      <input type="hidden" name="date" value={date} />
      {call && <input type="hidden" name="id" value={call.id} />}
      <label>
        Prospect name
        <input name="prospect_name" required maxLength={200} defaultValue={call?.prospect_name} />
      </label>
      <PersonPicker name="setter_id" label="Setter responsible" people={setters} value={call?.setter_id ?? null}
        empty="Unknown / Unassigned" locked={lockAttribution} />
      <PersonPicker name="triager_id" label="Triager responsible" people={triagers} value={call?.triager_id ?? null}
        empty="No triager / Unknown" locked={lockAttribution} />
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
      {COMPLETED_OUTCOMES.includes(outcome) && (
        <label>
          Prospect quality
          <select name="quality" defaultValue={call?.quality ?? ''} required>
            <option value="" disabled>
              How good was this prospect?
            </option>
            {QUALITY.map((q) => (
              <option key={q.value} value={q.value}>
                {q.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {outcome === 'closed_won' && (
        <label>
          Cash collected ($)
          <input name="cash_collected" type="number" inputMode="decimal" min={0} step="0.01" required
            defaultValue={call?.cash_collected ?? ''} />
        </label>
      )}
      <label>
        Notes (optional)
        <textarea name="notes" rows={2} maxLength={2000} defaultValue={call?.notes ?? ''} />
      </label>
      <button>{submitLabel}</button>
    </form>
  )
}
