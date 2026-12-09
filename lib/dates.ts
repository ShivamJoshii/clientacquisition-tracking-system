// Dates are plain YYYY-MM-DD strings in the team's time zone.

export function addDays(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function startOfWeek(date: string) {
  const d = new Date(`${date}T12:00:00Z`)
  const offset = (d.getUTCDay() + 6) % 7 // Monday = 0
  return addDays(date, -offset)
}

export const startOfMonth = (date: string) => `${date.slice(0, 7)}-01`

export const isDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s))

export const RANGES = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
  { key: 'custom', label: 'Custom' },
] as const

export function resolveRange(today: string, range?: string, from?: string, to?: string) {
  switch (range) {
    case 'yesterday': {
      const y = addDays(today, -1)
      return { key: 'yesterday', from: y, to: y }
    }
    case 'week':
      return { key: 'week', from: startOfWeek(today), to: today }
    case 'month':
      return { key: 'month', from: startOfMonth(today), to: today }
    case 'custom':
      if (isDate(from) && isDate(to)) {
        return from <= to ? { key: 'custom', from, to } : { key: 'custom', from: to, to: from }
      }
      return { key: 'custom', from: today, to: today }
    default:
      return { key: 'today', from: today, to: today }
  }
}

export function prettyDate(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  })
}
