import { isDate } from '@/lib/dates'

export const INTENTS = [
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
] as const

export const intentLabel = (v: string | null | undefined) => INTENTS.find((i) => i.value === v)?.label ?? '–'

// Reads the lead form. Returns an error message or the row values.
export function readLead(formData: FormData, bookedOn: string) {
  const text = (k: string) => String(formData.get(k) ?? '').trim()
  const name = text('lead_name')
  const source_id = text('source_id')
  const intent = text('intent')
  const finances = text('finances')
  const closer_id = text('closer_id')
  const call_date = text('call_date')
  const notes = text('lead_notes') || null
  if (!name) return { error: "Enter the lead's name." }
  if (!source_id) return { error: 'Pick where the lead came from.' }
  if (!INTENTS.some((i) => i.value === intent)) return { error: "Pick the lead's intent." }
  if (!finances) return { error: "Enter the lead's finances." }
  if (!closer_id) return { error: 'Pick the closer the call is booked with.' }
  if (!isDate(call_date)) return { error: 'Enter the date of the call.' }
  if (call_date < bookedOn) return { error: 'The call date cannot be before the day it was booked.' }
  return { values: { name, source_id, intent, finances, closer_id, call_date, notes } }
}
