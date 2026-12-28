// Note visible par le client : jamais le motif interne d'une correction.

import { describe, it, expect } from 'vitest'
import { customerVisibleNote } from '@/lib/claim-customer-note'

const T0 = '2026-12-01T10:00:00.000Z'
const T1 = '2026-12-02T10:00:00.000Z'
const INTERNAL = 'Erreur de saisie : client connu pour abus, ne pas lui dire.'

// Formes écrites par PATCH /api/claims/[claimId] (commentaire saisi avec la décision).
const comment = { aiDecision: 'Exchange', vendorNote: 'Merci de votre patience', vendorNoteAt: T0 }
const commentWithChange = {
  aiDecision: 'Repair',
  override:   { resolution: 'Repair', mlDecision: 'Exchange', note: 'Merci de votre patience', at: T0, by: 'v@x.dz' },
  vendorNote: 'Merci de votre patience', vendorNoteAt: T0,
}
// Forme écrite par lib/services/claim-amendment.ts sur une décision existante.
function amended(prediction: Record<string, unknown>) {
  return {
    ...prediction,
    aiDecision: 'Reject',
    override:   { resolution: 'Reject', mlDecision: 'Exchange', note: INTERNAL, at: T1, by: 'v@x.dz' },
  }
}

describe('customerVisibleNote', () => {
  it('commentaire saisi avec la décision : visible, sans changement de la recommandation', () => {
    expect(customerVisibleNote(comment)).toBe('Merci de votre patience')
  })

  it('commentaire saisi avec la décision : visible, avec changement de la recommandation', () => {
    expect(customerVisibleNote(commentWithChange)).toBe('Merci de votre patience')
  })

  it('même PATCH : `override.at` et `vendorNoteAt` égaux, le commentaire reste visible', () => {
    expect(customerVisibleNote({ ...commentWithChange, override: { ...commentWithChange.override, at: T0 } }))
      .toBe('Merci de votre patience')
  })

  it('motif d’une correction : jamais visible, même sans autre commentaire', () => {
    expect(customerVisibleNote(amended({ recommendation: { resolution: 'Exchange' } }))).toBeNull()
  })

  it('correction après un commentaire : le commentaire, devenu faux, est masqué', () => {
    expect(customerVisibleNote(amended(comment))).toBeNull()
    expect(customerVisibleNote(amended(commentWithChange))).toBeNull()
  })

  it('commentaire saisi après la correction : visible', () => {
    const later = { ...amended({}), vendorNote: 'Nouvelle décision, désolés', vendorNoteAt: '2026-12-03T10:00:00.000Z' }
    expect(customerVisibleNote(later)).toBe('Nouvelle décision, désolés')
  })

  it('jamais `override.note`, même quand c’est la seule note présente', () => {
    expect(customerVisibleNote({ override: { note: INTERNAL, at: T1 } })).toBeNull()
    // Forme du seed : override sans date.
    expect(customerVisibleNote({ override: { resolution: 'Exchange', note: INTERNAL, by: 'admin' } })).toBeNull()
  })

  it('`overrideNote` (racine) : visible sans décision modifiée, masqué sinon (non daté)', () => {
    expect(customerVisibleNote({ overrideNote: '  Échange accordé  ' })).toBe('Échange accordé')
    expect(customerVisibleNote({ overrideNote: 'Échange accordé', override: { note: 'Échange accordé', at: T0 } })).toBeNull()
  })

  it('`vendorNote` prime sur `overrideNote`', () => {
    expect(customerVisibleNote({ ...comment, overrideNote: 'Autre' })).toBe('Merci de votre patience')
  })

  it('note vide ou blanche : rien', () => {
    expect(customerVisibleNote({ vendorNote: '   ', vendorNoteAt: T0 })).toBeNull()
    expect(customerVisibleNote({})).toBeNull()
  })

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['une chaîne', 'Merci'],
    ['un nombre', 42],
    ['un tableau', [comment]],
    ['vendorNote non textuel', { vendorNote: 42, vendorNoteAt: T0 }],
    ['overrideNote non textuel', { overrideNote: { text: 'x' } }],
    ['override non objet', { ...comment, override: 'Repair' }],
    ['override tableau', { ...comment, override: [{ at: T0 }] }],
    ['override.at absent', { ...comment, override: { note: INTERNAL } }],
    ['override.at illisible', { ...comment, override: { note: INTERNAL, at: 'hier' } }],
    ['override.at non textuel', { ...comment, override: { note: INTERNAL, at: 1764583200000 } }],
    ['vendorNoteAt absent avec override', { vendorNote: 'Merci', override: { at: T0 } }],
    ['vendorNoteAt illisible avec override', { vendorNote: 'Merci', vendorNoteAt: 'jamais', override: { at: T0 } }],
  ])('donnée mal formée (%s) : null, sans erreur', (_label, prediction) => {
    expect(() => customerVisibleNote(prediction)).not.toThrow()
    expect(customerVisibleNote(prediction)).toBeNull()
  })
})
