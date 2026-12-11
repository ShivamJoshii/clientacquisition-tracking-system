import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { requireRep } from '@/lib/auth'
import { q } from '@/lib/form'
import { prettyDate } from '@/lib/dates'
import { readCall } from '@/lib/calls'
import { intentLabel } from '@/lib/leads'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'
import CallForm from '@/components/CallForm'

async function updateCall(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('closer')
  const id = String(formData.get('id'))
  const date = String(formData.get('date'))
  const parsed = readCall(formData)
  if (parsed.error) redirect(`/calls/${id}?${q({ error: parsed.error })}`)
  // Edits the existing row, so totals never double-count. Setter and triager are not sent: only managers change them.
  const { error } = await supabase.from('closer_calls').update(parsed.values!).eq('id', id)
  if (error) redirect(`/calls/${id}?${q({ error: error.message })}`)
  redirect(`/calls?${q({ date, ok: 'Call updated.' })}`)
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
    .select('id, report_date, prospect_name, setter_id, triager_id, outcome, cash_collected, quality, notes, dq_reason_id, next_call_date, lead_id, follow_up_of')
    .eq('id', id)
    .maybeSingle()
  if (!call) notFound()
  const [{ data: setters }, { data: triagers }, { data: reasons }, { data: lead }] = await Promise.all([
    supabase.from('reps').select('id, name').contains('roles', ['setter']).order('name'),
    supabase.from('reps').select('id, name').contains('roles', ['triager']).order('name'),
    supabase.from('dq_reasons').select('id, name').eq('active', true).order('sort').order('name'),
    call.lead_id
      ? supabase.from('leads').select('intent, finances, notes, booked_on, source:lead_sources(name)').eq('id', call.lead_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  const info = lead as unknown as { intent: string; finances: string; notes: string | null; booked_on: string; source: { name: string } | null } | null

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
              <div><dt>Source</dt><dd>{info.source?.name ?? '–'}</dd></div>
              <div><dt>Intent</dt><dd>{intentLabel(info.intent)}</dd></div>
              <div><dt>Booked</dt><dd>{prettyDate(info.booked_on)}</dd></div>
            </dl>
            <p><span className="muted">Finances:</span> {info.finances}</p>
            {info.notes && <p><span className="muted">Notes:</span> {info.notes}</p>}
          </div>
        )}
        <CallForm action={updateCall} setters={setters ?? []} triagers={triagers ?? []} reasons={reasons ?? []} date={call.report_date} call={call} lockAttribution submitLabel="Save changes" />
      </main>
    </>
  )
}
