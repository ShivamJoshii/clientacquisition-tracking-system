import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getToday, requireRep } from '@/lib/auth'
import { count, dateField, q } from '@/lib/form'
import { isDate, prettyDate } from '@/lib/dates'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import CleanupNote from '@/components/CleanupNote'
import DatePicker from '@/components/DatePicker'
import LeadSection from '@/components/LeadSection'
import { appLink, notifyEod } from '@/lib/notify'

const FIELDS = [
  { name: 'calls_on_calendar', label: 'Calls on calendar' },
  { name: 'calls_held', label: 'Calls held' },
  { name: 'dq', label: 'DQ' },
] as const

async function save(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('triager')
  const today = await getToday()
  const date = dateField(formData, 'date', today)
  const v = Object.fromEntries(FIELDS.map((f) => [f.name, count(formData, f.name)]))
  const back = (p: Record<string, string>) => redirect(`/triager?${q({ date: date ?? today, ...p })}`)
  if (!date || Object.values(v).some((n) => n === null)) back({ error: 'Enter whole numbers in every field.' })
  if (v.calls_held! > v.calls_on_calendar!) back({ error: 'Calls held cannot be more than calls on calendar.' })
  if (v.dq! > v.calls_held!) back({ error: 'DQ cannot be more than calls held.' })
  const g = String(formData.get('ghl_updated') ?? '')
  if (g !== 'yes' && g !== 'no') back({ error: 'Say whether you updated the dispositions in GHL.' })
  const ghl_updated = g === 'yes'
  const { data: saved, error } = await supabase
    .from('triager_eod')
    .upsert({ rep_id: rep.id, report_date: date, ...v, ghl_updated, submitted_at: new Date().toISOString() }, { onConflict: 'rep_id,report_date' })
    .select('pushed_to_closer')
    .maybeSingle()
  if (!error)
    await notifyEod({
      role: 'triager', name: rep.name, date: date as string, ...v, no_shows: v.calls_on_calendar! - v.calls_held!,
      pushed_to_closer: saved?.pushed_to_closer ?? 0, ghl_updated: ghl_updated ? 'Yes' : 'Not yet', link: appLink(`/triager?date=${date}`),
    })
  back(error ? { error: error.message } : { ok: '1' })
}

export default async function TriagerEOD({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('triager')
  const today = await getToday()
  const date = isDate(sp.date) && sp.date <= today ? sp.date : today
  const { data: entry } = await supabase
    .from('triager_eod')
    .select('calls_on_calendar, calls_held, pushed_to_closer, dq, ghl_updated')
    .eq('rep_id', rep.id)
    .eq('report_date', date)
    .maybeSingle()

  return (
    <>
      <Nav rep={rep} active="/triager" />
      <main className="narrow">
        <h1>Triager EOD</h1>
        <p className="muted">
          {prettyDate(date)} · {entry ? 'Already submitted. Saving again updates it.' : 'Not submitted yet.'}
        </p>
        <Flash ok={sp.ok === '1' ? `Saved for ${prettyDate(date)}.` : sp.ok} error={sp.error} />
        {date === today && <CleanupNote supabase={supabase} repId={rep.id} today={today} />}
        <form action={save} className="card stack" key={date}>
          <label>
            Triager
            <input value={rep.name} disabled />
          </label>
          <Suspense>
            <DatePicker value={date} max={today} />
          </Suspense>
          <input type="hidden" name="date" value={date} />
          {FIELDS.map((f) => (
            <label key={f.name}>
              {f.label}
              <input
                name={f.name}
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                required
                defaultValue={entry?.[f.name] ?? ''}
              />
            </label>
          ))}
          <p className="muted small">
            No-shows are worked out for you: calls on calendar minus calls held. Pushed to a closer is counted from the
            leads you add below.
          </p>
          <label>
            Did you update the disposition in GHL for every call today?
            <select name="ghl_updated" defaultValue={entry?.ghl_updated == null ? '' : entry.ghl_updated ? 'yes' : 'no'} required>
              <option value="" disabled>Pick yes or not yet</option>
              <option value="yes">Yes, GHL is updated</option>
              <option value="no">Not yet</option>
            </select>
            <span className="small muted">After every call, mark what happened in GHL too.</span>
          </label>
          <button>{entry ? 'Update EOD' : 'Submit EOD'}</button>
        </form>
        <LeadSection supabase={supabase} repId={rep.id} role="triager" date={date} />
      </main>
    </>
  )
}
