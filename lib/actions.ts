'use server'
import { redirect } from 'next/navigation'
import { requireRep } from '@/lib/auth'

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
