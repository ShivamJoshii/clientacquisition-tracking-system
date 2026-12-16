import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireRep } from '@/lib/auth'
import { syncGhl } from '@/lib/ghl'

const back = (p: Record<string, string>): never => redirect(`/admin?${new URLSearchParams(p)}#ghl`)

async function saveGhl(formData: FormData) {
  'use server'
  const { supabase } = await requireRep('manager')
  const token = String(formData.get('token') ?? '').trim()
  const remove = formData.get('remove') === 'on'
  const { error } = await supabase.rpc('ghl_save', {
    p_token: remove ? '' : token || null,
    p_write_status: formData.get('write_status') === 'on',
  })
  back(error ? { error: error.message } : { ok: remove ? 'GoHighLevel token removed. Nothing is sent to GHL now.' : 'GoHighLevel settings saved.' })
}

async function newKey() {
  'use server'
  const { supabase } = await requireRep('manager')
  const { error } = await supabase.rpc('ghl_new_secret')
  back(error ? { error: error.message } : { ok: 'New webhook link made. Paste it into the GHL workflow: the old one stops working.' })
}

async function retry() {
  'use server'
  const { supabase } = await requireRep('manager')
  const { error } = await supabase.rpc('ghl_retry')
  if (!error) await syncGhl()
  back(error ? { error: error.message } : { ok: 'Tried sending to GoHighLevel again. See the list below.' })
}

const when = (iso: string, tz: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

// Admin: connect GoHighLevel, and see what went out and what came in.
export default async function GhlAdmin({ supabase, tz }: { supabase: SupabaseClient; tz: string }) {
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'your-site'
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https')
  const [{ data: status }, { data: outbox }, { data: events }] = await Promise.all([
    supabase.rpc('ghl_status').maybeSingle<{ secret: string; token_set: boolean; write_status: boolean }>(),
    supabase.from('ghl_outbox').select('call_id, state, result, queued_at, sent_at, call:closer_calls(prospect_name, outcome)')
      .order('queued_at', { ascending: false }).limit(15),
    supabase.from('ghl_events').select('id, received_at, name, result, ok').order('received_at', { ascending: false }).limit(10),
  ])
  const sent = (outbox ?? []) as unknown as {
    call_id: string; state: string; result: string | null; queued_at: string; sent_at: string | null
    call: { prospect_name: string } | null
  }[]
  const failed = sent.filter((o) => o.state === 'failed').length
  const url = `${proto}://${host}/api/ghl?key=${status?.secret ?? ''}`
  return (
    <>
      <h2 id="ghl">
        GoHighLevel{' '}
        {status?.token_set ? <span className="tag submitted">Sending outcomes</span> : <span className="tag not_yet">Off</span>}
      </h2>
      <p className="muted small">
        The team keeps working here. When a closer saves an outcome, it is written into GHL on that person&apos;s contact:
        a note with the outcome, cash, DQ reason, next call date and the closer&apos;s notes, and (if ticked) the
        appointment status: showed, no-show or cancelled. No tags or stages are changed. A lead is matched to GHL by the
        booking GHL sends below (same name and closer).
      </p>
      <div className="card stack">
        <form action={saveGhl} className="stack">
          <label>
            Private Integration token {status?.token_set && <span className="small muted">(saved; paste a new one to replace it)</span>}
            <input name="token" type="password" autoComplete="off" placeholder={status?.token_set ? '••••••••' : 'pit-…'} />
          </label>
          <span className="small muted">In GHL: Settings → Private Integrations → Create new integration. Scopes: View/Edit Calendar Events and View/Edit Contacts. Copy the token.</span>
          <label className="tick">
            <input type="checkbox" name="write_status" defaultChecked={status?.write_status ?? true} />
            <span>Also set the appointment status in GHL (showed, no-show, cancelled). This can start GHL automations that run on status.</span>
          </label>
          {status?.token_set && (
            <label className="tick">
              <input type="checkbox" name="remove" />
              <span>Remove the token and stop sending</span>
            </label>
          )}
          <button className="small-btn">Save</button>
        </form>
      </div>

      <h3>Link from GHL bookings</h3>
      <p className="muted small">
        So the app knows who each lead is in GHL. In GHL: Automation → Workflows → new workflow, trigger
        <strong> Appointment Status</strong> (your closers&apos; calendars), one action <strong>Webhook</strong> (the free
        one, not Custom Webhook), method POST, URL below. Nothing else in GHL changes, and nothing shows up for reps:
        bookings are only matched to the leads setters type in.
      </p>
      <div className="card stack">
        <input readOnly value={url} aria-label="GoHighLevel webhook link" data-ghl-url />
        <form action={newKey}>
          <button className="small-btn">Make a new link</button>
        </form>
      </div>

      <h3>Sent to GHL {failed > 0 && <span className="tag missing">{failed} failed</span>}</h3>
      <div className="card stack">
        {sent.length === 0 ? (
          <p className="muted small">Nothing sent yet.</p>
        ) : (
          <ul className="health">
            {sent.map((o) => (
              <li key={o.call_id}>
                <span className={`dot ${o.state === 'failed' ? 'bad' : 'ok'}`} aria-hidden="true" />
                <strong>{o.call?.prospect_name ?? 'Call'}</strong>
                <span className="muted">{when(o.sent_at ?? o.queued_at, tz)} · {o.state === 'pending' ? 'Waiting' : o.result}</span>
              </li>
            ))}
          </ul>
        )}
        {failed > 0 && (
          <form action={retry}>
            <button className="small-btn">Try failed ones again</button>
          </form>
        )}
      </div>

      <h3>Latest bookings from GHL</h3>
      <div className="card stack">
        {(events ?? []).length === 0 ? (
          <p className="muted small">Nothing received yet.</p>
        ) : (
          <ul className="health">
            {events!.map((e) => (
              <li key={e.id}>
                <span className={`dot ${e.ok ? 'ok' : 'bad'}`} aria-hidden="true" />
                <strong>{e.name ?? 'Unknown'}</strong>
                <span className="muted">{when(e.received_at, tz)} · {e.result}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}
