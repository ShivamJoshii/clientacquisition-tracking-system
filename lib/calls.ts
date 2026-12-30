import { RULE, toStored } from '@/lib/credit'
import { isDate } from '@/lib/dates'
import { CALL_NOTE } from '@/lib/notes'
import { CASH_OUTCOMES, OUTCOME_VALUES, REBOOK_OUTCOMES } from '@/lib/outcomes'

// Reads the closer call form. Returns an error message or the row values.
export function readCall(formData: FormData) {
  const prospect_name = String(formData.get('prospect_name') ?? '').trim()
  const outcomeRaw = String(formData.get('outcome') ?? '')
  const outcome = outcomeRaw === '' ? null : outcomeRaw
  const cashRaw = String(formData.get('cash_collected') ?? '').trim()
  const notes = String(formData.get('notes') ?? '').trim() || null
  if (!prospect_name) return { error: 'Enter the prospect name.' }
  if (outcome && !OUTCOME_VALUES.includes(outcome)) return { error: 'Pick an outcome from the list.' }
  if (outcome && !notes) return { error: `Add a note. ${CALL_NOTE[outcome]}` }
  let cash_collected: number | null = null
  if (outcome && CASH_OUTCOMES.includes(outcome)) {
    if (!/^\d+(\.\d{1,2})?$/.test(cashRaw)) return { error: outcome === 'deposit' ? 'Enter the deposit amount collected.' : 'Enter the cash collected on the close.' }
    cash_collected = Number(cashRaw)
  }
  let dq_reason_id: string | null = null
  if (outcome === 'disqualified') {
    dq_reason_id = String(formData.get('dq_reason_id') ?? '') || null
    if (!dq_reason_id) return { error: 'Pick the reason this lead was disqualified.' }
  }
  let next_call_date: string | null = null
  const raw = String(formData.get('next_call_date') ?? '')
  if (outcome === 'follow_up_scheduled') {
    if (!isDate(raw)) return { error: 'Enter the date the follow-up is scheduled for.' }
    next_call_date = raw
  } else if (outcome && REBOOK_OUTCOMES.includes(outcome)) {
    const again = String(formData.get('booked_again') ?? '')
    if (again !== 'yes' && again !== 'no') return { error: 'Say whether this person has been booked again.' }
    if (again === 'yes') {
      if (!isDate(raw)) return { error: 'Enter the date this person is booked again for.' }
      next_call_date = raw
    }
  }
  // Asked on every call that has a result: the closer tells GHL what happened, then says so here.
  let ghl_updated: boolean | null = null
  if (outcome) {
    const g = String(formData.get('ghl_updated') ?? '')
    if (g !== 'yes' && g !== 'no') return { error: 'Say whether you updated the disposition in GHL.' }
    ghl_updated = g === 'yes'
  }
  return { values: { prospect_name, outcome, cash_collected, notes, dq_reason_id, next_call_date, ghl_updated } }
}

const optionalId = (formData: FormData, key: string) => {
  const v = String(formData.get(key) ?? '')
  return v === '' ? null : v
}
// The source dropdown is only on calls a closer adds by hand; undefined leaves a stored source alone.
export const readSource = (formData: FormData) => (formData.has('source_id') ? optionalId(formData, 'source_id') : undefined)

/** Who brought the prospect in, as stored on the call, or an error when the rule is broken. */
export function readCredit(formData: FormData) {
  const credit = { phone: optionalId(formData, 'setter_id'), dm: optionalId(formData, 'dm_setter_id'), triager: optionalId(formData, 'triager_id') }
  if (credit.phone && credit.triager) return { error: RULE }
  return { values: toStored(credit) }
}
