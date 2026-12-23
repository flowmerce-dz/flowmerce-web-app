import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { isPublicPlatform, parseStoreId, storeReturnUrl } from '@/lib/partners/public-platform'

const RELAY = 'https://app.test/connect/retour-boutique'
const SUFFIX = 'Ab3-_f'.padEnd(22, 'x')
const id = (address: string) => `${address}~${SUFFIX}`

beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://app.test') })
afterEach(() => { vi.unstubAllEnvs() })

describe('isPublicPlatform', () => {
  it('vrai quand la page relais est la seule adresse enregistrée', () => {
    expect(isPublicPlatform([RELAY])).toBe(true)
  })

  it('même résultat si l’adresse de Flowmerce se termine par /', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://app.test/')
    expect(isPublicPlatform([RELAY])).toBe(true)
  })

  it.each([
    ['une plateforme qui a aussi sa propre adresse', ['https://shop.example/cb', RELAY]],
    ['une adresse de plateforme', ['https://shop.example/cb']],
    ['la page relais d’un autre site', ['https://pirate.test/connect/retour-boutique']],
    ['une adresse presque identique', [`${RELAY}/`]],
    ['aucune adresse', []],
    ['des adresses non chargées', undefined],
  ])('faux pour %s : un secret reste exigé', (_cas, registered) => {
    expect(isPublicPlatform(registered)).toBe(false)
  })

  it('faux si l’adresse de Flowmerce n’est pas définie', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', '')
    expect(isPublicPlatform([RELAY])).toBe(false)
  })
})

describe('parseStoreId', () => {
  it.each([
    ['boutique.dz', 'https://boutique.dz'],
    ['www.boutique.dz', 'https://www.boutique.dz'],
    ['boutique.dz/shop', 'https://boutique.dz'],
    ['boutique.dz/~ali', 'https://boutique.dz'],
    ['boutique.dz:8443', 'https://boutique.dz:8443'],
    ['boutique.dz:8443/fr/Shop_1', 'https://boutique.dz:8443'],
    ['boutique.dz.pirate.com', 'https://boutique.dz.pirate.com'],
    ['xn--mgbg7b3bdcu.dz', 'https://xn--mgbg7b3bdcu.dz'],
  ])('%s : l’adresse montrée est exactement celle reçue', (address, origin) => {
    expect(parseStoreId(id(address), true)).toEqual({ storeUrl: `https://${address}`, origin })
  })

  it.each([
    ['un nom d’utilisateur qui cache le vrai site', 'boutique.dz@pirate.com'],
    ['des majuscules', 'Boutique.dz'],
    ['un domaine accentué ou ressemblant', 'bоutique.dz'],
    ['le port par défaut', 'boutique.dz:443'],
    ['un chemin remonté', 'boutique.dz/a/../b'],
    ['une double barre', 'boutique.dz//shop'],
    ['une barre finale', 'boutique.dz/'],
    ['un paramètre', 'boutique.dz/?x=1'],
    ['un fragment', 'boutique.dz/#x'],
    ['une barre inversée', 'boutique.dz\\@pirate.com'],
    ['un point final', 'boutique.dz.'],
    ['un caractère encodé', 'boutique.dz/%2e%2e'],
    ['une espace', 'boutique.dz /shop'],
    ['un retour à la ligne', 'boutique.dz\n'],
    ['un schéma', 'https://boutique.dz'],
    ['une adresse IP', '192.168.1.4'],
    ['une adresse IP écrite en nombre', '3232235780'],
    ['une adresse IPv6', '[::1]'],
    ['un nom sans point', 'intranet'],
    ['une adresse locale', 'localhost:8080'],
    ['rien', ''],
  ])('refuse %s', (_cas, address) => {
    expect(parseStoreId(id(address), true)).toBeNull()
  })

  it.each([
    ['absente', 'boutique.dz'],
    ['trop courte', `boutique.dz~${'x'.repeat(21)}`],
    ['trop longue', `boutique.dz~${'x'.repeat(23)}`],
    ['avec un autre caractère', `boutique.dz~${'x'.repeat(21)}!`],
    ['suivie d’un retour à la ligne', `${id('boutique.dz')}\n`],
  ])('refuse une partie aléatoire %s', (_cas, raw) => {
    expect(parseStoreId(raw, true)).toBeNull()
  })

  it('128 caractères au plus', () => {
    const host = 'boutique.dz/'
    expect(parseStoreId(id(host + 'a'.repeat(105 - host.length)), true)).not.toBeNull()
    expect(parseStoreId(id(host + 'a'.repeat(106 - host.length)), true)).toBeNull()
  })

  it.each(['localhost:8080', '127.0.0.1:8080/wp'])('%s : accepté en http hors production seulement', (address) => {
    const origin = `http://${address.split('/')[0]}`
    expect(parseStoreId(id(address), false)).toEqual({ storeUrl: `http://${address}`, origin })
    expect(parseStoreId(id(address), true)).toBeNull()
  })

  it('suit NODE_ENV quand rien n’est précisé', () => {
    expect(parseStoreId(id('localhost:8080'))).not.toBeNull()
    vi.stubEnv('NODE_ENV', 'production')
    expect(parseStoreId(id('localhost:8080'))).toBeNull()
    expect(parseStoreId(id('boutique.dz'))).not.toBeNull()
  })
})

describe('storeReturnUrl', () => {
  it('met tout dans le fragment : rien n’est envoyé au serveur', () => {
    const url = new URL(storeReturnUrl(RELAY, 'https://boutique.dz', { code: 'fma_a', state: 'é&=#+ 1' }))
    expect(url.origin + url.pathname).toBe(RELAY)
    expect(url.search).toBe('')
    expect(Object.fromEntries(new URLSearchParams(url.hash.slice(1)))).toEqual({
      code: 'fma_a', state: 'é&=#+ 1', boutique: 'https://boutique.dz',
    })
  })

  it('la destination vient de Flowmerce, jamais des paramètres', () => {
    const url = new URL(storeReturnUrl(RELAY, 'https://boutique.dz', { boutique: 'https://pirate.com', state: 's' }))
    expect(new URLSearchParams(url.hash.slice(1)).getAll('boutique')).toEqual(['https://boutique.dz'])
  })
})
