// Liste « Société de livraison » (lib/delivery/carrier-choice.ts) et son
// rendu (components/delivery/CarrierSelect.tsx) : affichée à partir de deux
// transporteurs, noms des sociétés (Ecotrack sous le nom de la société),
// « Je ne sais pas » par défaut, label lié au champ, choix gardé.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const { rows } = vi.hoisted(() => ({ rows: [] as Array<{ vendorId: string; provider: string; carrierKey: string | null; isActive: boolean }> }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    deliveryIntegration: {
      findMany: vi.fn(async ({ where }: { where: { vendorId: string | { in: string[] }; isActive?: boolean } }) =>
        rows.filter((r) =>
          (typeof where.vendorId === 'string' ? r.vendorId === where.vendorId : where.vendorId.in.includes(r.vendorId))
          && (where.isActive === undefined || r.isActive === where.isActive))),
    },
  },
}))
// Vrais adaptateurs ; seuls les modules qui chargent le chiffrement sont simulés.
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: vi.fn() }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { carrierChoices, hostedCarrierChoices } from '@/lib/delivery/carrier-choice'
import { CarrierSelect, CARRIER_HELP } from '@/components/delivery/CarrierSelect'

const connect = (...list: Array<[provider: string, carrierKey?: string | null, isActive?: boolean]>) => {
  rows.length = 0
  for (const [provider, carrierKey = null, isActive = true] of list) rows.push({ vendorId: 'v_1', provider, carrierKey, isActive })
}

beforeEach(() => connect())

describe('hostedCarrierChoices (formulaire hébergé)', () => {
  it('aucun ou un seul transporteur actif : pas de liste', async () => {
    expect(await hostedCarrierChoices('v_1')).toEqual([])
    connect(['MDM'])
    expect(await hostedCarrierChoices('v_1')).toEqual([])
    connect(['MDM'], ['YALIDINE', null, false])
    expect(await hostedCarrierChoices('v_1')).toEqual([])
  })

  it('deux transporteurs ou plus : ordre du catalogue, Ecotrack sous le nom de sa société', async () => {
    connect(['MDM'], ['ECOTRACK', 'anderson'], ['YALIDINE'])
    expect(await hostedCarrierChoices('v_1')).toEqual([
      { value: 'YALIDINE', label: 'Yalidine' },
      { value: 'ECOTRACK', label: 'Anderson Delivery' },
      { value: 'MDM',      label: 'MDM Express' },
    ])
  })
})

describe('carrierChoices (portail : transporteurs réellement interrogés)', () => {
  it('seulement ceux donnés, à partir de deux', async () => {
    connect(['ZR_EXPRESS'], ['YALIDINE'], ['MDM'])
    expect(await carrierChoices('v_1', ['MDM'])).toEqual([])
    expect(await carrierChoices('v_1', ['YALIDINE', 'MDM'])).toEqual([
      { value: 'YALIDINE', label: 'Yalidine' },
      { value: 'MDM',      label: 'MDM Express' },
    ])
  })
})

describe('CarrierSelect', () => {
  const CARRIERS = [{ value: 'YALIDINE', label: 'Yalidine' }, { value: 'ECOTRACK', label: 'Anderson Delivery' }]
  const props = { id: 'f-carrier', inputClassName: 'input', labelClassName: 'label', helpClassName: 'help' }

  it('moins de deux sociétés : rien n’est affiché', () => {
    expect(renderToStaticMarkup(<CarrierSelect {...props} carriers={[]} />)).toBe('')
    expect(renderToStaticMarkup(<CarrierSelect {...props} carriers={CARRIERS.slice(0, 1)} />)).toBe('')
  })

  it('liste native, label lié, aide liée, « Je ne sais pas » par défaut', () => {
    const html = renderToStaticMarkup(<CarrierSelect {...props} name="carrier" carriers={CARRIERS} />)
    expect(html).toContain('<label for="f-carrier"')
    expect(html).toMatch(/<select[^>]*id="f-carrier"[^>]*name="carrier"[^>]*aria-describedby="f-carrier-help"/)
    expect(html).toContain('<option value="" selected="">Je ne sais pas</option>')
    expect(html).toContain('<option value="ECOTRACK">Anderson Delivery</option>')
    expect(html).toContain(`id="f-carrier-help"`)
    expect(CARRIER_HELP).toBe('Si vous n’êtes pas sûr, laissez “Je ne sais pas” : nous chercherons partout.')
    expect(html).toContain('(facultatif)')
    expect(html).not.toContain('required')
  })

  it('choix gardé après une erreur ; valeur inconnue : « Je ne sais pas »', () => {
    const kept = renderToStaticMarkup(<CarrierSelect {...props} name="carrier" carriers={CARRIERS} defaultValue="ECOTRACK" />)
    expect(kept).toContain('<option value="ECOTRACK" selected="">Anderson Delivery</option>')
    const unknown = renderToStaticMarkup(<CarrierSelect {...props} carriers={CARRIERS} value="DHL" onChange={() => {}} />)
    expect(unknown).toContain('<option value="" selected="">Je ne sais pas</option>')
  })
})
