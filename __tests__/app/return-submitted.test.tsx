// Page client /return/[token] : écran « Demande envoyée ». Le bouton Telegram
// (quand le lien existe) et le lien « Suivre mes retours » sont proposés
// ensemble.
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SubmittedResult } from '@/app/return/[token]/submit-result'

const TELEGRAM = 'https://t.me/flowmerce_bot?start=abc123'

function render(telegramUrl?: string) {
  return renderToStaticMarkup(
    <SubmittedResult
      result={{ claimId: 'cmclaim0000abcdef12', message: 'Votre demande de retour a bien été enregistrée.', telegramUrl }}
      customerEmail="ahmed@exemple.com"
    />,
  )
}

describe('SubmittedResult', () => {
  it('affiche Telegram et « Suivre mes retours », Telegram en premier', () => {
    const html = render(TELEGRAM)

    expect(html).toContain('Demande envoyée')
    expect(html).toContain('#00ABCDEF12')
    expect(html).toContain('ahmed@exemple.com')

    expect(html).toContain(`href="${TELEGRAM.replace(/&/g, '&amp;')}"`)
    expect(html).toContain('Suivre sur Telegram')
    expect(html).toContain('href="/mes-retours"')
    expect(html).toContain('Suivre mes retours')
    expect(html.indexOf('Suivre sur Telegram')).toBeLessThan(html.indexOf('Suivre mes retours'))
    expect(html).toContain('Vous pouvez fermer cet onglet.')
  })

  it('le lien Telegram s’ouvre à part, sans référent ; /mes-retours dans l’onglet', () => {
    const html = render(TELEGRAM)
    const telegram = html.match(/<a[^>]*t\.me[^>]*>/)![0]
    expect(telegram).toContain('target="_blank"')
    expect(telegram).toContain('rel="noopener noreferrer"')
    const history = html.match(/<a[^>]*href="\/mes-retours"[^>]*>/)![0]
    expect(history).not.toContain('target=')
  })

  it('sans lien Telegram : « Suivre mes retours » reste proposé', () => {
    const html = render(undefined)
    expect(html).not.toMatch(/telegram/i)
    expect(html).toContain('href="/mes-retours"')
    expect(html).toContain('Suivre mes retours')
  })
})
