import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getToday, requireRep } from '@/lib/auth'
import { count, dateField, q } from '@/lib/form'
import { isDate, prettyDate } from '@/lib/dates'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import DatePicker from '@/components/DatePicker'

async function save(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('setter')
  const today = await getToday()
  const date = dateField(formData, 'date', today)
  const dials = count(formData, 'dials')
  const sets = count(formData, 'sets_booked')
  if (!date || dials === null || sets === null) {
    redirect(`/setter?${q({ date: date ?? today, error: 'Enter whole numbers for dials and sets.' })}`)
  }
  const { error } = await supabase
    .from('setter_eod')
    .upsert(
      { rep_id: rep.id, report_date: date, dials, sets_booked: sets, submitted_at: new Date().toISOString() },
      { onConflict: 'rep_id,report_date' },
    )
  redirect(`/setter?${q(error ? { date, error: error.message } : { date, ok: '1' })}`)
}

export default async function SetterEOD({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('setter')
  const today = await getToday()
  const date = isDate(sp.date) && sp.date <= today ? sp.date : today
  const { data: entry } = await supabase
    .from('setter_eod')
    .select('dials, sets_booked, updated_at')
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
        <Flash ok={sp.ok ? `Saved for ${prettyDate(date)}.` : undefined} error={sp.error} />
        <form action={save} className="card stack" key={date}>
          <label>
            Setter
            <input value={rep.name} disabled />
          </label>
          <Suspense>
            <DatePicker value={date} max={today} />
          </Suspense>
          <input type="hidden" name="date" value={date} />
          <label>
            Dials
            <input name="dials" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.dials ?? ''} />
          </label>
          <label>
            Sets booked
            <input name="sets_booked" type="number" inputMode="numeric" min={0} step={1} required defaultValue={entry?.sets_booked ?? ''} />
          </label>
          <button>{entry ? 'Update EOD' : 'Submit EOD'}</button>
        </form>
      </main>
    </>
  )
}
