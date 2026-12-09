import { COMPLETED_OUTCOMES, OUTCOME_VALUES } from '@/lib/outcomes'

// Reads the closer call form. Returns an error message or the row values.
export function readCall(formData: FormData) {
  const prospect_name = String(formData.get('prospect_name') ?? '').trim()
  const outcomeRaw = String(formData.get('outcome') ?? '')
  const outcome = outcomeRaw === '' ? null : outcomeRaw
  const cashRaw = String(formData.get('cash_collected') ?? '').trim()
  const qualityRaw = String(formData.get('quality') ?? '')
  const notes = String(formData.get('notes') ?? '').trim() || null
  if (!prospect_name) return { error: 'Enter the prospect name.' }
  if (outcome && !OUTCOME_VALUES.includes(outcome)) return { error: 'Pick an outcome from the list.' }
  let cash_collected: number | null = null
  if (outcome === 'closed_won') {
    if (!/^\d+(\.\d{1,2})?$/.test(cashRaw)) return { error: 'Enter the cash collected on the close.' }
    cash_collected = Number(cashRaw)
  }
  let quality: number | null = null
  if (outcome && COMPLETED_OUTCOMES.includes(outcome)) {
    if (!/^[1-5]$/.test(qualityRaw)) return { error: 'Rate the prospect quality from 1 to 5.' }
    quality = Number(qualityRaw)
  }
  return { values: { prospect_name, outcome, cash_collected, quality, notes } }
}

const optionalId = (formData: FormData, key: string) => {
  const v = String(formData.get(key) ?? '')
  return v === '' ? null : v
}
export const readSetter = (formData: FormData) => optionalId(formData, 'setter_id')
export const readTriager = (formData: FormData) => optionalId(formData, 'triager_id')
