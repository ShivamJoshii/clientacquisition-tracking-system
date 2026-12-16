'use server'
import { redirect } from 'next/navigation'
import { getToday, requireRep } from '@/lib/auth'
import { dateField } from '@/lib/form'
import { readLead } from '@/lib/leads'

function safeBack(path: string) {
  return path.startsWith('/') && !path.startsWith('//') ? path : '/dashboard'
}

function withMsg(path: string, key: 'ok' | 'error', msg: string) {
  const url = new URL(path, 'http://x')
  url.searchParams.set(key, msg)
  return url.pathname + url.search
}

// Manager-only: corrects the setter or triager on an existing call (edits the row, never duplicates it).
export async function reassign(formData: FormData) {
  const { supabase } = await requireRep('manager')
  const back = safeBack(String(formData.get('back') ?? '/dashboard'))
  const id = String(formData.get('call_id'))
  const field = formData.get('field') === 'triager_id' ? 'triager_id' : 'setter_id'
  const person = String(formData.get('person_id') ?? '')
  const { error } = await supabase
    .from('closer_calls')
    .update({ [field]: person === '' ? null : person })
    .eq('id', id)
  const label = field === 'triager_id' ? 'Triager' : 'Setter'
  redirect(withMsg(back, error ? 'error' : 'ok', error ? error.message : `${label} attribution updated.`))
}

const LEAD_HOME = { setter: '/setter', dm_setter: '/dm', triager: '/triager' } as const
const leadRole = (formData: FormData) => {
  const r = String(formData.get('role'))
  return r === 'triager' || r === 'dm_setter' ? r : 'setter'
}

// A setter or triager logs a call they booked into a closer's calendar.
export async function addLead(formData: FormData) {
  const role = leadRole(formData)
  const { supabase, rep } = await requireRep(role)
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const back = `${LEAD_HOME[role]}?date=${date}`
  const parsed = readLead(formData, date)
  if (parsed.error) redirect(withMsg(back, 'error', parsed.error))
  const { error } = await supabase
    .from('leads')
    .insert({ ...parsed.values!, booked_by: rep.id, booked_role: role, booked_on: date })
  redirect(withMsg(back, error ? 'error' : 'ok', error ? error.message : `Lead added: ${parsed.values!.name}.`))
}

// Ticks or unticks one of the two handoff checkboxes on a lead.
export async function setLeadFlag(formData: FormData) {
  const role = leadRole(formData)
  const { supabase } = await requireRep(role, 'manager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const back = `${LEAD_HOME[role]}?date=${date}`
  const flag = formData.get('flag') === 'handoff_in_drive' ? 'handoff_in_drive' : 'group_chat_done'
  const { error } = await supabase
    .from('leads')
    .update({ [flag]: formData.get('value') === 'true' })
    .eq('id', String(formData.get('lead_id')))
  if (error) redirect(withMsg(back, 'error', error.message))
  redirect(`${back}#sets`)
}

export async function deleteLead(formData: FormData) {
  const role = leadRole(formData)
  const { supabase } = await requireRep(role, 'manager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const back = `${LEAD_HOME[role]}?date=${date}`
  const { error } = await supabase.from('leads').delete().eq('id', String(formData.get('lead_id')))
  redirect(withMsg(back, error ? 'error' : 'ok', error ? error.message : 'Lead removed.'))
}

// "This GHL booking is mine": turns a booking nobody claimed yet into the setter's lead.
export async function claimGhlBooking(formData: FormData) {
  const role = leadRole(formData)
  const { supabase } = await requireRep(role)
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const back = `${LEAD_HOME[role]}?date=${date}`
  const { error } = await supabase.rpc('ghl_claim', {
    p_appt: String(formData.get('appointment_id') ?? ''), p_role: role, p_day: date,
  })
  redirect(withMsg(back, error ? 'error' : 'ok', error ? error.message : `Lead added: ${String(formData.get('name') ?? '')}.`))
}
