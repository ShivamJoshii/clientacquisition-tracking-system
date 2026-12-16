import { adminClient } from '@/lib/supabase/admin'

const API = 'https://services.leadconnectorhq.com'

type Item = {
  call_id: string; token: string; contact_id: string; appointment_id: string | null
  appointment_status: string | null; note: string
}

async function ghl(token: string, method: 'PUT' | 'POST', path: string, body: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Version: 'v3', 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`)
}

// Sends the outcomes waiting in ghl_outbox to GoHighLevel: the appointment status first (safe to
// repeat), then a note on the contact. Never throws: a failure is recorded and retried next time.
export async function syncGhl() {
  try {
    const db = adminClient()
    const { data, error } = await db.rpc('ghl_outbox_next', { p_limit: 20 })
    if (error || !data) return
    for (const it of data as Item[]) {
      let ok = true, result = 'Sent'
      try {
        if (it.appointment_status && it.appointment_id) {
          await ghl(it.token, 'PUT', `/calendars/events/appointments/${encodeURIComponent(it.appointment_id)}`,
            { appointmentStatus: it.appointment_status })
          result = `Status ${it.appointment_status}, note added`
        } else {
          result = 'Note added'
        }
        await ghl(it.token, 'POST', `/contacts/${encodeURIComponent(it.contact_id)}/notes`, { body: it.note })
      } catch (e) {
        ok = false
        result = e instanceof Error ? e.message : String(e)
      }
      await db.rpc('ghl_outbox_done', { p_call: it.call_id, p_ok: ok, p_result: result })
    }
  } catch {
    // Secret key missing or network down: the outbox keeps the calls for the next save.
  }
}
