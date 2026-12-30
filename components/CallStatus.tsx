import Link from 'next/link'
import type { SupabaseClient } from '@supabase/supabase-js'
import { addDays, prettyDate } from '@/lib/dates'
import { money } from '@/lib/format'
import { COMPLETED_OUTCOMES, outcomeLabel } from '@/lib/outcomes'
import { isDm } from '@/lib/credit'
import { allRows } from '@/lib/rows'
import { triageLabel } from '@/lib/triage'

/** The filters this tab keeps in the address, so a filtered view can be shared or bookmarked. */
export const CALL_FILTERS = ['status', 'type', 'person', 'source', 'q'] as const

type Ref = { name: string } | null
type Call = {
  id: string; type: 'closer' | 'triage'; prospect_name: string; report_date: string; outcome: string | null; notes: string | null
  cash: number | null; next: string | null; reason: Ref; source: Ref; source_id: string | null; stage: string | null
  people: { id: string; name: string; as: string }[]; inRange: boolean
}

const STATUSES: { key: string; label: string; is: (c: Call, today: string) => boolean }[] = [
  { key: 'showed', label: 'Showed', is: (c) => c.type === 'triage' ? c.outcome !== 'no_show' : COMPLETED_OUTCOMES.includes(c.outcome ?? '') },
  { key: 'no_show', label: 'No-show', is: (c) => c.outcome === 'no_show' },
  { key: 'follow_up', label: 'Follow-ups', is: (c) => ['follow_up_scheduled', 'nurture', 'downsell'].includes(c.outcome ?? '') },
  { key: 'closed', label: 'Closed', is: (c) => c.outcome === 'closed_won' },
  { key: 'deposit', label: 'Deposit', is: (c) => c.outcome === 'deposit' },
  { key: 'not_closed', label: 'Not closed', is: (c) => ['pitched_not_closed', 'completed_not_pitched'].includes(c.outcome ?? '') },
  { key: 'lost', label: 'Lost', is: (c) => c.stage === 'lost' || c.stage === 'dropped' },
  { key: 'dq', label: 'DQ', is: (c) => ['disqualified', 'dq', 'bad_fit'].includes(c.outcome ?? '') || c.stage === 'dq' },
  { key: 'pushed', label: 'Pushed to closer', is: (c) => c.outcome === 'pushed' },
  { key: 'cancelled', label: 'Cancelled', is: (c) => c.outcome === 'cancelled' },
  { key: 'rescheduled', label: 'Rescheduled', is: (c) => c.outcome === 'rescheduled' },
  { key: 'needs_result', label: 'Needs a result', is: (c, today) => !c.outcome && c.report_date < today },
  { key: 'upcoming', label: 'Upcoming', is: (c, today) => !c.outcome && c.report_date >= today },
]
const STAGE: Record<string, string> = { lost: 'Lost', dropped: 'Lost, no contact', dq: "DQ'd later" }

