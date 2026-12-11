import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { BarChart3, ClipboardList, TrendingUp, Users } from 'lucide-react'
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
    <div className="auth">
      <aside className="auth-side">
        <span className="brand">
          <span className="mark" aria-hidden="true"><BarChart3 size={18} strokeWidth={2.5} /></span>
          <strong>Sales EOD</strong>
        </span>
        <div>
          <h2>Every lead, from the first dial to the close.</h2>
          <p>Daily reports, booked calls and outcomes in one place, so the whole team sees what is working.</p>
        </div>
        <ul>
          <li><ClipboardList size={18} aria-hidden="true" /> End-of-day reports in under a minute</li>
          <li><Users size={18} aria-hidden="true" /> Leads handed to closers with the details they need</li>
          <li><TrendingUp size={18} aria-hidden="true" /> Performance for every setter, triager and closer</li>
        </ul>
      </aside>
      <main className="auth-main">
        <div className="auth-box">
          <h1>Sign in</h1>
          <p className="muted">Use your work email and password.</p>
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
        </div>
      </main>
    </div>
  )
}
