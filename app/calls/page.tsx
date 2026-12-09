import { Suspense } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSettings, getToday, requireRep } from '@/lib/auth'
import { dateField, q } from '@/lib/form'
import { isDate, prettyDate } from '@/lib/dates'
import { readCall, readSetter, readTriager } from '@/lib/calls'
import { outcomeLabel } from '@/lib/outcomes'
import { money, time } from '@/lib/format'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import DatePicker from '@/components/DatePicker'
import CallForm from '@/components/CallForm'

async function addCall(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('closer')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const parsed = readCall(formData)
  if (parsed.error) redirect(`/calls?${q({ date, error: parsed.error })}`)
  const { error } = await supabase.from('closer_calls').insert({
    closer_id: rep.id,
    report_date: date,
    setter_id: readSetter(formData),
    triager_id: readTriager(formData),
    ...parsed.values,
  })
  redirect(`/calls?${q(error ? { date, error: error.message } : { date, ok: 'Call saved.' })}`)
}

async function confirmEod(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('closer')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const { error } = await supabase
    .from('closer_eod')
    .upsert({ closer_id: rep.id, report_date: date }, { onConflict: 'closer_id,report_date', ignoreDuplicates: true })
  redirect(`/calls?${q(error ? { date, error: error.message } : { date, ok: 'EOD confirmed. Thanks!' })}`)
}

export default async function MyCalls({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('closer')
  const [today, settings] = await Promise.all([getToday(), getSettings()])
  const date = isDate(sp.date) && sp.date <= today ? sp.date : today

  const [{ data: calls }, { data: eod }, { data: setters }, { data: triagers }] = await Promise.all([
    supabase
      .from('closer_calls')
      .select('id, prospect_name, setter_id, triager_id, outcome, cash_collected, quality, notes, submitted_at')
      .eq('closer_id', rep.id)
      .eq('report_date', date)
      .order('submitted_at'),
    supabase.from('closer_eod').select('confirmed_at').eq('closer_id', rep.id).eq('report_date', date).maybeSingle(),
    supabase.from('reps').select('id, name').contains('roles', ['setter']).eq('active', true).order('name'),
    supabase.from('reps').select('id, name').contains('roles', ['triager']).eq('active', true).order('name'),
  ])
  const setterName = (id: string | null) => setters?.find((s) => s.id === id)?.name ?? 'Unassigned'
  const triagerName = (id: string | null) => triagers?.find((s) => s.id === id)?.name

  return (
    <>
      <Nav rep={rep} active="/calls" />
      <main className="narrow">
        <h1>My calls</h1>
        <Flash ok={sp.ok} error={sp.error} />
        <div className="card stack">
          <Suspense>
            <DatePicker value={date} max={today} label="Day" />
          </Suspense>
          {(calls ?? []).length === 0 ? (
            <p className="muted">No calls logged for {prettyDate(date)}.</p>
          ) : (
            <ul className="calls">
              {calls!.map((c) => (
                <li key={c.id}>
                  <Link href={`/calls/${c.id}`}>
                    <strong>{c.prospect_name}</strong>
                    <span className={`tag ${c.outcome ?? 'pending'}`}>{outcomeLabel(c.outcome)}</span>
                    <span className="small muted">
                      Setter: {setterName(c.setter_id)}
                      {c.triager_id && ` · Triager: ${triagerName(c.triager_id)}`}
                      {c.quality && ` · Quality ${c.quality}/5`}
                      {c.outcome === 'closed_won' && ` · ${money(c.cash_collected)}`} · {time(c.submitted_at, settings.time_zone)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {eod ? (
            <p className="flash ok">
              EOD confirmed for {prettyDate(date)} at {time(eod.confirmed_at, settings.time_zone)}.
            </p>
          ) : (
            <form action={confirmEod}>
              <input type="hidden" name="date" value={date} />
              <button className="secondary">
                Confirm EOD for {prettyDate(date)}
                {(calls ?? []).length === 0 && ' (no calls today)'}
              </button>
            </form>
          )}
        </div>

        <h2>Add a call</h2>
        <CallForm action={addCall} setters={setters ?? []} triagers={triagers ?? []} date={date} submitLabel="Save call" key={`${date}-${calls?.length}`} />
      </main>
    </>
  )
}
