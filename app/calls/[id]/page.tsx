import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { requireRep } from '@/lib/auth'
import { q } from '@/lib/form'
import { prettyDate } from '@/lib/dates'
import { readCall, readSource } from '@/lib/calls'
import { prettyTime } from '@/lib/leads'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import CallForm from '@/components/CallForm'
import { eocBody, notifyEoc } from '@/lib/notify'
import { syncGhl } from '@/lib/ghl'

async function updateCall(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('closer')
  const id = String(formData.get('id'))
  const date = String(formData.get('date'))
  const parsed = readCall(formData)
  if (parsed.error) redirect(`/calls/${id}?${q({ error: parsed.error })}`)
  const { data: before } = await supabase.from('closer_calls').select('outcome, report_date, closer_id').eq('id', id).maybeSingle()
  // Edits the existing row, so totals never double-count. Setter and triager are not sent: only managers change them.
  const source_id = readSource(formData)
  const { error } = await supabase
    .from('closer_calls')
    .update(source_id === undefined ? parsed.values! : { ...parsed.values!, source_id })
    .eq('id', id)
  if (error) redirect(`/calls/${id}?${q({ error: error.message })}`)
  // A result recorded on a later day's call moves it to today, the day it happened.
  const { data: after } = await supabase.from('closer_calls').select('report_date').eq('id', id).maybeSingle()
  const landed = after?.report_date ?? date
  // #eoc hears about a call once per outcome: a notes edit or a re-save does not post again.
  if (parsed.values!.outcome && parsed.values!.outcome !== before?.outcome) {
    const { data: closer } = await supabase.from('reps').select('name').eq('id', before?.closer_id ?? '').maybeSingle()
    await notifyEoc(await eocBody(supabase, parsed.values!, closer?.name ?? '', landed, id))
  }
  // GoHighLevel gets the outcome (the database queues it only when the outcome or next date changed).
  await syncGhl()
  redirect(`/calls?${q({ date: landed, ok: landed === date ? 'Call updated.' : 'Call updated and moved to today, the day it happened.' })}`)
}

export default async function EditCall({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string>>
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  const { supabase, rep } = await requireRep('closer')
  const { data: call } = await supabase
    .from('closer_calls')
    .select('id, report_date, prospect_name, setter_id, triager_id, outcome, cash_collected, notes, dq_reason_id, next_call_date, lead_id, follow_up_of, source_id')
    .eq('id', id)
    .maybeSingle()
  if (!call) notFound()
  const [{ data: setters }, { data: triagers }, { data: reasons }, { data: lead }, { data: sources }] = await Promise.all([
    supabase.from('reps').select('id, name').overlaps('roles', ['setter', 'dm_setter']).order('name'),
    supabase.from('reps').select('id, name').contains('roles', ['triager']).order('name'),
    supabase.from('dq_reasons').select('id, name').eq('active', true).order('sort').order('name'),
    call.lead_id
      ? supabase.from('leads').select('call_time, group_chat_done, handoff_in_drive, notes, booked_on, booker:reps!leads_booked_by_fkey(name)').eq('id', call.lead_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('lead_sources').select('id, name').eq('active', true).order('sort').order('name'),
  ])
  const info = lead as unknown as { call_time: string | null; group_chat_done: boolean; handoff_in_drive: boolean; notes: string | null; booked_on: string; booker: { name: string } | null } | null

  return (
    <>
      <Nav rep={rep} active="/calls" />
      <main className="narrow">
        <p>
          <Link href={`/calls?date=${call.report_date}`}>← My calls</Link>
        </p>
        <h1>Edit call · {prettyDate(call.report_date)}</h1>
        <Flash error={sp.error} />
        {info && (
          <div className="card lead-info">
            <h3>About this lead{call.follow_up_of && ' · follow-up call'}</h3>
            <dl>
              <div><dt>Call time</dt><dd>{prettyTime(info.call_time) || '–'}</dd></div>
              <div><dt>Booked by</dt><dd>{info.booker?.name ?? '–'}</dd></div>
              <div><dt>Booked</dt><dd>{prettyDate(info.booked_on)}</dd></div>
            </dl>
            <p className="lead-flags">
              <span className={`tag ${info.group_chat_done ? 'submitted' : 'pending'}`}>Group chat and resources: {info.group_chat_done ? 'done' : 'not yet'}</span>{' '}
              <span className={`tag ${info.handoff_in_drive ? 'submitted' : 'pending'}`}>Handoff in Drive: {info.handoff_in_drive ? 'done' : 'not yet'}</span>
            </p>
            {info.notes && <p><span className="muted">Notes:</span> {info.notes}</p>}
          </div>
        )}
        <CallForm action={updateCall} setters={setters ?? []} triagers={triagers ?? []} reasons={reasons ?? []} sources={sources ?? []} date={call.report_date} call={call} lockAttribution submitLabel="Save changes" />
      </main>
    </>
  )
}
