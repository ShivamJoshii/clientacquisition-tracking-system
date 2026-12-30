import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getToday, requireRep } from '@/lib/auth'
import { count, dateField, q } from '@/lib/form'
import { isDate, prettyDate } from '@/lib/dates'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import CleanupNote from '@/components/CleanupNote'
import DatePicker from '@/components/DatePicker'
import EodNoteField from '@/components/EodNoteField'
import LeadSection from '@/components/LeadSection'
import { notSet, notSetQuestion, readNotes } from '@/lib/notes'
import { appLink, notifyEod } from '@/lib/notify'

const FIELDS = [
  { name: 'new_messages', label: 'New messages', hint: 'New conversations you started or answered on WhatsApp and Instagram.' },
  { name: 'follow_ups', label: 'Follow ups', hint: 'Messages sent to people you had already spoken to.' },
  { name: 'quality_convos', label: 'Quality conversations', hint: 'Real back-and-forth with someone who could be a fit.' },
  { name: 'links_sent', label: 'Booking links sent', hint: '' },
  { name: 'calls_booked', label: 'Calls booked', hint: 'Calls booked with a closer today. Step 2 asks who they were.' },
] as const

async function save(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('dm_setter')
  const today = await getToday()
  const date = dateField(formData, 'date', today)
  const values = Object.fromEntries(FIELDS.map((f) => [f.name, count(formData, f.name)]))
  if (!date || Object.values(values).some((v) => v === null))
    redirect(`/dm?${q({ date: date ?? today, error: 'Enter a whole number in every box. Use 0 where there were none.' })}`)
  const notes = readNotes(formData)
  if (!notes) {
    const gap = notSet(values.quality_convos!, values.calls_booked!)
    redirect(`/dm?${q({ date: date ?? today, error: gap ? `Add a note. ${notSetQuestion(gap)}` : 'Add a note about your day before you submit.' })}`)
  }
  const { error } = await supabase
    .from('dm_setter_eod')
    .upsert({ rep_id: rep.id, report_date: date, ...values, notes, submitted_at: new Date().toISOString() }, { onConflict: 'rep_id,report_date' })
  const day = date as string
  if (!error) await notifyEod({ role: 'dm_setter', name: rep.name, date: day, ...values, notes, link: appLink(`/dm?date=${day}`) })
  redirect(`/dm?${q(error ? { date: day, error: error.message } : { date: day, ok: '1' })}${error || !values.calls_booked ? '' : '#sets'}`)
}

export default async function DmSetterEOD({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('dm_setter')
  const today = await getToday()
  const date = isDate(sp.date) && sp.date <= today ? sp.date : today
  const { data: entry } = await supabase
    .from('dm_setter_eod')
    .select('new_messages, follow_ups, quality_convos, links_sent, calls_booked, notes, updated_at')
    .eq('rep_id', rep.id)
    .eq('report_date', date)
    .maybeSingle()

  return (
    <>
      <Nav rep={rep} active="/dm" />
      <main className="narrow">
        <h1>DM setter EOD</h1>
        <p className="muted">
          {prettyDate(date)} · {entry ? 'Already submitted. Saving again updates it.' : 'Not submitted yet.'}
        </p>
        <Flash ok={sp.ok === '1' ? `Saved for ${prettyDate(date)}.` : sp.ok} error={sp.error} />
        {date === today && <CleanupNote supabase={supabase} repId={rep.id} today={today} />}
        <form action={save} className="card stack" key={date}>
          <label>
            DM setter
            <input value={rep.name} disabled />
          </label>
          <Suspense>
            <DatePicker value={date} max={today} />
          </Suspense>
          <input type="hidden" name="date" value={date} />
          <h2>Step 1: your numbers</h2>
          <p className="muted small">WhatsApp and Instagram together.</p>
          {FIELDS.map((f) => (
            <label key={f.name}>
              {f.label}
              <input name={f.name} type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.[f.name] ?? ''} />
              {f.hint && <span className="small muted">{f.hint}</span>}
            </label>
          ))}
          <EodNoteField fit="quality_convos" sets="calls_booked" fitCount={entry?.quality_convos ?? 0} setCount={entry?.calls_booked ?? 0} defaultValue={entry?.notes ?? ''} />
          <button>{entry ? 'Update EOD' : 'Submit EOD'}</button>
        </form>
        <LeadSection supabase={supabase} repId={rep.id} role="dm_setter" date={date} expected={entry ? entry.calls_booked : undefined} step />
      </main>
    </>
  )
}
