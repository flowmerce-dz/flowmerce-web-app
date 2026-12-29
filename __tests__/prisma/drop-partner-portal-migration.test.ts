import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const sql = readFileSync(
  path.resolve(__dirname, '../../prisma/migrations/20261230120000_drop_partner_portal_tables/migration.sql'),
  'utf8',
)
const statements = sql
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)

describe('migration drop_partner_portal_tables', () => {
  it('supprime seulement les 5 tables de l’espace partenaire et des candidatures', () => {
    const dropped = statements.filter((s) => /^DROP TABLE/i.test(s)).map((s) => s.match(/"([^"]+)"/)?.[1])
    expect(dropped.sort()).toEqual([
      'PartnerAccount', 'PartnerAccountInvite', 'PartnerApplication', 'PartnerPortalSession', 'PartnerSecretCode',
    ])
  })

  it('supprime seulement l’enum PartnerApplicationStatus et la colonne PartnerApp.contactEmail', () => {
    expect(statements.filter((s) => /^DROP TYPE/i.test(s))).toEqual(['DROP TYPE "PartnerApplicationStatus"'])
    expect(statements.filter((s) => /DROP COLUMN/i.test(s))).toEqual(['ALTER TABLE "PartnerApp" DROP COLUMN "contactEmail"'])
  })

  it('ne touche à rien d’autre : contraintes des tables supprimées seulement, PartnerAuditAction intact', () => {
    for (const s of statements.filter((s) => /DROP CONSTRAINT/i.test(s))) {
      expect(s).toMatch(/^ALTER TABLE "(PartnerApplication|PartnerAccount|PartnerAccountInvite|PartnerPortalSession|PartnerSecretCode)" DROP CONSTRAINT/)
    }
    expect(statements).toHaveLength(12)
    expect(statements.join(";")).not.toMatch(/PartnerAuditAction/)
    expect(statements.join(";")).not.toMatch(/\bDELETE\s+FROM\b|TRUNCATE|UPDATE\s+"/i)
  })
})
