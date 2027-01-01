#!/usr/bin/env node
// Vérification de la migration « plateformes partenaires » sur une base
// PostgreSQL TEMPORAIRE (jamais sur la base de DATABASE_URL).
//
//   node scripts/partners-db-check.mjs              crée la base, applique les migrations,
//                                                   vérifie les données, conserve la base
//   node scripts/partners-db-check.mjs --drop       idem, puis supprime la base
//   node scripts/partners-db-check.mjs --drop-only  supprime la base (si créée par ce script)
//   node scripts/partners-db-check.mjs --print-url  écrit l'URL de la base temporaire sur stdout
//                                                   (PowerShell : $env:PARTNERS_TEST_DATABASE_URL = node scripts/partners-db-check.mjs --print-url)
//   --allow-remote                                  accepte un serveur autre que localhost / 127.0.0.1 / ::1
//
// Sécurité : l'environnement est chargé en mode développement (jamais
// `.env.production*`) ; un serveur non local est refusé sans --allow-remote.
// Sur le serveur de DATABASE_URL, ce script n'exécute que
// `SELECT … FROM pg_database`, `CREATE DATABASE` et `DROP DATABASE` de la base
// `flowmerce_partners_check`. Toutes les migrations et données de test vont
// dans cette base temporaire. Aucun identifiant de connexion n'est affiché.

import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import pg from 'pg'
import {
  CHECK_DB,
  MARKER,
  buildCheckUrl as buildCheckUrlSafe,
  checkServerIsLocal,
  createMarkedDatabase,
  loadDatabaseUrl,
} from './partners-db-check-lib.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const PARTNER_MIGRATION = '20261205160000_partner_platforms'

const args = new Set(process.argv.slice(2))
const DROP_AFTER = args.has('--drop')
const DROP_ONLY = args.has('--drop-only')
const PRINT_URL = args.has('--print-url')
const ALLOW_REMOTE = args.has('--allow-remote')

// ── URL ──────────────────────────────────────────────────────────────────────

function loadEnv() {
  const { loadEnvConfig } = require('@next/env')
  // Mode développement : `.env.production*` n'est jamais lu.
  const raw = loadDatabaseUrl(ROOT, loadEnvConfig)
  if (!raw) fail('DATABASE_URL absent (.env.local).')
  return raw
}

function safeDescribe(u) {
  return `${u.hostname}:${u.port || '5432'}`
}

function buildCheckUrl(mainUrlRaw) {
  let built
  try {
    built = buildCheckUrlSafe(mainUrlRaw)
  } catch {
    fail('DATABASE_URL invalide : refus.')
  }
  if (!built.ok) fail(built.message)
  // Serveur local seulement, sauf --allow-remote (exit 2).
  const local = checkServerIsLocal(built.main, ALLOW_REMOTE)
  if (!local.ok) fail(local.message, 2)
  return { main: built.main, check: built.check }
}

function fail(msg, code = 1) {
  console.error(`FAIL  ${msg}`)
  process.exit(code)
}

/** Message lisible, y compris pour les AggregateError (connexion refusée sur ::1 et 127.0.0.1). */
function describeError(err) {
  if (err?.message) return err.message
  if (Array.isArray(err?.errors) && err.errors.length) {
    return err.errors.map((e) => e.code ?? e.message).join(', ')
  }
  return err?.code ?? String(err)
}

// ── Base temporaire ─────────────────────────────────────────────────────────

async function withClient(url, fn) {
  const client = new pg.Client({ connectionString: url.toString() })
  try {
    await client.connect()
  } catch (err) {
    fail(`BLOCKED : serveur PostgreSQL ${safeDescribe(url)} injoignable — ${describeError(err)}`, 3)
  }
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

async function databaseInfo(admin) {
  const { rows } = await admin.query(
    `SELECT d.datname, shobj_description(d.oid, 'pg_database') AS comment
       FROM pg_database d WHERE d.datname = $1`,
    [CHECK_DB],
  )
  return rows[0] ?? null
}

async function createDatabase(main) {
  // Création + marqueur atomiques : sans marqueur, la base créée est retirée.
  const result = await withClient(main, (admin) => createMarkedDatabase(admin, describeError))
  if (!result.ok) fail(result.message, result.exitCode)
  console.log(`OK    base ${CHECK_DB} créée`)
}

async function dropDatabase(main) {
  await withClient(main, async (admin) => {
    const existing = await databaseInfo(admin)
    if (!existing) {
      console.log(`OK    base ${CHECK_DB} absente, rien à supprimer`)
      return
    }
    if (existing.comment !== MARKER) {
      fail(`la base ${CHECK_DB} n'a pas été créée par ce script (marqueur absent) : non supprimée.`, 2)
    }
    await admin.query(`DROP DATABASE "${CHECK_DB}"`)
    console.log(`OK    base ${CHECK_DB} supprimée`)
  })
}

// ── Migrations ──────────────────────────────────────────────────────────────

function migrationDirs() {
  const dir = join(ROOT, 'prisma', 'migrations')
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'migration.sql')))
    .map((d) => d.name)
    .sort()
}

