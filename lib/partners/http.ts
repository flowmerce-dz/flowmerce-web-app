// Aides HTTP des routes partenaires.

import { NextResponse } from 'next/server'

export function partnerJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export function partnerError(
  status: number,
  code: string,
  error: string,
  headers?: HeadersInit,
): NextResponse {
  const h = new Headers(headers)
  h.set('Cache-Control', 'no-store')
  return NextResponse.json({ error, code }, { status, headers: h })
}

/** Authorization: Basic base64(client_id:client_secret). */
export function parseBasicAuth(header: string | null): { clientId: string; clientSecret: string } | null {
  if (!header) return null
  const m = /^Basic\s+(\S+)$/i.exec(header.trim())
  if (!m) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(m[1])) return null
  const decoded = Buffer.from(m[1], 'base64').toString('utf8')
  const i = decoded.indexOf(':')
  if (i <= 0) return null
  return { clientId: decoded.slice(0, i), clientSecret: decoded.slice(i + 1) }
}

/** Clé API : Bearer d'abord, puis x-api-key (comme return-credentials). */
export function readApiKey(req: Request): string | null {
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
  return bearer || req.headers.get('x-api-key') || null
}

export function clientIp(req: Request): string | null {
  const fwd = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return fwd || req.headers.get('x-real-ip')?.trim() || null
}
