// Page relais /connect/retour-boutique : transmet le code à l'onglet de la boutique.
// Pas de navigateur simulé dans ce dépôt : la logique est essayée avec un faux onglet.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import RetourBoutiquePage, { metadata } from '@/app/connect/retour-boutique/page'
import { relayToStore, type RelayMessage } from '@/app/connect/retour-boutique/RelayToStore'

const STORE = 'https://boutique.dz'
const PATH = '/connect/retour-boutique'
const hashOf = (params: Record<string, string>) => `#${new URLSearchParams(params)}`
const AUTHORIZED = hashOf({ code: 'fma_a', state: 'état=1&2', boutique: STORE })

/** Onglet ouvert par la boutique. `seen` : adresse visible à chaque envoi. */
function fakeTab(hash: string, hasOpener = true) {
  const listeners = new Set<(e: MessageEvent) => void>()
  const seen: string[] = []
  const location = { hash, pathname: PATH }
  const opener = { postMessage: vi.fn(() => { seen.push(location.hash) }) }
  const shown: RelayMessage[] = []
  const started = { current: false }
  const win = {
    location,
    history: { replaceState: vi.fn((_state: unknown, _title: string, url?: string | null) => {
      expect(url).toBe(PATH)
      location.hash = ''
    }) },
    opener: hasOpener ? opener : null,
    addEventListener: (_type: 'message', fn: (e: MessageEvent) => void) => { listeners.add(fn) },
    removeEventListener: (_type: 'message', fn: (e: MessageEvent) => void) => { listeners.delete(fn) },
  }
  return {
    opener, seen, shown, listeners,
    run: () => relayToStore(started, win, (m) => shown.push(m)),
    ack: (data: unknown, origin = STORE) => { for (const fn of [...listeners]) fn({ origin, data } as MessageEvent) },
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('envoi du code à la boutique', () => {
  it('à 0, 3 et 6 s, vers la seule adresse de la boutique, fragment déjà effacé', () => {
    const tab = fakeTab(AUTHORIZED)
    tab.run()
    vi.advanceTimersByTime(0)
    expect(tab.opener.postMessage).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3_000)
    expect(tab.opener.postMessage).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(20_000)
    expect(tab.opener.postMessage.mock.calls).toEqual(
      Array(3).fill([{ type: 'flowmerce:callback', code: 'fma_a', state: 'état=1&2', error: '' }, STORE]),
    )
    expect(tab.seen).toEqual(['', '', ''])
  })

  it('refus du vendeur : l’erreur est transmise, sans code', () => {
    const tab = fakeTab(hashOf({ error: 'access_denied', state: 's', boutique: STORE }))
    tab.run()
    vi.advanceTimersByTime(0)
    expect(tab.opener.postMessage).toHaveBeenCalledWith(
      { type: 'flowmerce:callback', code: '', state: 's', error: 'access_denied' }, STORE,
    )
  })

  it('effet joué deux fois (React sous next dev) : un seul relais, qui marche', () => {
    const tab = fakeTab(AUTHORIZED)
    tab.run()
    tab.run()
    vi.advanceTimersByTime(0)
    expect(tab.opener.postMessage).toHaveBeenCalledTimes(1)
    expect(tab.shown).toEqual([])
    tab.ack({ type: 'flowmerce:ack', outcome: 'connected' })
    expect(tab.shown.map((m) => m.heading)).toEqual(['Boutique connectée à Flowmerce'])
  })

  it.each(['http://localhost:8080', 'http://127.0.0.1:8080', 'https://boutique.dz:8443'])('%s : accepté', (boutique) => {
    const tab = fakeTab(hashOf({ code: 'c', state: 's', boutique }))
    tab.run()
    vi.advanceTimersByTime(0)
    expect(tab.opener.postMessage).toHaveBeenCalledWith(expect.anything(), boutique)
  })
})

describe('rien n’est envoyé', () => {
  it.each<[string, string, boolean]>([
    ['sans onglet d’origine (lien reçu par message)', AUTHORIZED, false],
    ['sans adresse de boutique', hashOf({ code: 'c', state: 's' }), true],
    ...['*', '/', 'boutique.dz', 'http://boutique.dz', 'https://boutique.dz/', 'https://a@boutique.dz', 'javascript:alert(1)', 'null']
      .map((boutique): [string, string, boolean] => [`adresse « ${boutique} »`, hashOf({ code: 'c', state: 's', boutique }), true]),
  ])('%s : « Connexion non transmise »', (_cas, hash, hasOpener) => {
    const tab = fakeTab(hash, hasOpener)
    tab.run()
    expect(tab.shown.map((m) => m.heading)).toEqual(['Connexion non transmise'])
    vi.advanceTimersByTime(20_000)
    expect(tab.opener.postMessage).not.toHaveBeenCalled()
    expect(tab.shown).toHaveLength(1)
  })

  it('page rechargée, donc sans fragment : rien n’est affirmé sur la connexion', () => {
    const tab = fakeTab('')
    tab.run()
    expect(tab.shown.map((m) => m.heading)).toEqual(['Retour de Flowmerce'])
    vi.advanceTimersByTime(20_000)
    expect(tab.opener.postMessage).not.toHaveBeenCalled()
  })
})

describe('réponse de la boutique', () => {
  it.each([
    ['connected', 'Boutique connectée à Flowmerce', 'ok'],
    ['pending', 'Boutique connectée à Flowmerce', 'ok'],
    ['denied', 'Connexion refusée', 'error'],
    ['expired', 'Demande expirée', 'error'],
    ['invalid', 'Connexion impossible', 'error'],
    ['unavailable', 'Connexion non terminée', 'error'],
  ])('%s : « %s », et plus aucun envoi', (outcome, heading, tone) => {
    const tab = fakeTab(AUTHORIZED)
    tab.run()
    vi.advanceTimersByTime(0)
    tab.ack({ type: 'flowmerce:ack', outcome })
    vi.advanceTimersByTime(20_000)
    expect(tab.shown).toEqual([expect.objectContaining({ heading, tone })])
    expect(tab.opener.postMessage).toHaveBeenCalledTimes(1)
    expect(tab.listeners.size).toBe(0)
  })

  it.each([
    ['d’une autre origine', { type: 'flowmerce:ack', outcome: 'connected' }, 'https://pirate.com'],
    ['d’un autre type', { type: 'autre', outcome: 'connected' }, STORE],
    ['au résultat inconnu', { type: 'flowmerce:ack', outcome: 'gagné' }, STORE],
    ['au résultat piégé', { type: 'flowmerce:ack', outcome: 'toString' }, STORE],
    ['vide', null, STORE],
    ['sous forme de texte', 'connected', STORE],
  ])('message %s : ignoré', (_cas, data, origin) => {
    const tab = fakeTab(AUTHORIZED)
    tab.run()
    tab.ack(data, origin)
    expect(tab.shown).toEqual([])
  })

  it('aucune réponse en 18 s : « Connexion non transmise »', () => {
    const tab = fakeTab(AUTHORIZED)
    tab.run()
    vi.advanceTimersByTime(17_999)
    expect(tab.shown).toEqual([])
    vi.advanceTimersByTime(1)
    expect(tab.shown.map((m) => m.heading)).toEqual(['Connexion non transmise'])
    tab.ack({ type: 'flowmerce:ack', outcome: 'connected' })
    expect(tab.shown).toHaveLength(1)
  })
})

describe('page', () => {
  it('jamais indexée ; attente affichée avant la transmission', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false })
    const html = renderToStaticMarkup(<RetourBoutiquePage />)
    expect(html).toContain('Transmission à votre boutique')
    expect(html).toContain('Gardez cet onglet ouvert quelques secondes.')
    expect(html).toMatch(/<p[^>]*role="status"/)
  })
})
