import type { NextRequest } from 'next/server'

// Absolute URL on the host the visitor actually used (keeps login cookies on the same host).
export function siteUrl(request: NextRequest, path: string) {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  const proto = request.headers.get('x-forwarded-proto') ?? request.nextUrl.protocol.replace(':', '')
  return new URL(path, host ? `${proto}://${host}` : request.url)
}
