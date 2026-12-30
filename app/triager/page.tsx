import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getSettings, getToday, requireRep } from '@/lib/auth'
import { dateField, q } from '@/lib/form'
import { addDays, isDate, prettyDate } from '@/lib/dates'
import { money, time } from '@/lib/format'
import { prettyTime, readLead } from '@/lib/leads'
import { readTriage, triageLabel } from '@/lib/triage'
import { readNotes } from '@/lib/notes'
import { setLeadFlag } from '@/lib/actions'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import CleanupNote from '@/components/CleanupNote'
import DatePicker from '@/components/DatePicker'
import TriageForm from '@/components/TriageForm'
import { bookedList, readBooked } from '@/lib/booked'
import { appLink, callNotes, notifyEod } from '@/lib/notify'

const back = (date: string, p: Record<string, string> = {}) => redirect(`/triager?${q({ date, ...p })}`)

// Logs one triage call. Pushed to Closer books the lead first (the same lead a setter adds),
// so the closer sees it on My calls; the triage call then points at that lead.
async function addTriage(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('triager')
  const today = await getToday()
  const from = dateField(formData, 'date', today) ?? today
  const { booking, error: gone } = await readBooked(supabase, 'triage', formData)
  if (gone) back(from, { error: gone })
  // A picked call belongs to the day it was booked for; one that happened early lands on today.
  const date = booking ? (booking.day > today ? today : booking.day) : from
  const parsed = readTriage(formData)
  if (parsed.error) back(from, { error: parsed.error })
  const v = parsed.values!
  let lead_id: string | null = null
  if (v.outcome === 'pushed') {
    formData.set('lead_name', v.prospect_name)
    const lead = readLead(formData, date)
    if (lead.error) back(date, { error: lead.error })
    const { data, error } = await supabase
      .from('leads')
      .insert({ ...lead.values!, booked_by: rep.id, booked_role: 'triager', booked_on: date })
      .select('id')
      .single()
    if (error) back(date, { error: error.message })
    lead_id = data!.id
  }
  const { error } = await supabase.from('triage_calls').insert({ ...v, triager_id: rep.id, report_date: date, lead_id, booking_id: booking?.booking_id ?? null })
  if (error) {
    // Do not leave a booked lead behind when the call itself could not be saved.
    if (lead_id) await supabase.from('leads').delete().eq('id', lead_id)
    back(date, { error: error.message })
  }
  back(date, { ok: `Saved: ${v.prospect_name}, ${triageLabel(v.outcome)}.` })
}

