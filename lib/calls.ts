import { OUTCOME_VALUES } from '@/lib/outcomes'

// Reads the closer call form. Returns an error message or the row values.
export function readCall(formData: FormData) {
  const prospect_name = String(formData.get('prospect_name') ?? '').trim()
  const outcomeRaw = String(formData.get('outcome') ?? '')
  const outcome = outcomeRaw === '' ? null : outcomeRaw
  const cashRaw = String(formData.get('cash_collected') ?? '').trim()
  const notes = String(formData.get('notes') ?? '').trim() || null
  if (!prospect_name) return { error: 'Enter the prospect name.' }
  if (outcome && !OUTCOME_VALUES.includes(outcome)) return { error: 'Pick an outcome from the list.' }
  let cash_collected: number | null = null
  if (outcome === 'closed_won') {
    if (!/^\d+(\.\d{1,2})?$/.test(cashRaw)) return { error: 'Enter the cash collected on the close.' }
    cash_collected = Number(cashRaw)
  }
  return { values: { prospect_name, outcome, cash_collected, notes } }
}

export function readSetter(formData: FormData) {
  const v = String(formData.get('setter_id') ?? '')
  return v === '' ? null : v
}
