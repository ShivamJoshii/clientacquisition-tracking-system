'use client'
import { useState } from 'react'
import Link from 'next/link'
import { prettyDate } from '@/lib/dates'
import { outcomeLabel } from '@/lib/outcomes'

type Call = { id: string; prospect_name: string; report_date: string; outcome: string | null }

// Every call on this closer's name, whatever its day. With no search it lists the ones still waiting
// for a result; typing a name also finds calls that already have one, so they can be corrected.
export default function CallSearch({ calls, today }: { calls: Call[]; today: string }) {
  const [text, setText] = useState('')
  const [all, setAll] = useState(false)
  const find = text.trim().toLowerCase()
  const open = calls.filter((c) => !c.outcome)
  const shown = find ? calls.filter((c) => c.prospect_name.toLowerCase().includes(find)) : open
  const visible = all || find ? shown : shown.slice(0, 8)
  const when = (c: Call) =>
    c.report_date === today ? 'Today' : `${prettyDate(c.report_date)}${!c.outcome && c.report_date < today ? ' · late' : ''}`
  return (
    <div className="card stack" id="all-calls">
      <h3>All my calls <span className="tag pending">{open.length} open</span></h3>
      <label>
        Search by name
        <input type="search" name="call_search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a prospect's name" autoComplete="off" />
      </label>
      {visible.length === 0 ? (
        <p className="muted">{find ? 'No call with that name is assigned to you.' : 'Every call assigned to you has a result.'}</p>
      ) : (
        <ul className="calls">
          {visible.map((c) => (
            <li key={c.id}>
              <Link href={`/calls/${c.id}`}>
                <strong>{c.prospect_name}</strong>
                <span className={`tag ${c.outcome ?? 'pending'}`}>{outcomeLabel(c.outcome)}</span>
                <span className="small muted">{when(c)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!all && !find && shown.length > visible.length && (
        <button type="button" className="secondary" onClick={() => setAll(true)}>Show all {shown.length} open calls</button>
      )}
      <p className="muted small">Tap anyone to record what happened. A result on a later day&apos;s call moves it to today.</p>
    </div>
  )
}
