import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/env', () => ({ env: { TELEGRAM_BOT_USERNAME: 'FlowmerceBot' } }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import {
  customerClaimReceivedMessage,
  customerDecisionMessage,
  formatTelegramDate,
  vendorNewClaimMessage,
} from '@/lib/telegram/messages'

const vendorBase = {
  claimUrl:     'https://app.flowmerce.dz/dashboard/claims/claim-1',
  shop:         'Boutique X',
  orderId:      'CMD-10482',
  customerName: 'Ahmed Benali',
  createdAt:    new Date('2026-12-02T13:32:00Z'),
}

describe('messages Telegram — trois langues complètes', () => {
  it('nouvelle réclamation : blocs arabe, anglais puis français, données reprises dans chacun', () => {
    const { text, buttons } = vendorNewClaimMessage({
      ...vendorBase,
      productName:  'Casque X200',
      returnReason: 'Produit défectueux',
      type:         'EXCHANGE',
      aiDecision:   'Exchange',
      aiScore:      0.873,
    })

    const ar = text.indexOf('مطالبة جديدة')
    const en = text.indexOf('New claim')
    const fr = text.indexOf('Nouvelle réclamation')
    expect(ar).toBeGreaterThanOrEqual(0)
    expect(en).toBeGreaterThan(ar)
    expect(fr).toBeGreaterThan(en)

    expect(text).toContain('منتج معيب')
    expect(text).toContain('Reason: Defective product')
    expect(text).toContain('Motif : Produit défectueux')
    expect(text).toContain('AI recommendation: Exchange (87%)')
    // Numéro en gras, sans « # » : Telegram en ferait un hashtag cliquable.
    expect(text.match(/<b>CMD-10482<\/b>/g)).toHaveLength(3)
    expect(text).not.toContain('#CMD')
    // Date et signature une seule fois, sous les trois blocs.
    expect(text.match(/🕒/g)).toHaveLength(1)
    expect(text).toContain('— Boutique X · Flowmerce')
    expect(buttons).toEqual([
      { text: 'مراجعة · Review · Examiner', url: vendorBase.claimUrl },
      { text: '🏠 القائمة · Menu', callback: 'm' },
    ])
  })

  it('nouvelle réclamation : lignes absentes quand la donnée manque, analyse IA « en attente »', () => {
    const { text } = vendorNewClaimMessage(vendorBase)
    expect(text).not.toContain('Product')
    expect(text).not.toContain('Reason')
    expect(text).toContain('AI recommendation: analysis pending')
    expect(text).not.toContain('⚡')
  })

  it('nouvelle réclamation : décision appliquée automatiquement signalée', () => {
    const { text } = vendorNewClaimMessage({ ...vendorBase, aiDecision: 'Repair', aiScore: 0.9, autoApplied: true })
    expect(text).toContain('⚡ Decision applied automatically')
  })

  it('échappe toute valeur variable (HTML Telegram)', () => {
    const { text } = vendorNewClaimMessage({ ...vendorBase, customerName: '<b>Ali</b> & Co', productName: '<script>' })
    expect(text).toContain('&lt;b&gt;Ali&lt;/b&gt; &amp; Co')
    expect(text).toContain('&lt;script&gt;')
    expect(text).not.toContain('<script>')
  })

  it('réclamation reçue : prénom seul, motif traduit', () => {
    const { text } = customerClaimReceivedMessage({
      shop:         'Boutique X',
      orderId:      'CMD-1',
      customerName: 'Ahmed Benali',
      returnReason: 'Mauvaise taille',
    })
    expect(text).toContain('مرحباً Ahmed،')
    expect(text).toContain('Hello Ahmed,')
    expect(text).toContain('Bonjour Ahmed,')
    expect(text).not.toContain('Benali')
    expect(text).toContain('Reason: Wrong size')
    expect(text).toContain('/stop')
  })

  it('décision : le statut fait foi — un refus est annoncé comme tel quelle que soit la décision portée', () => {
    const { text } = customerDecisionMessage({
      shop: null, orderId: 'CMD-1', customerName: 'Sara',
      status: 'REJECTED', decision: 'Exchange',
    })
    expect(text).toContain('Claim not accepted')
    expect(text).toContain('Demande non retenue')
    expect(text).not.toContain('Exchange approved')
  })

  it('décision : chaque résolution a son titre, approbation sans résolution → « Demande acceptée »', () => {
    const msg = (decision: 'Exchange' | 'Repair' | 'Refund' | null) => customerDecisionMessage({
      shop: 'B', orderId: 'C', customerName: 'Sara', status: 'APPROVED', decision,
    }).text
    expect(msg('Exchange')).toContain('Échange accordé')
    expect(msg('Repair')).toContain('🔧')
    expect(msg('Refund')).toContain('Refund approved')
    expect(msg(null)).toContain('Demande acceptée')
  })

  it('décision : message du vendeur repris une fois, échappé et tronqué', () => {
    const long = 'a'.repeat(600)
    const { text } = customerDecisionMessage({
      shop: 'B', orderId: 'C', customerName: 'Sara', status: 'APPROVED',
      decision: 'Exchange', note: `<i>${long}</i>`,
    })
    expect(text.match(/💬/g)).toHaveLength(1)
    expect(text).toContain('&lt;i&gt;')
    expect(text).toContain('…')
    expect(text.length).toBeLessThan(4096)
  })

  it('date au format 02/12/2026 14:32, heure d’Alger', () => {
    expect(formatTelegramDate(new Date('2026-12-02T13:32:00Z'))).toBe('02/12/2026 14:32')
  })
})
