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

async function save(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('setter')
  const today = await getToday()
  const date = dateField(formData, 'date', today)
  const n = (k: string) => count(formData, k)
  const dials = n('dials'), talk_minutes = n('talk_minutes'), pickups = n('pickups'), conversations = n('conversations')
  const quality_convos = n('quality_convos'), disqualified = n('disqualified'), sets_reported = n('sets_reported')
  const notes = readNotes(formData)
  const fail = (error: string): never => redirect(`/setter?${q({ date: date ?? today, error })}`)
  if (!date || [dials, talk_minutes, pickups, conversations, quality_convos, disqualified, sets_reported].some((v) => v === null))
    fail('Enter a whole number in every box. Use 0 where there were none.')
  if (talk_minutes! > 1440) fail('Talk time is in minutes and cannot be more than a full day.')
  if (pickups! > dials!) fail('Connects cannot be more than dials.')
  if (conversations! > pickups!) fail('Conversations cannot be more than connects.')
  if (quality_convos! + disqualified! > conversations!) fail('Qualified plus disqualified cannot be more than conversations.')
  if (!notes) {
    const gap = notSet(quality_convos!, sets_reported!)
    fail(gap ? `Add a note. ${notSetQuestion(gap)}` : 'Add a note about your day before you submit.')
  }
  const { error } = await supabase
    .from('setter_eod')
    .upsert(
      {
        rep_id: rep.id, report_date: date, dials, talk_minutes, pickups, conversations, quality_convos, disqualified,
        sets_reported, notes, submitted_at: new Date().toISOString(),
      },
      { onConflict: 'rep_id,report_date' },
    )
  const day = date as string
  if (!error)
    await notifyEod({
      role: 'setter', name: rep.name, date: day, dials, pickups, conversations, quality_convos, disqualified, talk_minutes,
      sets: sets_reported, notes, link: appLink(`/setter?date=${day}`),
    })
  redirect(`/setter?${q(error ? { date: day, error: error.message } : { date: day, ok: '1' })}${error || !sets_reported ? '' : '#sets'}`)
}

export default async function SetterEOD({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('setter')
  const today = await getToday()
  const date = isDate(sp.date) && sp.date <= today ? sp.date : today
  const { data: entry } = await supabase
    .from('setter_eod')
    .select('dials, talk_minutes, pickups, conversations, quality_convos, disqualified, sets_reported, sets_booked, notes, updated_at')
    .eq('rep_id', rep.id)
    .eq('report_date', date)
    .maybeSingle()

  return (
    <>
      <Nav rep={rep} active="/setter" />
      <main className="narrow">
        <h1>Setter EOD</h1>
        <p className="muted">
          {prettyDate(date)} · {entry ? 'Already submitted. Saving again updates it.' : 'Not submitted yet.'}
        </p>
        <Flash ok={sp.ok === '1' ? `Saved for ${prettyDate(date)}.` : sp.ok} error={sp.error} />
        {date === today && <CleanupNote supabase={supabase} repId={rep.id} today={today} />}
        <form action={save} className="card stack" key={date}>
          <label>
            Setter
            <input value={rep.name} disabled />
          </label>
          <Suspense>
            <DatePicker value={date} max={today} />
          </Suspense>
          <input type="hidden" name="date" value={date} />
          <h2>Step 1: your numbers</h2>
          <label>
            Dials
            <input name="dials" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.dials ?? ''} />
          </label>
          <label>
            Talk time (minutes)
            <input name="talk_minutes" type="number" inputMode="numeric" min={0} step={1} required max={1440} defaultValue={entry?.talk_minutes ?? ''} />
            <span className="small muted">Total time on the phone today, in minutes.</span>
          </label>
          <label>
            Connects
            <input name="pickups" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.pickups ?? ''} />
            <span className="small muted">Dials where someone answered.</span>
          </label>
          <label>
            Conversations
            <input name="conversations" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.conversations ?? ''} />
            <span className="small muted">Connects that turned into a real conversation.</span>
          </label>
          <label>
            Qualified conversations
            <input name="quality_convos" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.quality_convos ?? ''} />
            <span className="small muted">Conversations with someone who is a fit.</span>
          </label>
          <label>
            Disqualified conversations
            <input name="disqualified" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.disqualified ?? ''} />
            <span className="small muted">Conversations with someone who is not a fit.</span>
          </label>
          <label>
            Sets
            <input name="sets_reported" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.sets_reported ?? ''} />
            <span className="small muted">Calls you booked with a closer today. Step 2 asks who they were.</span>
          </label>
          <EodNoteField fit="quality_convos" sets="sets_reported" fitCount={entry?.quality_convos ?? 0} setCount={entry?.sets_reported ?? 0} defaultValue={entry?.notes ?? ''} />
          <button>{entry ? 'Update EOD' : 'Submit EOD'}</button>
        </form>
        <LeadSection supabase={supabase} repId={rep.id} role="setter" date={date} expected={entry ? (entry.sets_reported ?? undefined) : undefined} step />
      </main>
    </>
  )
}
