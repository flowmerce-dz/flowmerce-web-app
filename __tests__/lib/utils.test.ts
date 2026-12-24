import { describe, it, expect } from 'vitest'
import {
  cn,
  generateApiKey,
  hashApiKey,
  apiKeyPrefix,
  formatDate,
  computeAgeFromBirthDate,
  daysSinceDelivery,
} from '@/lib/utils'

describe('utils', () => {
  describe('cn', () => {
    it('fusionne des classes Tailwind', () => {
      expect(cn('px-4', 'py-2')).toBe('px-4 py-2')
    })

    it('gère les classes conditionnelles', () => {
      expect(cn('base', false && 'hidden', 'visible')).toBe('base visible')
    })

    it('résout les conflits Tailwind', () => {
      expect(cn('px-4', 'px-6')).toBe('px-6')
    })

    it('gère les arguments vides', () => {
      expect(cn()).toBe('')
    })
  })

  describe('generateApiKey', () => {
    it('génère une clé avec le préfixe flk_', () => {
      const key = generateApiKey()
      expect(key).toMatch(/^flk_/)
    })

    it('génère une clé de longueur suffisante', () => {
      const key = generateApiKey()
      expect(key.length).toBeGreaterThan(40)
    })

    it('génère des clés uniques', () => {
      const keys = new Set(Array.from({ length: 100 }, () => generateApiKey()))
      expect(keys.size).toBe(100)
    })
  })

  describe('hashApiKey', () => {
    it('produit un hash SHA-256 hexadécimal', () => {
      const hash = hashApiKey('test-key')
      expect(hash).toMatch(/^[a-f0-9]{64}$/)
    })

    it('est déterministe', () => {
      expect(hashApiKey('test-key')).toBe(hashApiKey('test-key'))
    })

    it('produit des hash différents pour des clés différentes', () => {
      expect(hashApiKey('key-a')).not.toBe(hashApiKey('key-b'))
    })
  })

  describe('apiKeyPrefix', () => {
    it('retourne les 12 premiers caractères', () => {
      const prefix = apiKeyPrefix('flk_abc123def456ghi')
      expect(prefix).toBe('flk_abc123de')
      expect(prefix.length).toBe(12)
    })
  })

  describe('formatDate', () => {
    it('formate une date en français (jj/mm/aaaa)', () => {
      const date = new Date(2025, 0, 15)
      expect(formatDate(date)).toBe('15/01/2025')
    })

    it('accepte une chaîne ISO', () => {
      expect(formatDate('2025-06-01T00:00:00.000Z')).toBe('01/06/2025')
    })
  })

  describe('daysSinceDelivery', () => {
    const now    = new Date('2026-12-24T12:00:00Z')
    const recent = new Date('2026-12-22T09:15:00Z')
    const old    = new Date('2026-12-02T10:00:00Z')

    it.each<[string, Date | null, Date | null, number]>([
      ['livraison connue : comptés depuis la livraison', old, recent, 2],
      ['livraison inconnue : depuis la commande, comme avant', old, null, 22],
      ['commande inconnue : depuis la livraison', null, recent, 2],
      ['livraison avant la commande (importée) : le client ne perd aucun jour', recent, old, 2],
      ['aucune date : 0', null, null, 0],
      ['date un peu en avance (fuseau) : 0', null, new Date('2026-12-24T20:00:00Z'), 0],
      ['date nulle d’un système (1970) : une vraie date, pas une date absente', new Date(0), null, 20811],
    ])('%s', (_label, orderDate, deliveryDate, days) => {
      expect(daysSinceDelivery(orderDate, deliveryDate, now)).toBe(days)
    })
  })

  describe('computeAgeFromBirthDate', () => {
    // Date de référence figée : sinon le test change de résultat chaque année.
    const now = new Date('2026-08-10T12:00:00.000Z')

    it("calcule l'âge révolu quand l'anniversaire est passé", () => {
      expect(computeAgeFromBirthDate('1992-05-14', now)).toBe(34)
    })

    it("retire un an quand l'anniversaire n'est pas encore passé", () => {
      expect(computeAgeFromBirthDate('1992-11-20', now)).toBe(33)
    })

    it("compte l'année le jour même de l'anniversaire", () => {
      expect(computeAgeFromBirthDate('1992-08-10', now)).toBe(34)
    })

    it("ne la compte pas la veille de l'anniversaire", () => {
      expect(computeAgeFromBirthDate('1992-08-11', now)).toBe(33)
    })

    it('accepte un horodatage ISO complet et un objet Date', () => {
      expect(computeAgeFromBirthDate('1992-05-14T08:30:00.000Z', now)).toBe(34)
      expect(computeAgeFromBirthDate(new Date('1992-05-14'), now)).toBe(34)
    })

    it('rejette une date future', () => {
      expect(computeAgeFromBirthDate('2030-01-01', now)).toBeNull()
    })

    it('rejette un âge hors bornes plausibles', () => {
      expect(computeAgeFromBirthDate('1850-01-01', now)).toBeNull()
      // Né cette année → 0 an, sous MIN_CUSTOMER_AGE.
      expect(computeAgeFromBirthDate('2026-01-01', now)).toBeNull()
    })

    it('rejette une valeur non exploitable', () => {
      expect(computeAgeFromBirthDate('pas-une-date', now)).toBeNull()
      expect(computeAgeFromBirthDate('', now)).toBeNull()
      expect(computeAgeFromBirthDate('   ', now)).toBeNull()
      expect(computeAgeFromBirthDate(null, now)).toBeNull()
      expect(computeAgeFromBirthDate(undefined, now)).toBeNull()
      expect(computeAgeFromBirthDate(34, now)).toBeNull()
    })
  })
})