// Every closer and triage call with where it stands, filtered by status, person, source or name.
export default async function CallStatus({ supabase, sp, range, rangeParams, today }: {
  supabase: SupabaseClient; sp: Record<string, string>; range: { from: string; to: string }; rangeParams: Record<string, string>; today: string
}) {
  const closerCols = 'id, prospect_name, report_date, outcome, notes, cash_collected, next_call_date, source_id, closer_id, setter_id, dm_setter_id, triager_id, ' +
    'source:lead_sources(name), reason:dq_reasons(name), pipeline:pipeline!closer_calls_pipeline_id_fkey(stage), closer:reps!closer_calls_closer_id_fkey(name), ' +
    'setter:reps!closer_calls_setter_id_fkey(name, roles), dm:reps!closer_calls_dm_setter_id_fkey(name), triager:reps!closer_calls_triager_id_fkey(name)'
  const [mine, later, triage, { data: sources }] = await Promise.all([
    allRows<any>((a, b) => supabase.from('closer_calls').select(closerCols) // eslint-disable-line @typescript-eslint/no-explicit-any
      .gte('report_date', range.from).lte('report_date', range.to).order('id').range(a, b)),
    // Booked calls sit on future days, which the date buttons never reach.
    allRows<any>((a, b) => supabase.from('closer_calls').select(closerCols) // eslint-disable-line @typescript-eslint/no-explicit-any
      .is('outcome', null).gte('report_date', today).lte('report_date', addDays(today, 365)).order('id').range(a, b)),
    allRows<any>((a, b) => supabase.from('triage_calls') // eslint-disable-line @typescript-eslint/no-explicit-any
      .select('id, prospect_name, report_date, outcome, notes, follow_up_date, source_id, triager_id, source:lead_sources(name), reason:dq_reasons(name), ' +
        'pipeline:pipeline!triage_calls_pipeline_id_fkey(stage), triager:reps!triage_calls_triager_id_fkey(name)')
      .gte('report_date', range.from).lte('report_date', range.to).order('id').range(a, b)),
    supabase.from('lead_sources').select('id, name').order('sort').order('name'),
  ])
  const who = (id: string | null, ref: Ref, as: string) => (id && ref ? [{ id, name: ref.name, as }] : [])
  const seen = new Set<string>()
  const calls: Call[] = []
  for (const c of [...mine.rows, ...later.rows]) {
    if (seen.has(c.id)) continue
    seen.add(c.id)
    calls.push({
      id: c.id, type: 'closer', prospect_name: c.prospect_name, report_date: c.report_date, outcome: c.outcome, notes: c.notes,
      cash: c.cash_collected, next: c.next_call_date, reason: c.reason, source: c.source, source_id: c.source_id, stage: c.pipeline?.stage ?? null,
      people: [...who(c.closer_id, c.closer, 'Closer'), ...who(c.triager_id, c.triager, 'Triager'),
        ...who(c.setter_id, c.setter, isDm(c.setter?.roles) ? 'DM setter' : 'Phone setter'), ...who(c.dm_setter_id, c.dm, 'DM setter')],
      inRange: c.report_date >= range.from && c.report_date <= range.to,
    })
  }
  for (const c of triage.rows) {
    calls.push({
      id: c.id, type: 'triage', prospect_name: c.prospect_name, report_date: c.report_date, outcome: c.outcome, notes: c.notes,
      cash: null, next: c.follow_up_date, reason: c.reason, source: c.source, source_id: c.source_id, stage: c.pipeline?.stage ?? null,
      people: who(c.triager_id, c.triager, 'Triager'), inRange: true,
    })
  }
  const people = [...new Map(calls.flatMap((c) => c.people).map((p) => [p.id, p.name]))].sort((a, b) => a[1].localeCompare(b[1]))
  const search = (sp.q ?? '').trim().toLowerCase()
  const matching = calls.filter((c) =>
    (!sp.type || c.type === sp.type) &&
    (!sp.person || c.people.some((p) => p.id === sp.person)) &&
    (!sp.source || (sp.source === 'none' ? !c.source_id : c.source_id === sp.source)) &&
    (!search || c.prospect_name.toLowerCase().includes(search)))
  // Upcoming looks ahead from today; every other status stays inside the chosen dates.
  const within = (key: string) => (c: Call) => key === 'upcoming' || c.inRange
  const picked = STATUSES.find((s) => s.key === sp.status)
  const count = (s: (typeof STATUSES)[number]) => matching.filter(within(s.key)).filter((c) => s.is(c, today)).length
  const base = matching.filter((c) => c.inRange)
  const rows = (picked ? matching.filter(within(picked.key)).filter((c) => picked.is(c, today)) : base)
    .sort((a, b) => (picked?.key === 'upcoming' ? a.report_date.localeCompare(b.report_date) : b.report_date.localeCompare(a.report_date)) || a.prospect_name.localeCompare(b.prospect_name))
  const keep = Object.fromEntries(CALL_FILTERS.filter((k) => sp[k]).map((k) => [k, sp[k]]))
  const href = (status: string) => {
    const { status: _, ...rest } = keep
    return `/dashboard?${new URLSearchParams({ ...rangeParams, tab: 'calls', ...rest, ...(status ? { status } : {}) })}`
  }
  const error = mine.error ?? later.error ?? triage.error

  return (
    <section id="call-status" data-rows={rows.length}>
      {error && <p className="flash err">{error}</p>}
      <div className="pills status-pills">
        <Link href={href('')} className={picked ? 'pill' : 'pill on'}>All {base.length}</Link>
        {STATUSES.map((s) => (
          <Link key={s.key} href={href(s.key)} className={picked?.key === s.key ? 'pill on' : 'pill'} data-status={s.key}>{s.label} {count(s)}</Link>
        ))}
      </div>
      <form className="card filters-form" method="get" action="/dashboard">
        {Object.entries({ ...rangeParams, tab: 'calls', ...(picked ? { status: picked.key } : {}) }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label>
          Call type
          <select name="type" defaultValue={sp.type ?? ''}>
            <option value="">All calls</option>
            <option value="closer">Closer calls</option>
            <option value="triage">Triage calls</option>
          </select>
        </label>
        <label>
          Person
          <select name="person" defaultValue={sp.person ?? ''}>
            <option value="">Anyone</option>
            {people.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label>
          Source
          <select name="source" defaultValue={sp.source ?? ''}>
            <option value="">Any source</option>
            {(sources ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            <option value="none">No source</option>
          </select>
        </label>
        <label>
          Prospect
          <input name="q" defaultValue={sp.q ?? ''} placeholder="Search" />
        </label>
        <button className="small-btn">Show</button>
      </form>
      {rows.length === 0 ? (
        <p className="muted">No calls match. Try another status or a wider date range.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Date</th><th>Prospect</th><th>Status</th><th>Notes</th><th>Source</th><th>People</th><th>Cash</th></tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} data-call={c.prospect_name}>
                  <td className="nowrap">{prettyDate(c.report_date)}</td>
                  <td><strong>{c.prospect_name}</strong><div className="small muted">{c.type === 'triage' ? 'Triage call' : 'Closer call'}</div></td>
                  <td>
                    <span className={`tag ${c.type === 'triage' ? `triage-${c.outcome}` : (c.outcome ?? 'pending')}`}>
                      {c.type === 'triage' ? triageLabel(c.outcome) : c.outcome ? outcomeLabel(c.outcome) : c.report_date < today ? 'Needs a result' : 'Upcoming'}
                    </span>
                    {c.stage && STAGE[c.stage] && !['disqualified', 'dq', 'bad_fit'].includes(c.outcome ?? '') && <span className="tag cancelled">{STAGE[c.stage]}</span>}
                    {c.reason && <div className="small muted">{c.reason.name}</div>}
                    {c.next && <div className="small muted">Next call {prettyDate(c.next)}</div>}
                  </td>
                  <td className="eod-note small">{c.notes ?? <span className="muted">No note</span>}</td>
                  <td>{c.source?.name ?? <span className="muted">No source</span>}</td>
                  <td className="small">{c.people.map((p) => <div key={p.as}>{p.as}: {p.name}</div>)}</td>
                  <td>{c.cash != null ? money(c.cash) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">
        A call can match more than one status: a follow-up also showed. Lost means the lead was marked Lost on the pipeline or had no contact for too long.
        Follow-ups include triage calls marked Nurture or Downsell, and DQ includes Bad Fit. Upcoming ignores the dates above and shows everything booked from today on.
      </p>
    </section>
  )
}
