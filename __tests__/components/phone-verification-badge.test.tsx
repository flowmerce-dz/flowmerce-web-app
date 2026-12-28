// « Téléphone non vérifié » sur la réclamation, côté marchand : affiché pour
// une demande du portail sans compte dont le transporteur masque le téléphone.
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PhoneVerificationBadge } from '@/components/claims/PhoneVerificationBadge'

describe('PhoneVerificationBadge', () => {
  it('false → mention visible', () => {
    expect(renderToStaticMarkup(<PhoneVerificationBadge verified={false} />)).toContain('Téléphone non vérifié')
  })

  it.each([null, true])('%s → rien (canal par clé API, ou téléphone conforme)', (verified) => {
    expect(renderToStaticMarkup(<PhoneVerificationBadge verified={verified} />)).toBe('')
  })
})