async function applyMigration(db, name) {
  const sql = readFileSync(join(ROOT, 'prisma', 'migrations', name, 'migration.sql'), 'utf8')
  await db.query('BEGIN')
  try {
    await db.query(sql)
    await db.query('COMMIT')
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {})
    throw new Error(`migration ${name} : ${describeError(err)}`)
  }
}

// ── Données témoins ─────────────────────────────────────────────────────────

const NOW = new Date('2026-11-01T10:00:00.000Z')

const FIXTURES = {
  User: {
    id:        'chk_user_1',
    email:     'vendeur.check@example.test',
    password:  '$2b$10$abcdefghijklmnopqrstuuJ0mF3o5Qe1H8c9D2zXyWvUtSrQpOnMa',
    name:      'Vendeur Témoin',
    role:      'VENDOR',
    createdAt: NOW,
    updatedAt: NOW,
  },
  Vendor: {
    id:               'chk_vendor_1',
    userId:           'chk_user_1',
    companyName:      'Boutique Témoin',
    phone:            '0555 12 34 56',
    address:          '12 rue Didouche Mourad, Alger',
    website:          'https://boutique.example.test',
    status:           'APPROVED',
    vendorCategories: ['mode', 'beaute'],
    createdAt:        NOW,
    updatedAt:        NOW,
  },
  ApiKey: {
    id:         'chk_key_1',
    vendorId:   'chk_vendor_1',
    name:       'Clé manuelle',
    key:        'a'.repeat(64),
    keyPrefix:  'flw_abcdefgh',
    isActive:   true,
    createdAt:  NOW,
  },
  Claim: {
    id:            'chk_claim_1',
    vendorId:      'chk_vendor_1',
    apiKeyId:      'chk_key_1',
    orderId:       'CMD-0001',
    customerName:  'Client Témoin',
    customerEmail: 'client@example.test',
    customerPhone: '0661 00 00 00',
    type:          'REFUND',
    description:   'Article endommagé',
    status:        'PENDING',
    productName:   'Sac',
    createdAt:     NOW,
    updatedAt:     NOW,
  },
}

/** Colonnes ajoutées depuis la migration partenaire et leur valeur attendue sur les lignes existantes. */
const NEW_COLUMNS = {
  User: {
    createdViaPartnerAppId:     null,
    passwordSetupCodeHash:      null,
    passwordSetupCodeExpiresAt: null,
    passwordSetupCodeAttempts:  0,
  },
  ApiKey: { partnerAppId: null },
  Claim:  { deliveryDate: null, dataTrainingConsentAt: null, fraudRecordId: null },
}

async function insertFixtures(db) {
  for (const [table, row] of Object.entries(FIXTURES)) {
    const cols = Object.keys(row)
    const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')})
                 VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`
    await db.query(sql, cols.map((c) => row[c]))
  }
}

async function snapshot(db) {
  const rows = {}
  for (const [table, row] of Object.entries(FIXTURES)) {
    const r = await db.query(`SELECT * FROM "${table}" WHERE id = $1`, [row.id])
    rows[table] = r.rows[0] ?? null
  }
  return rows
}

async function tableCounts(db) {
  const { rows } = await db.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  )
  const counts = {}
  for (const { table_name } of rows) {
    const r = await db.query(`SELECT count(*)::int AS n FROM "${table_name}"`)
    counts[table_name] = r.rows[0].n
  }
  return counts
}

async function nullability(db, table, column) {
  const { rows } = await db.query(
    `SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column],
  )
  return rows[0]?.is_nullable ?? null
}

function norm(v) {
  return v instanceof Date ? v.toISOString() : v
}

// ── Vérification ────────────────────────────────────────────────────────────

