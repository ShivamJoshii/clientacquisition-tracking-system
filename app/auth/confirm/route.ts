import { type EmailOtpType } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { siteUrl } from '@/lib/url'

// Handles the link in the sign-in email (token_hash works across browsers; code is the PKCE fallback).
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl
  const supabase = await createClient()
  const tokenHash = searchParams.get('token_hash')
  const code = searchParams.get('code')
  let ok = false
  if (tokenHash) {
    const type = (searchParams.get('type') ?? 'email') as EmailOtpType
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error
  } else if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error
  }
  return NextResponse.redirect(siteUrl(request, ok ? '/' : '/login?error=link-expired'))
}
