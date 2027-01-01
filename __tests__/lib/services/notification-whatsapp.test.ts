import { describe, it, expect, beforeEach, vi } from 'vitest'

const { mockLog, sendMail, mockPrisma, sendWhatsAppTemplate, isWhatsAppConfigured, mockEnv, createHistoryLink } = vi.hoisted(() => ({
  mockEnv:              { GMAIL_USER: 'flowmerce@gmail.com', GMAIL_APP_PASSWORD: 'x'.repeat(16) } as Record<string, unknown>,
  createHistoryLink:    vi.fn(),
  mockLog:              { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  sendMail:             vi.fn(),
  mockPrisma:           { vendor: { findUnique: vi.fn() } },
  sendWhatsAppTemplate: vi.fn(),
  isWhatsAppConfigured: vi.fn(),
}))

vi.mock('@/lib/env', () => ({ env: mockEnv }))
vi.mock('@/lib/customer-history', () => ({ createHistoryLink: (...a: unknown[]) => createHistoryLink(...a) }))
vi.mock('@/lib/logger', () => ({ log: mockLog }))
const { telegramDecision, telegramStatus, logNotification } = vi.hoisted(() => ({
  telegramDecision: vi.fn(), telegramStatus: vi.fn(), logNotification: vi.fn(),
}))
vi.mock('@/lib/telegram/notify', () => ({
  telegramNotifyCustomerDecision: (...a: unknown[]) => telegramDecision(...a),
  telegramNotifyCustomerStatus:   (...a: unknown[]) => telegramStatus(...a),
}))
vi.mock('@/lib/services/notification-log', () => ({ logNotification: (...a: unknown[]) => logNotification(...a) }))
// Sur main, l'e-mail passe directement par nodemailer (pas de lib/mailer).
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }))
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/whatsapp/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp/client')>()),
  sendWhatsAppTemplate: (...a: unknown[]) => sendWhatsAppTemplate(...a),
  isWhatsAppConfigured: () => isWhatsAppConfigured(),
}))

import { notifyCustomer, notifyVendorNewClaim } from '@/lib/services/notification'
import { buildDecisionParams, buildNewClaimParams } from '@/lib/whatsapp/claim-templates'

const decisionPayload = {
  customerName:  'Karim Benali',
  customerEmail: 'karim@example.com',
  customerPhone: '0555123456',
  orderId:       'CMD-10234',
  status:        'APPROVED' as const,
  aiDecision:    'Exchange' as const,
  claimType:     'EXCHANGE',
  note:          null,
}

beforeEach(() => {
  vi.clearAllMocks()
  // lib/email.ts refuse d'envoyer sans configuration SMTP complète.
  vi.stubEnv('SMTP_HOST', 'smtp.test')
  vi.stubEnv('SMTP_PORT', '465')
  vi.stubEnv('SMTP_USER', 'user')
  vi.stubEnv('SMTP_PASS', 'pass')
  vi.stubEnv('MAIL_FROM', 'Flowmerce <test@flowmerce.test>')
  delete mockEnv.WHATSAPP_DECISION_LINK_ENABLED
  sendMail.mockResolvedValue({})
  isWhatsAppConfigured.mockReturnValue(true)
  sendWhatsAppTemplate.mockResolvedValue({ ok: true, messageId: 'wamid.X' })
})

describe('notifyCustomer — journaux', () => {
  it.each([
    ['envoi réussi', () => sendMail.mockResolvedValue({})],
    ['envoi refusé', () => sendMail.mockRejectedValue(new Error('550 <karim@example.com> rejected'))],
  ])('%s : l’e-mail du client n’y figure jamais', async (_label, prepare) => {
    prepare()
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })

    const lines = [mockLog.info, mockLog.warn, mockLog.error].flatMap((f) => f.mock.calls)
    expect(lines.map(([event]) => event)).toContain(_label === 'envoi réussi' ? 'notification.email_sent' : 'email.send_error')
    expect(JSON.stringify(lines)).not.toContain('karim@example.com')
  })
})

