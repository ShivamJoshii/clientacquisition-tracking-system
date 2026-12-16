export const num = (n: number | string | null | undefined) =>
  n === null || n === undefined ? '0' : Number(n).toLocaleString('en-US')

export const money = (n: number | string | null | undefined) =>
  Number(n ?? 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

export const pct = (n: number | string | null | undefined) =>
  n === null || n === undefined ? '–' : `${(Number(n) * 100).toFixed(1)}%`

export const ratio = (n: number | string | null | undefined) =>
  n === null || n === undefined ? '–' : Number(n).toFixed(1)

export const time = (iso: string | null, timeZone: string) =>
  iso
    ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
    : ''

