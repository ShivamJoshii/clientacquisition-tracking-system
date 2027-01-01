import { TRIAGE_NOTE } from '@/lib/notes'

// What a triage call can end in. Kept separate from the closer's outcomes.
export const TRIAGE_OUTCOMES = [
  { value: 'pushed', label: 'Pushed to Closer' },
  { value: 'downsell', label: 'Pushed to Downsell' },
  { value: 'dq', label: 'DQ' },
  { value: 'bad_fit', label: 'Bad Fit' },
  { value: 'no_show', label: 'No Show' },
  { value: 'nurture', label: 'Nurture' },
] as const

export const TRIAGE_VALUES: string[] = TRIAGE_OUTCOMES.map((o) => o.value)
export const triageLabel = (v: string | null | undefined) => TRIAGE_OUTCOMES.find((o) => o.value === v)?.label ?? v ?? ''

// Reads the triage call form. Returns an error message or the row values (without the lead, which
// the page books first when the outcome is Pushed to Closer).
export function readTriage(formData: FormData) {
  const text = (k: string) => String(formData.get(k) ?? '').trim()
  const prospect_name = text('prospect_name')
  const source_id = text('source_id')
  const outcome = text('outcome')
  if (!prospect_name) return { error: "Enter the prospect's name." }
  if (!source_id) return { error: 'Pick where this lead came from.' }
  if (!TRIAGE_VALUES.includes(outcome)) return { error: 'Pick what happened on the call.' }
  const dq_reason_id = outcome === 'dq' ? text('dq_reason_id') || null : null
  if (outcome === 'dq' && !dq_reason_id) return { error: 'Pick the reason this lead was disqualified.' }
  const follow_up_date = outcome === 'downsell' ? text('follow_up_date') || null : null
  if (outcome === 'downsell' && !/^\d{4}-\d{2}-\d{2}$/.test(follow_up_date ?? '')) return { error: 'Pick the date of the downsell call.' }
  if (!text('notes')) return { error: `Add a note. ${TRIAGE_NOTE[outcome]}` }
  const g = text('ghl_updated')
  if (g !== 'yes' && g !== 'no') return { error: 'Say whether you updated the disposition in GHL.' }
  return {
    values: {
      prospect_name, source_id, outcome, dq_reason_id, follow_up_date,
      ghl_updated: g === 'yes',
      notes: text('notes'),
    },
  }
}