describe('notifyCustomer — bouton « Détails » (lien vers /mes-retours)', () => {
  beforeEach(() => {
    createHistoryLink.mockResolvedValue('fmh_lien')
  })

  it.each([
    ['absent',  undefined],
    ['à false', false],
  ])('réglage %s : envoi identique à l’existant (mêmes paramètres, même journal)', async (_label, value) => {
    if (value !== undefined) mockEnv.WHATSAPP_DECISION_LINK_ENABLED = value
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(createHistoryLink).not.toHaveBeenCalled()
    expect(sendWhatsAppTemplate).toHaveBeenCalledTimes(1)
    expect(sendWhatsAppTemplate.mock.calls[0][0]).toEqual({
      to:         '0555123456',
      audience:   'customer',
      template:   'decision_reclamation',
      language:   'fr',
      bodyParams: buildDecisionParams({
        customerName: 'Karim Benali', orderId: 'CMD-10234', status: 'APPROVED', decision: 'Exchange',
      }),
    })
    expect(logNotification).toHaveBeenCalledWith({
      claimId: 'claim-1', channel: 'WHATSAPP', kind: 'DECISION', recipient: 'CUSTOMER',
      ok: true, providerMessageId: 'wamid.X', error: null,
    })
    expect(mockLog.warn).not.toHaveBeenCalledWith('notification.decision_link_unavailable', expect.anything())
  })

  it('réglage désactivé (modèle Meta à adresse fixe) : aucun lien créé, aucun paramètre de bouton', async () => {
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(createHistoryLink).not.toHaveBeenCalled()
    expect(sendWhatsAppTemplate.mock.calls[0][0]).not.toHaveProperty('buttonUrlParam')
  })

  it('réglage activé : lien créé pour le numéro du client, envoyé en paramètre du bouton', async () => {
    mockEnv.WHATSAPP_DECISION_LINK_ENABLED = true
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(createHistoryLink).toHaveBeenCalledWith('0555123456', 'claim-1')
    expect(sendWhatsAppTemplate.mock.calls[0][0]).toMatchObject({ buttonUrlParam: 'fmh_lien' })
  })

  it('réglage activé, lien impossible à créer : pas de message WhatsApp (Meta le refuserait), l’e-mail part quand même', async () => {
    mockEnv.WHATSAPP_DECISION_LINK_ENABLED = true
    createHistoryLink.mockResolvedValue(null)
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(mockLog.warn).toHaveBeenCalledWith('notification.decision_link_unavailable', { orderId: 'CMD-10234' })
    expect(logNotification).toHaveBeenCalledWith({
      claimId: 'claim-1', channel: 'WHATSAPP', kind: 'DECISION', recipient: 'CUSTOMER',
      ok: false, error: 'decision_link_unavailable',
    })
  })

  it('réglage activé, réclamation inconnue : pas de lien, pas de message WhatsApp', async () => {
    mockEnv.WHATSAPP_DECISION_LINK_ENABLED = true
    await notifyCustomer(decisionPayload)
    expect(createHistoryLink).not.toHaveBeenCalled()
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
  })
})

