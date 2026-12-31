// Règles des refus à la livraison : points, partage, durée, suppression.
import { describe, expect, it } from 'vitest'
import {
  findExpiredRefusals, parseRefusalReason, REFUSAL_REASONS, summarizeRefusals, type Refusal, type RefusalReason,
} from '@/lib/refusal-rules'

let seq = 0
/** Refus de la boutique `vendorId`, le jour donné à midi (Alger). */
const refusal = (vendorId: string, reasonCode: RefusalReason, day: string, sharingConsent = false): Refusal => ({
  id: `r${String(seq++).padStart(4, '0')}`, vendorId, reasonCode, sharingConsent, createdAt: new Date(`${day}T12:00:00+01:00`),
})
const at = (day: string, time = '12:30:00') => new Date(`${day}T${time}+01:00`)
const seen = (refusals: Refusal[], vendorId: string, now: Date) => {
  const { points, scoring, vendorIds } = summarizeRefusals(refusals, vendorId, now)
  return { points, scoring, vendors: [...vendorIds].sort() }
}
const NOTHING = { points: 0, scoring: 0, vendors: [] }

describe('motifs', () => {
  it.each<[RefusalReason, number]>([
    ['REFUSED_NO_REASON', 10], ['ORDER_DENIED', 10], ['UNREACHABLE', 0],
    ['DAMAGED', 0], ['WRONG_PRODUCT', 0], ['LATE', 0], ['UNSPECIFIED', 0],
  ])('%s : %i points', (code, points) => {
    expect(seen([refusal('A', code, '2027-01-10')], 'A', at('2027-01-11')).points).toBe(points)
  })

  it('UNREACHABLE : 0, puis 10, puis 20', () => {
    const all = ['2027-01-10', '2027-01-11', '2027-01-12'].map((day) => refusal('A', 'UNREACHABLE', day))
    expect([1, 2, 3].map((n) => seen(all.slice(0, n), 'A', at('2027-01-13')).points)).toEqual([0, 10, 20])
  })

  it('code reçu : liste fermée, sans « non précisé »', () => {
    for (const code of REFUSAL_REASONS) expect(parseRefusalReason(code)).toBe(code)
    for (const raw of ['UNSPECIFIED', 'unreachable', 'Client absent', '', null, undefined, 1, {}]) expect(parseRefusalReason(raw)).toBeNull()
  })
})

describe('partage', () => {
  it('sans accord : compte chez soi, invisible ailleurs', () => {
    const all = [refusal('A', 'ORDER_DENIED', '2027-01-10')]
    expect(seen(all, 'A', at('2027-01-11'))).toEqual({ points: 10, scoring: 1, vendors: ['A'] })
    expect(seen(all, 'B', at('2027-01-11'))).toEqual(NOTHING)
  })

  it('avec accord : compte partout ; un DAMAGED partagé n’ajoute rien', () => {
    expect(seen([refusal('A', 'ORDER_DENIED', '2027-01-10', true)], 'B', at('2027-01-11'))).toEqual({ points: 10, scoring: 1, vendors: ['A'] })
    expect(seen([refusal('A', 'DAMAGED', '2027-01-10', true)], 'B', at('2027-01-11'))).toEqual(NOTHING)
  })

  it('le premier UNREACHABLE se compte parmi les refus visibles', () => {
    const all = [refusal('A', 'UNREACHABLE', '2027-01-10'), refusal('A', 'UNREACHABLE', '2027-01-11', true)]
    expect(seen(all, 'A', at('2027-01-12')).points).toBe(10)
    // B ne voit que le second : pour elle, c'est le premier.
    expect(seen(all, 'B', at('2027-01-12'))).toEqual(NOTHING)
    all.push(refusal('B', 'UNREACHABLE', '2027-01-12'))
    expect(seen(all, 'B', at('2027-01-13'))).toEqual({ points: 10, scoring: 1, vendors: ['B'] })
  })
})

