// Page de consentement : rendu statique des états « session non liable ».

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
const h = vi.hoisted(() => ({ auth: vi.fn(), view: vi.fn() }))
vi.mock('@/lib/auth', () => ({ auth: () => h.auth() }))
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/partners/authorization', () => ({ getAuthorizeView: (...a: unknown[]) => h.view(...a) }))
// Coquille réduite à ses textes : seuls ceux de la page de consentement sont vérifiés ici.
vi.mock('@/components/auth/AuthShell', () => ({
  AUTH_BTN_GHOST: '', AUTH_BTN_PRIMARY: '', AUTH_INPUT: '', AUTH_LABEL: '', AUTH_LINK: '',
  AuthShell: (p: { title: string; subtitle: string; aside: ReactNode; footer: ReactNode; children: ReactNode }) => (
    <main><h1>{p.title}</h1><p>{p.subtitle}</p>{p.aside}{p.children}<footer>{p.footer}</footer></main>
  ),
}))
vi.mock('@/app/connect/authorize/actions', () => ({
  authorizeAction:  vi.fn(),
  denyAction:       vi.fn(),
  sendCodeAction:   vi.fn(),
  verifyCodeAction: vi.fn(),
}))

import { AuthorizeForm, type ConsentView } from '@/app/connect/authorize/AuthorizeForm'
import ConnectAuthorizePage from '@/app/connect/authorize/page'

const request = {
  id: 'req1', email: 'ahmed@exemple.com', name: 'Ahmed', phone: '0555', shopName: 'Caba Store',
  externalVendorId: 'ext-1', expiresAt: new Date(Date.now() + 300_000),
  partnerApp: { id: 'p1', name: 'Boutique Partenaire', logoUrl: null, website: null },
}

describe('AuthorizeForm', () => {
  it('session partenaire étrangère : explication, « Utiliser un autre compte » et Refuser, pas d’Autoriser', () => {
    const html = renderToStaticMarkup(
      <AuthorizeForm token="fmr_x" view={{ kind: 'session-not-linkable', request, reason: 'partner-session' }} />,
    )
    expect(html).toContain('Vous êtes connecté via une autre plateforme. Déconnectez-vous puis connectez-vous avec votre mot de passe ou un code reçu par email.')
    expect(html).toContain('Utiliser un autre compte')
    expect(html).toContain('Refuser')
    expect(html).not.toContain('Autoriser</button>')
  })

  it.each<ConsentView>([
    { kind: 'link-session', request, sessionEmail: 's@exemple.com', linked: 'other', termsRequired: false },
    { kind: 'email-code', request, codeSent: false, verified: true, linked: 'other', termsRequired: false },
  ])('$kind, autre boutique déjà reliée : refus annoncé avec la marche à suivre, pas d’Autoriser', (view) => {
    const html = renderToStaticMarkup(<AuthorizeForm token="fmr_x" view={view} />)
    expect(html).toContain('Votre compte Flowmerce est déjà relié à une autre boutique Boutique Partenaire. Pour connecter Caba Store, déconnectez d’abord cette autre boutique')
    expect(html).not.toContain('remplacera la clé')
    expect(html).not.toContain('Autoriser</button>')
    expect(html).toContain('Refuser')
  })

  it('même boutique déjà reliée : remplacement de la clé annoncé, Autoriser proposé', () => {
    const html = renderToStaticMarkup(
      <AuthorizeForm token="fmr_x" view={{ kind: 'link-session', request, sessionEmail: 's@exemple.com', linked: 'same', termsRequired: false }} />,
    )
    expect(html).toContain('Autoriser à nouveau remplacera la clé d’accès actuelle')
    expect(html).toContain('Autoriser</button>')
  })
})

describe('conditions d’utilisation', () => {
  const html = (view: ConsentView) => renderToStaticMarkup(<AuthorizeForm token="fmr_x" view={view} />)
  const box = (view: ConsentView) => html(view).match(/<input[^>]*type="checkbox"[^>]*>/)?.[0]

  it.each<ConsentView>([
    { kind: 'create-account', request, codeSent: false, verified: true, termsRequired: true },
    { kind: 'link-session', request, sessionEmail: 's@exemple.com', linked: 'none', termsRequired: true },
    { kind: 'email-code', request, codeSent: false, verified: true, linked: 'none', termsRequired: true },
  ])('$kind sans accord : case obligatoire décochée et liens en nouvel onglet, avant « Autoriser »', (view) => {
    expect(box(view)).toContain('required')
    expect(box(view)).not.toMatch(/ checked/)
    expect(html(view)).toContain('J’ai lu et j’accepte les conditions d’utilisation de Flowmerce')
    for (const path of ['/conditions', '/confidentialite']) {
      expect(html(view).match(new RegExp(`<a [^>]*href="${path}"[^>]*>`))?.[0]).toContain('target="_blank"')
    }
    expect(html(view).indexOf('type="checkbox"')).toBeLessThan(html(view).indexOf('Autoriser</button>'))
  })

  it.each<ConsentView>([
    { kind: 'link-session', request, sessionEmail: 's@exemple.com', linked: 'none', termsRequired: false },
    { kind: 'email-code', request, codeSent: false, verified: true, linked: 'none', termsRequired: false },
  ])('$kind déjà d’accord : pas de case', (view) => {
    expect(box(view)).toBeUndefined()
    expect(html(view)).toContain('Autoriser</button>')
  })
})

