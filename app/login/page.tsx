import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import Flash from '@/components/Flash'

async function sendLink(formData: FormData) {
  'use server'
  const email = String(formData.get('email') ?? '').trim().toLowerCase()
  if (!/^\S+@\S+\.\S+$/.test(email)) redirect('/login?error=bad-email')
  const h = await headers()
  const origin = h.get('origin') ?? `https://${h.get('host')}`
  const supabase = await createClient()
  // Unknown emails are refused by the database; the message is the same either way.
  await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: `${origin}/auth/confirm` } })
  redirect(`/login?sent=${encodeURIComponent(email)}`)
}

const ERRORS: Record<string, string> = {
  'bad-email': 'Enter a valid work email.',
  'link-expired': 'That link has expired or was already used. Send a new one.',
  'not-on-list': 'Your email is not on the active rep list. Ask your manager to add you.',
}

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  return (
    <main className="narrow">
      <h1>Sales EOD Tracker</h1>
      {sp.sent ? (
        <Flash ok={`If ${sp.sent} is on the rep list, a sign-in link is on its way. Open it on this device.`} />
      ) : (
        <Flash error={ERRORS[sp.error ?? '']} />
      )}
      <form action={sendLink} className="card stack">
        <label>
          Work email
          <input name="email" type="email" autoComplete="email" required autoFocus />
        </label>
        <button>Email me a sign-in link</button>
      </form>
    </main>
  )
}
