import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createExchange,
  findParcelByExternalId,
  getParcel,
  ZrExpressError,
} from '@/lib/delivery/zr-express/client'
import { findZrShipmentByTracking } from '@/lib/delivery/zr-express/shipments'
import { createFakeZr, parcel, FAKE_SECRET, FAKE_TENANT } from './fake-zr'

const auth = { secretKey: FAKE_SECRET, tenantId: FAKE_TENANT }
let zr: ReturnType<typeof createFakeZr>

beforeEach(() => {
  zr = createFakeZr()
  vi.stubGlobal('fetch', vi.fn(zr.fetch))
})
afterEach(() => vi.unstubAllGlobals())

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'resolved'
  } catch (e) {
    expect(e).toBeInstanceOf(ZrExpressError)
    return (e as ZrExpressError).code
  }
}

describe('findParcelByExternalId', () => {
  it('envoie le body de recherche attendu, avec X-Api-Key et X-Tenant', async () => {
    zr.parcels.push(parcel())
    const res = await findParcelByExternalId(auth, 'ALM-2026-000250')

    expect(res.status).toBe('found')
    const call = zr.calls[0]
    expect(call.method).toBe('POST')
    expect(call.path).toBe('/api/v1/parcels/search')
    expect(call.headers['x-api-key']).toBe(FAKE_SECRET)
    expect(call.headers['x-tenant']).toBe(FAKE_TENANT)
    expect(call.body).toEqual({
      advancedFilter: { field: 'externalId', operator: 'eq', value: 'ALM-2026-000250' },
      pageSize: 10,
      pageNumber: 1,
    })
  })

  it('ignore les colis retour et les types autres que « standard »', async () => {
    const outbound = parcel()
    zr.parcels.push(
      parcel({ isReturn: true }),
      parcel({ type: 'exchange' }),
      outbound,
    )
    const res = await findParcelByExternalId(auth, 'ALM-2026-000250')
    expect(res).toMatchObject({ status: 'found', parcel: { id: outbound.id } })
  })

  it('aucun envoi normal → not_found', async () => {
    zr.parcels.push(parcel({ isReturn: true }))
    expect(await findParcelByExternalId(auth, 'ALM-2026-000250')).toEqual({ status: 'not_found' })
    expect(await findParcelByExternalId(auth, 'AUTRE')).toEqual({ status: 'not_found' })
  })

  it('deux envois normaux → ambiguous', async () => {
    zr.parcels.push(parcel(), parcel())
    expect(await findParcelByExternalId(auth, 'ALM-2026-000250')).toMatchObject({ status: 'ambiguous' })
  })

  it('plus de résultats que la page → ambiguous, rien n’est retenu', async () => {
    zr.parcels.push(parcel(), ...Array.from({ length: 10 }, () => parcel({ isReturn: true })))
    expect(await findParcelByExternalId(auth, 'ALM-2026-000250')).toMatchObject({ status: 'ambiguous' })
  })

  it.each([
    [{ kind: 'status', status: 401 } as const, 'unauthorized'],
    [{ kind: 'status', status: 403 } as const, 'unauthorized'],
    [{ kind: 'status', status: 429 } as const, 'rate_limited'],
    [{ kind: 'status', status: 500 } as const, 'unreachable'],
    [{ kind: 'status', status: 503 } as const, 'unreachable'],
    [{ kind: 'status', status: 400 } as const, 'unexpected'],
    [{ kind: 'network' } as const, 'unreachable'],
  ])('%o → %s', async (failure, code) => {
    zr.fail(failure)
    expect(await codeOf(findParcelByExternalId(auth, 'ALM-2026-000250'))).toBe(code)
  })

  it('délai de l’appelant écoulé → timeout', async () => {
    zr.fail({ kind: 'hang' })
    const signal = AbortSignal.abort(new DOMException('délai', 'TimeoutError'))
    expect(await codeOf(findParcelByExternalId(auth, 'ALM-2026-000250', { signal }))).toBe('timeout')
  })

  it('réponse mal formée → unexpected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: 'x' }), { status: 200 })))
    expect(await codeOf(findParcelByExternalId(auth, 'ALM-2026-000250'))).toBe('unexpected')
  })

  it('la clé n’apparaît dans aucun message d’erreur', async () => {
    zr.fail({ kind: 'status', status: 401 })
    try {
      await findParcelByExternalId(auth, 'ALM-2026-000250')
    } catch (e) {
      expect(String(e)).not.toContain(FAKE_SECRET)
      expect(JSON.stringify(e)).not.toContain(FAKE_SECRET)
    }
  })
})

