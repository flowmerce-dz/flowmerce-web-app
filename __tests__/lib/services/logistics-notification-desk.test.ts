// Le client est informé du point relais CHOISI par le marchand (Yalidine,
// Guepex) : bureau relu sur le colis créé, jamais celui de la commande
// d'origine. Illisible : le message part quand même, sans bureau. Aucun appel
// réseau (`fetch` = faux serveur Yalidine), aucun envoi réel.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeYalidine, yalParcel, FAKE_API_ID, FAKE_API_TOKEN } from '../delivery/fake-yalidine'

const h = vi.hoisted(() => ({ op: null as unknown, email: vi.fn(), telegram: vi.fn(), creds: vi.fn(), warn: vi.fn() }))

vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: h.warn, error: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({
  prisma: { deliveryOperation: { updateMany: async () => ({ count: 1 }), findUnique: async () => h.op } },
}))
vi.mock('@/lib/email', () => ({ sendEmail: h.email, escapeHtml: (s: string) => s, NO_REPLY_FOOTER_HTML: '' }))
vi.mock('@/lib/services/notification-log', () => ({ logNotification: vi.fn() }))
vi.mock('@/lib/delivery/carrier-label', () => ({ carrierLabel: async (_v: string, p: string) => p }))
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: h.creds }))
vi.mock('@/lib/telegram/notify', () => ({
  telegramNotifyCustomerLogistics: h.telegram, telegramNotifyVendorLogistics: vi.fn(), appUrl: (p: string) => p,
}))

import { notifyOperationCompleted, notifyOperationCreated } from '@/lib/services/logistics-notification'

let api: ReturnType<typeof createFakeYalidine>
const mail = () => h.email.mock.calls[0][0].html as string
const chat = () => h.telegram.mock.calls[0][1].text as string

beforeEach(() => {
  vi.clearAllMocks()
  api = createFakeYalidine()
  vi.stubGlobal('fetch', vi.fn(api.fetch))
  h.email.mockResolvedValue(undefined)
  h.creds.mockResolvedValue({ ok: true, credentials: { apiId: FAKE_API_ID, apiToken: FAKE_API_TOKEN } })
})
afterEach(() => vi.unstubAllGlobals())

describe.each(['YALIDINE', 'GUEPEX'] as const)('%s', (provider) => {
  describe.each(['EXCHANGE', 'REPAIR_RESEND'] as const)('%s', (type) => {
    beforeEach(() => {
      h.op = {
        id: 'op1', type, amount: 0, provider, manualStep: null,
        parcels: [{ role: 'RETURN', trackingNumber: 'RET', externalParcelId: 'RET' }, { role: 'NEW', trackingNumber: 'NEW1', externalParcelId: 'NEW1' }],
        claim: {
          id: 'clm1', vendorId: 'v1', orderId: 'CMD-1', customerName: 'Ahmed', customerEmail: 'client@example.com',
          vendor: { companyName: 'Boutique', user: { email: 'v@example.com' } },
        },
      }
      // is_stopdesk absent, comme chez Guepex.
      const parcel = yalParcel({ tracking: 'NEW1', stopdesk_id: 310201, stopdesk_name: 'Agence BED', to_commune_name: 'Bir El Djir' })
      delete parcel.is_stopdesk
      api.state.parcels.push(parcel)
    })

    it('e-mail et Telegram : nom et adresse du bureau choisi, jamais « où vous aviez retiré »', async () => {
      await notifyOperationCreated('op1')
      for (const text of [mail(), chat()]) {
        expect(text).toContain('Agence Bir El Djir, Cité Akid Lotfi, Bir El Djir')
        expect(text).not.toContain('où vous aviez retiré')
      }
    })

    it('liste des bureaux en erreur : nom et commune portés par le colis', async () => {
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input)).pathname === '/v1/centers' ? new Response('{}', { status: 500 }) : api.fetch(input, init)))
      await notifyOperationCreated('op1')
      expect(mail()).toContain('Agence BED, Bir El Djir')
      expect(chat()).toContain('Agence BED, Bir El Djir')
    })

    it.each([
      ['colis illisible',          () => api.networkError()],
      ['bureau absent du colis',   () => { api.state.parcels[0].stopdesk_id = null }],
      ['transporteur déconnecté',  () => { h.creds.mockResolvedValue({ ok: false, reason: 'not_connected' }) }],
      ['identifiants non lisibles', () => { h.creds.mockRejectedValue(new Error('db')) }],
    ])('%s : le message part, sans bureau', async (_label, breakIt) => {
      breakIt()
      await notifyOperationCreated('op1')
      for (const text of [mail(), chat()]) {
        expect(text).toContain('Demandez à la boutique l’adresse du point relais.')
        expect(text).not.toContain('Agence')
      }
    })

    it('opération terminée : aucun appel au transporteur', async () => {
      await notifyOperationCompleted('op1', type)
      expect(h.email).toHaveBeenCalledTimes(1)
      expect(api.state.requests).toHaveLength(0)
    })
  })
})

it('autre transporteur (NOEST) : identifiants non lus, texte de livraison inchangé', async () => {
  h.op = { ...(h.op as object), provider: 'NOEST', type: 'EXCHANGE' }
  await notifyOperationCreated('op1')
  expect(h.creds).not.toHaveBeenCalled()
  expect(mail()).toContain('Un livreur NOEST va vous apporter le nouveau produit.')
})
