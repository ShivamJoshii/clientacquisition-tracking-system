'use client'
import { useState } from 'react'
import { OUTCOMES } from '@/lib/outcomes'

type Props = {
  action: (formData: FormData) => void | Promise<void>
  setters: { id: string; name: string }[]
  date: string
  submitLabel: string
  lockSetter?: boolean
  call?: {
    id: string
    prospect_name: string
    setter_id: string | null
    outcome: string | null
    cash_collected: number | null
    notes: string | null
  }
}

export default function CallForm({ action, setters, date, submitLabel, lockSetter, call }: Props) {
  const [outcome, setOutcome] = useState(call?.outcome ?? '')
  const setterName = setters.find((s) => s.id === call?.setter_id)?.name ?? 'Unknown / Unassigned'
  return (
    <form action={action} className="card stack">
      <input type="hidden" name="date" value={date} />
      {call && <input type="hidden" name="id" value={call.id} />}
      <label>
        Prospect name
        <input name="prospect_name" required maxLength={200} defaultValue={call?.prospect_name} />
      </label>
      {lockSetter ? (
        <label>
          Setter responsible
          <input value={setterName} disabled />
          <span className="small muted">Only a manager can change who set this call.</span>
        </label>
      ) : (
        <label>
          Setter responsible
          <select name="setter_id" defaultValue={call?.setter_id ?? ''}>
            <option value="">Unknown / Unassigned</option>
            {setters.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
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
      {outcome === 'closed_won' && (
        <label>
          Cash collected ($)
          <input
            name="cash_collected"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            required
            defaultValue={call?.cash_collected ?? ''}
          />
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
