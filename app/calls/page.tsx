import { Suspense } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSettings, getToday, requireRep } from '@/lib/auth'
import { dateField, q } from '@/lib/form'
import { addDays, isDate, prettyDate } from '@/lib/dates'
import { fromStored, isDm } from '@/lib/credit'
import { readCall, readCredit, readSource } from '@/lib/calls'
import { outcomeLabel } from '@/lib/outcomes'
import { money, time } from '@/lib/format'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import CleanupNote from '@/components/CleanupNote'
import DatePicker from '@/components/DatePicker'
import CallForm from '@/components/CallForm'
import CallSearch from '@/components/CallSearch'
import { eocBody, notifyEoc } from '@/lib/notify'

async function addCall(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('closer')
  const today = await getToday()
  const date = dateField(formData, 'date', addDays(today, 365)) ?? today
  const parsed = readCall(formData)
  if (parsed.error) redirect(`/calls?${q({ date, error: parsed.error })}`)
  // A typed name that matches someone already booked for this closer and still waiting for a result
  // fills that call, so the lead is not counted twice. The closest booking to this day wins.
  const { prospect_name, ...result } = parsed.values!
  const { data: waiting } = await supabase
    .from('closer_calls')
    .select('id, prospect_name, report_date')
    .eq('closer_id', rep.id)
    .is('outcome', null)
    .ilike('prospect_name', prospect_name.replace(/[%_\\]/g, '\\$&'))
  const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(date))
  const match = [...(waiting ?? [])].sort((a, b) => gap(a.report_date) - gap(b.report_date))[0]
  if (match) {
    if (!result.outcome)
      redirect(`/calls?${q({ date: match.report_date, ok: `${match.prospect_name} is already on your list for ${prettyDate(match.report_date)}.` })}`)
    const { error: e } = await supabase.from('closer_calls').update(result).eq('id', match.id)
    if (e) redirect(`/calls?${q({ date, error: e.message })}`)
    const { data: after } = await supabase.from('closer_calls').select('report_date').eq('id', match.id).maybeSingle()
    const landed = after?.report_date ?? match.report_date
    await notifyEoc(await eocBody(supabase, { ...result, prospect_name: match.prospect_name }, rep.name, landed, match.id))
    redirect(`/calls?${q({ date: landed, ok: `${match.prospect_name} was already booked for you, so the result went on that booking.` })}`)
  }
  const credit = readCredit(formData)
  if (credit.error) redirect(`/calls?${q({ date, error: credit.error })}`)
  const { error } = await supabase.from('closer_calls').insert({
    closer_id: rep.id,
    report_date: date,
    ...credit.values,
    source_id: readSource(formData) ?? null,
    ...parsed.values,
  })
  if (!error && parsed.values!.outcome) await notifyEoc(await eocBody(supabase, parsed.values!, rep.name, date > today ? today : date))
  // A result recorded on a later day's call lands on today, the day it happened.
  const landed = !error && parsed.values!.outcome && date > today ? today : date
  redirect(`/calls?${q(error ? { date, error: error.message } : { date: landed, ok: landed === date ? 'Call saved.' : 'Call saved on today, since it already has a result.' })}`)
}

async function confirmEod(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('closer')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const from = dateField(formData, 'from', today) ?? date
  const cashRaw = String(formData.get('eod_cash') ?? '').trim()
  if (cashRaw && !/^\d+(\.\d{1,2})?$/.test(cashRaw)) redirect(`/calls?${q({ date: from, error: 'Cash collected must be a number.' })}`)
  const notes = String(formData.get('eod_notes') ?? '').trim() || null
  const { error } = await supabase
    .from('closer_eod')
    .upsert({ closer_id: rep.id, report_date: date, cash_collected: cashRaw ? Number(cashRaw) : null, notes }, { onConflict: 'closer_id,report_date', ignoreDuplicates: true })
  redirect(`/calls?${q(error ? { date: from, error: error.message } : { date: from, ok: `EOD saved for ${prettyDate(date)}. Thanks!` })}`)
}

