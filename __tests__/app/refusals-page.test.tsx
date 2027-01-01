// Page « Clients signalés » : champs exigés par le serveur, isolation par la
// session, et rien d'interdit dans ce que reçoit le navigateur. Les requêtes
// elles-mêmes sont couvertes sur une vraie base par
// __tests__/integration/refusals-page.db.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const m = vi.hoisted(() => ({
  checkVendorAccess: vi.fn(),
  getSessionServer:  vi.fn(),
  prisma: {
    vendor:        { findUnique: vi.fn() },
    claim:         { findMany: vi.fn() },
    returnSession: { findFirst: vi.fn() },
    refusalReport: { findUnique: vi.fn() },
    $queryRaw:     vi.fn(),
  },
  checkRateLimit: vi.fn(),
  reportRefusal:  vi.fn(),
  cancelRefusal:  vi.fn(),
  revalidatePath: vi.fn(),
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/vendorGuard', () => ({ checkVendorAccess: m.checkVendorAccess }))
vi.mock('@/lib/getSession', () => ({ getSessionServer: m.getSessionServer }))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: m.checkRateLimit }))
vi.mock('@/lib/fraud-score', () => ({ reportRefusal: m.reportRefusal, cancelRefusal: m.cancelRefusal }))
vi.mock('@/lib/logger', () => ({ log: m.log }))
vi.mock('next/cache', () => ({ revalidatePath: m.revalidatePath }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => { throw Object.assign(new Error(`redirect:${to}`), { digest: 'NEXT_REDIRECT' }) },
}))

import { cancelRefusalAction, reportRefusalAction } from '@/app/dashboard/refusals/actions'
import RefusalsPage from '@/app/dashboard/refusals/page'
import { REFUSAL_REASONS } from '@/lib/refusal-rules'

const PHONE = '0555112233'
const VALID = { orderId: ' CMD-1 ', phone: PHONE, reason: 'ORDER_DENIED', sharing: 'non', parcel: 'oui' }

function formOf(values: Record<string, string | undefined>): FormData {
  const form = new FormData()
  for (const [name, value] of Object.entries(values)) if (value !== undefined) form.set(name, value)
  return form
}
const send = (over: Record<string, string | undefined> = {}) => reportRefusalAction(formOf({ ...VALID, ...over }))

beforeEach(() => {
  vi.resetAllMocks()
  m.getSessionServer.mockResolvedValue({ user: { id: 'user-1' } })
  m.prisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', status: 'APPROVED' })
  m.prisma.claim.findMany.mockResolvedValue([])
  m.prisma.returnSession.findFirst.mockResolvedValue(null)
  m.prisma.refusalReport.findUnique.mockResolvedValue(null)
  m.prisma.$queryRaw.mockResolvedValue([])
  m.checkRateLimit.mockResolvedValue(true)
  m.reportRefusal.mockResolvedValue({
    alreadyReported: false, reportedAt: new Date(), newFraudScore: 87, distinctVendors: 4, totalRefusals: 9,
  })
})

