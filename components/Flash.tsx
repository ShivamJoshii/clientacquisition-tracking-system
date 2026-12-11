'use client'
import { useEffect, useState } from 'react'

// A toast: opens with a spring, shows a drawn check or an alert, and success closes itself
// as its track runs out. Reports and EOD confirmations also set off the confetti.
export default function Flash({ ok, error }: { ok?: string; error?: string }) {
  const msg = error || ok
  const kind = error ? 'err' : 'ok'
  const [state, setState] = useState<'open' | 'closing' | 'closed'>('open')
  useEffect(() => {
    setState('open')
    if (!msg || kind === 'err') return
    const t = setTimeout(() => setState('closing'), 7000)
    return () => clearTimeout(t)
  }, [msg, kind])
  if (!msg || state === 'closed') return null
  const celebrate = kind === 'ok' && /^(Saved for|EOD confirmed)/.test(msg)
  return (
    <p
      className={`flash ${kind} toast${state === 'closing' ? ' closing' : ''}`}
      role={kind === 'err' ? 'alert' : 'status'}
      data-celebrate={celebrate ? '1' : undefined}
      onAnimationEnd={(e) => e.animationName === 'toast-out' && setState('closed')}
    >
      <svg className="toast-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        {kind === 'ok' ? <path d="M7.5 12.5l3 3 6-6.5" /> : <path d="M12 7v6M12 16.5v.5" />}
      </svg>
      <span className="toast-text">{msg}</span>
      <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => setState('closing')}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
      {kind === 'ok' && <span className="toast-track" aria-hidden="true" />}
    </p>
  )
}
