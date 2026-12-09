import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import Flash from '@/components/Flash'

async function signIn(formData: FormData) {
  'use server'
  const email = String(formData.get('email') ?? '').trim().toLowerCase()
  const password = String(formData.get('password') ?? '')
  if (!email || !password) redirect('/login?error=missing')
  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) redirect('/login?error=bad-login')
  redirect('/')
}

const ERRORS: Record<string, string> = {
  missing: 'Enter your work email and password.',
  'bad-login': 'That email and password do not match. Ask your manager to reset your password if you are stuck.',
  'not-on-list': 'Your email is not on the active rep list. Ask your manager.',
}

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  return (
    <main className="narrow">
      <h1>Sales EOD Tracker</h1>
      <Flash error={ERRORS[sp.error ?? '']} />
      <form action={signIn} className="card stack">
        <label>
          Work email
          <input name="email" type="email" autoComplete="username" required autoFocus />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button>Sign in</button>
      </form>
      <p className="muted small">Forgot your password? Ask your manager to reset it.</p>
    </main>
  )
}
