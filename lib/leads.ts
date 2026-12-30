import { isDate } from '@/lib/dates'

export const INTENTS = [
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
] as const

export const intentLabel = (v: string | null | undefined) => INTENTS.find((i) => i.value === v)?.label ?? '–'

export const prettyTime = (t: string | null | undefined) => {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

// Reads the lead form. Returns an error message or the row values.
export function readLead(formData: FormData, bookedOn: string) {
  const text = (k: string) => String(formData.get(k) ?? '').trim()
  const name = text('lead_name')
  const closer_id = text('closer_id')
  const call_date = text('call_date')
  const call_time = text('call_time')
  if (!name) return { error: "Enter the lead's name." }
  if (!closer_id) return { error: 'Pick the closer the call is booked with.' }
  if (!isDate(call_date)) return { error: 'Enter the date of the call.' }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(call_time)) return { error: 'Enter the time of the call.' }
  if (call_date < bookedOn) return { error: 'The call date cannot be before the day it was booked.' }
  // The source dropdown is on the form whenever Admin has at least one active source.
  const source_id = text('source_id') || null
  if (formData.has('source_id') && !source_id) return { error: 'Pick where this lead came from.' }
  return {
    values: {
      name, closer_id, call_date, call_time, source_id,
      dm_setter_id: text('dm_setter_id') || null,
      group_chat_done: formData.get('handoff_done') === 'on',
      handoff_in_drive: formData.get('handoff_done') === 'on',
    },
  }
}