describe('signaler un refus', () => {
  it('enregistre pour la boutique de la session, avec le quota de ses propres clés', async () => {
    expect(await send()).toEqual({ ok: true })
    expect(m.prisma.vendor.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'user-1' } }))
    expect(m.reportRefusal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      vendorId: 'vendor-1', orderId: 'CMD-1', customerPhone: PHONE, reasonCode: 'ORDER_DENIED', sharingConsent: false,
    }))
    expect(m.checkRateLimit).toHaveBeenCalledExactlyOnceWith('refusal:vendor-1', 30, 24 * 60 * 60 * 1000)
    expect(m.revalidatePath).toHaveBeenCalledWith('/dashboard/refusals')
  })

  it('ignore un vendorId ajouté au formulaire', async () => {
    await send({ vendorId: 'vendor-2', merchantId: 'vendor-2' })
    expect(m.reportRefusal.mock.calls[0][0].vendorId).toBe('vendor-1')
  })

  it.each(['orderId', 'phone', 'reason', 'sharing', 'parcel'])('%s manquant ou vide : refusé, rien lu ni compté', async (field) => {
    for (const value of [undefined, '', '   ']) {
      const result = await send({ [field]: value })
      expect(result).toEqual({ ok: false, fields: { [field]: expect.any(String) } })
    }
    expect(m.prisma.claim.findMany).not.toHaveBeenCalled()
    expect(m.checkRateLimit).not.toHaveBeenCalled()
    expect(m.reportRefusal).not.toHaveBeenCalled()
  })

  it('formulaire vide : toutes les erreurs d’un coup', async () => {
    const result = await reportRefusalAction(new FormData())
    expect(result.ok === false && Object.keys(result.fields ?? {}).sort()).toEqual(['orderId', 'parcel', 'phone', 'reason', 'sharing'])
  })

  it.each([
    ['phone', ['0555', 'abc', '05551122334', '+21355511223344', '0'.repeat(12), `0${' '.repeat(40)}555112233`]],
    ['reason', ['UNSPECIFIED', 'refused', 'Refusé sans raison']],
    ['sharing', ['true', 'on', 'Oui']],
    ['parcel', ['on', 'non', 'true']],
    ['orderId', ['C'.repeat(201)]],
  ])('%s : valeur falsifiée ou invalide refusée', async (field, values) => {
    for (const value of values) {
      expect(await send({ [field]: value }), value).toEqual({ ok: false, fields: { [field]: expect.any(String) } })
    }
    expect(m.reportRefusal).not.toHaveBeenCalled()
  })

  it.each(REFUSAL_REASONS)('%s : accepté', async (reason) => {
    expect(await send({ reason })).toEqual({ ok: true })
    expect(m.reportRefusal.mock.calls[0][0].reasonCode).toBe(reason)
  })

  it.each([['oui', true], ['non', false]])('partage %s : accord = %s', async (sharing, consent) => {
    await send({ sharing })
    expect(m.reportRefusal.mock.calls[0][0].sharingConsent).toBe(consent)
  })

  it('commande déjà signalée : le dit, n’écrit rien, ne consomme pas le quota', async () => {
    m.prisma.refusalReport.findUnique.mockResolvedValue({ id: 'r-1' })
    expect(await send()).toEqual({ ok: false, message: expect.stringContaining('déjà signalée') })
    expect(m.checkRateLimit).not.toHaveBeenCalled()
    expect(m.reportRefusal).not.toHaveBeenCalled()
    expect(m.revalidatePath).not.toHaveBeenCalled()
  })

  describe('même téléphone signalé récemment pour une autre commande', () => {
    beforeEach(() => {
      m.prisma.$queryRaw.mockResolvedValue([
        { orderId: 'CMD-8', createdAt: new Date('2026-12-28T10:00:00Z') },
        { orderId: 'CMD-7', createdAt: new Date('2026-12-20T10:00:00Z') },
      ])
    })

    it('demande avant d’enregistrer : numéros et dates, rien d’écrit ni compté', async () => {
      expect(await send()).toEqual({
        ok: false, recent: [{ orderId: 'CMD-8', date: '28/12/2026' }, { orderId: 'CMD-7', date: '20/12/2026' }],
      })
      expect(m.checkRateLimit).not.toHaveBeenCalled()
      expect(m.reportRefusal).not.toHaveBeenCalled()
      expect(m.revalidatePath).not.toHaveBeenCalled()
    })

    it('« Oui, c’est un autre colis » : enregistré', async () => {
      expect(await send({ otherParcel: 'oui' })).toEqual({ ok: true })
      expect(m.reportRefusal).toHaveBeenCalledOnce()
    })

    it('toute autre réponse redemande ; la confirmation ne dispense d’aucun contrôle', async () => {
      for (const otherParcel of ['non', 'true', '']) expect(await send({ otherParcel })).toHaveProperty('recent')
      expect(await send({ otherParcel: 'oui', sharing: undefined })).toHaveProperty('fields.sharing')

      m.checkRateLimit.mockResolvedValue(false)
      expect(await send({ otherParcel: 'oui' })).toEqual({ ok: false, message: expect.stringContaining('limite') })
      m.prisma.refusalReport.findUnique.mockResolvedValue({ id: 'r-1' })
      for (const otherParcel of ['oui', undefined]) {
        expect(await send({ otherParcel })).toEqual({ ok: false, message: expect.stringContaining('déjà signalée') })
      }
      expect(m.reportRefusal).not.toHaveBeenCalled()
    })
  })

  it('téléphone différent de celui de la commande : erreur sur ce champ', async () => {
    m.prisma.claim.findMany.mockResolvedValue([{ id: 'c-1', customerEmail: 'autre@exemple.dz', customerPhone: '0666000000' }])
    const result = await send()
    expect(result).toEqual({ ok: false, fields: { phone: expect.stringContaining('pas celui de la commande') } })
    expect(JSON.stringify(result)).not.toMatch(/0666000000|exemple\.dz/)
    expect(m.reportRefusal).not.toHaveBeenCalled()
  })

  it('quota atteint : message en français, rien enregistré', async () => {
    m.checkRateLimit.mockResolvedValue(false)
    expect(await send()).toEqual({ ok: false, message: expect.stringContaining('limite de signalements') })
    expect(m.reportRefusal).not.toHaveBeenCalled()
  })

  it.each(['PENDING', 'REJECTED', 'DOCUMENTS_REQUESTED'])('compte %s : refusé, aucune action', async (status) => {
    m.prisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', status })
    expect(await send()).toEqual({ ok: false, message: expect.any(String) })
    expect(await cancelRefusalAction('CMD-1')).toEqual({ ok: false, message: expect.any(String) })
    expect(m.reportRefusal).not.toHaveBeenCalled()
    expect(m.cancelRefusal).not.toHaveBeenCalled()
  })

  it('sans session : la redirection passe, rien n’est fait', async () => {
    m.checkVendorAccess.mockRejectedValue(Object.assign(new Error('redirect'), { digest: 'NEXT_REDIRECT;/auth/login' }))
    await expect(send()).rejects.toThrow('redirect')
    await expect(cancelRefusalAction('CMD-1')).rejects.toThrow('redirect')
    expect(m.reportRefusal).not.toHaveBeenCalled()
    expect(m.cancelRefusal).not.toHaveBeenCalled()
  })

  it('panne : message général, ni téléphone ni e-mail dans les logs', async () => {
    m.reportRefusal.mockRejectedValue(new Error(`échec pour ${PHONE} client@exemple.dz`))
    expect(await send()).toEqual({ ok: false, message: expect.stringContaining('indisponible') })
    m.checkRateLimit.mockResolvedValue(false)
    await send()
    const logged = JSON.stringify(Object.values(m.log).flatMap((fn) => fn.mock.calls))
    expect(logged).toContain('refusals.report_error')
    expect(logged).not.toMatch(/555112233|exemple\.dz/)
  })
})