// Removes a call logged by mistake. A pushed call goes by removing its lead (the call follows).
async function removeTriage(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('triager', 'manager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const id = String(formData.get('id'))
  const { data: call } = await supabase.from('triage_calls').select('lead_id').eq('id', id).maybeSingle()
  const { error } = call?.lead_id
    ? await supabase.from('leads').delete().eq('id', call.lead_id)
    : await supabase.from('triage_calls').delete().eq('id', id)
  back(date, error ? { error: error.message } : { ok: 'Call removed.' })
}

async function setGhl(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('triager', 'manager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const { error } = await supabase
    .from('triage_calls')
    .update({ ghl_updated: formData.get('value') === 'true' })
    .eq('id', String(formData.get('id')))
  back(date, error ? { error: error.message } : {})
}

// What happened on a downsell call: closed or not, the cash collected and notes.
async function saveDownsell(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('triager', 'manager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const result = String(formData.get('downsell_result') ?? '')
  const cashRaw = String(formData.get('downsell_cash') ?? '').trim()
  if (result !== 'closed' && result !== 'not_closed') back(date, { error: 'Pick what happened on the downsell call.' })
  if (result === 'closed' && !/^\d+(\.\d{1,2})?$/.test(cashRaw)) back(date, { error: 'Enter the cash collected on the downsell.' })
  if (cashRaw && !/^\d+(\.\d{1,2})?$/.test(cashRaw)) back(date, { error: 'Cash collected must be a number.' })
  const downsell_notes = readNotes(formData, 'downsell_notes')
  if (!downsell_notes) back(date, { error: 'Add a note: why did they buy, or why not?' })
  const { error } = await supabase
    .from('triage_calls')
    .update({
      downsell_result: result, downsell_cash: cashRaw ? Number(cashRaw) : result === 'closed' ? 0 : null,
      downsell_notes, downsell_at: new Date().toISOString(),
    })
    .eq('id', String(formData.get('id')))
    .eq('outcome', 'downsell')
  back(date, error ? { error: error.message } : { ok: 'Downsell result saved.' })
}

// Confirms the day. The totals are counted from the calls, never typed.
async function confirmEod(formData: FormData) {
  'use server'
  const { supabase, rep } = await requireRep('triager')
  const today = await getToday()
  const date = dateField(formData, 'date', today) ?? today
  const { data: d } = await supabase.rpc('triage_day', { p_triager: rep.id, p_date: date }).single<Record<string, number>>()
  const v = { calls_on_calendar: Number(d?.calls ?? 0), calls_held: Number(d?.held ?? 0), dq: Number(d?.dq ?? 0) }
  const ghl_updated = Number(d?.ghl_missing ?? 0) === 0
  const { count: downsell } = await supabase.from('triage_calls').select('id', { count: 'exact', head: true })
    .eq('triager_id', rep.id).eq('report_date', date).eq('outcome', 'downsell')
  const { data: saved, error } = await supabase
    .from('triager_eod')
    .upsert({ rep_id: rep.id, report_date: date, ...v, ghl_updated, submitted_at: new Date().toISOString() }, { onConflict: 'rep_id,report_date' })
    .select('pushed_to_closer')
    .maybeSingle()
  if (error) back(date, { error: error.message })
  const { data: calls } = await supabase.from('triage_calls').select('prospect_name, outcome, notes')
    .eq('triager_id', rep.id).eq('report_date', date).order('submitted_at')
  await notifyEod({
    role: 'triager', name: rep.name, date, ...v, no_shows: Number(d?.no_show ?? 0),
    pushed_to_closer: saved?.pushed_to_closer ?? Number(d?.pushed ?? 0),
    downsell: downsell ?? 0, bad_fit: Number(d?.bad_fit ?? 0), nurture: Number(d?.nurture ?? 0),
    ghl_updated: ghl_updated ? 'Yes' : 'Not yet', link: appLink(`/triager?date=${date}`),
    notes: callNotes((calls ?? []).map((c) => ({ name: c.prospect_name, result: triageLabel(c.outcome), notes: c.notes }))),
  })
  back(date, { ok: 'EOD confirmed. Thanks!' })
}

type Call = {
  id: string; prospect_name: string; outcome: string; follow_up_date: string | null; ghl_updated: boolean | null; notes: string | null; submitted_at: string
  source: { name: string } | null; setter: { name: string } | null; reason: { name: string } | null
  lead: { id: string; call_date: string; call_time: string | null; group_chat_done: boolean; handoff_in_drive: boolean; closer: { name: string } | null } | null
}

export default async function TriageCalls({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { supabase, rep } = await requireRep('triager')
  const [today, settings] = await Promise.all([getToday(), getSettings()])
  const date = isDate(sp.date) && sp.date <= today ? sp.date : today
  const [{ data: rows }, { data: entry }, { data: sources }, { data: closers }, { data: reasons }, { data: bookings }] = await Promise.all([
    supabase
      .from('triage_calls')
      .select('id, prospect_name, outcome, follow_up_date, ghl_updated, notes, submitted_at, source:lead_sources(name), setter:reps!triage_calls_setter_id_fkey(name), reason:dq_reasons(name), ' +
        'lead:leads(id, call_date, call_time, group_chat_done, handoff_in_drive, closer:reps!leads_closer_id_fkey(name))')
      .eq('triager_id', rep.id)
      .eq('report_date', date)
      .order('submitted_at'),
    supabase.from('triager_eod').select('calls_on_calendar, calls_held, pushed_to_closer, dq, updated_at').eq('rep_id', rep.id).eq('report_date', date).maybeSingle(),
    supabase.from('lead_sources').select('id, name').eq('active', true).order('sort').order('name'),
    supabase.from('reps').select('id, name').contains('roles', ['closer']).eq('active', true).order('name'),
    supabase.from('dq_reasons').select('id, name').eq('active', true).order('sort').order('name'),
    supabase.rpc('my_booked_calls', { p_kind: 'triage' }),
  ])
  // Downsell calls this triager booked: the ones still waiting for a result, plus recent results.
  const { data: ds } = await supabase
    .from('triage_calls')
    .select('id, prospect_name, report_date, follow_up_date, downsell_result, downsell_cash, downsell_notes, downsell_at')
    .eq('triager_id', rep.id).eq('outcome', 'downsell')
    .or(`downsell_result.is.null,follow_up_date.gte.${addDays(today, -14)}`)
    .order('follow_up_date')
  type Downsell = { id: string; prospect_name: string; report_date: string; follow_up_date: string; downsell_result: string | null; downsell_cash: number | null; downsell_notes: string | null }
  const downsells = (ds ?? []) as Downsell[]
  const waiting = downsells.filter((d) => !d.downsell_result)
  const calls = (rows ?? []) as unknown as Call[]
  const n = (o: string) => calls.filter((c) => c.outcome === o).length
  const ghlMissing = calls.filter((c) => !c.ghl_updated).length
  // A day confirmed before call-by-call reporting has totals but no calls: show what was filed.
  const legacy = entry && calls.length === 0 && entry.calls_on_calendar > 0

  return (
    <>
      <Nav rep={rep} active="/triager" />
      <main className="narrow">
        <h1>My triage calls</h1>
        <Flash ok={sp.ok} error={sp.error} />
        {date === today && <CleanupNote supabase={supabase} repId={rep.id} today={today} />}
        <div className="card stack" id="triage-day">
          <Suspense>
            <DatePicker value={date} max={today} label="Day" />
          </Suspense>
          {legacy ? (
            <p className="muted">
              Filed as totals for {prettyDate(date)}: {entry.calls_on_calendar} on calendar, {entry.calls_held} held,{' '}
              {entry.pushed_to_closer} pushed to a closer, {entry.dq} DQ.
            </p>
          ) : calls.length === 0 ? (
            <p className="muted">No triage calls logged for {prettyDate(date)} yet. Add each call below, right after it happens.</p>
          ) : (
            <>
              <p className="small muted" data-triage-totals={`${calls.length}/${calls.length - n('no_show')}`}>
                {calls.length} {calls.length === 1 ? 'call' : 'calls'} · {calls.length - n('no_show')} held · {n('pushed')} pushed to a closer · {n('downsell')} pushed to downsell · {n('dq')} DQ ·{' '}
                {n('bad_fit')} bad fit · {n('no_show')} no show · {n('nurture')} nurture
              </p>
              <ul className="calls leads">
                {calls.map((c) => (
                  <li key={c.id} data-triage={c.prospect_name}>
                    <div className="lead">
                      <strong>{c.prospect_name}</strong>
                      <span className={`tag triage-${c.outcome}`}>{triageLabel(c.outcome)}</span>
                      <span className="small muted">
                        Source: {c.source?.name ?? 'Other'}
                        {c.setter && ` · Booked by ${c.setter.name}`}
                        {c.reason && ` · ${c.reason.name}`}
                        {c.follow_up_date && ` · Downsell call on ${prettyDate(c.follow_up_date)}`}
                        {c.lead && ` · With ${c.lead.closer?.name ?? 'a closer'} on ${prettyDate(c.lead.call_date)}${c.lead.call_time ? `, ${prettyTime(c.lead.call_time)}` : ''}`}
                        {' · '}{time(c.submitted_at, settings.time_zone)}
                      </span>
                      {c.notes && <span className="small muted">{c.notes}</span>}
                      <form action={removeTriage}>
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="date" value={date} />
                        <button className="link small" aria-label={`Remove ${c.prospect_name}`}>Remove</button>
                      </form>
                    </div>
                    <div className="lead-flags">
                      <form action={setGhl}>
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="date" value={date} />
                        <input type="hidden" name="value" value={String(!c.ghl_updated)} />
                        <button className={`flag ${c.ghl_updated ? 'on' : ''}`} role="checkbox" aria-checked={!!c.ghl_updated} data-flag="ghl_updated">
                          <span className="box" aria-hidden="true">{c.ghl_updated ? '✓' : ''}</span>
                          Disposition updated in GHL
                        </button>
                      </form>
                      {c.lead && (
                        <form action={setLeadFlag}>
                          <input type="hidden" name="lead_id" value={c.lead.id} />
                          <input type="hidden" name="role" value="triager" />
                          <input type="hidden" name="date" value={date} />
                          <input type="hidden" name="value" value={String(!(c.lead.group_chat_done && c.lead.handoff_in_drive))} />
                          <button className={`flag ${c.lead.group_chat_done && c.lead.handoff_in_drive ? 'on' : ''}`} role="checkbox"
                            aria-checked={c.lead.group_chat_done && c.lead.handoff_in_drive} data-flag="handoff_done">
                            <span className="box" aria-hidden="true">{c.lead.group_chat_done && c.lead.handoff_in_drive ? '✓' : ''}</span>
                            Handoff done and WhatsApp group chat created
                          </button>
                        </form>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {entry ? (
            <p className="flash ok">
              EOD confirmed for {prettyDate(date)} at {time(entry.updated_at, settings.time_zone)}. Calls you add or remove after this update it.
            </p>
          ) : (
            <form action={confirmEod}>
              <input type="hidden" name="date" value={date} />
              {ghlMissing > 0 && (
                <p className="muted small">{ghlMissing} of these {ghlMissing === 1 ? 'is' : 'are'} not updated in GHL yet. Tick each one once it is.</p>
              )}
              <button className="secondary">
                Confirm EOD for {prettyDate(date)}
                {calls.length === 0 && ' (no calls today)'}
              </button>
            </form>
          )}
        </div>

        {downsells.length > 0 && (
          <>
            <h2 id="downsells">Downsell calls {waiting.length > 0 && <span className="tag pending">{waiting.length} waiting for a result</span>}</h2>
            <p className="muted small">People you pushed to downsell. After the downsell call, pick it here and say what happened.</p>
            <ul className="calls leads">
              {downsells.map((d) => (
                <li key={d.id} data-downsell={d.prospect_name} data-result={d.downsell_result ?? ''}>
                  <div className="lead">
                    <strong>{d.prospect_name}</strong>
                    <span className={`tag ${d.downsell_result === 'closed' ? 'closed_won' : d.downsell_result ? 'cancelled' : d.follow_up_date <= today ? 'pending' : ''}`}>
                      {d.downsell_result === 'closed' ? `Closed · ${money(d.downsell_cash)}` : d.downsell_result ? 'Not closed' : d.follow_up_date <= today ? 'Needs a result' : 'Upcoming'}
                    </span>
                    <span className="small muted">Downsell call on {prettyDate(d.follow_up_date)} · triaged {prettyDate(d.report_date)}</span>
                    {d.downsell_notes && <span className="small muted">{d.downsell_notes}</span>}
                  </div>
                  <details open={!d.downsell_result && d.follow_up_date <= today}>
                    <summary className="link small">{d.downsell_result ? 'Change result' : 'Record what happened'}</summary>
                    <form action={saveDownsell} className="stack">
                      <input type="hidden" name="id" value={d.id} />
                      <input type="hidden" name="date" value={date} />
                      <label>
                        What happened?
                        <select name="downsell_result" required defaultValue={d.downsell_result ?? ''}>
                          <option value="" disabled>Pick one</option>
                          <option value="closed">Closed</option>
                          <option value="not_closed">Not closed</option>
                        </select>
                      </label>
                      <label>
                        Cash collected
                        <input name="downsell_cash" inputMode="decimal" placeholder="0" defaultValue={d.downsell_cash ?? ''} />
                        <span className="small muted">Required when it closed.</span>
                      </label>
                      <label>
                        Notes
                        <span className="small muted">Why did they buy, or why not?</span>
                        <textarea name="downsell_notes" rows={2} required maxLength={4000} defaultValue={d.downsell_notes ?? ''} />
                      </label>
                      <button className="secondary">Save result</button>
                    </form>
                  </details>
                </li>
              ))}
            </ul>
          </>
        )}

        <h2>Add a triage call</h2>
        <p className="muted small">One entry per call, right after it happens. Your totals for the day are counted from these.</p>
        <TriageForm action={addTriage} date={date} maxDate={addDays(date, 365)} sources={sources ?? []}
          closers={closers ?? []} reasons={reasons ?? []} bookings={bookedList(bookings, today, settings.time_zone)} key={`${date}-${calls.length}`} />
      </main>
    </>
  )
}
