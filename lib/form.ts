export function count(formData: FormData, key: string) {
  const raw = String(formData.get(key) ?? '').trim()
  if (!/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return n <= 1_000_000 ? n : null
}

export function dateField(formData: FormData, key: string, max: string) {
  const v = String(formData.get(key) ?? '')
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && v <= max ? v : null
}

export const q = (params: Record<string, string>) => new URLSearchParams(params).toString()
