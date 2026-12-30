'use server'
import { redirect } from 'next/navigation'
import { getToday, requireRep } from '@/lib/auth'
import { dateField } from '@/lib/form'
import { fromStored, SLOT_LABEL, toStored, type Slot } from '@/lib/credit'
import { readLead } from '@/lib/leads'

function safeBack(path: string) {
  return path.startsWith('/') && !path.startsWith('//') ? path : '/dashboard'
}

function withMsg(path: string, key: 'ok' | 'error', msg: string) {
  const url = new URL(path, 'http://x')
  url.searchParams.set(key, msg)
  return url.pathname + url.search
}

// Manager-only: corrects who brought a call in (edits the row, never duplicates it). Picking a
// triager takes the phone setter off and the other way round, because a call never has both.
export async function reassign(formData: FormData) {
  const { supabase } = await requireRep('manager')
  const back = safeBack(String(formData.get('back') ?? '/dashboard'))
  const id = String(formData.get('call_id'))
  const slot = (['phone', 'dm', 'triager'] as Slot[]).find((x) => x === formData.get('slot'))
  if (!slot) redirect(withMsg(back, 'error', 'Pick who to change.'))
  const person = String(formData.get('person_id') ?? '') || null
  const [{ data: call }, { data: dms }] = await Promise.all([
    supabase.from('closer_calls').select('setter_id, dm_setter_id, triager_id').eq('id', id).maybeSingle(),
    supabase.from('reps').select('id').contains('roles', ['dm_setter']),
  ])
  if (!call) redirect(withMsg(back, 'error', 'That call no longer exists.'))
  const credit = fromStored(call, new Set((dms ?? []).map((d) => d.id)))
  credit[slot] = person
  const other = slot === 'triager' ? 'phone' : slot === 'phone' ? 'triager' : null
  const removed = person && other && credit[other] ? other : null
  if (removed) credit[removed] = null
  const { error } = await supabase.from('closer_calls').update(toStored(credit)).eq('id', id)
  redirect(withMsg(back, error ? 'error' : 'ok', error ? error.message
    : `${SLOT_LABEL[slot]} updated.${removed ? ` The ${SLOT_LABEL[removed].toLowerCase()} was taken off, because a call never has both.` : ''}`))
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

// Ticks or unticks the handoff checkbox on a lead (handoff and WhatsApp group chat are one tick).
export async function setLeadFlag(formData: FormData) {
  const role = leadRole(formData)
  const { supabase } = await requireRep(role, 'manager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const back = `${LEAD_HOME[role]}?date=${date}`
  const value = formData.get('value') === 'true'
  const { error } = await supabase
    .from('leads')
    .update({ group_chat_done: value, handoff_in_drive: value })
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
