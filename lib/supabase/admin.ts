import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'

// Server-only client with the secret key, used to create logins and reset passwords.
// Never import this from a client component.
export function adminClient() {
  const key = process.env.SUPABASE_SECRET_KEY
  if (!key) throw new Error('SUPABASE_SECRET_KEY is not set on the server.')
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export async function listLogins(admin: SupabaseClient) {
  const users: User[] = []
  for (let page = 1; page < 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw error
    users.push(...data.users)
    if (data.users.length < 1000) break
  }
  return users
}

export async function findLogin(admin: SupabaseClient, email: string) {
  const users = await listLogins(admin)
  return users.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null
}

// Creates the login, or sets a new password on an existing one. Returns an error message or null.
export async function setLoginPassword(email: string, password: string) {
  try {
    const admin = adminClient()
    const existing = await findLogin(admin, email)
    const { error } = existing
      ? await admin.auth.admin.updateUserById(existing.id, { password, email_confirm: true })
      : await admin.auth.admin.createUser({ email, password, email_confirm: true })
    return error ? error.message : null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

export async function changeLoginEmail(oldEmail: string, newEmail: string) {
  try {
    const admin = adminClient()
    const existing = await findLogin(admin, oldEmail)
    if (!existing) return null
    const { error } = await admin.auth.admin.updateUserById(existing.id, { email: newEmail, email_confirm: true })
    return error ? error.message : null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

export const MIN_PASSWORD = 8
