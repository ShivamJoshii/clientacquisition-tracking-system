import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireRep } from '@/lib/auth'

async function newGhlKey() {
  'use server'
  const { supabase } = await requireRep('manager')
  const { error } = await supabase.rpc('ghl_secret', { p_new: true })
  redirect(`/admin?${new URLSearchParams(error ? { error: error.message } : { ok: 'New GoHighLevel link made. Paste it into the GHL workflow: the old one no longer works.' })}`)
}

const when = (iso: string, tz: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

// Admin: the webhook link to paste into GoHighLevel, how to set it up, and what came in lately.
export default async function GhlAdmin({ supabase, tz }: { supabase: SupabaseClient; tz: string }) {
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'your-site'
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const [{ data: key }, { data: events }, { count: unclaimed }] = await Promise.all([
    supabase.rpc('ghl_secret'),
    supabase.from('ghl_events').select('id, received_at, name, status, result, ok').order('received_at', { ascending: false }).limit(15),
    supabase.from('ghl_bookings').select('appointment_id', { count: 'exact', head: true }).is('lead_id', null)
      .in('status', ['booked', 'confirmed']),
  ])
  const url = `${proto}://${host}/api/ghl?key=${key ?? ''}`
  return (
    <>
      <h2>GoHighLevel</h2>
      <p className="muted small">
        Calls booked in GoHighLevel come in by themselves: the lead, the closer, the call time and the source. A booking
        made by a setter inside GHL is added to that setter&apos;s list. One booked through a calendar link waits under
        &quot;Booked in GoHighLevel&quot; in step 2 until the setter taps Mine. Reschedules move the call, and a
        cancel, no-show or show appears on the closer&apos;s call as a hint. The closer still records the outcome.
      </p>
      <div className="card stack" id="ghl">
        <label>
          Webhook link (keep it private: anyone with it can add bookings)
          <input readOnly value={url} aria-label="GoHighLevel webhook link" data-ghl-url />
        </label>
        <form action={newGhlKey}>
          <button className="small-btn">Make a new link</button>
        </form>
        <details>
          <summary>How to set it up in GoHighLevel</summary>
          <ol className="small">
            <li>Automation → Workflows → Create workflow → Start from scratch.</li>
            <li>Add trigger <strong>Appointment Status</strong>. Leave the status filter empty so it runs for new, confirmed, cancelled, showed and no-show. Add the closers&apos; calendars under &quot;In calendar&quot;.</li>
            <li>Add action <strong>Webhook</strong> (the free one, not &quot;Custom Webhook&quot;). Method POST, URL = the link above.</li>
            <li>Under Custom Data add <code>closer_email</code> = the assigned user&apos;s email merge field, and <code>booked_by_email</code> = the email of the user who booked it, if your GHL offers that field. Optional: <code>source</code> = where the lead came from.</li>
            <li>Save and publish. Book a test appointment and check the list below.</li>
          </ol>
          <p className="muted small">Closers and setters are matched by email, so their GHL user email must be the same as their login here. Sources are matched by name to the Possible sources list.</p>
        </details>
        <p className="small">
          {unclaimed ? `${unclaimed} booking${unclaimed === 1 ? '' : 's'} waiting for a setter to claim.` : 'No bookings waiting to be claimed.'}
        </p>
        <h3>Latest from GoHighLevel</h3>
        {(events ?? []).length === 0 ? (
          <p className="muted small">Nothing received yet.</p>
        ) : (
          <ul className="health">
            {events!.map((e) => (
              <li key={e.id}>
                <span className={`dot ${e.ok ? 'ok' : 'bad'}`} aria-hidden="true" />
                <strong>{e.name ?? 'Unknown'}</strong>
                <span className="muted">{when(e.received_at, tz)}{e.status && ` · ${e.status}`} · {e.result}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}
