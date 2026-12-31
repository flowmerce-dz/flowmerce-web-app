import { describe, expect, it } from 'vitest'
import { phoneDigitVariants, phoneIdentity } from '@/lib/phone'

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
