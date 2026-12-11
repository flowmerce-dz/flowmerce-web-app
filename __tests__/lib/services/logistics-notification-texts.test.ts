// Textes des notifications logistiques : transporteur nommé, colis en point
// relais (Yalidine), remboursement fait par le marchand. Les textes ZR Express
// restent ceux d'avant (valeurs par défaut).

import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/env', () => ({ env: { TELEGRAM_VENDOR_BOT_USERNAME: 'FlowmerceMerchantBot' } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { customerLogisticsText } from '@/lib/services/logistics-notification'
import { customerLogisticsMessage, vendorLogisticsFailedMessage } from '@/lib/telegram/messages'

const base = { shop: 'Boutique X', orderId: 'CMD-1', customerName: 'Ahmed', trackingNumber: 'yal-NEW1', amount: 0 }

describe('e-mail client', () => {
  it('ZR Express par défaut : textes inchangés', () => {
    expect(customerLogisticsText('EXCHANGE', 'created', 400).lines[0]).toBe('Un livreur ZR Express va vous apporter le nouveau produit.')
    expect(customerLogisticsText('REFUND', 'completed', 0).lines).toEqual(['Le produit est bien revenu à la boutique : votre remboursement est terminé.'])
  })

  it('échange Yalidine en point relais : retrait au centre, ancien produit rapporté', () => {
    const { lines } = customerLogisticsText('EXCHANGE', 'created', 500, { carrier: 'Yalidine', stopdesk: true })
    expect(lines.join(' ')).toContain('par Yalidine au point relais')
    expect(lines.join(' ')).toContain('Apportez l’ancien produit')
    expect(lines.join(' ')).toContain('Montant à régler au retrait')
    expect(lines.join(' ')).not.toContain('livreur')
  })

  it('renvoi Yalidine en point relais', () => {
    expect(customerLogisticsText('REPAIR_RESEND', 'created', 0, { carrier: 'Yalidine', stopdesk: true }).lines)
      .toEqual(['Votre produit réparé a été remis à Yalidine et sera disponible au point relais où vous aviez retiré votre commande.'])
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