describe('durée', () => {
  it('refus partagé du 31/12/2026 sans suite : ne compte plus à partir du 31/12/2027, à 0 h heure d’Alger', () => {
    const all = [refusal('A', 'REFUSED_NO_REASON', '2026-12-31', true)]
    for (const viewer of ['A', 'B']) {
      expect(seen(all, viewer, at('2027-12-30', '23:59:59')).points).toBe(10)
      expect(seen(all, viewer, at('2027-12-31', '00:00:00')).points).toBe(0)
    }
  })

  it('nouveau refus partagé le 01/12/2027 : les deux comptent jusqu’au 01/12/2028', () => {
    const all = [refusal('A', 'REFUSED_NO_REASON', '2026-12-31', true), refusal('B', 'ORDER_DENIED', '2027-12-01', true)]
    for (const viewer of ['A', 'B', 'C']) {
      expect(seen(all, viewer, at('2028-11-30')).points).toBe(20)
      expect(seen(all, viewer, at('2028-12-01')).points).toBe(0)
    }
  })

  it('un premier UNREACHABLE relance ; les motifs à 0 point et « non précisé » ne relancent rien', () => {
    const first = refusal('A', 'ORDER_DENIED', '2026-06-01', true)
    expect(seen([first, refusal('B', 'UNREACHABLE', '2027-05-01', true)], 'C', at('2027-07-01')).points).toBe(10)
    for (const code of ['DAMAGED', 'WRONG_PRODUCT', 'LATE', 'UNSPECIFIED'] as const) {
      expect(seen([first, refusal('A', code, '2027-05-01', true)], 'A', at('2027-07-01')).points).toBe(0)
    }
  })

  it('refus non partagé : relance ceux de sa boutique, pour elle seule', () => {
    const all = [refusal('A', 'ORDER_DENIED', '2026-06-01', true), refusal('A', 'ORDER_DENIED', '2027-05-01')]
    expect(seen(all, 'A', at('2027-07-01')).points).toBe(20)
    // Chez B, la durée du premier n'a pas bougé.
    expect(seen(all, 'B', at('2027-05-31')).points).toBe(10)
    expect(seen(all, 'B', at('2027-07-01'))).toEqual(NOTHING)
  })

  it('refus non partagé : pas relancé par une autre boutique', () => {
    const all = [refusal('A', 'ORDER_DENIED', '2026-06-01'), refusal('B', 'ORDER_DENIED', '2027-05-01', true)]
    expect(seen(all, 'A', at('2027-07-01'))).toEqual({ points: 10, scoring: 1, vendors: ['B'] })
  })

  it('12 mois passés : le refus ne revient pas avec un nouveau signalement', () => {
    const all = [refusal('A', 'ORDER_DENIED', '2026-06-01', true), refusal('A', 'ORDER_DENIED', '2027-06-01', true)]
    expect(seen(all, 'A', at('2027-06-02')).points).toBe(10)
  })

  it('un UNREACHABLE sorti ne compte plus comme premier', () => {
    const all = [refusal('A', 'UNREACHABLE', '2026-06-01'), refusal('A', 'UNREACHABLE', '2027-07-01')]
    expect(seen(all, 'A', at('2027-07-02')).points).toBe(0)
  })

  it('29 février : compte jusqu’au 28 février suivant inclus', () => {
    const all = [refusal('A', 'ORDER_DENIED', '2028-02-29')]
    expect(seen(all, 'A', at('2029-02-28')).points).toBe(10)
    expect(seen(all, 'A', at('2029-03-01')).points).toBe(0)
  })
})

describe('suppression', () => {
  const ids = (rows: Refusal[]) => rows.map((r) => r.id)

  it('supprime ce qui ne compte plus pour personne, motifs à 0 point compris', () => {
    const old = [refusal('A', 'ORDER_DENIED', '2026-01-01'), refusal('B', 'DAMAGED', '2026-01-02', true)]
    const recent = refusal('A', 'DAMAGED', '2027-01-15')
    expect(ids(findExpiredRefusals([...old, recent], at('2027-01-20')))).toEqual(ids(old))
    expect(findExpiredRefusals([...old, recent], at('2026-12-31'))).toEqual([])
  })

  it('garde un refus partagé qui ne compte plus que pour la boutique qui l’a signalé', () => {
    const all = [refusal('A', 'ORDER_DENIED', '2026-06-01', true), refusal('A', 'ORDER_DENIED', '2027-05-01')]
    expect(findExpiredRefusals(all, at('2027-07-01'))).toEqual([])
  })

  it('garde un refus sorti qui en prolonge un plus ancien : le score ne change pas', () => {
    const all = [
      refusal('A', 'ORDER_DENIED', '2026-01-01', true),
      refusal('A', 'ORDER_DENIED', '2026-12-01'),        // relance le premier, pour A
      refusal('B', 'ORDER_DENIED', '2027-11-01', true),  // relance le premier, pas le deuxième
    ]
    const now = at('2028-01-01')
    expect(seen(all, 'A', now).points).toBe(20)
    expect(findExpiredRefusals(all, now)).toEqual([])
  })

  it('ne change jamais le score, quels que soient les refus et la date', () => {
    // Suite pseudo-aléatoire fixe : l'essai est le même à chaque passage.
    let state = 7
    const rand = (n: number) => { state = (state * 48271) % 2147483647; return state % n }
    const codes: RefusalReason[] = [...REFUSAL_REASONS, 'UNSPECIFIED']
    let deleted = 0
    for (let run = 0; run < 400; run++) {
      const all = Array.from({ length: 1 + rand(8) }, () => ({
        ...refusal(['A', 'B', 'C'][rand(3)], codes[rand(codes.length)], '2026-01-01', rand(2) === 0),
        createdAt: new Date(Date.UTC(2026, 0, 1 + rand(900), rand(24))),
      }))
      const now  = new Date(Date.UTC(2026, 0, 1 + 400 + rand(900)))
      const gone = new Set(findExpiredRefusals(all, now))
      deleted += gone.size
      const kept = all.filter((r) => !gone.has(r))
      for (const later of [0, 30, 200, 380]) {
        const date = new Date(now.getTime() + later * 86_400_000)
        for (const viewer of ['A', 'B', 'C', 'D']) expect(seen(kept, viewer, date)).toEqual(seen(all, viewer, date))
      }
    }
    expect(deleted).toBeGreaterThan(300)
  })
})
