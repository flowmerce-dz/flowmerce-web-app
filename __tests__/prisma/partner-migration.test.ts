import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const sql = readFileSync(
  path.resolve(__dirname, '../../prisma/migrations/20261205160000_partner_platforms/migration.sql'),
  'utf8',
)

const TABLES = [
  'PartnerApp',
  'PartnerApplication',
  'PartnerConnectRequest',
  'PartnerAuthCode',
  'PartnerLoginTicket',
  'PartnerLink',
  'PartnerAuditEvent',
  'PartnerAccount',
  'PartnerAccountInvite',
  'PartnerPortalSession',
  'PartnerSecretCode',
]

describe('migration partner_platforms', () => {
  it('ne supprime ni ne vide aucune donnée existante', () => {
    expect(sql).not.toMatch(/DROP TABLE/i)
    expect(sql).not.toMatch(/DROP COLUMN/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
    expect(sql).not.toMatch(/TRUNCATE/i)
  })

  it('rend User.password et Vendor.address facultatifs', () => {
    expect(sql).toMatch(/ALTER TABLE "User"[^;]*ALTER COLUMN "password" DROP NOT NULL/)
    expect(sql).toContain('ALTER TABLE "Vendor" ALTER COLUMN "address" DROP NOT NULL')
  })

  it('ajoute les colonnes du code de définition du mot de passe (strictement additif)', () => {
    expect(sql).toMatch(/ALTER TABLE "User"[^;]*ADD COLUMN\s+"passwordSetupCodeHash" TEXT/)
    expect(sql).toMatch(/ALTER TABLE "User"[^;]*ADD COLUMN\s+"passwordSetupCodeExpiresAt" TIMESTAMP\(3\)/)
    expect(sql).toMatch(/ALTER TABLE "User"[^;]*ADD COLUMN\s+"passwordSetupCodeAttempts" INTEGER NOT NULL DEFAULT 0/)
  })

  it.each(TABLES)('crée la table %s, protégée par RLS (pas d’accès PostgREST)', (table) => {
    expect(sql).toContain(`CREATE TABLE "${table}"`)
    expect(sql).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`)
  })

  it.each([
    'PartnerLink_partnerAppId_vendorId_key',
    'PartnerLink_partnerAppId_externalVendorId_key',
    'PartnerLink_apiKeyId_key',
    'PartnerApp_clientId_key',
  ])('crée l\'index unique %s', (idx) => {
    expect(sql).toContain(`CREATE UNIQUE INDEX "${idx}"`)
  })
})
