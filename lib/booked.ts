import type { SupabaseClient } from '@supabase/supabase-js'
import { prettyDate } from '@/lib/dates'
import { time } from '@/lib/format'

export type Booked = { booking_id: string; prospect_name: string; email: string | null; starts_at: string; day: string }
export type BookedCall = { id: string; name: string; email: string; when: string; state: 'today' | 'late' | 'upcoming' }

// The rep's booked calls for the picker: today first, then the ones still owed a result, then the week ahead.
export function bookedList(rows: Booked[] | null, today: string, tz: string): BookedCall[] {
  const all = (rows ?? []).map((b): BookedCall => ({
    id: b.booking_id, name: b.prospect_name, email: b.email ?? '',
    when: `${b.day === today ? 'Today' : prettyDate(b.day)}, ${time(b.starts_at, tz)}`,
    state: b.day === today ? 'today' : b.day < today ? 'late' : 'upcoming',
  }))
  const of = (s: BookedCall['state']) => all.filter((b) => b.state === s)
  return [...of('today'), ...of('late').reverse(), ...of('upcoming')]
}

// The booking picked on a form: fills in the prospect's name, so the rest of the form reads as before.
// Null when the rep typed a name instead.
export async function readBooked(supabase: SupabaseClient, kind: 'closer' | 'triage', formData: FormData): Promise<{ booking?: Booked | null; error?: string }> {
  const id = String(formData.get('booking_id') ?? '')
  if (!id || id === 'other') return { booking: null }
  const { data } = await supabase.rpc('my_booked_calls', { p_kind: kind })
  const booking = ((data ?? []) as Booked[]).find((b) => b.booking_id === id)
  if (!booking) return { error: 'That call already has a result or is no longer booked. Pick it again from the list.' }
  formData.set('prospect_name', booking.prospect_name)
  return { booking }
}
