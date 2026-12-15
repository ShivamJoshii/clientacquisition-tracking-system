// A single-series bar chart drawn as plain SVG on the server. Each bar carries its value as a
// hover title, and the same numbers are available as a table under the chart.
type Point = { label: string; value: number; hint?: string }

function niceMax(v: number) {
  if (v <= 0) return 1
  const pow = 10 ** Math.floor(Math.log10(v))
  const n = v / pow
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : 10) * pow
}

export default function BarChart({
  title, points, format = (n: number) => n.toLocaleString('en-US'), empty = 'Nothing reported in this period.',
}: { title: string; points: Point[]; format?: (n: number) => string; empty?: string }) {
  const total = points.reduce((s, p) => s + p.value, 0)
  const W = 380, H = 180, left = 46, right = 6, top = 10, bottom = 24
  const max = niceMax(Math.max(...points.map((p) => p.value), 0))
  const plotW = W - left - right, plotH = H - top - bottom
  const slot = plotW / Math.max(points.length, 1)
  const barW = Math.max(2, Math.min(28, slot - 2))
  const y = (v: number) => top + plotH - (v / max) * plotH
  const every = points.length <= 8 ? 1 : Math.ceil(points.length / 5)
  const ticks = max === 1 ? [0, 1] : [0, max / 2, max]
  return (
    <figure className="chart card">
      <figcaption>
        <strong>{title}</strong>
        <span className="muted small">{format(total)} total</span>
      </figcaption>
      {total === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${format(total)} total across ${points.length} periods`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} className="grid" />
                <text x={left - 6} y={y(t) + 4} textAnchor="end" className="axis">{format(t)}</text>
              </g>
            ))}
            {points.map((p, i) => {
              const x = left + i * slot + (slot - barW) / 2
              const h = (p.value / max) * plotH
              const r = Math.min(4, barW / 2, h)
              const yTop = top + plotH - h
              return (
                <g key={i} className="bar">
                  <rect x={left + i * slot} y={top} width={slot} height={plotH} className="hit" />
                  {h > 0 && (
                    <path d={`M${x},${top + plotH} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${top + plotH} Z`} />
                  )}
                  <title>{`${p.hint ?? p.label}: ${format(p.value)}`}</title>
                  {i % every === 0 && (
                    <text x={left + i * slot + slot / 2} y={H - 8} textAnchor="middle" className="axis">{p.label}</text>
                  )}
                </g>
              )
            })}
          </svg>
          <details>
            <summary className="small">Show as table</summary>
            <table>
              <thead>
                <tr><th>Period</th><th>{title}</th></tr>
              </thead>
              <tbody>
                {points.map((p, i) => (
                  <tr key={i}><td>{p.hint ?? p.label}</td><td>{format(p.value)}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </figure>
  )
}
