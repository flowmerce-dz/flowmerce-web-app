// Entraînement : une réclamation ne part vers /save_claim qu'avec l'accord du
// client et une résolution qui ne vient pas du modèle (C-04). Les deux routes
// admin passent par lib/services/training-export.ts, non simulé ici : seuls la
// base et l'appel réseau le sont.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({
  auth:   vi.fn(),
  claim:  { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
  fetch:  vi.fn(),
  log:    { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/env', () => ({ env: { ML_API_URL: 'https://ml.test', ML_INTERNAL_SECRET: 'secret' } }))
vi.mock('@/lib/prisma', () => ({ prisma: { claim: m.claim } }))
vi.mock('@/lib/auth', () => ({ auth: m.auth }))
vi.mock('@/lib/logger', () => ({ log: m.log }))
vi.stubGlobal('fetch', m.fetch)

import { POST as postExport } from '@/app/api/admin/claims/export/route'
import { POST as postSaveClaim } from '@/app/api/admin/claims/save-claim/route'

const CLAIM = {
  id: 'claim-1', fraudScore: 0, productName: 'X', orderDate: null, createdAt: new Date(), type: 'EXCHANGE',
  aiDecision: 'Exchange', resolutionSource: 'HUMAN', dataTrainingConsentAt: new Date() as Date | null,
  mlInput: { Return_Reason: 'Mauvaise taille', Customer_ID: 'CUST-1' } as unknown, vendor: { companyName: 'Caba Store' },
}

const stored = (...claims: (typeof CLAIM)[]) => {
  m.claim.findMany.mockResolvedValue(claims.map(({ id }) => ({ id })))
  m.claim.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    claims.find((c) => c.id === where.id) ?? null)
}
const exportLines = async () =>
  (await (await postExport()).text()).trim().split('\n').map((l) => JSON.parse(l))
const saveClaim = (body: unknown) =>
  postSaveClaim(new NextRequest('https://app.test/api/admin/claims/save-claim', { method: 'POST', body: JSON.stringify(body) }))
const sentRows = () => m.fetch.mock.calls.map(([, init]) => JSON.parse(init.body))

beforeEach(() => {
  vi.clearAllMocks()
  m.auth.mockResolvedValue({ user: { role: 'ADMIN', email: 'admin@flowmerce.dz' } })
  m.claim.count.mockResolvedValue(0)
  m.claim.update.mockResolvedValue({})
  m.fetch.mockImplementation(async () => Response.json({ message: 'ok', order_id: 'claim-1' }, { status: 201 }))
})

describe('POST /api/admin/claims/export', () => {
  it('ne lit que les réclamations avec accord et vérité terrain', async () => {
    stored()
    m.claim.count.mockResolvedValue(7)
    const lines = await exportLines()

    expect(m.claim.findMany.mock.calls[0][0].where).toEqual({
      exportedToML:          false,
      dataTrainingConsentAt: { not: null },
      resolutionSource:      { in: ['HUMAN', 'POLICY_RULE'] },
    })
    expect(m.claim.count.mock.calls[0][0].where).toEqual({
      exportedToML:          false,
      dataTrainingConsentAt: { not: null },
      OR: [{ resolutionSource: null }, { resolutionSource: 'MODEL' }],
    })
    expect(lines.at(-1)).toMatchObject({ type: 'done', awaitingGroundTruth: 7 })
  })

  it.each([['HUMAN', 'human'], ['POLICY_RULE', 'policy_rule']])(
    'décision %s : ligne envoyée sans n° de commande ni identifiant client, puis marquée exportée',
    async (resolutionSource, label) => {
      stored({ ...CLAIM, resolutionSource })
      const lines = await exportLines()

      expect(sentRows()).toEqual([expect.objectContaining({ Order_ID: 'claim-1', Customer_ID: '', Label_Source: label })])
      expect(m.claim.update).toHaveBeenCalledWith({
        where: { id: 'claim-1' }, data: { exportedToML: true, exportedAt: expect.any(Date) },
      })
      expect(lines.at(-1)).toMatchObject({ type: 'done', exported: 1, failed: 0, ignored: 0 })
    },
  )

  it('un échec n’arrête pas le lot, et une ligne sans accord à l’envoi n’est pas envoyée', async () => {
    stored({ ...CLAIM, id: 'a' }, { ...CLAIM, id: 'b', dataTrainingConsentAt: null }, { ...CLAIM, id: 'c' })
    m.fetch.mockRejectedValueOnce(new Error('réseau'))
    const lines = await exportLines()

    expect(sentRows().map((r) => r.Order_ID)).toEqual(['a', 'c'])
    expect(lines.at(-1)).toMatchObject({ exported: 1, failed: 1, ignored: 1, total: 3 })
  })

  it('refuse un utilisateur non admin', async () => {
    m.auth.mockResolvedValueOnce({ user: { role: 'VENDOR' } })
    expect((await postExport()).status).toBe(403)
  })
})

describe('POST /api/admin/claims/save-claim', () => {
  it('envoie la réclamation relue en base et la marque exportée', async () => {
    stored(CLAIM)
    const res = await saveClaim({ claimId: 'claim-1' })

    expect(res.status).toBe(201)
    expect(sentRows()).toEqual([expect.objectContaining({ Order_ID: 'claim-1', Customer_ID: '' })])
    expect(m.claim.update).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['sans accord',         { dataTrainingConsentAt: null }, 422, 'NO_TRAINING_CONSENT'],
    ['décision du modèle',  { resolutionSource: 'MODEL' },   422, 'NO_GROUND_TRUTH'],
    ['sans données ML',     { mlInput: null },               422, 'NO_ML_DATA'],
    ['inconnue',            { id: 'autre' },                 404, 'CLAIM_NOT_FOUND'],
  ])('%s : rien n’est envoyé, même pour l’admin', async (_label, overrides, status, code) => {
    stored({ ...CLAIM, ...overrides })
    const res = await saveClaim({ claimId: 'claim-1' })

    expect(res.status).toBe(status)
    expect((await res.json()).code).toBe(code)
    expect(m.fetch).not.toHaveBeenCalled()
    expect(m.claim.update).not.toHaveBeenCalled()
  })

  it.each([
    [{}], [[]], [null], [{ claimId: '' }], [{ claimId: 12 }],
    [{ Order_ID: 'CMD-1', Customer_ID: 'CUST-1' }],
    [{ claimId: 'claim-1', dataTrainingConsentAt: '2027-01-01' }],
  ])('body %j refusé : seul claimId est accepté', async (body) => {
    stored(CLAIM)
    expect((await saveClaim(body)).status).toBe(422)
    expect(m.claim.findUnique).not.toHaveBeenCalled()
    expect(m.fetch).not.toHaveBeenCalled()
  })

  it('serveur ML en erreur : réclamation non marquée', async () => {
    stored(CLAIM)
    m.fetch.mockResolvedValueOnce(Response.json({ detail: 'x' }, { status: 409 }))
    expect((await saveClaim({ claimId: 'claim-1' })).status).toBe(409)
    expect(m.claim.update).not.toHaveBeenCalled()
  })

  it('refuse un utilisateur non admin', async () => {
    m.auth.mockResolvedValueOnce({ user: { role: 'VENDOR' } })
    expect((await saveClaim({ claimId: 'claim-1' })).status).toBe(403)
  })
})

// Un nouvel appel direct à `callMLSaveClaim` contournerait le contrôle de l'accord.
it('un seul module envoie des données à l’entraînement', () => {
  const root = join(__dirname, '../..')
  const callers = ['app', 'lib', 'components'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(dir, f))
      .filter((f) => /callMLSaveClaim|\}\/save_claim/.test(readFileSync(join(root, f), 'utf8'))))

  expect(callers.sort()).toEqual(['lib/services/ml.ts', 'lib/services/training-export.ts'])
})
