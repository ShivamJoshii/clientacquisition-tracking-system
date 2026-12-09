import { redirect } from 'next/navigation'
import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'

export type Role = 'setter' | 'triager' | 'closer' | 'manager'
export type Rep = { id: string; name: string; email: string; role: Role; active: boolean; must_change_password: boolean }

export const HOME: Record<Role, string> = {
  setter: '/setter',
  triager: '/triager',
  closer: '/calls',
  manager: '/dashboard',
}

// The signed-in rep, matched by login email. The database applies the same match
// for every access rule, so this is for routing only.
export const getSession = cache(async () => {
  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  const email = data?.claims?.email as string | undefined
  if (!email) return { supabase, rep: null }
  const { data: rep } = await supabase
    .from('reps')
    .select('id, name, email, role, active, must_change_password')
    .ilike('email', email.replace(/[%_\\]/g, '\\$&'))
    .eq('active', true)
    .maybeSingle<Rep>()
  return { supabase, rep }
})

export async function requireRep(...roles: Role[]) {
  const { supabase, rep } = await getSession()
  if (!rep) redirect('/login?error=not-on-list')
  if (rep.must_change_password) redirect('/account/password')
  if (roles.length && !roles.includes(rep.role)) redirect(HOME[rep.role])
  return { supabase, rep }
}

export const getToday = cache(async () => {
  const supabase = await createClient()
  const { data } = await supabase.rpc('team_today')
  return data as string
})

export const getSettings = cache(async () => {
  const supabase = await createClient()
  const { data } = await supabase.from('settings').select('time_zone, cutoff_time').single()
  return (data ?? { time_zone: 'America/New_York', cutoff_time: '20:00:00' }) as {
    time_zone: string
    cutoff_time: string
  }
})
