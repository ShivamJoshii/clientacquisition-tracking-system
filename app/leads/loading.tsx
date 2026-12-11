// Shown while a screen loads: the page's shape in shimmering blocks, then the content fades in over it.
export default function Loading() {
  return (
    <>
      <div className="nav skeleton-nav" aria-hidden="true" />
      <main className="wide" aria-busy="true" aria-label="Loading">
        <div className="sk sk-title" />
        <div className="tiles">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="sk sk-tile" style={{ animationDelay: `${i * 70}ms` }} />
          ))}
        </div>
        <div className="sk sk-block" />
        <p className="shimmer-text small">Loading your numbers</p>
      </main>
    </>
  )
}
