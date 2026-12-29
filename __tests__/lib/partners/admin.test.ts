import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({
  store: new Map<string, any>(),
  recordAudit: vi.fn(),
  logs: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  apiKeyFind: vi.fn(),
  getSession: vi.fn(),
  userFind: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    partnerApp: {
      create: vi.fn(async ({ data }: any) => {
        const p = { id: 'p1', createdAt: new Date(), updatedAt: new Date(), ...data }
        h.store.set(p.id, p)
        return p
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = { ...h.store.get(where.id), ...data }
        h.store.set(p.id, p)
        return p
      }),
      findUnique: vi.fn(async ({ where }: any) =>
        [...h.store.values()].find((p) => p.clientId === where.clientId) ?? null),
    },
    apiKey: { findUnique: h.apiKeyFind },
    user: { findUnique: h.userFind },
  },
}))
vi.mock('@/lib/partners/audit', () => ({ recordAudit: h.recordAudit }))
vi.mock('@/lib/partners/portal', () => ({ invitePartner: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: h.logs }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: h.getSession }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// acceptApplicationAction relève du programme partenaires : testé programme ouvert.
vi.mock('@/lib/partner-program', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/partner-program')>()),
  PARTNER_PROGRAM_ENABLED: true,
}))

import {
  createPartnerApp, updatePartnerApp, setPartnerStatus, validatePartnerInput,
} from '@/lib/partners/admin'
import { authenticatePartner, validatePartnerKey } from '@/lib/partners/auth'
import { hashToken } from '@/lib/partners/crypto'

const valid = {
  name: ' Boutique+ ',
  contactEmail: ' Contact@Example.COM ',
  website: 'https://example.com',
  logoUrl: 'https://example.com/logo.png',
  redirectUris: ['https://example.com/cb'],
}

const basic = (id: string, secret: string) =>
  new Request('http://x/api', {
    headers: { authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64') },
  })

const setEnv = (v: string) => vi.stubEnv('NODE_ENV', v)

beforeEach(() => {
  h.store.clear()
  vi.clearAllMocks()
  setEnv('test')
})
afterEach(() => vi.unstubAllEnvs())

describe('createPartnerApp', () => {
  it('ne renvoie aucun secret : le partenaire génère le sien dans son espace', async () => {
    const result = await createPartnerApp(valid, 'admin1')
    const { partner, clientId } = result
    expect(clientId).toMatch(/^fmc_/)
    expect(result).not.toHaveProperty('clientSecret')
    expect(JSON.stringify(result)).not.toMatch(/fms_/)
    expect(partner.status).toBe('PENDING')
    expect(partner.secretHash).toMatch(/^[0-9a-f]{64}$/)
    expect(partner.name).toBe('Boutique+')
    expect(partner.contactEmail).toBe('contact@example.com')
    expect(h.recordAudit).toHaveBeenCalledWith({
      action: 'PARTNER_CREATED', actorType: 'ADMIN', actorId: 'admin1', partnerAppId: 'p1',
    })
  })

  it('aucun secret dans les journaux et les audits', async () => {
    await createPartnerApp(valid, 'admin1')
    const all = JSON.stringify([
      h.recordAudit.mock.calls, h.logs.info.mock.calls, h.logs.warn.mock.calls, h.logs.error.mock.calls,
    ])
    expect(all).not.toMatch(/fms_/)
  })
})

describe('validation', () => {
  it.each([
    ['javascript:alert(1)'],
    ['http://example.com/logo.png'],
    ['data:image/png;base64,AAAA'],
  ])('refuse le logo %s', (logoUrl) => {
    const r = validatePartnerInput({ ...valid, logoUrl })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.logoUrl).toBeTruthy()
  })

  it('refuse un site web http en production, l’accepte sur localhost hors production', () => {
    setEnv('production')
    expect(validatePartnerInput({ ...valid, website: 'http://localhost:3000' }).ok).toBe(false)
    setEnv('development')
    expect(validatePartnerInput({ ...valid, website: 'http://localhost:3000' }).ok).toBe(true)
    expect(validatePartnerInput({ ...valid, website: 'http://example.com' }).ok).toBe(false)
  })

  it('refuse une adresse de redirection http en production', async () => {
    setEnv('production')
    await expect(
      createPartnerApp({ ...valid, redirectUris: ['http://localhost:3000/cb'] }, 'a'),
    ).rejects.toMatchObject({ fieldErrors: { redirectUris: expect.any(String) } })
  })

  it.each([['https://example.com/cb '], ['https://example.com/cb\n'], ['https://exa mple.com/cb']])(
    'refuse une adresse avec espace ou retour ligne : %j',
    (uri) => {
      const r = validatePartnerInput({ ...valid, redirectUris: [uri] })
      expect(r.ok).toBe(false)
    },
  )

  it('dédoublonne les adresses et limite à 10', () => {
    const r = validatePartnerInput({ ...valid, redirectUris: ['https://a.com/cb', 'https://a.com/cb', 'https://b.com/cb'] })
    expect(r.ok && r.data.redirectUris).toEqual(['https://a.com/cb', 'https://b.com/cb'])
    const many = Array.from({ length: 11 }, (_, i) => `https://a${i}.com/cb`)
    expect(validatePartnerInput({ ...valid, redirectUris: many }).ok).toBe(false)
    expect(validatePartnerInput({ ...valid, redirectUris: [] }).ok).toBe(false)
  })

  it('refuse nom vide, nom trop long et e-mail invalide', () => {
    expect(validatePartnerInput({ ...valid, name: '   ' }).ok).toBe(false)
    expect(validatePartnerInput({ ...valid, name: 'x'.repeat(121) }).ok).toBe(false)
    expect(validatePartnerInput({ ...valid, contactEmail: 'nope' }).ok).toBe(false)
  })

  it('website et logo sont facultatifs', () => {
    const r = validatePartnerInput({ ...valid, website: '', logoUrl: undefined })
    expect(r.ok).toBe(true)
  })

  it('updatePartnerApp valide aussi et journalise PARTNER_UPDATED', async () => {
    await createPartnerApp(valid, 'a')
    await expect(updatePartnerApp('p1', { ...valid, logoUrl: 'javascript:alert(1)' }, 'a')).rejects.toBeTruthy()
    await updatePartnerApp('p1', { ...valid, name: 'Autre' }, 'a')
    expect(h.store.get('p1').name).toBe('Autre')
    expect(h.recordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'PARTNER_UPDATED' }))
  })
})