describe('getParcel', () => {
  it('renvoie les produits commandés et ne garde que les champs utiles', async () => {
    const p = parcel()
    zr.parcels.push(p)
    const res = await getParcel(auth, p.id)

    expect(zr.calls[0]).toMatchObject({ method: 'GET', path: `/api/v1/parcels/${p.id}` })
    expect(res.orderedProducts).toEqual([
      { productId: 'p1', productName: 'Nike Air Max', productSku: 'NK-AM-42', quantity: 1 },
    ])
    expect(res.customer?.phone?.number1).toBe('+213555123456')
    // Champs non lus : écartés par le schéma.
    expect(res).not.toHaveProperty('productsStockType')
    expect(res.customer).not.toHaveProperty('name')
  })

  it('colis inconnu (404) → unexpected', async () => {
    expect(await codeOf(getParcel(auth, 'inconnu'))).toBe('unexpected')
  })
})

describe('findZrShipmentByTracking — portail de retour sans compte', () => {
  it('cherche sur trackingNumber, puis lit le détail : produits, téléphones, n° de commande', async () => {
    const p = parcel({ trackingNumber: '16-HCBN0BDK3C-ZR' })
    zr.parcels.push(p)
    const res = await findZrShipmentByTracking(auth, '16-hcbn0bdk3c-zr')

    expect(zr.calls[0].body).toEqual({
      advancedFilter: { field: 'trackingNumber', operator: 'eq', value: '16-hcbn0bdk3c-zr' },
      pageSize: 10,
      pageNumber: 1,
    })
    expect(zr.calls[1]).toMatchObject({ method: 'GET', path: `/api/v1/parcels/${p.id}` })
    expect(res).toMatchObject({
      status: 'found',
      shipment: {
        externalParcelId: p.id,
        trackingNumber:   '16-HCBN0BDK3C-ZR',
        delivered:        true,
        returned:         false,
        products:         [{ productSku: 'NK-AM-42', productName: 'Nike Air Max' }],
        customerPhones:   ['+213555123456', null, null],
        orderReference:   'ALM-2026-000250',
      },
    })
  })

  it('n° inconnu, ou seulement un colis retour / d’échange → not_found', async () => {
    zr.parcels.push(parcel({ trackingNumber: 'ZR-RET', isReturn: true }), parcel({ trackingNumber: 'ZR-ECH', type: 'exchange' }))
    for (const t of ['FLWTEST9999999', 'ZR-RET', 'ZR-ECH']) {
      expect(await findZrShipmentByTracking(auth, t)).toEqual({ status: 'not_found' })
    }
  })

  it('colis marqué en retour : trouvé, returned', async () => {
    zr.parcels.push(parcel({ trackingNumber: 'ZR-BACK', markedAsReturnAt: '2026-12-03T10:00:00' }))
    expect(await findZrShipmentByTracking(auth, 'ZR-BACK')).toMatchObject({ status: 'found', shipment: { returned: true } })
  })

  it('sans externalId : orderReference null (le portail retombe sur le n° de suivi)', async () => {
    zr.parcels.push(parcel({ trackingNumber: 'ZR-NOREF', externalId: '' }))
    expect(await findZrShipmentByTracking(auth, 'ZR-NOREF')).toMatchObject({ status: 'found', shipment: { orderReference: null } })
  })

  it('plusieurs envois sous ce n° : erreur, rien n’est conclu', async () => {
    zr.parcels.push(parcel({ trackingNumber: 'ZR-DUP' }), parcel({ trackingNumber: 'ZR-DUP' }))
    expect(await findZrShipmentByTracking(auth, 'ZR-DUP')).toMatchObject({ status: 'error', code: 'unexpected' })
  })

  it('ZR en panne : erreur, ne lève pas', async () => {
    zr.parcels.push(parcel({ trackingNumber: 'ZR-X' }))
    zr.fail({ kind: 'status', status: 503 })
    expect(await findZrShipmentByTracking(auth, 'ZR-X')).toMatchObject({ status: 'error', code: 'unreachable' })
  })
})

