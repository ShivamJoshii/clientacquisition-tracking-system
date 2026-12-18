import { redirect } from 'next/navigation'
import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'

export type Role = 'setter' | 'dm_setter' | 'triager' | 'closer' | 'manager'
export type Rep = { id: string; name: string; email: string; roles: Role[]; active: boolean; must_change_password: boolean }

export const ROLES: Role[] = ['setter', 'dm_setter', 'triager', 'closer', 'manager']
export const roleLabel = (r: string) => (r === 'dm_setter' ? 'DM setter' : r.charAt(0).toUpperCase() + r.slice(1))

// Each role's screen, in the order a person with several roles lands on them.
export const SCREENS: { role: Role; href: string; label: string }[] = [
  { role: 'manager', href: '/dashboard', label: 'Dashboard' },
  { role: 'manager', href: '/leads', label: 'Leads' },
  { role: 'closer', href: '/calls', label: 'My calls' },
  { role: 'setter', href: '/setter', label: 'Setter EOD' },
  { role: 'dm_setter', href: '/dm', label: 'DM setter EOD' },
  { role: 'triager', href: '/triager', label: 'Triage calls' },
]
export const PERFORMANCE = { href: '/performance', label: 'Performance' }
export const PIPELINE = { href: '/pipeline', label: 'Pipeline' }

export const home = (rep: Pick<Rep, 'roles'>) =>
  SCREENS.find((s) => rep.roles.includes(s.role))?.href ?? '/login?error=not-on-list'

// The signed-in rep, matched by login email. The database applies the same match
// for every access rule, so this is for routing only.
export const getSession = cache(async () => {
  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  const email = data?.claims?.email as string | undefined
  if (!email) return { supabase, rep: null }
  const { data: rep } = await supabase
    .from('reps')
    .select('id, name, email, roles, active, must_change_password')
    .ilike('email', email.replace(/[%_\\]/g, '\\$&'))
    .eq('active', true)
    .maybeSingle<Rep>()
  return { supabase, rep }
})

export async function requireRep(...roles: Role[]) {
  const { supabase, rep } = await getSession()
  if (!rep) redirect('/login?error=not-on-list')
  if (rep.must_change_password) redirect('/account/password')
  if (roles.length && !roles.some((r) => rep.roles.includes(r))) redirect(home(rep))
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
