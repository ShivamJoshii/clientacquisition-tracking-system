import Link from 'next/link'
import { RANGES } from '@/lib/dates'

export default function RangeFilter({
  path,
  extra = {},
  range,
}: {
  path: string
  extra?: Record<string, string>
  range: { key: string; from: string; to: string }
}) {
  const href = (key: string) => `${path}?${new URLSearchParams({ ...extra, range: key })}`
  return (
    <div className="filters">
      <div className="pills">
        {RANGES.filter((r) => r.key !== 'custom').map((r) => (
          <Link key={r.key} href={href(r.key)} className={range.key === r.key ? 'pill on' : 'pill'}>
            {r.label}
          </Link>
        ))}
      </div>
      <form action={path} className="custom">
        {Object.entries(extra).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <input type="hidden" name="range" value="custom" />
        <input type="date" name="from" defaultValue={range.from} aria-label="From" />
        <span>to</span>
        <input type="date" name="to" defaultValue={range.to} aria-label="To" />
        <button className={range.key === 'custom' ? 'small-btn on' : 'small-btn'}>Apply</button>
      </form>
    </div>
  )
}