describe('rotation et statut', () => {
  it('tant que le partenaire n’a pas généré de secret, aucun secret n’est accepté', async () => {
    const { clientId } = await createPartnerApp(valid, 'a')
    await setPartnerStatus('p1', 'APPROVED', 'a')
    expect((await authenticatePartner(basic(clientId, `fms_${'A'.repeat(43)}`))).ok).toBe(false)

    // Secret généré dans l'espace partenaire : seule son empreinte est stockée.
    const generated = `fms_${'B'.repeat(43)}`
    h.store.set('p1', { ...h.store.get('p1'), secretHash: hashToken(generated) })
    expect((await authenticatePartner(basic(clientId, generated))).ok).toBe(true)
  })

  it('suspension : authenticatePartner et validatePartnerKey répondent 403', async () => {
    const { clientId } = await createPartnerApp(valid, 'a')
    const clientSecret = `fms_${'C'.repeat(43)}`
    h.store.set('p1', { ...h.store.get('p1'), secretHash: hashToken(clientSecret) })
    await setPartnerStatus('p1', 'APPROVED', 'a')
    await setPartnerStatus('p1', 'SUSPENDED', 'a')
    expect(h.recordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'PARTNER_SUSPENDED' }))

    const res = await authenticatePartner(basic(clientId, clientSecret))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.response.status).toBe(403)

    h.apiKeyFind.mockResolvedValue({
      id: 'k1', isActive: true, partnerAppId: 'p1', partnerApp: h.store.get('p1'),
      partnerLink: { status: 'ACTIVE', apiKeyId: 'k1' },
      vendor: { user: { role: 'VENDOR' } },
    })
    const k = await validatePartnerKey(new Request('http://x', { headers: { 'x-api-key': 'fmk_abc' } }))
    expect(k.ok).toBe(false)
    if (!k.ok) expect(k.response.status).toBe(403)
  })

  it('refuse tout autre statut que APPROVED / SUSPENDED', async () => {
    await createPartnerApp(valid, 'a')
    await expect(setPartnerStatus('p1', 'PENDING' as any, 'a')).rejects.toBeTruthy()
  })
})

describe('actions serveur', () => {
  beforeEach(() => {
    h.getSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN' } })
    h.userFind.mockResolvedValue({ role: 'ADMIN' })
  })

  it('un VENDOR est refusé sans appel au service', async () => {
    h.getSession.mockResolvedValue({ user: { id: 'u2', role: 'ADMIN' } }) // jeton obsolète
    h.userFind.mockResolvedValue({ role: 'VENDOR' })
    const actions = await import('@/app/admin/partenaires/actions')
    const fd = new FormData()
    const results = [
      await actions.createPartnerAction(null, fd),
      await actions.updatePartnerAction('p1', null, fd),
      await actions.setPartnerStatusAction('p1', 'APPROVED'),
      await actions.invitePartnerAction('p1'),
      await actions.acceptApplicationAction('app1', null, fd),
    ]
    for (const r of results) expect(r).toEqual({ error: 'Accès refusé.' })
    const { prisma } = await import('@/lib/prisma')
    expect(prisma.partnerApp.create).not.toHaveBeenCalled()
    expect(prisma.partnerApp.update).not.toHaveBeenCalled()
  })

  it('sans session : refusé', async () => {
    h.getSession.mockResolvedValue(null)
    const actions = await import('@/app/admin/partenaires/actions')
    expect(await actions.invitePartnerAction('p1')).toEqual({ error: 'Accès refusé.' })
  })

  it('un ADMIN crée une plateforme ; aucun secret dans le retour', async () => {
    const actions = await import('@/app/admin/partenaires/actions')
    const fd = new FormData()
    fd.set('name', 'Boutique+')
    fd.set('contactEmail', 'c@example.com')
    fd.set('redirectUris', 'https://example.com/cb\r\n  https://example.com/cb2  \n')
    const r = await actions.createPartnerAction(null, fd)
    expect(r).toMatchObject({ success: true, clientId: expect.stringMatching(/^fmc_/), partnerId: 'p1' })
    expect(JSON.stringify(r)).not.toMatch(/fms_/)
    expect(h.store.get('p1').redirectUris).toEqual(['https://example.com/cb', 'https://example.com/cb2'])
  })

  it('erreur de validation : messages par champ, rien n’est levé', async () => {
    const actions = await import('@/app/admin/partenaires/actions')
    const fd = new FormData()
    fd.set('name', '')
    fd.set('contactEmail', 'x')
    fd.set('redirectUris', '')
    const r = await actions.createPartnerAction(null, fd)
    expect(r).toMatchObject({ fieldErrors: { name: expect.any(String), contactEmail: expect.any(String) } })
  })
})