describe('page de consentement : typographie (comme /auth/login)', () => {
  const views: ConsentView[] = [
    { kind: 'link-session', request, sessionEmail: 's@exemple.com', linked: 'same', termsRequired: false },
    { kind: 'link-session', request, sessionEmail: 's@exemple.com', linked: 'other', termsRequired: false },
    { kind: 'session-not-linkable', request, reason: 'admin' },
    { kind: 'session-not-linkable', request, reason: 'no-vendor' },
    { kind: 'session-not-linkable', request, reason: 'partner-session' },
    { kind: 'login-required', request },
    { kind: 'email-code', request, codeSent: true, verified: false, linked: 'same', termsRequired: false },
    { kind: 'email-code', request, codeSent: false, verified: false, linked: 'none', termsRequired: false },
    { kind: 'email-code', request, codeSent: false, verified: true, linked: 'none', termsRequired: false },
    { kind: 'create-account', request, codeSent: false, verified: false, termsRequired: true },
    { kind: 'create-account', request, codeSent: true, verified: false, termsRequired: true },
    { kind: 'create-account', request, codeSent: false, verified: true, termsRequired: true },
  ]

  /** Texte visible seulement (sans balises ni attributs). */
  const text = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')

  it.each(views.map((v) => [`${v.kind}${'reason' in v ? `/${v.reason}` : ''}`, v] as const))(
    '%s : « Email », apostrophes typographiques',
    (_label, view) => {
      const visible = text(renderToStaticMarkup(<AuthorizeForm token="fmr_x" view={view} />))
      expect(visible).not.toMatch(/e-mail/i)
      expect(visible).not.toContain('&#x27;')
      expect(visible).not.toContain("'")
    },
  )

  it('création de compte : adresse non confirmée → code exigé, pas de bouton Autoriser', () => {
    const html = renderToStaticMarkup(
      <AuthorizeForm token="fmr_x" view={{ kind: 'create-account', request, codeSent: false, verified: false, termsRequired: true }} />,
    )
    expect(html).toContain('Recevoir un code par email')
    expect(html).not.toContain('Autoriser</button>')
    const sent = renderToStaticMarkup(
      <AuthorizeForm token="fmr_x" view={{ kind: 'create-account', request, codeSent: true, verified: false, termsRequired: true }} />,
    )
    expect(sent).toContain('Code à 6 chiffres')
    expect(sent).not.toContain('Autoriser</button>')
  })

  it('création de compte : adresse confirmée → bouton Autoriser', () => {
    const html = renderToStaticMarkup(
      <AuthorizeForm token="fmr_x" view={{ kind: 'create-account', request, codeSent: false, verified: true, termsRequired: true }} />,
    )
    expect(html).toContain('Autoriser</button>')
    expect(html).not.toContain('Recevoir un code par email')
  })

  it('libellés : « Email » et « Votre adresse email »', () => {
    const html = renderToStaticMarkup(<AuthorizeForm token="fmr_x" view={{ kind: 'create-account', request, codeSent: false, verified: true, termsRequired: true }} />)
    expect(html).toContain('>Email<')
    expect(html).toContain('Votre adresse email')
  })

  it.each([
    ['vue valide', { kind: 'create-account', request, codeSent: false, verified: false, termsRequired: true }],
    ['demande invalide', { kind: 'invalid' }],
  ])('page (%s) : apostrophes typographiques', async (_label, view) => {
    h.auth.mockResolvedValue(null)
    h.view.mockResolvedValue(view)
    const el = await ConnectAuthorizePage({ searchParams: Promise.resolve({ request: 'fmr_x' }) })
    const visible = text(renderToStaticMarkup(el))
    expect(visible).not.toContain('&#x27;')
    expect(visible).not.toMatch(/e-mail/i)
  })

  it('page : service indisponible → message sans apostrophe droite', async () => {
    h.auth.mockResolvedValue(null)
    h.view.mockRejectedValue(new Error('db down'))
    const el = await ConnectAuthorizePage({ searchParams: Promise.resolve({ request: 'fmr_x' }) })
    expect(text(renderToStaticMarkup(el))).not.toContain('&#x27;')
  })
})