async function runCheck(checkUrl) {
  const failures = []
  const check = (ok, msg) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`)
    if (!ok) failures.push(msg)
  }

  await withClient(checkUrl, async (db) => {
    const all = migrationDirs()
    if (!all.includes(PARTNER_MIGRATION)) throw new Error(`migration ${PARTNER_MIGRATION} introuvable`)
    // Ordre chronologique : les migrations antérieures, puis la migration
    // partenaire contrôlée, puis celles qui en dépendent (appliquées après la
    // vérification, pour contrôler aussi le schéma final).
    const before = all.filter((m) => m < PARTNER_MIGRATION)
    const after = all.filter((m) => m > PARTNER_MIGRATION)
    for (const name of before) await applyMigration(db, name)
    console.log(`OK    ${before.length} migrations antérieures appliquées (dernière : ${before.at(-1)})`)

    await insertFixtures(db)
    const snapBefore = await snapshot(db)
    const countsBefore = await tableCounts(db)
    for (const [table, row] of Object.entries(FIXTURES)) {
      for (const [col, val] of Object.entries(row)) {
        if (!isDeepStrictEqual(norm(snapBefore[table]?.[col]), norm(val))) {
          throw new Error(`témoin ${table}.${col} mal inséré avant migration`)
        }
      }
    }
    console.log(`OK    témoins insérés : ${Object.keys(FIXTURES).join(', ')}`)

    await applyMigration(db, PARTNER_MIGRATION)
    console.log(`OK    migration ${PARTNER_MIGRATION} appliquée`)
    for (const name of after) await applyMigration(db, name)
    if (after.length > 0) console.log(`OK    ${after.length} migration(s) postérieure(s) appliquée(s) : ${after.join(', ')}`)

    const snapAfter = await snapshot(db)
    const countsAfter = await tableCounts(db)

    // 1. Aucune ligne perdue, dans aucune table préexistante.
    const lost = Object.entries(countsBefore).filter(([t, n]) => countsAfter[t] !== n)
    check(lost.length === 0, `nombre de lignes inchangé dans les ${Object.keys(countsBefore).length} tables préexistantes`
      + (lost.length ? ` (écarts : ${lost.map(([t]) => t).join(', ')})` : ''))

    // 2. Chaque colonne de chaque ligne témoin identique (y compris celles non fournies : défauts).
    for (const table of Object.keys(FIXTURES)) {
      const b = snapBefore[table]
      const a = snapAfter[table]
      if (!a) { check(false, `${table} : ligne témoin disparue`); continue }
      const changed = Object.keys(b).filter((c) => !isDeepStrictEqual(norm(a[c]), norm(b[c])))
      check(changed.length === 0, `${table} : ${Object.keys(b).length} colonnes identiques`
        + (changed.length ? ` (modifiées : ${changed.join(', ')})` : ''))

      // 3. Nouvelles colonnes : nulles (ou leur défaut) sur la ligne existante.
      const added = Object.keys(a).filter((c) => !(c in b))
      const expected = NEW_COLUMNS[table] ?? {}
      check(isDeepStrictEqual([...added].sort(), Object.keys(expected).sort()),
        `${table} : nouvelles colonnes = [${added.join(', ')}]`)
      for (const c of added) {
        check(a[c] === expected[c], `${table}.${c} = ${JSON.stringify(expected[c])} sur la ligne existante`)
      }
    }

    // 4. password et address conservés, non nuls.
    check(snapAfter.User?.password === FIXTURES.User.password, 'User.password conservé (non nul)')
    check(snapAfter.Vendor?.address === FIXTURES.Vendor.address, 'Vendor.address conservé (non nul)')

    // 5. Les deux colonnes deviennent facultatives (et seulement elles changent de nullabilité ici).
    check(await nullability(db, 'User', 'password') === 'YES', 'User.password désormais nullable')
    check(await nullability(db, 'Vendor', 'address') === 'YES', 'Vendor.address désormais nullable')
  })

  return failures
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const { main: mainUrl, check: checkUrl } = buildCheckUrl(loadEnv())

  if (PRINT_URL) {
    process.stdout.write(checkUrl.toString())
    return
  }

  console.log(`Serveur : ${safeDescribe(mainUrl)} — base temporaire : ${CHECK_DB}`)

  if (DROP_ONLY) {
    await dropDatabase(mainUrl)
    return
  }

  await createDatabase(mainUrl)
  let failures
  try {
    failures = await runCheck(checkUrl)
  } catch (err) {
    console.error(`FAIL  ${describeError(err)}`)
    failures = [describeError(err)]
  }

  if (DROP_AFTER) await dropDatabase(mainUrl)
  else console.log(`Base ${CHECK_DB} conservée (suppression : --drop-only).`)

  if (failures.length) {
    console.log(`\nRÉSULTAT : FAIL (${failures.length} échec(s))`)
    process.exit(1)
  }
  console.log('\nRÉSULTAT : PASS')
}

main().catch((err) => {
  console.error(`FAIL  ${describeError(err)}`)
  process.exit(1)
})
