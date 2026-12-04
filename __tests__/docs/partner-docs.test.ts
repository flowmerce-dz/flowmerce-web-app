import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8')

const docs = read('components/docs/PartnerDocs.tsx')

const apiDir = path.join(root, 'app/api/partners')
const routes = readdirSync(apiDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(apiDir, d.name, 'route.ts')))
  .map((d) => d.name)

// Codes d'erreur émis par les routes partenaires : partnerError(status, 'code', …).
const ERROR_SOURCES = [
  'lib/partners/auth.ts',
  ...routes.map((r) => `app/api/partners/${r}/route.ts`),
]
const errorCodes = new Set<string>()
for (const file of ERROR_SOURCES) {
  for (const m of read(file).matchAll(/partnerError\(\s*\d+\s*,\s*'([a-z_]+)'/g)) errorCodes.add(m[1])
}

describe('documentation des plateformes partenaires', () => {
  it('trouve les cinq routes partenaires sur le disque', () => {
    expect(routes.sort()).toEqual(['connect-requests', 'login-tickets', 'revoke', 'status', 'token'])
  })

  it.each(routes)('mentionne /api/partners/%s', (route) => {
    expect(docs).toContain(`/api/partners/${route}`)
  })

  it('mentionne les pages /connect/authorize et /connect/entree', () => {
    expect(docs).toContain('/connect/authorize')
    expect(docs).toContain('/connect/entree')
  })

  it('ne mentionne aucune route /api/partners/<x> absente du disque', () => {
    const mentioned = new Set([...docs.matchAll(/\/api\/partners\/([a-z][a-z-]*)/g)].map((m) => m[1]))
    for (const name of mentioned) expect(routes, `/api/partners/${name}`).toContain(name)
  })

  it('extrait des codes d’erreur du code source', () => {
    for (const c of ['invalid_client', 'invalid_key', 'partner_not_approved', 'admin_account',
      'invalid_request', 'invalid_redirect_uri', 'invalid_grant', 'rate_limited', 'service_unavailable']) {
      expect(errorCodes.has(c), c).toBe(true)
    }
  })

  it('mentionne chaque code d’erreur émis', () => {
    for (const code of errorCodes) expect(docs, code).toContain(code)
  })

  it('utilise le préfixe réel des clés API vendeur', () => {
    const m = /API_KEY_PREFIX\s*=\s*["']([a-z]+)["']/.exec(read('lib/utils.ts'))
    expect(m).not.toBeNull()
    expect(docs).toContain(`${m![1]}_`)
    expect(docs).not.toContain('fm_xxx')
  })
})
