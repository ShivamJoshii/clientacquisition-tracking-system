import type { Role } from '@/lib/auth'

export const OPEN_STAGES = ['booked', 'rebook', 'dialer', 'closer']

export const STAGE_LABEL: Record<string, string> = {
  booked: 'Call booked',
  rebook: 'Needs a response',
  dialer: 'Dialer list',
  closer: 'Qualified',
  won: 'Closed won',
  lost: 'Lost',
  dq: 'DQ',
  dropped: 'Dropped',
}

// The list size each role should work towards (not a cap). DM setters have none.
export function targetFor(roles: Role[] | string[], targets: Record<string, [number, number]> | null | undefined) {
  const t = targets ?? {}
  for (const r of ['setter', 'closer', 'triager']) if ((roles as string[]).includes(r) && t[r]) return t[r]
  return null
}

export const daysSince = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000))

export function timeLeft(iso: string, now: number) {
  const ms = Date.parse(iso) - now
  if (ms <= 0) return 'Moving now'
  const h = Math.floor(ms / 3_600_000)
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} min left`
  if (h < 73) return `${h}h left`
  return `${Math.floor(h / 24)} days left`
}
