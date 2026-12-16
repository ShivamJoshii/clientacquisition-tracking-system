import { NextResponse, type NextRequest } from 'next/server'
import { adminClient } from '@/lib/supabase/admin'

// GoHighLevel posts each appointment here from a workflow Webhook step:
//   https://<site>/api/ghl?key=<key shown on Admin>
// All the matching happens in the database (ghl_ingest), which also logs every call for Admin.
export async function POST(request: NextRequest) {
  const key = request.nextUrl.searchParams.get('key')
  if (!key) return NextResponse.json({ ok: false, error: 'missing key' }, { status: 401 })
  let body: unknown
  try {
    const type = request.headers.get('content-type') ?? ''
    body = type.includes('application/x-www-form-urlencoded')
      ? Object.fromEntries(new URLSearchParams(await request.text()))
      : await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'body is not JSON' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: 'body must be a JSON object' }, { status: 400 })
  }
  const { data, error } = await adminClient().rpc('ghl_ingest', { p_key: key, p_body: body })
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  const res = data as { ok: boolean; error?: string }
  // A bad key is refused. Mapping problems still answer 200 so GHL does not retry them forever;
  // they show on the Admin page.
  return NextResponse.json(res, { status: res.error === 'bad key' ? 401 : 200 })
}

export function GET() {
  return NextResponse.json({ ok: true, info: 'GoHighLevel webhook. Send POST from a GHL workflow.' })
}
