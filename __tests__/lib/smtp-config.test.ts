import { describe, it, expect } from 'vitest'
import { describeSmtpEnv, readSmtpConfig } from '@/lib/smtp-config'

const full = {
  SMTP_HOST: 'smtp.exemple.com',
  SMTP_PORT: '465',
  SMTP_USER: 'contact@exemple.com',
  SMTP_PASS: 's3cret-value',
  MAIL_FROM: '"Flowmerce" <contact@exemple.com>',
}

describe('readSmtpConfig', () => {
  it('accepte une configuration complète', () => {
    const r = readSmtpConfig(full)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.config).toMatchObject({ host: 'smtp.exemple.com', port: 465 })
  })

  it('nomme chaque variable manquante', () => {
    const r = readSmtpConfig({ ...full, SMTP_HOST: undefined, SMTP_PASS: '' })
    expect(r).toEqual({ ok: false, problems: ['SMTP_HOST non définie', 'SMTP_PASS non définie'] })
  })

  it('traite une valeur faite d’espaces comme absente et retire les espaces parasites', () => {
    expect(readSmtpConfig({ ...full, SMTP_USER: '   ' }).ok).toBe(false)
    const r = readSmtpConfig({ ...full, SMTP_HOST: ' smtp.exemple.com \n' })
    expect(r.ok && r.config.host).toBe('smtp.exemple.com')
  })

  it('signale les guillemets collés autour d’une valeur', () => {
    const r = readSmtpConfig({ ...full, SMTP_HOST: '"smtp.exemple.com"' })
    expect(r).toEqual({ ok: false, problems: ['SMTP_HOST contient des guillemets autour de la valeur'] })
  })

  it('accepte MAIL_FROM qui commence par un guillemet', () => {
    expect(readSmtpConfig(full).ok).toBe(true)
  })

  it('refuse un port non numérique', () => {
    const r = readSmtpConfig({ ...full, SMTP_PORT: 'abc' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems[0]).toMatch(/^SMTP_PORT invalide/)
  })
})

describe('describeSmtpEnv', () => {
  it('n’expose aucune valeur de secret', () => {
    const out = JSON.stringify(describeSmtpEnv(full))
    expect(out).not.toContain(full.SMTP_PASS)
    expect(out).not.toContain(full.SMTP_USER)
    expect(describeSmtpEnv(full).SMTP_HOST).toBe('smtp.exemple.com')
  })
})
