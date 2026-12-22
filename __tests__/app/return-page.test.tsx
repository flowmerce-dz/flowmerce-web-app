// Page de retour hébergée (/return/<jeton>) : écran affiché après l'envoi.
//
// Le projet n'a pas de DOM de test : les hooks de la page sont remplacés. La page
// est appelée comme une fonction, son bouton est retrouvé dans l'arbre rendu, et
// l'écran final est rendu en HTML statique.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { isValidElement, type ReactElement, type ReactNode } from 'react'

const h = vi.hoisted(() => ({
  /** Valeurs des useState de la page, dans l'ordre : vendor, loadingVendor, answers, consent, submitting, result. */
  states: [] as unknown[],
  setters: [] as ((value: unknown) => void)[],
  call: 0,
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (initial: unknown) => {
    const i = h.call++
    return i < h.states.length ? [h.states[i], h.setters[i]] : [initial, () => {}]
  },
  useEffect: () => {},
  useMemo:   (compute: () => unknown) => compute(),
  useRef:    (current: unknown) => ({ current }),
}))
vi.mock('next/navigation', () => ({ useParams: () => ({ token: 'ret_essai' }) }))

import ReturnPage from '@/app/return/[token]/page'

const TELEGRAM = 'https://t.me/FlowmerceRetoursBot?start=fmg_essai'
const REASON   = 'Délai de retour dépassé. La politique du vendeur autorise 14 jours, votre demande arrive après 30 jours.'
const vendor = {
  valid: true, companyName: 'Boutique Atlas', customerEmail: 's***@example.test', prefill: {},
  form: { title: 'Demande de retour', description: '', sections: [], merchant_fields: [], meta: { shop: { name: 'Boutique Atlas', slug: 'atlas' }, policy: { max_claim_days: 14, processing_days: 5 } } },
}

function page(result: unknown = null): { tree: ReactNode; setResult: ReturnType<typeof vi.fn> } {
  h.states  = [vendor, false, {}, true, false, result]
  h.setters = h.states.map(() => vi.fn())
  h.call    = 0
  const tree = ReturnPage()
  return { tree, setResult: h.setters[5] as ReturnType<typeof vi.fn> }
}

function find<P>(node: ReactNode, type: string): ReactElement<P> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find<P>(child, type)
      if (found) return found
    }
    return null
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null
  if (node.type === type) return node as ReactElement<P>
  return find<P>(node.props.children, type)
}

/** Envoie le formulaire, l'API répondant `body`, puis rend l'écran obtenu. */
async function submitted(body: Record<string, unknown>): Promise<string> {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 201 })))
  const { tree, setResult } = page()
  await find<{ onClick: () => Promise<void> }>(tree, 'button')!.props.onClick()
  expect(setResult).toHaveBeenCalledTimes(1)
  return renderToStaticMarkup(page(setResult.mock.calls[0][0]).tree as ReactElement)
}

beforeEach(() => vi.unstubAllGlobals())

describe('page de retour : après l’envoi', () => {
  it('demande enregistrée : confirmation, numéro de dossier, lien Telegram', async () => {
    const html = await submitted({ success: true, claimId: 'claim_0123456789', message: 'Réclamation créée avec succès', telegramUrl: TELEGRAM })

    expect(html).toContain('Demande envoyée')
    expect(html).toContain('Votre demande de retour a bien été enregistrée.')
    expect(html).toContain('#0123456789')
    expect(html).toContain('Confirmation envoyée à')
    expect(html).toContain(TELEGRAM)
    expect(html).toContain('Recevez la décision directement sur Telegram.')
    expect(html).not.toContain('refusée')
  })

  it('demande refusée d’office : « Demande refusée » avec la raison, jamais « bien enregistrée » ; lien Telegram proposé', async () => {
    const html = await submitted({ success: true, rejected: true, code: 'DELAY_EXCEEDED', claimId: 'claim_0123456789', message: REASON, telegramUrl: TELEGRAM })

    expect(html).toContain('Demande refusée')
    expect(html).toContain(REASON)
    expect(html).toContain('#0123456789')
    expect(html).toContain('Réponse envoyée à')
    expect(html).toContain('s***@example.test')
    expect(html).toContain(TELEGRAM)
    expect(html).toContain('Recevez cette réponse sur Telegram.')
    expect(html).not.toContain('bien été enregistrée')
    expect(html).not.toContain('Demande envoyée')
    expect(html).not.toContain('text-success')
  })

  it.each([false, true])('le formulaire a disparu : le focus passe au titre (refusée : %s)', (rejected) => {
    const { tree } = page({ success: true, rejected, message: REASON })
    const title = find<{ tabIndex: number; ref: (el: unknown) => void }>(tree, 'h1')!
    const focus = vi.fn()

    title.props.ref({ focus })
    expect(focus).toHaveBeenCalledTimes(1)
    expect(title.props.tabIndex).toBe(-1)
  })

  it('refus sans raison lisible ni lien Telegram : texte de repli, pas de bouton', async () => {
    const html = await submitted({ success: true, rejected: true, claimId: 'claim_0123456789', message: 42, telegramUrl: 'https://exemple.test/piege' })

    expect(html).toContain('Demande refusée')
    expect(html).toContain('Votre demande ne respecte pas la politique de retour de la boutique.')
    expect(html).not.toContain('exemple.test/piege')
    expect(html).not.toContain('Suivre sur Telegram')
  })
})
