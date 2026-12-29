// Accessibilité des composants partenaires (rendu statique).

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const h = vi.hoisted(() => ({ formState: null as unknown }))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    // État d'action simulé pour afficher les erreurs de champ du formulaire.
    useActionState: () => [h.formState, () => {}, false],
  }
})
vi.mock('@/app/dashboard/applications/actions', () => ({ disconnectAction: vi.fn() }))
vi.mock('@/app/admin/partenaires/actions', () => ({ createPartnerAction: vi.fn(), updatePartnerAction: vi.fn() }))

import { DisconnectButton } from '@/app/dashboard/applications/DisconnectButton'
import { PartnerForm } from '@/app/admin/partenaires/PartnerForm'
import { SecretReveal } from '@/components/partners/SecretReveal'

describe('DisconnectButton', () => {
  it('nomme la plateforme dans l’intitulé accessible', () => {
    const html = renderToStaticMarkup(<DisconnectButton linkId="l1" name="Boutique Partenaire" />)
    expect(html).toContain('aria-label="Déconnecter Boutique Partenaire"')
  })
})

describe('PartnerForm', () => {
  it('relie chaque erreur de champ par aria-describedby (id stable) et garde aria-invalid', () => {
    h.formState = {
      fieldErrors: {
        name: 'Nom requis', website: 'URL invalide',
        logoUrl: 'https requis', redirectUris: 'Adresse invalide',
      },
    }
    const html = renderToStaticMarkup(<PartnerForm />)
    for (const f of ['name', 'website', 'logoUrl', 'redirectUris']) {
      expect(html).toMatch(new RegExp(`id="pf-${f}"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="pf-${f}"`))
      expect(html).toContain(`aria-describedby="pf-${f}-error"`)
      expect(html).toContain(`id="pf-${f}-error"`)
    }
  })

  it('plus de champ « E-mail de contact »', () => {
    h.formState = null
    const html = renderToStaticMarkup(<PartnerForm />)
    expect(html).not.toContain('contactEmail')
    expect(html).not.toContain('E-mail de contact')
  })

  it('sans erreur : ni aria-invalid ni aria-describedby', () => {
    h.formState = null
    const html = renderToStaticMarkup(<PartnerForm />)
    expect(html).not.toContain('aria-invalid')
    expect(html).not.toContain('aria-describedby')
  })
})

describe('SecretReveal', () => {
  it('le secret n’est pas dans une région live ; seul le résultat de copie est annoncé', () => {
    const html = renderToStaticMarkup(<SecretReveal clientId="fmc_id" clientSecret="fms_secret" />)
    expect(html).not.toContain('role="status"')
    expect(html).not.toContain('role="alert"')
    // Une seule région live, vide tant que rien n'est copié, et sans le secret.
    const live = html.match(/<span[^>]*aria-live="polite"[^>]*>(.*?)<\/span>/g) ?? []
    expect(live).toHaveLength(1)
    expect(live[0]).not.toContain('fms_secret')
    expect(html.split('aria-live').length - 1).toBe(1)
  })
})
