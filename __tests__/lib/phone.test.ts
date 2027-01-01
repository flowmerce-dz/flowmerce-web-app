import { describe, expect, it } from 'vitest'
import { isCompletePhone, phoneDigitVariants, phoneIdentity } from '@/lib/phone'

describe('phoneIdentity', () => {
  it.each([
    '0555112233', '+213555112233', '213555112233', '00213555112233',
    '05 55 11 22 33', '(+213) 555 11 22 33', '+213 (0)555 112 233', '0555-11-22-33', '0555/11/22/33',
  ])('%s : même client', (raw) => {
    expect(phoneIdentity(raw)).toBe('213555112233')
    // Forme cherchée en base, où seuls les chiffres sont gardés.
    expect(phoneDigitVariants('213555112233')).toContain(raw.replace(/\D/g, ''))
  })

  it('numéros différents : clients différents, même avec les mêmes 9 derniers chiffres', () => {
    expect(phoneIdentity('+33612345678')).not.toBe(phoneIdentity('0612345678'))
    expect(phoneIdentity('0555112234')).not.toBe(phoneIdentity('0555112233'))
  })

  it('numéro court : comparé à ses chiffres ; aucun chiffre : null', () => {
    expect(phoneIdentity('12 34')).toBe('1234')
    for (const raw of [null, undefined, '', '  ', 'aucun']) expect(phoneIdentity(raw)).toBeNull()
  })
})

describe('isCompletePhone', () => {
  it.each(['0555112233', '0555 11 22 33', '+213555112233', '+213 (0)555 112 233', '+213 21 23 45 67', '+33612345678'])(
    '%s : accepté', (raw) => expect(isCompletePhone(raw)).toBe(true))

  it.each([null, '', 'aucun', '0555', '05551122334', '+2135551122334', '+213055511223', '000000000000', '0555112233 poste 4'])(
    '%s : refusé', (raw) => expect(isCompletePhone(raw)).toBe(false))
})
