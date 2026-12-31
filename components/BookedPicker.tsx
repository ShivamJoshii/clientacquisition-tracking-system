'use client'
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Phone, Search } from 'lucide-react'
import type { BookedCall } from '@/lib/booked'

const TAG = { today: { label: 'Booked', tone: '' }, late: { label: 'Needs a result', tone: 'pending' }, upcoming: { label: 'Upcoming', tone: '' } }

function Row({ call, on }: { call: BookedCall; on?: boolean }) {
  return (
    <div className={`picker-row ${on ? 'on' : ''}`}>
      <div className="picker-top">
        <strong>{call.name}</strong>
        <span className={`tag ${TAG[call.state].tone}`}>{TAG[call.state].label}</span>
      </div>
      <div className="picker-cell"><small>Scheduled</small>{call.when}</div>
      <div className="picker-cell"><small>Email</small>{call.email || '–'}</div>
    </div>
  )
}

// "Who was the call with?": search and pick a booked call, or type a name that is not on the list
// (the children). With nothing booked, only the name field shows.
export default function BookedPicker({ calls, children }: { calls: BookedCall[]; children: React.ReactNode }) {
  const [picked, setPicked] = useState('')
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    // On a phone the keyboard would cover the list, so it only opens when the rep taps the search box.
    if (window.matchMedia('(pointer: fine)').matches) search.current?.focus()
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])

  if (calls.length === 0) return <>{children}</>
  const find = text.trim().toLowerCase()
  const shown = find ? calls.filter((c) => `${c.name} ${c.email}`.toLowerCase().includes(find)) : calls
  const chosen = calls.find((c) => c.id === picked)
  const choose = (v: string) => { setPicked(v); setOpen(false); setText(''); setActive(0) }
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) choose(shown[active].id) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); field.current?.focus() }
  }

  return (
    <>
      <div className="picker" ref={box}>
        <span className="picker-label" id={`${id}-l`}>The call</span>
        {/* Holds the answer, and lets the browser ask for it when nothing is picked. */}
        <input className="picker-must" name="booking_id" value={picked} onChange={() => {}} required tabIndex={-1} aria-hidden="true"
          onInvalid={(e) => e.currentTarget.setCustomValidity(picked ? '' : 'Pick the call first.')} ref={(el) => { if (el && picked) el.setCustomValidity('') }} />
        {chosen ? (
          <div className="picker-chosen"><Row call={chosen} /></div>
        ) : (
          <button type="button" className="picker-field" ref={field} onClick={() => setOpen(!open)}
            aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id}-l ${id}-f`}>
            <Phone size={16} aria-hidden="true" />
            <span id={`${id}-f`}>{picked === 'other' ? 'Not on the list' : 'Choose the call'}</span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
        )}
        {chosen && <button type="button" className="link small" onClick={() => setOpen(!open)}>Change the call</button>}
        {open && (
          <div className="picker-panel">
            <div className="picker-search">
              <Search size={16} aria-hidden="true" />
              <input ref={search} value={text} onChange={(e) => { setText(e.target.value); setActive(0) }} onKeyDown={keys}
                placeholder="Search name or email" aria-label="Search booked calls" role="combobox" aria-expanded="true"
                aria-controls={`${id}-list`} aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
                autoComplete="off" data-1p-ignore data-lpignore="true" />
            </div>
            <div className="picker-list" role="listbox" id={`${id}-list`} aria-label="Booked calls" ref={list}>
              {shown.length === 0 ? <p className="picker-none">No booked call matches. Calls with a result are not listed.</p> : shown.map((c, i) => (
                <div key={c.id} id={`${id}-${i}`} role="option" aria-selected={c.id === picked} onPointerMove={() => setActive(i)} onClick={() => choose(c.id)}>
                  <Row call={c} on={i === active} />
                </div>
              ))}
            </div>
            <button type="button" className="picker-other" onClick={() => choose('other')}>Not on the list? Type the name</button>
          </div>
        )}
      </div>
      {picked === 'other' && children}
    </>
  )
}
