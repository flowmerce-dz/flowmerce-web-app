import { describe, it, expect, beforeEach, vi } from 'vitest'

const { mockLog, createTransport, sendMail } = vi.hoisted(() => {
  const sendMail = vi.fn()
  return {
    mockLog:         { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    sendMail,
    createTransport: vi.fn(() => ({ sendMail })),
  }
})

vi.mock('@/lib/logger', () => ({ log: mockLog }))
vi.mock('nodemailer', () => ({ default: { createTransport } }))

const message = { to: 'contact@flowmerce-dz.com', subject: 'Sujet', html: '<p>x</p>', audience: 'team' as const }

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.stubEnv('SMTP_HOST', 'smtp.exemple.com')
  vi.stubEnv('SMTP_PORT', '465')
  vi.stubEnv('SMTP_USER', 'user')
  vi.stubEnv('SMTP_PASS', 'pass')
  vi.stubEnv('MAIL_FROM', 'Flowmerce <contact@exemple.com>')
})

describe('sendEmail', () => {
  it('envoie avec le host et l’expéditeur configurés', async () => {
    sendMail.mockResolvedValue({})
    const { sendEmail } = await import('@/lib/email')
    await sendEmail(message)
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.exemple.com', port: 465 }))
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: 'Flowmerce <contact@exemple.com>' }))
  })

  it('pose le Reply-To vers contact@ par défaut, sans écraser celui de l’appelant', async () => {
    sendMail.mockResolvedValue({})
    const { sendEmail } = await import('@/lib/email')
    await sendEmail(message)
    expect(sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ replyTo: 'contact@flowmerce-dz.com' }))
    await sendEmail({ ...message, replyTo: 'visiteur@exemple.com' })
    expect(sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ replyTo: 'visiteur@exemple.com' }))
  })

  it('sans SMTP_HOST, ne tente aucune connexion et nomme la variable', async () => {
    vi.stubEnv('SMTP_HOST', '')
    const { sendEmail } = await import('@/lib/email')
    await expect(sendEmail(message)).rejects.toThrow('SMTP_HOST non définie')
    expect(createTransport).not.toHaveBeenCalled()
    expect(mockLog.error).toHaveBeenCalledWith(
      'email.send_error',
      expect.objectContaining({ err: expect.stringContaining('SMTP_HOST non définie') }),
    )
  })
})

describe('privateLog', () => {
  it('échec : ni adresse ni message du serveur dans le journal, l’erreur est relancée', async () => {
    sendMail.mockRejectedValue(Object.assign(new Error('550 <amina@example.com> rejected'), { code: 'EENVELOPE' }))
    const { sendEmail } = await import('@/lib/email')
    await expect(sendEmail({ ...message, to: 'amina@example.com', audience: 'vendor', privateLog: true })).rejects.toThrow()
    expect(mockLog.error).toHaveBeenCalledWith('email.send_error', { audience: 'vendor', subject: 'Sujet', err: 'EENVELOPE' })
  })
})

describe('client final', () => {
  it('échec : ni adresse ni message du serveur dans le journal, même sans privateLog', async () => {
    vi.stubEnv('CUSTOMER_NOTIFICATIONS_ENABLED', 'true')
    sendMail.mockRejectedValue(Object.assign(new Error('550 <amina@example.com> rejected'), { code: 'EENVELOPE' }))
    const { sendEmail } = await import('@/lib/email')
    await expect(sendEmail({ ...message, to: 'amina@example.com', audience: 'customer' })).rejects.toThrow()
    expect(mockLog.error).toHaveBeenCalledWith('email.send_error', { audience: 'customer', subject: 'Sujet', err: 'EENVELOPE' })
  })
})

describe('withNoReplyFooter', () => {
  it('ajoute la mention « envoi seul » et l’adresse de contact à la version texte', async () => {
    const { withNoReplyFooter } = await import('@/lib/email')
    expect(withNoReplyFooter('Bonjour')).toBe(
      'Bonjour\n\nCet email est automatique, merci de ne pas y répondre.\nUne question ? contact@flowmerce-dz.com',
    )
  })
})
