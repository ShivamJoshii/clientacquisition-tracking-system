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

// Manager-only: corrects the setter on an existing call (edits the row, never duplicates it).
export async function reassignSetter(formData: FormData) {
  const { supabase } = await requireRep('manager')
  const back = safeBack(String(formData.get('back') ?? '/dashboard'))
  const id = String(formData.get('call_id'))
  const setter = String(formData.get('setter_id') ?? '')
  const { error } = await supabase
    .from('closer_calls')
    .update({ setter_id: setter === '' ? null : setter })
    .eq('id', id)
  redirect(withMsg(back, error ? 'error' : 'ok', error ? error.message : 'Setter attribution updated.'))
}
