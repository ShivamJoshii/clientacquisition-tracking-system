'use client'
import { useEffect, useRef, useState } from 'react'
import { EOD_NOTE, notSet, notSetQuestion } from '@/lib/notes'

// The required notes box on a setter EOD. It watches the numbers above it: when more people
// were a fit than were set, it asks why instead of the general question.
export default function EodNoteField({ fit, sets, fitCount, setCount, defaultValue }: {
  fit: string; sets: string; fitCount: number; setCount: number; defaultValue: string
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  const [gap, setGap] = useState(notSet(fitCount, setCount))
  useEffect(() => {
    const form = box.current?.form
    if (!form) return
    const read = (name: string) => Number((form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? 0)
    const update = () => setGap(notSet(read(fit), read(sets)))
    update()
    form.addEventListener('input', update)
    return () => form.removeEventListener('input', update)
  }, [fit, sets])
  return (
    <label>
      Notes
      <span className={gap > 0 ? 'note warn' : 'small muted'} data-not-set={gap}>
        {gap > 0 ? `${notSetQuestion(gap)} Go person by person.` : `${EOD_NOTE} Patterns you noticed, important conversations.`}
      </span>
      <textarea ref={box} name="notes" rows={4} maxLength={4000} required defaultValue={defaultValue} />
    </label>
  )
}
