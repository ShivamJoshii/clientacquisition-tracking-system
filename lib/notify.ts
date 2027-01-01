import { OUTCOMES } from '@/lib/outcomes'

// Sends each saved EOD and each closer call outcome to Make, which posts it in #eod or #eoc
// in the same format as the old Airtable forms. Discord only: nothing here touches GHL.
//
// Best effort, never in the way: an unset URL skips it, and a slow or failing webhook
// is given up on after 4 seconds without failing the save the rep just made.

type Payload = Record<string, string | number | null | undefined>

async function send(url: string | undefined, body: Payload) {
  if (!url) return
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    })
  } catch {
    // The report is saved either way; the Discord post is a courtesy.
  }
}

/** A link back to this app, when Netlify tells us the site address. */
export function appLink(path: string) {
  const site = (process.env.URL ?? '').replace(/\/+$/, '')
  return site ? `${site}${path}` : undefined
}

// Discord refuses a message over 2,000 characters, so long notes are cut here. The app keeps them whole.
const NOTES_MAX = 1300
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)

/** A triager's calls as one line each: who, what happened and the note they left. */
export function callNotes(calls: { name: string; result: string; notes: string | null }[]) {
  const lines = calls
    .filter((c) => c.notes?.trim())
    .map((c) => `> ${cut(c.name, 60)} (${c.result}): ${cut(c.notes!.trim().replace(/\s+/g, ' '), 220)}`)
  // The Discord template trims the start, so the first line is a heading rather than a line break.
  let text = 'one line per call'
  for (const [i, line] of lines.entries()) {
    // Leaves room for the closing line, so a busy day never loses a call without saying so.
    if (text.length + line.length + 1 > NOTES_MAX - 40) return `${text}\n> …and ${lines.length - i} more in the app`
    text += `\n${line}`
  }
  return lines.length ? text : null
}

export const notifyEod = (
  body: Payload & { role: 'setter' | 'dm_setter' | 'triager' | 'closer'; name: string; date: string; notes?: string | null },
) => send(process.env.MAKE_EOD_WEBHOOK_URL, { ...body, notes: body.notes ? cut(body.notes, NOTES_MAX) : body.notes })

export const notifyEoc = (body: Payload & { prospect: string; outcome: string }) =>
  send(process.env.MAKE_EOC_WEBHOOK_URL, body)

type CallValues = {
  prospect_name: string
  outcome: string | null
  cash_collected: number | null
  notes: string | null
  dq_reason_id: string | null
  next_call_date: string | null
  ghl_updated?: boolean | null
}

/** The #eoc payload for a call that has an outcome: labels, not database values, and the DQ reason by name. */
export async function eocBody(
  supabase: { from: (table: string) => any },
  v: CallValues,
  closer: string,
  date: string,
  callId?: string,
) {
  const { outcomeLabel } = await import('@/lib/outcomes')
  let reason: string | undefined
  if (v.dq_reason_id) {
    const { data } = await supabase.from('dq_reasons').select('name').eq('id', v.dq_reason_id).maybeSingle()
    reason = data?.name ?? undefined
  }
  return {
    prospect: v.prospect_name,
    outcome: outcomeLabel(v.outcome),
    call_date: date,
    closer,
    cash: v.cash_collected === null ? undefined : v.cash_collected.toLocaleString('en-US'),
    follow_up_date: v.next_call_date,
    reason,
    ghl_updated: v.ghl_updated == null ? undefined : v.ghl_updated ? 'Yes' : 'Not yet',
    notes: v.notes,
    link: appLink(callId ? `/calls/${callId}` : `/calls?date=${date}`),
  }
}

/** A closer's #eod payload: calls on the calendar that day, how many ended in each outcome, and the cash. */
export function closerEodBody(
  name: string,
  date: string,
  calls: { outcome: string | null; cash_collected: number | null }[],
  otherCash: number | null,
  notes: string | null,
) {
  const n = (outcome: string | null) => calls.filter((c) => c.outcome === outcome).length
  const cash = calls.reduce((sum, c) => sum + Number(c.cash_collected ?? 0), otherCash ?? 0)
  return {
    role: 'closer' as const,
    name,
    date,
    calls_on_calendar: calls.length,
    ...Object.fromEntries(OUTCOMES.map((o) => [o.value, n(o.value)])),
    pending: n(null),
    cash_collected: cash.toLocaleString('en-US'),
    notes,
    link: appLink(`/calls?date=${date}`),
  }
}
