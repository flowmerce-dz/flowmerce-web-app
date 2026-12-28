// Pastille de vérification du colis : le nom du transporteur, jamais « ZR » en dur.

import { describe, it, expect } from 'vitest'
import { shipmentStatusLabel } from '@/components/claims/ShipmentBadges'

describe('shipmentStatusLabel', () => {
  it('« Vérifiée » suivi du nom du transporteur', () => {
    expect(shipmentStatusLabel('VERIFIED', 'YALIDINE')).toBe('Vérifiée Yalidine')
    expect(shipmentStatusLabel('VERIFIED', 'ZR_EXPRESS')).toBe('Vérifiée ZR Express')
  })

  it('les autres statuts ne nomment pas le transporteur', () => {
    expect(shipmentStatusLabel('PARCEL_NOT_FOUND', 'YALIDINE')).toBe('Colis introuvable')
    expect(shipmentStatusLabel('UNVERIFIED', 'YALIDINE')).toBe('Non vérifiée')
  })
})