describe('notifyCustomer — WhatsApp', () => {
  it('envoie decision_reclamation et l’e-mail pour une décision finale', async () => {
    await notifyCustomer(decisionPayload)

    expect(sendWhatsAppTemplate).toHaveBeenCalledTimes(1)
    expect(sendWhatsAppTemplate).toHaveBeenCalledWith({
      audience:   'customer',
      to:         '0555123456',
      template:   'decision_reclamation',
      language:   'fr',
      bodyParams: buildDecisionParams({
        customerName: 'Karim Benali',
        orderId:      'CMD-10234',
        status:       'APPROVED',
        decision:     'Exchange',
      }),
    })
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('envoie aussi pour un refus', async () => {
    await notifyCustomer({ ...decisionPayload, status: 'REJECTED', aiDecision: 'Reject' })
    expect(sendWhatsAppTemplate).toHaveBeenCalledTimes(1)
    expect(sendWhatsAppTemplate.mock.calls[0][0].bodyParams[8]).toBe('Refusée')
  })

  it('n’envoie pas de WhatsApp pour « en cours de traitement »', async () => {
    await notifyCustomer({ ...decisionPayload, status: 'IN_PROGRESS', aiDecision: null })
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('n’envoie pas de WhatsApp sans numéro client', async () => {
    await notifyCustomer({ ...decisionPayload, customerPhone: null })
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('n’envoie pas de WhatsApp quand il n’est pas configuré', async () => {
    isWhatsAppConfigured.mockReturnValue(false)
    await notifyCustomer(decisionPayload)
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('un échec de l’e-mail n’empêche pas le WhatsApp', async () => {
    sendMail.mockRejectedValue(new Error('SMTP down'))
    await expect(notifyCustomer(decisionPayload)).resolves.toBeUndefined()
    expect(sendWhatsAppTemplate).toHaveBeenCalledTimes(1)
  })

  it('un échec du WhatsApp n’empêche pas l’e-mail et ne remonte pas', async () => {
    sendWhatsAppTemplate.mockResolvedValue({ ok: false, error: 'meta_190: expired' })
    await expect(notifyCustomer(decisionPayload)).resolves.toBeUndefined()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('une exception inattendue du WhatsApp ne remonte pas', async () => {
    sendWhatsAppTemplate.mockRejectedValue(new Error('boom'))
    await expect(notifyCustomer(decisionPayload)).resolves.toBeUndefined()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})

describe('notifyVendorNewClaim', () => {
  const claim = {
    claimId:      'claim-1',
    vendorId:     'vendor-1',
    orderId:      'CMD-10234',
    customerName: 'Karim B',
    returnReason: 'Produit défectueux',
    type:         'EXCHANGE' as const,
  }

  it('envoie nouvelle_reclamation au numéro du vendeur', async () => {
    mockPrisma.vendor.findUnique.mockResolvedValue({ phone: '0661 00 00 00' })

    await notifyVendorNewClaim(claim)

    expect(mockPrisma.vendor.findUnique).toHaveBeenCalledWith({
      where:  { id: 'vendor-1' },
      select: { phone: true },
    })
    expect(sendWhatsAppTemplate).toHaveBeenCalledWith({
      audience:   'vendor',
      to:         '0661 00 00 00',
      template:   'nouvelle_reclamation',
      language:   'en',
      bodyParams: buildNewClaimParams(claim),
    })
  })

  it('vendeur introuvable : pas d’envoi, avertissement', async () => {
    mockPrisma.vendor.findUnique.mockResolvedValue(null)
    await notifyVendorNewClaim(claim)
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
    expect(mockLog.warn).toHaveBeenCalled()
  })

  it('lecture du vendeur en échec : ne lève pas', async () => {
    mockPrisma.vendor.findUnique.mockRejectedValue(new Error('db down'))
    await expect(notifyVendorNewClaim(claim)).resolves.toBeUndefined()
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
    expect(mockLog.error).toHaveBeenCalled()
  })

  it('WhatsApp non configuré : aucune lecture en base', async () => {
    isWhatsAppConfigured.mockReturnValue(false)
    await notifyVendorNewClaim(claim)
    expect(mockPrisma.vendor.findUnique).not.toHaveBeenCalled()
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
  })
})

describe('notifyCustomer — Telegram et journal des notifications', () => {
  it('décision rendue : Telegram reçoit la décision et la note de la réclamation', async () => {
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1', note: 'Gardez l’emballage' })
    expect(telegramDecision).toHaveBeenCalledWith({
      claimId:      'claim-1',
      customerName: 'Karim Benali',
      orderId:      'CMD-10234',
      status:       'APPROVED',
      decision:     'Exchange',
      note:         'Gardez l’emballage',
    })
  })

  it('passage « en cours » par le marchand : statut sur Telegram, jamais de décision', async () => {
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1', status: 'IN_PROGRESS', aiDecision: null })
    expect(telegramStatus).toHaveBeenCalledWith({
      claimId: 'claim-1', customerName: 'Karim Benali', orderId: 'CMD-10234', status: 'IN_PROGRESS',
    })
    expect(telegramDecision).not.toHaveBeenCalled()
  })

  it('soumission (PENDING) ou réclamation inconnue : pas de message Telegram', async () => {
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1', status: 'PENDING', aiDecision: null })
    await notifyCustomer(decisionPayload)
    expect(telegramDecision).not.toHaveBeenCalled()
    expect(telegramStatus).not.toHaveBeenCalled()
  })

  it('e-mails de statut : « en cours de traitement » à la soumission, « en cours d’examen » ensuite, journalisés hors décision', async () => {
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1', status: 'PENDING', aiDecision: null })
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1', status: 'IN_PROGRESS', aiDecision: null })
    expect(sendMail.mock.calls[0][0].subject).toBe('Votre demande de retour est en cours de traitement — Commande #CMD-10234')
    expect(sendMail.mock.calls[1][0].subject).toBe('Votre demande de retour est en cours d’examen — Commande #CMD-10234'.replace('’', "'"))
    expect(sendMail.mock.calls[1][0].html).toContain('Statut')
    expect(sendMail.mock.calls[1][0].html).not.toContain('Échange accordé')
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({ channel: 'EMAIL', kind: 'CLAIM_RECEIVED' }))
    expect(sendWhatsAppTemplate).not.toHaveBeenCalled()
  })

  it('un échec Telegram ne bloque ni l’e-mail ni WhatsApp', async () => {
    telegramDecision.mockRejectedValueOnce(new Error('boom'))
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendWhatsAppTemplate).toHaveBeenCalledTimes(1)
    expect(mockLog.error).toHaveBeenCalledWith('notification.telegram_error', expect.anything())
  })

  it('journal : e-mail et WhatsApp consignés avec leur issue', async () => {
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({ channel: 'EMAIL', ok: true, claimId: 'claim-1' }))
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'WHATSAPP', kind: 'DECISION', ok: true, providerMessageId: 'wamid.X',
    }))
  })

  it('journal : e-mail en échec consigné « send_failed »', async () => {
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'EMAIL', ok: false, error: 'send_failed', claimId: 'claim-1',
    }))
  })

  it('journal : WhatsApp refusé consigné avec son code d’erreur', async () => {
    sendWhatsAppTemplate.mockResolvedValueOnce({ ok: false, error: 'whatsapp_131026' })
    await notifyCustomer({ ...decisionPayload, claimId: 'claim-1' })
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'WHATSAPP', kind: 'DECISION', ok: false, error: 'whatsapp_131026',
    }))
  })

  it('journal : nouvelle réclamation WhatsApp du vendeur consignée', async () => {
    mockPrisma.vendor.findUnique.mockResolvedValue({ phone: '0661000000' })
    await notifyVendorNewClaim({ claimId: 'claim-1', vendorId: 'v1', orderId: 'CMD-1', customerName: 'Karim' })
    expect(logNotification).toHaveBeenCalledWith(expect.objectContaining({
      claimId: 'claim-1', channel: 'WHATSAPP', kind: 'NEW_CLAIM', recipient: 'VENDOR', ok: true,
    }))
  })
})
