export default function Flash({ ok, error }: { ok?: string; error?: string }) {
  if (error) return <p className="flash err">{error}</p>
  if (ok) return <p className="flash ok">{ok}</p>
  return null
}