describe('motif d’un refus de création (400, 409, 422)', () => {
  const PREFIX = 'General.Validation · One or more validation errors occurred'
  /** Motif lu quand ZR refuse un échange avec ce corps. */
  async function detailOf(body: unknown): Promise<string | undefined> {
    zr.fail({ kind: 'status', status: 400, on: 'exchange', body })
    const err = await createExchange(auth, {}).catch((e) => e)
    expect(err).toBeInstanceOf(ZrExpressError)
    return (err as ZrExpressError).detail
  }
  const withErrors = (errors: unknown) =>
    detailOf({ title: 'General.Validation', detail: 'One or more validation errors occurred', errors })

  it.each([
    ['code + description',          { code: 'Weight', description: 'Must be positive', type: 2 }, 'Weight : Must be positive'],
    ['propertyName + errorMessage', { propertyName: 'HubId', errorMessage: 'Required' },          'HubId : Required'],
    ['field + message',             { field: 'amount', message: 'Too high' },                     'amount : Too high'],
    ['name + detail',               { name: 'street', detail: 'Too long' },                       'street : Too long'],
    ['champ seul',                  { code: 'Weight' },                                           'Weight'],
    ['message seul',                { message: 'Refusé' },                                        'Refusé'],
    ['champ non texte ou vide ignoré', { code: 12, field: ' ', name: 'hub', message: 'Inconnu' }, 'hub : Inconnu'],
  ])('tableau d’objets, %s', async (_l, item, expected) => {
    expect(await withErrors([item])).toBe(`${PREFIX} · ${expected}`)
  })

  it('tableau d’objets : tous les éléments, sans index ni autre valeur', async () => {
    expect(await withErrors([
      { propertyName: 'Phone', errorMessage: 'Invalid', attemptedValue: '+213555123456' },
      { code: 'HubId', description: 'Required' },
    ])).toBe(`${PREFIX} · Phone : Invalid · HubId : Required`)
  })

  it('tableau de chaînes : gardées telles quelles', async () => {
    expect(await withErrors(['Hub inconnu', 'Poids manquant'])).toBe(`${PREFIX} · Hub inconnu · Poids manquant`)
  })

  it('objet sans champ connu : noms des clés, jamais les valeurs', async () => {
    const detail = await withErrors([{ attemptedValue: '+213555123456', customer: { name: 'Client Réel' } }])
    expect(detail).toBe(`${PREFIX} · attemptedValue, customer`)
  })

  it('éléments sans rien d’affichable : ignorés, jamais leur index', async () => {
    expect(await withErrors([])).toBe(PREFIX)
    expect(await withErrors([null, 3, '', {}, ['+213555123456']])).toBe(PREFIX)
  })

  it('format { champ: ["message"] } : inchangé', async () => {
    expect(await withErrors({ weight: ['Required', 'Must be positive'], hubId: 'Unknown', amount: [] }))
      .toBe(`${PREFIX} · weight : Required Must be positive · hubId : Unknown · amount`)
  })

  it('clé API retirée et 400 caractères au plus, aussi pour un tableau', async () => {
    expect(await withErrors([{ code: 'Key', message: `Bad ${FAKE_SECRET}` }])).toBe(`${PREFIX} · Key : Bad ••••`)
    const long = await withErrors([{ code: 'A', message: 'x'.repeat(1000) }])
    expect(long).toHaveLength(400)
    expect(long).toMatch(/…$/)
  })
})
