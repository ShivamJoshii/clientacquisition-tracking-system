'use server'
import { redirect } from 'next/navigation'
import { requireRep } from '@/lib/auth'
import { isDate } from '@/lib/dates'

const back = (formData: FormData) => {
  const b = String(formData.get('back') ?? '/pipeline')
  return b.startsWith('/pipeline') || b === '/calls' ? b : '/pipeline'
}
const go = (path: string, key: 'ok' | 'error', msg: string): never => {
  const url = new URL(path, 'http://x')
  url.searchParams.set(key, msg)
  redirect(url.pathname + url.search)
}
const id = (formData: FormData) => String(formData.get('pipeline_id') ?? '')
const name = (formData: FormData) => String(formData.get('name') ?? 'Lead')

export async function markContacted(formData: FormData) {
  const { supabase } = await requireRep()
  const { error } = await supabase.rpc('pipeline_contacted', { p_id: id(formData) })
  go(back(formData), error ? 'error' : 'ok', error ? error.message : `${name(formData)}: marked as communicating.`)
}

export async function markAttempted(formData: FormData) {
  const { supabase } = await requireRep()
  const { error } = await supabase.rpc('pipeline_attempted', { p_id: id(formData) })
  go(back(formData), error ? 'error' : 'ok', error ? error.message : `${name(formData)}: try logged, no response yet.`)
}

export async function closeLead(formData: FormData) {
  const { supabase } = await requireRep()
  const stage = formData.get('stage') === 'dq' ? 'dq' : 'lost'
  const reason = String(formData.get('dq_reason_id') ?? '') || null
  if (stage === 'dq' && !reason) go(back(formData), 'error', 'Pick the reason this lead was disqualified.')
  const { error } = await supabase.rpc('pipeline_close', { p_id: id(formData), p_stage: stage, p_reason: reason })
  go(back(formData), error ? 'error' : 'ok', error ? error.message : `${name(formData)}: marked ${stage === 'dq' ? 'DQ' : 'lost'}.`)
}

export async function rebookLead(formData: FormData) {
  const { supabase } = await requireRep()
  const closer = String(formData.get('closer_id') ?? '')
  const date = String(formData.get('call_date') ?? '')
  if (!closer) go(back(formData), 'error', 'Pick the closer the call is booked with.')
  if (!isDate(date)) go(back(formData), 'error', 'Enter the date of the call.')
  const { error } = await supabase.rpc('pipeline_rebook', { p_id: id(formData), p_closer: closer, p_date: date })
  go(back(formData), error ? 'error' : 'ok', error ? error.message : `${name(formData)}: booked with a closer again.`)
}

export async function assignLead(formData: FormData) {
  const { supabase } = await requireRep('manager')
  const owner = String(formData.get('owner_id') ?? '')
  if (!owner) go(back(formData), 'error', 'Pick who gets this lead.')
  const { error } = await supabase.rpc('pipeline_assign', { p_id: id(formData), p_owner: owner })
  go(back(formData), error ? 'error' : 'ok', error ? error.message : `${name(formData)}: moved.`)
}

// A closer hands one of their own leads to another closer (managers can do it for anyone).
export async function transferLead(formData: FormData) {
  const { supabase } = await requireRep('closer', 'manager')
  const to = String(formData.get('closer_id') ?? '')
  if (!to) go(back(formData), 'error', 'Pick the closer who takes this lead.')
  const { error } = await supabase.rpc('pipeline_transfer', { p_id: id(formData), p_to: to })
  go(back(formData), error ? 'error' : 'ok', error ? error.message : `${name(formData)}: handed over.`)
}