export default async function MyCalls({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('closer')
  const [today, settings] = await Promise.all([getToday(), getSettings()])
  const horizon = addDays(today, 365)
  const date = isDate(sp.date) && sp.date <= horizon ? sp.date : today

  const [{ data: calls }, { data: eod }, { data: setters }, { data: triagers }, { data: reasons }, { data: overdue }, { count: upcoming }, { data: sources }, { data: booked }] = await Promise.all([
    supabase
      .from('closer_calls')
      .select('id, prospect_name, setter_id, dm_setter_id, triager_id, outcome, cash_collected, notes, submitted_at, lead_id, source_id')
      .eq('closer_id', rep.id)
      .eq('report_date', date)
      .order('submitted_at'),
    supabase.from('closer_eod').select('confirmed_at, cash_collected, notes').eq('closer_id', rep.id).eq('report_date', date).maybeSingle(),
    supabase.from('reps').select('id, name, roles').overlaps('roles', ['setter', 'dm_setter']).eq('active', true).order('name'),
    supabase.from('reps').select('id, name').contains('roles', ['triager']).eq('active', true).order('name'),
    supabase.from('dq_reasons').select('id, name').eq('active', true).order('sort').order('name'),
    supabase.from('closer_calls').select('id, prospect_name, report_date').eq('closer_id', rep.id).is('outcome', null)
      .lt('report_date', today).order('report_date').limit(50),
    supabase.from('closer_calls').select('id', { count: 'exact', head: true }).eq('closer_id', rep.id).is('outcome', null)
      .gt('report_date', today),
    supabase.from('lead_sources').select('id, name').eq('active', true).order('sort').order('name'),
    supabase.from('closer_calls').select('id, prospect_name, report_date, outcome').eq('closer_id', rep.id)
      .order('report_date', { ascending: false }).order('submitted_at').limit(1000),
  ])
  // Days in the last two weeks with no confirmed EOD. Every day counts, calls or not.
  const [{ data: started }, { data: me }] = await Promise.all([
    supabase.from('settings').select('leads_since').single(),
    supabase.from('reps').select('created_at').eq('id', rep.id).single(),
  ])
  const joined = me?.created_at ? new Intl.DateTimeFormat('en-CA', { timeZone: settings.time_zone }).format(new Date(me.created_at)) : ''
  const since = [addDays(today, -14), started?.leads_since ?? '', joined].sort().at(-1)!
  const { data: confirmed } = await supabase.from('closer_eod').select('report_date').eq('closer_id', rep.id).gte('report_date', since)
  const have = new Set((confirmed ?? []).map((e) => e.report_date))
  const owed: string[] = []
  for (let d = since; d < today; d = addDays(d, 1)) if (!have.has(d)) owed.push(d)
  const mine = [...(booked ?? [])].sort((a, b) => a.report_date.localeCompare(b.report_date))
  const pendingToday = (calls ?? []).filter((c) => !c.outcome).length
  const dms = (setters ?? []).filter((s) => isDm(s.roles))
  const team = { phone: (setters ?? []).filter((s) => !isDm(s.roles)), dm: dms, triager: triagers ?? [] }
  const dmIds = new Set(dms.map((s) => s.id))
  const broughtBy = (c: { setter_id: string | null; dm_setter_id: string | null; triager_id: string | null }) => {
    const by = fromStored(c, dmIds)
    const parts = [
      by.triager && `Triager: ${triagers?.find((x) => x.id === by.triager)?.name ?? 'Former rep'}`,
      by.phone && `Phone setter: ${setters?.find((x) => x.id === by.phone)?.name ?? 'Former rep'}`,
      by.dm && `DM setter: ${setters?.find((x) => x.id === by.dm)?.name ?? 'Former rep'}`,
    ].filter(Boolean)
    return parts.length ? parts.join(' · ') : 'Nobody credited'
  }

  return (
    <>
      <Nav rep={rep} active="/calls" />
      <main className="narrow">
        <h1>My calls</h1>
        <Flash ok={sp.ok} error={sp.error} />
        {date === today && <CleanupNote supabase={supabase} repId={rep.id} today={today} />}
        {(overdue ?? []).length > 0 && (
          <div className="card stack needs">
            <h3>Needs an outcome <span className="tag pending">{overdue!.length}</span></h3>
            <p className="muted small">These calls were booked for an earlier day and have no result yet.</p>
            <ul className="calls card-stack">
              {overdue!.map((c, i) => (
                <li key={c.id} style={{ '--i': i } as React.CSSProperties}>
                  <Link href={`/calls/${c.id}`}>
                    <strong>{c.prospect_name}</strong>
                    <span className="tag pending">{prettyDate(c.report_date)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {owed.length > 0 && (
          <div className="card stack needs" id="eod-owed">
            <h3>EOD not confirmed <span className="tag pending">{owed.length}</span></h3>
            <p className="muted small">Recording your calls does not confirm the day. Confirm each day here, also the days you had no calls. Until then it shows as missed.</p>
            <ul className="calls">
              {owed.map((d) => (
                <li key={d} data-owed={d}>
                  <form action={confirmEod} className="owed-row">
                    <input type="hidden" name="date" value={d} />
                    <input type="hidden" name="from" value={date} />
                    <Link href={`/calls?date=${d}`}><strong>{prettyDate(d)}</strong></Link>
                    <button className="small-btn secondary">Confirm EOD</button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="card stack">
          <Suspense>
            <DatePicker value={date} max={horizon} label="Day" />
          </Suspense>
          {(calls ?? []).length === 0 ? (
            <p className="muted">No calls booked or logged for {prettyDate(date)}.</p>
          ) : (
            <ul className="calls">
              {calls!.map((c) => (
                <li key={c.id}>
                  <Link href={`/calls/${c.id}`}>
                    <strong>{c.prospect_name}</strong>
                    <span className={`tag ${c.outcome ?? 'pending'}`}>{outcomeLabel(c.outcome)}</span>
                    <span className="small muted">
                      {broughtBy(c)}
                      {c.source_id && ` · Source: ${sources?.find((x) => x.id === c.source_id)?.name ?? 'Other'}`}
                      {c.cash_collected != null && ` · ${money(c.cash_collected)}`} · {time(c.submitted_at, settings.time_zone)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {!!upcoming && <p className="muted small">{upcoming} booked for later days. <a href="#all-calls">See all my calls</a></p>}
          {eod ? (
            <p className="flash ok">
              EOD confirmed for {prettyDate(date)} at {time(eod.confirmed_at, settings.time_zone)}.
              {eod.cash_collected != null && ` Other cash collected: ${money(eod.cash_collected)}.`}
              {eod.notes && ` ${eod.notes}`}
            </p>
          ) : date > today ? (
            <p className="muted small">These calls are booked for a later day. If one happens early, tap it and record the outcome: it moves to today.</p>
          ) : (
            <form action={confirmEod}>
              <input type="hidden" name="date" value={date} />
              <label>
                Cash collected today outside the calls above (optional)
                <input name="eod_cash" inputMode="decimal" placeholder="0" />
                <span className="small muted">For payments that came in without a call, like an instalment. Cash on a call goes on that call.</span>
              </label>
              <label>
                Notes (optional)
                <textarea name="eod_notes" rows={2} maxLength={4000} />
              </label>
              {pendingToday > 0 && (
                <p className="muted small">{pendingToday} of these still need an outcome. Tap a call to record what happened.</p>
              )}
              <button className="secondary">
                Confirm EOD for {prettyDate(date)}
                {(calls ?? []).length === 0 && ' (no calls today)'}
              </button>
            </form>
          )}
        </div>

        <CallSearch calls={mine} today={today} />

        <h2>Add a call that is not on the list</h2>
        <CallForm action={addCall} team={team} reasons={reasons ?? []} sources={sources ?? []} booked={[...new Set(mine.filter((b) => !b.outcome).map((b) => b.prospect_name))]} date={date} submitLabel="Save call" key={`${date}-${calls?.length}`} />
      </main>
    </>
  )
}
