// Page client /return/[token] : une demande refusée d'office par la politique
// de retour (201, `rejected: true`) affiche « Demande refusée », jamais
// « Demande envoyée ».
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readRefusal, RefusedResult } from '@/app/return/[token]/submit-result'

// Réponses réelles de POST /api/v1/returns pour le client final hors politique.
const RESPONSES = [
  {
    code:    'NON_REFUNDABLE_CATEGORY',
    message: "La catégorie « Alimentation » n'accepte aucun retour selon la politique du vendeur.",
  },
  {
    code:    'DELAY_EXCEEDED',
    message: 'Délai de retour dépassé. La politique du vendeur autorise 7 jours, votre demande arrive après 20 jours.',
  },
].map(({ code, message }) => ({
  code,
  body: { success: true, claimId: 'cmclaim0000abcdef12', rejected: true, code, message },
}))

describe.each(RESPONSES)('refus d’office $code', ({ body }) => {
  it('est reconnu comme un refus, avec le message du serveur et le dossier', () => {
    expect(readRefusal(true, body)).toEqual({ claimId: 'cmclaim0000abcdef12', message: body.message })
  })

  it('affiche un écran de refus, ni succès, ni Telegram, ni renvoi', () => {
    const html = renderToStaticMarkup(
      <RefusedResult refusal={readRefusal(true, body)!} customerEmail="ahmed@exemple.com" />,
    )

    expect(html).toContain('Demande refusée')
    expect(html).toContain(renderToStaticMarkup(<>{body.message}</>))
    expect(html).toContain('#00ABCDEF12')
    expect(html).toContain('ahmed@exemple.com')

    expect(html).not.toContain('Demande envoyée')
    expect(html).not.toContain('lucide-circle-check')
    expect(html).not.toMatch(/telegram/i)
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<a ')
  })
})

describe('readRefusal', () => {
  it('ignore un succès ordinaire et une erreur', () => {
    expect(readRefusal(true, { success: true, claimId: 'c1', message: 'ok' })).toBeNull()
    expect(readRefusal(false, { error: 'Une erreur', code: 'EXCHANGE_ONLY_CATEGORY' })).toBeNull()
    expect(readRefusal(false, { success: true, rejected: true })).toBeNull()
    expect(readRefusal(true, null)).toBeNull()
  })

  it('message de repli si le serveur n’en donne pas', () => {
    const r = readRefusal(true, { success: true, rejected: true, claimId: 'c1' })
    expect(r?.message).toContain('politique de retour')
  })
})