describe('annuler un signalement', () => {
  it('pour la boutique de la session seulement', async () => {
    m.cancelRefusal.mockResolvedValue(true)
    expect(await cancelRefusalAction('CMD-1')).toEqual({ ok: true })
    expect(m.cancelRefusal).toHaveBeenCalledExactlyOnceWith('vendor-1', 'CMD-1')
    expect(m.revalidatePath).toHaveBeenCalledWith('/dashboard/refusals')
  })

  it.each([{ contains: '' }, { not: 'x' }, ['CMD-1'], undefined, null, 12, ''])('argument falsifié (%j) : rien n’est supprimé', async (forged) => {
    expect((await cancelRefusalAction(forged as unknown as string)).ok).toBe(false)
    expect(m.cancelRefusal).not.toHaveBeenCalled()
  })
})

describe('page', () => {
  /** Réponses de la base : le total, puis les lignes. */
  const stored = (rows: Record<string, unknown>[], total = rows.length) => {
    m.prisma.$queryRaw.mockReset().mockResolvedValueOnce([{ total }]).mockResolvedValueOnce(rows)
  }
  const render = async (params: Record<string, string> = {}) =>
    renderToStaticMarkup(await RefusalsPage({ searchParams: Promise.resolve(params) }))
  const row = (over: Record<string, unknown> = {}) => ({
    orderId: 'CMD-1', contact: PHONE, reasonCode: 'ORDER_DENIED', createdAt: new Date('2026-12-23T10:00:00Z'), ...over,
  })

  it('affiche téléphone, commande, motif en français et date', async () => {
    stored([row(), row({ orderId: 'CMD-2', contact: 'client@exemple.dz', reasonCode: 'UNSPECIFIED' })])
    const html = await render()
    for (const text of [PHONE, 'CMD-1', 'Commande niée par le client', '23/12/2026', 'client@exemple.dz', 'Non précisé']) {
      expect(html).toContain(text)
    }
    expect(html).not.toMatch(/ORDER_DENIED|UNSPECIFIED/)
  })

  it('ne rend ni score, ni partage, ni boutiques, ni nom, même si la base les renvoyait', async () => {
    stored([row({
      newFraudScore: 8731, distinctVendors: 4242, sharingConsent: true, customerName: 'Nom du client', vendorId: 'vendor-2',
    })])
    expect(await render()).not.toMatch(/8731|4242|score|partag|consent|boutique|Nom du client|vendor-/i)
    // Et la base ne les renvoie pas.
    const sql = m.prisma.$queryRaw.mock.calls.map(([parts]) => parts.join('?')).join(' ')
    expect(sql).not.toMatch(/sharingConsent|claimId|\*(?!\))/)
  })

  it('la boutique vient de la session, pas de l’URL', async () => {
    stored([row()])
    await render({ vendorId: 'vendor-2', vendor: 'vendor-2' })
    const values = JSON.stringify(m.prisma.$queryRaw.mock.calls)
    expect(values).toContain('vendor-1')
    expect(values).not.toContain('vendor-2')
  })

  it('deux états vides : aucun signalement, aucune correspondance', async () => {
    stored([])
    const empty = await render()
    expect(empty).toContain('Aucun client signalé')
    expect(empty).not.toContain('type="search"')

    stored([])
    const noMatch = await render({ q: 'CMD-404' })
    expect(noMatch).toContain('Aucun signalement trouvé')
    expect(noMatch).toContain('value="CMD-404"')
  })

  it('pagination : la recherche est gardée, une page hors bornes donne la dernière', async () => {
    stored([row()], 45)
    const html = await render({ q: 'CMD', page: '99' })
    expect(html).toContain('41–45')
    expect(html).toContain('/dashboard/refusals?q=CMD&amp;page=2')
  })

  it('compte non approuvé : renvoyé au tableau de bord, rien n’est lu', async () => {
    m.prisma.vendor.findUnique.mockResolvedValue({ id: 'vendor-1', status: 'REJECTED' })
    await expect(render()).rejects.toThrow('redirect:/dashboard')
    expect(m.prisma.$queryRaw).not.toHaveBeenCalled()
  })
})
