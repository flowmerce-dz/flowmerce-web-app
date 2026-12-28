import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isYalidineReturnStatus,
  isYalidineTerminalStatus,
  yalidineStatusLabel,
  yalidineStatusPhase,
  YALIDINE_OFFICIAL_STATUSES,
  YALIDINE_STATUSES,
  YALIDINE_TERMINAL_STATUSES,
} from '@/lib/delivery/yalidine/states'
import { parseYalidineDate } from '@/lib/delivery/yalidine/dates'
import { computeLogisticStatus } from '@/lib/delivery/logistic-status'

describe('statuts Yalidine → étapes', () => {
  it('37 statuts, tous traduits', () => {
    expect(YALIDINE_STATUSES).toHaveLength(37)
    for (const s of YALIDINE_STATUSES) expect([s, yalidineStatusPhase(s)]).not.toEqual([s, 'UNKNOWN'])
  })

  it('table = liste officielle de la doc Yalidine (§5), à l’octet près, ni plus ni moins', () => {
    const doc  = readFileSync(join(process.cwd(), 'docs/livraison/yalidine-api.md'), 'utf8')
    const line = doc.split('\n').find((l) => l.startsWith('`Pas encore expédié`'))!
    const fromDoc = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1])
    expect(fromDoc).toHaveLength(37)
    expect(YALIDINE_OFFICIAL_STATUSES).toEqual(fromDoc)
    expect([...YALIDINE_STATUSES].sort()).toEqual([...fromDoc].sort())
  })

  it('valeurs exactes de l’API, accents compris', () => {
    for (const s of ['Echèc livraison', 'A vérifier', 'Echange échoué', 'Reçu à Wilaya', 'Retourné au vendeur', 'Switch annulé']) {
      expect(YALIDINE_STATUSES).toContain(s)
    }
  })

  it.each([
    ['Pas encore expédié',   'CREATED'],
    ['A vérifier',           'CREATED'],
    ['Sorti en livraison',   'IN_TRANSIT'],
    ['Tentative échouée',    'IN_TRANSIT'],
    ['En attente du client', 'AWAITING_AT_OFFICE'],
    ['Retour à retirer',     'AWAITING_AT_OFFICE'],
    ['Livré',                'DELIVERED'],
    ['Echèc livraison',      'IN_TRANSIT'],
    ['Retourné au vendeur',  'BACK_TO_VENDOR'],
    ['Annulé',               'FAILED'],
    ['Colis abandonné',      'FAILED'],
    ['Echange échoué',       'FAILED'],
    ['Switch annulé',        'FAILED'],
  ])('%s → %s', (status, phase) => {
    expect(yalidineStatusPhase(status)).toBe(phase)
  })

  it('casse, espaces et forme Unicode ignorés', () => {
    expect(yalidineStatusPhase('  livré ')).toBe('DELIVERED')
    expect(yalidineStatusPhase('Echèc livraison'.normalize('NFD'))).toBe('IN_TRANSIT')
  })

  it('aucun statut : CREATED ; statut inconnu : UNKNOWN, affiché tel quel', () => {
    expect(yalidineStatusPhase(null)).toBe('CREATED')
    expect(yalidineStatusPhase('Nouveau statut')).toBe('UNKNOWN')
    expect(yalidineStatusLabel('Nouveau statut')).toBe('Nouveau statut')
    expect(yalidineStatusLabel('Livré')).toBe('Livré au client')
  })

  it('statuts terminaux (non confirmés par Yalidine)', () => {
    expect([...YALIDINE_TERMINAL_STATUSES].sort()).toEqual(
      ['Annulé', 'Colis abandonné', 'Echange échoué', 'Livré', 'Retourné au vendeur', 'Switch annulé'].sort(),
    )
    expect(isYalidineTerminalStatus('Livré')).toBe(true)
    expect(isYalidineTerminalStatus('Sorti en livraison')).toBe(false)
  })

  it('statuts de retour', () => {
    expect(isYalidineReturnStatus('Echèc livraison')).toBe(true)
    expect(isYalidineReturnStatus('Retourné au vendeur')).toBe(true)
    expect(isYalidineReturnStatus('Livré')).toBe(false)
  })
})

describe('statut logistique d’une opération Yalidine', () => {
  const resend = (rawStateName: string | null) =>
    computeLogisticStatus('YALIDINE', 'REPAIR_RESEND', [{ role: 'NEW', rawStateName, isReturn: false }])

  it('renvoi : livré → COMPLETED, en route → IN_PROGRESS, créé → CREATED', () => {
    expect(resend('Livré')).toBe('COMPLETED')
    expect(resend('Sorti en livraison')).toBe('IN_PROGRESS')
    expect(resend('En préparation')).toBe('CREATED')
  })

  it('statut inconnu = en cours', () => {
    expect(resend('Nouveau statut')).toBe('IN_PROGRESS')
  })

  it('annulé, abandonné ou échange échoué → FAILED', () => {
    expect(resend('Annulé')).toBe('FAILED')
    expect(resend('Colis abandonné')).toBe('FAILED')
    expect(computeLogisticStatus('YALIDINE', 'EXCHANGE', [{ role: 'NEW', rawStateName: 'Echange échoué', isReturn: false }])).toBe('FAILED')
  })
})

describe('parseYalidineDate — heure d’Alger', () => {
  it('« AAAA-MM-JJ hh:mm:ss » lu en UTC+1', () => {
    expect(parseYalidineDate('2026-12-01 10:00:00')?.toISOString()).toBe('2026-12-01T09:00:00.000Z')
    expect(parseYalidineDate('2026-07-01 00:30:00')?.toISOString()).toBe('2026-06-30T23:30:00.000Z')
  })

  it('fuseau explicite respecté ; date impossible ou vide → null', () => {
    expect(parseYalidineDate('2026-12-01T10:00:00Z')?.toISOString()).toBe('2026-12-01T10:00:00.000Z')
    expect(parseYalidineDate('2026-02-30 10:00:00')).toBeNull()
    expect(parseYalidineDate('')).toBeNull()
    expect(parseYalidineDate('hier')).toBeNull()
  })
})
