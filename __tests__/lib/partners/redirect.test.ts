import { describe, it, expect } from 'vitest'
import { normalizeRedirectUriForRegistration as norm, isRegisteredRedirectUri } from '@/lib/partners/redirect'
import { parseBasicAuth, readApiKey, clientIp, partnerError, partnerJson } from '@/lib/partners/http'

describe('normalizeRedirectUriForRegistration', () => {
  it('https accepté partout', () => {
    for (const e of ['production', 'development', 'test'] as const) {
      expect(norm('https://a.dz/cb', e)).toEqual({ ok: true, uri: 'https://a.dz/cb' })
    }
  })
  it('http refusé sauf localhost hors production', () => {
    expect(norm('http://a.dz/cb', 'production').ok).toBe(false)
    expect(norm('http://a.dz/cb', 'development').ok).toBe(false)
    expect(norm('http://localhost:3000/cb', 'development').ok).toBe(true)
    expect(norm('http://127.0.0.1/cb', 'development').ok).toBe(true)
    expect(norm('http://localhost:3000/cb', 'production').ok).toBe(false)
    expect(norm('http://127.0.0.1/cb', 'production').ok).toBe(false)
  })
  it('refuse schéma, fragment, identifiants, invalide', () => {
    expect(norm('javascript:alert(1)', 'development').ok).toBe(false)
    expect(norm('https://a.dz/cb#x', 'development').ok).toBe(false)
    expect(norm('https://u:p@a.dz', 'development').ok).toBe(false)
    expect(norm('https://u@a.dz', 'development').ok).toBe(false)
    expect(norm('pas une url', 'development').ok).toBe(false)
  })
})

describe('isRegisteredRedirectUri', () => {
  it('égalité exacte', () => {
    expect(isRegisteredRedirectUri('https://a.dz/cb', ['https://a.dz/cb'])).toBe(true)
    expect(isRegisteredRedirectUri('https://a.dz/cb/', ['https://a.dz/cb'])).toBe(false)
    expect(isRegisteredRedirectUri('https://A.dz/cb', ['https://a.dz/cb'])).toBe(false)
  })
})

describe('parseBasicAuth', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64')
  it('valide', () => {
    expect(parseBasicAuth('Basic ' + b64('id:se:cret'))).toEqual({ clientId: 'id', clientSecret: 'se:cret' })
  })
  it('null sinon', () => {
    expect(parseBasicAuth(null)).toBeNull()
    expect(parseBasicAuth('Bearer abc')).toBeNull()
    expect(parseBasicAuth('Basic !!!')).toBeNull()
    expect(parseBasicAuth('Basic ' + b64('nocolon'))).toBeNull()
  })
})

describe('readApiKey / clientIp', () => {
  it('Bearer puis x-api-key', () => {
    expect(readApiKey(new Request('http://x', { headers: { authorization: 'Bearer flk_1' } }))).toBe('flk_1')
    expect(readApiKey(new Request('http://x', { headers: { 'x-api-key': 'flk_2' } }))).toBe('flk_2')
    expect(readApiKey(new Request('http://x'))).toBeNull()
  })
  it('clientIp', () => {
    expect(clientIp(new Request('http://x', { headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } }))).toBe('1.1.1.1')
    expect(clientIp(new Request('http://x', { headers: { 'x-real-ip': '3.3.3.3' } }))).toBe('3.3.3.3')
    expect(clientIp(new Request('http://x'))).toBeNull()
  })
})

describe('réponses', () => {
  it('no-store et corps', async () => {
    const r = partnerError(400, 'bad', 'Mauvais', { 'X-A': '1' })
    expect(r.status).toBe(400)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.headers.get('x-a')).toBe('1')
    expect(await r.json()).toEqual({ error: 'Mauvais', code: 'bad' })
    const j = partnerJson({ a: 1 })
    expect(j.status).toBe(200)
    expect(j.headers.get('cache-control')).toBe('no-store')
  })
})
