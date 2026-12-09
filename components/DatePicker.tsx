'use client'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

// Changing the date reloads the page for that day, so reopening a day edits its entry.
export default function DatePicker({ value, max, label = 'Date' }: { value: string; max: string; label?: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  return (
    <label>
      {label}
      <input
        type="date"
        value={value}
        max={max}
        onChange={(e) => {
          if (!e.target.value) return
          const next = new URLSearchParams(params)
          next.set('date', e.target.value)
          next.delete('ok')
          next.delete('error')
          router.push(`${pathname}?${next}`)
        }}
      />
    </label>
  )
}
