// Règle « téléphone du client exigé » (lib/delivery/customer-phone.ts) :
// lecture des intégrations actives en base, sans déchiffrement ni appel au
// transporteur.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockFindMany } = vi.hoisted(() => ({ mockFindMany: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { deliveryIntegration: { findMany: mockFindMany } } }))
// Vrais adaptateurs ; seuls les modules qui chargent le chiffrement sont simulés.
vi.mock('@/lib/delivery/credentials', () => ({ getActiveDeliveryCredentials: vi.fn() }))
vi.mock('@/lib/delivery/integrations', () => ({ markDeliveryIntegrationUnverified: vi.fn() }))
vi.mock('@/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { customerPhoneBlock, customerPhoneRequired } from '@/lib/delivery/customer-phone'
import { isUsableCustomerPhone } from '@/lib/delivery/claim-verification'

beforeEach(() => {
  vi.clearAllMocks()
  mockFindMany.mockResolvedValue([])
})

describe('customerPhoneRequired', () => {
  it('aucune intégration active : non exigé', async () => {
    expect(await customerPhoneRequired('v_1')).toBe(false)
    expect(mockFindMany).toHaveBeenCalledWith({
      where:  { vendorId: 'v_1', isActive: true, provider: { in: ['ZR_EXPRESS', 'YALIDINE', 'GUEPEX', 'ZIMOU', 'ECOTRACK', 'NOEST', 'MDM', 'ECOM_DELIVERY', 'MAYSTRO'] } },
      select: { provider: true },
    })
  })

  it('Yalidine active : exigé', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'YALIDINE' }])
    expect(await customerPhoneRequired('v_1')).toBe(true)
  })

  it('Guepex active : exigé (même API que Yalidine)', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'GUEPEX' }])
    expect(await customerPhoneRequired('v_1')).toBe(true)
  })

  it('Zimou Express seul : non exigé (téléphone du colis non masqué)', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'ZIMOU' }])
    expect(await customerPhoneRequired('v_1')).toBe(false)
  })

  it('ZR seule : non exigé', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'ZR_EXPRESS' }])
    expect(await customerPhoneRequired('v_1')).toBe(false)
  })

  it('ZR et Yalidine : tous deux interrogés, Yalidine l’exige même s’il n’est pas le premier → exigé', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'ZR_EXPRESS' }, { provider: 'YALIDINE' }])
    expect(await customerPhoneRequired('v_1')).toBe(true)
  })

  it('Guepex derrière NOEST et MDM : exigé', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'NOEST' }, { provider: 'MDM' }, { provider: 'GUEPEX' }])
    expect(await customerPhoneRequired('v_1')).toBe(true)
  })

  it('plusieurs transporteurs, aucun ne l’exige : non exigé', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'ZR_EXPRESS' }, { provider: 'ECOTRACK' }, { provider: 'MDM' }])
    expect(await customerPhoneRequired('v_1')).toBe(false)
  })

  it('erreur de base : propagée', async () => {
    mockFindMany.mockRejectedValue(new Error('db down'))
    await expect(customerPhoneRequired('v_1')).rejects.toThrow('db down')
  })
})

describe('customerPhoneBlock', () => {
  it('téléphone utilisable : aucun refus, la base n’est pas lue', async () => {
    expect(await customerPhoneBlock('v_1', '0555 12 34 56')).toBeNull()
    expect(mockFindMany).not.toHaveBeenCalled()
  })

  it('sans téléphone, Yalidine active : refus CUSTOMER_PHONE_REQUIRED', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'YALIDINE' }])
    expect(await customerPhoneBlock('v_1', '')).toEqual({
      code:    'CUSTOMER_PHONE_REQUIRED',
      message: 'Le numéro de téléphone est obligatoire pour cette demande. Indiquez celui utilisé pour la commande.',
    })
    expect(await customerPhoneBlock('v_1', null)).not.toBeNull()
    expect(await customerPhoneBlock('v_1', '05 55 12')).not.toBeNull()
  })

  it('sans téléphone, aucun transporteur ne l’exige : aucun refus', async () => {
    mockFindMany.mockResolvedValue([{ provider: 'ZR_EXPRESS' }])
    expect(await customerPhoneBlock('v_1', null)).toBeNull()
  })
})

describe('isUsableCustomerPhone', () => {
  it('au moins 9 chiffres, séparateurs ignorés', () => {
    expect(isUsableCustomerPhone('0555123456')).toBe(true)
    expect(isUsableCustomerPhone('+213 555 12 34 56')).toBe(true)
    expect(isUsableCustomerPhone('55512345')).toBe(false)
    expect(isUsableCustomerPhone('')).toBe(false)
    expect(isUsableCustomerPhone(null)).toBe(false)
  })
})

