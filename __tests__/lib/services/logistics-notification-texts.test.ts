// Textes des notifications logistiques : transporteur nommé, colis en point
// relais (Yalidine), remboursement fait par le marchand. Les textes ZR Express
// restent ceux d'avant (valeurs par défaut).

import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { customerLogisticsText, pickupDeskText } from '@/lib/services/logistics-notification'
import { customerLogisticsMessage, vendorLogisticsFailedMessage } from '@/lib/telegram/messages'

const base = { shop: 'Boutique X', orderId: 'CMD-1', customerName: 'Ahmed', trackingNumber: 'yal-NEW1', amount: 0 }

describe('e-mail client', () => {
  it('ZR Express par défaut : textes inchangés', () => {
    expect(customerLogisticsText('EXCHANGE', 'created', 400).lines[0]).toBe('Un livreur ZR Express va vous apporter le nouveau produit.')
    expect(customerLogisticsText('REFUND', 'completed', 0).lines).toEqual(['Le produit est bien revenu à la boutique : votre remboursement est terminé.'])
  })

  it('échange Yalidine en point relais : retrait au centre, ancien produit rapporté', () => {
    const { lines } = customerLogisticsText('EXCHANGE', 'created', 500, { carrier: 'Yalidine', stopdesk: true })
    expect(lines.join(' ')).toContain('par Yalidine en point relais')
    expect(lines.join(' ')).toContain('Apportez l’ancien produit')
    expect(lines.join(' ')).toContain('Montant à régler au retrait')
    expect(lines.join(' ')).not.toContain('livreur')
  })

  it('renvoi Yalidine en point relais', () => {
    expect(customerLogisticsText('REPAIR_RESEND', 'created', 0, { carrier: 'Yalidine', stopdesk: true }).lines)
      .toEqual([
        'Votre produit réparé va être envoyé par Yalidine en point relais, où vous viendrez le retirer.',
        'Demandez à la boutique l’adresse du point relais.',
      ])
  })

  it('point relais choisi par le marchand : nommé, HTML échappé', () => {
    for (const type of ['EXCHANGE', 'REPAIR_RESEND'] as const) {
      const text = customerLogisticsText(type, 'created', 0, { carrier: 'Guepex', stopdesk: true, desk: 'Agence <b>, Oran' }).lines.join(' ')
      expect(text).toContain('Point relais : <strong>Agence &lt;b&gt;, Oran</strong>.')
      expect(text).not.toContain('Demandez à la boutique')
    }
  })

  it('pickupDeskText : commune ajoutée seulement si elle manque', () => {
    expect(pickupDeskText({ name: 'Agence A', address: 'Rue X, Oran', commune: 'Oran' })).toBe('Agence A, Rue X, Oran')
    expect(pickupDeskText({ name: 'Agence A', address: 'Rue X', commune: 'Oran' })).toBe('Agence A, Rue X, Oran')
    expect(pickupDeskText({ name: 'Agence A', address: null, commune: null })).toBe('Agence A')
  })

  it('remboursement fait par le marchand : pas de colis revenu', () => {
    expect(customerLogisticsText('REFUND', 'completed', 8900, { carrier: 'Yalidine', manual: true }).lines)
      .toEqual(['La boutique a effectué votre remboursement.'])
  })
})

