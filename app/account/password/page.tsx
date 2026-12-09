import { redirect } from 'next/navigation'
import { getSession, HOME } from '@/lib/auth'
import { MIN_PASSWORD } from '@/lib/supabase/admin'
import Nav from '@/components/Nav'
import Flash from '@/components/Flash'

async function changePassword(formData: FormData) {
  'use server'
  const { supabase, rep } = await getSession()
  if (!rep) redirect('/login?error=not-on-list')
  const password = String(formData.get('password') ?? '')
  const confirm = String(formData.get('confirm') ?? '')
  if (password.length < MIN_PASSWORD) redirect(`/account/password?error=short`)
  if (password !== confirm) redirect(`/account/password?error=mismatch`)
  const { error } = await supabase.auth.updateUser({ password })
  if (error) redirect(`/account/password?error=${encodeURIComponent(error.message)}`)
  await supabase.rpc('mark_password_changed')
  redirect(HOME[rep.role])
}

const ERRORS: Record<string, string> = {
  short: `Use at least ${MIN_PASSWORD} characters.`,
  mismatch: 'The two passwords do not match.',
}

export default async function ChangePassword({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const { rep } = await getSession()
  if (!rep) redirect('/login?error=not-on-list')
  return (
    <>
      <Nav rep={rep} />
      <main className="narrow">
        <h1>{rep.must_change_password ? 'Choose your own password' : 'Change password'}</h1>
        {rep.must_change_password && (
          <p className="muted">You signed in with a temporary password. Pick your own to continue.</p>
        )}
        <Flash error={sp.error ? (ERRORS[sp.error] ?? sp.error) : undefined} />
        <form action={changePassword} className="card stack">
          <input type="email" name="username" autoComplete="username" value={rep.email} readOnly hidden />
          <label>
            New password
            <input name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required autoFocus />
          </label>
          <label>
            Type it again
            <input name="confirm" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required />
          </label>
          <button>Save password</button>
        </form>
      </main>
    </>
  )
}