describe('Telegram', () => {
  it('client : point relais pour un échange Yalidine, livreur pour ZR (inchangé)', () => {
    const stopdesk = customerLogisticsMessage({ ...base, type: 'EXCHANGE', event: 'created', stopdesk: true }).text
    expect(stopdesk).toContain('point relais')
    expect(stopdesk).toContain('نقطة الاستلام')
    expect(stopdesk).toContain('pickup point')
    expect(customerLogisticsMessage({ ...base, type: 'EXCHANGE', event: 'created' }).text).toContain('Un livreur va vous apporter')
  })

  it('client : point relais choisi nommé dans les trois langues, échappé ; inconnu : à demander', () => {
    for (const type of ['EXCHANGE', 'REPAIR_RESEND'] as const) {
      const text = customerLogisticsMessage({ ...base, type, event: 'created', stopdesk: true, desk: 'Agence <X>, Oran' }).text
      for (const label of ['Point relais : ', 'Pickup point: ', 'نقطة الاستلام: ']) expect(text).toContain(`${label}<b>Agence &lt;X&gt;, Oran</b>`)
      const unknown = customerLogisticsMessage({ ...base, type, event: 'created', stopdesk: true }).text
      expect(unknown).toContain('Demandez à la boutique')
      expect(unknown).toContain('Ask the shop')
      expect(unknown).toContain('اطلبوا من المتجر')
    }
  })

  it('client : remboursement fait par la boutique', () => {
    const text = customerLogisticsMessage({ ...base, type: 'REFUND', event: 'completed', manual: true }).text
    expect(text).toContain('La boutique a effectué votre remboursement.')
    expect(text).not.toContain('Votre remboursement est terminé.')
  })

  it('marchand : transporteur nommé, ZR Express par défaut', () => {
    const msg = { orderId: 'CMD-1', type: 'EXCHANGE' as const, trackingNumber: null, url: 'https://x' }
    expect(vendorLogisticsFailedMessage(msg).text).toContain('chez ZR Express.')
    expect(vendorLogisticsFailedMessage({ ...msg, carrier: 'Yalidine' }).text).toContain('chez Yalidine.')
  })
})

// MDM : réparation où le client envoie lui-même le produit ; échec d'une
// récupération (remboursement, réparation). Les autres textes ne changent pas.
describe('réparation, le client envoie lui-même le produit (MDM)', () => {
  it('e-mail : envoi par le client, transporteur de son choix, frais à sa charge ; aucun livreur', () => {
    const { subject, lines } = customerLogisticsText('REPAIR_PICKUP', 'created', 0, { carrier: 'MDM Express', manual: true, customerShips: true })
    expect(subject).toBe('Envoyez votre produit pour réparation')
    const text = lines.join(' ')
    expect(text).toContain('Envoyez vous-même le produit à la boutique')
    expect(text).toContain('transporteur de votre choix')
    expect(text).toContain('frais d’envoi sont à votre charge')
    expect(text).not.toMatch(/livreur|MDM/)
  })

  it('e-mail : sans le drapeau (Yalidine, ZR…), texte d’avant', () => {
    const before = customerLogisticsText('REPAIR_PICKUP', 'created', 0)
    expect(customerLogisticsText('REPAIR_PICKUP', 'created', 0, { carrier: 'ZR Express', customerShips: false })).toEqual(before)
    expect(before.lines.join(' ')).toContain('livreur')
  })

  it('Telegram : même consigne en fr, ar, en ; sans le drapeau, inchangé', () => {
    const text = customerLogisticsMessage({ ...base, type: 'REPAIR_PICKUP', event: 'created', manual: true, customerShips: true }).text
    expect(text).toContain('Envoyez vous-même le produit à la boutique')
    expect(text).toContain('transporteur de votre choix')
    expect(text).toContain('send the product to the shop yourself')
    expect(text).toContain('أرسلوا المنتج بأنفسكم')
    expect(text).not.toContain('Un livreur')
    expect(customerLogisticsMessage({ ...base, type: 'REPAIR_PICKUP', event: 'created' }).text)
      .not.toContain('Envoyez vous-même')
  })
})

describe('marchand : échec d’une récupération', () => {
  const msg = { orderId: 'CMD-1', trackingNumber: 'REF-TEST1', url: 'https://x', carrier: 'MDM Express' }

  it('remboursement et réparation : « Récupération échouée », jamais « passé en retour »', () => {
    const refund = vendorLogisticsFailedMessage({ ...msg, type: 'REFUND' }).text
    expect(refund).toContain('Récupération échouée')
    expect(refund).toContain('la récupération pour remboursement (<code>REF-TEST1</code>) n’a pas abouti chez MDM Express')
    expect(refund).not.toContain('passé en retour')
    expect(vendorLogisticsFailedMessage({ ...msg, type: 'REPAIR_PICKUP' }).text).toContain('la récupération pour réparation')
  })

  it('échange et renvoi : texte d’avant', () => {
    const text = vendorLogisticsFailedMessage({ ...msg, type: 'EXCHANGE', trackingNumber: 'DLV-1' }).text
    expect(text).toBe('⚠️ <b>Échec de livraison</b>\nCommande <b>CMD-1</b> : le colis de l’échange (<code>DLV-1</code>) est passé en retour chez MDM Express.')
  })
})
