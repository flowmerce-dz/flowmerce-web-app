/* eslint-disable no-console */
// scripts/youcan-local/seed.ts — comptes locaux pour l'intégration YouCan
//
// Lancement, toujours par le lanceur (jamais directement) :
//   node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts
//
// Crée ou remet à jour, dans une seule transaction :
//   - l'utilisateur vendeur.local@flowmerce.test (rôle VENDOR), dont le mot de
//     passe est LOCAL_SEED_VENDOR_PASSWORD de .env.youcan.local ;
//   - son vendeur « Boutique locale YouCan », statut APPROVED ;
//   - sa politique de retour (échange, remboursement, réparation). À la
//     création, le reste prend les valeurs par défaut (mode MANUAL…) ; à la
//     relance, seul acceptedTypes est réécrit, le reste n'est pas touché ;
//   - une nouvelle clé API « YouCan local (seed) ». Les clés actives du même
//     nom sont désactivées : relancer le seed donne une nouvelle clé.
//
// Option --vendeurs-test : dans la même transaction, deux vendeurs de plus,
// traités de la même façon (même mot de passe, même téléphone, politique de
// retour, rotation de la clé) :
//   - B : vendeur.b@flowmerce.test, « Boutique B (test) », APPROVED ;
//   - C : vendeur.attente@flowmerce.test, « Boutique C en attente (test) »,
//     PENDING.
// Ces comptes servent à se connecter sur la page d'autorisation Flowmerce
// (/connect/authorize) : A et B sont APPROVED, C est PENDING.
// Les trois clés s'affichent alors chacune sur une ligne « CLE_A=flk_… »,
// « CLE_B=… », « CLE_C=… », dans cet ordre. Sans l'option, rien ne change.
//
// Option --plateforme-youcan --env-app <chemin du .env de l'app YouCan>
// (étape 1, contrat partenaire ; se combine avec --vendeurs-test) : dans la
// même transaction, la plateforme partenaire « YouCan (local) », APPROVED, est
// créée ou remise à jour sous un identifiant fixe. Son client_id (fmc_…) est
// créé une fois puis conservé ; un nouveau client_secret (fms_…) est tiré à
// chaque exécution et seule son empreinte est enregistrée. Après la
// transaction, le .env de l'app reçoit FLOWMERCE_BASE_URL, FLOWMERCE_CLIENT_ID,
// FLOWMERCE_CLIENT_SECRET et FLOWMERCE_REDIRECT_URI ; FLOWMERCE_API_URL (ancien
// nom) en est retiré, les autres lignes restent intactes. FLOWMERCE_BASE_URL
// reprend NEXT_PUBLIC_BASE_URL (fournie par le lanceur) quand c'est une adresse
// http://localhost:<port> ou http://127.0.0.1:<port>, sinon
// http://localhost:3001. Le chemin doit exister, s'appeler .env, être hors de
// ce dépôt et ignoré par git dans son propre dépôt : sinon rien n'est écrit, ni
// en base ni dans le fichier. Si l'écriture du fichier échoue après la
// transaction (EPERM sous Windows…), le seed le dit et sort en erreur : la base
// a déjà reçu le nouveau secret, il faut relancer le seed. Le secret n'est
// jamais affiché.
//
// La clé brute est affichée une seule fois, et seule son empreinte SHA-256 est
// enregistrée. Ce script ne charge aucun fichier .env : son environnement vient
// du lanceur, et il refuse toute base qui n'est pas locale.

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PrismaClient, ClaimType, PartnerAppStatus, Role, VendorStatus } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import bcrypt from 'bcryptjs'
import { describeDbUrl } from './guard.mjs'
import { generateApiKey, hashApiKey, apiKeyPrefix } from '../../lib/utils'

// Même valeur que BCRYPT_ROUNDS dans lib/services/vendor-account.ts. Elle est
// recopiée plutôt qu'importée : ce module charge lib/prisma.ts et lib/env.ts,
// et jiti ne résout pas l'alias « @/ » qu'il utilise. Si les deux valeurs
// divergeaient un jour, la connexion fonctionnerait quand même :
// bcrypt.compare lit le coût dans le hash lui-même.
const BCRYPT_ROUNDS = 12

const SEED_EMAIL    = 'vendeur.local@flowmerce.test'
const SEED_NAME     = 'Vendeur local'
const SEED_COMPANY  = 'Boutique locale YouCan'
const SEED_PHONE    = '+213000000000' // factice, ne ressemble à aucun mobile réel
const SEED_ADDRESS  = 'Alger, Algérie'
const SEED_KEY_NAME = 'YouCan local (seed)'
const ACCEPTED_TYPES = [ClaimType.EXCHANGE, ClaimType.REFUND, ClaimType.REPAIR]

const TEST_VENDORS_FLAG = '--vendeurs-test'
const PARTNER_FLAG      = '--plateforme-youcan'
const ENV_APP_FLAG      = '--env-app'

// Plateforme partenaire locale (option --plateforme-youcan). Identifiant fixe :
// relancer le seed met à jour la même PartnerApp.
export const LOCAL_PARTNER_ID       = 'youcan-local-partner'
export const LOCAL_PARTNER_NAME     = 'YouCan (local)'
export const LOCAL_PARTNER_EMAIL    = 'partenaire.youcan@flowmerce.test'
export const LOCAL_PARTNER_REDIRECT = 'http://localhost:3000/flowmerce/callback'
/** Adresse de Flowmerce local par défaut, quand NEXT_PUBLIC_BASE_URL ne convient pas. */
export const LOCAL_FLOWMERCE_URL    = 'http://localhost:3001'

const LOCAL_FLOWMERCE_HOSTS = ['localhost', '127.0.0.1']

/**
 * FLOWMERCE_BASE_URL écrite dans le .env de l'app : l'origine de
 * NEXT_PUBLIC_BASE_URL (fournie par le lanceur depuis .env.youcan.local) si
 * c'est exactement http://localhost:<port> ou http://127.0.0.1:<port>, avec ou
 * sans « / » final. Toute autre valeur (absente, https, autre hôte, chemin,
 * query, identifiants, espaces, port absent) donne LOCAL_FLOWMERCE_URL.
 */
export function localFlowmerceUrl(raw: unknown): string {
  if (typeof raw !== 'string') return LOCAL_FLOWMERCE_URL
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return LOCAL_FLOWMERCE_URL
  }
  if (url.protocol !== 'http:' || !LOCAL_FLOWMERCE_HOSTS.includes(url.hostname) || url.port === '') {
    return LOCAL_FLOWMERCE_URL
  }
  // Origine nue seulement : identifiants, chemin, query, fragment ou espaces sont refusés.
  const exact = raw.toLowerCase()
  if (exact !== url.origin && exact !== `${url.origin}/`) return LOCAL_FLOWMERCE_URL
  return url.origin
}

/** Variables retirées du .env de l'app : FLOWMERCE_API_URL est l'ancien nom de FLOWMERCE_BASE_URL. */
export const APP_ENV_OBSOLETE_KEYS: readonly string[] = ['FLOWMERCE_API_URL']

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// ── Identifiants partenaire ─────────────────────────────────────────────────
// Recopiés de lib/partners/crypto.ts (generateToken et hashToken) : ce module
// importe « @/lib/utils », que jiti ne résout pas. hashToken y renvoie à
// hashApiKey de lib/utils, importé ici en chemin relatif.
// __tests__/scripts/youcan-local-seed.test.ts vérifie que les résultats sont
// égaux à ceux du code partenaire.

// client_id : 16 octets ; client_secret : 32 octets (comme lib/partners/crypto.ts).
const PARTNER_TOKEN_BYTES = { fmc: 16, fms: 32 } as const

export function generatePartnerToken(prefix: keyof typeof PARTNER_TOKEN_BYTES): string {
  return `${prefix}_${randomBytes(PARTNER_TOKEN_BYTES[prefix]).toString('base64url')}`
}

export function hashPartnerToken(raw: string): string {
  return hashApiKey(raw)
}

// ── Options ─────────────────────────────────────────────────────────────────

export type SeedArgs =
  | { ok: true; testVendors: boolean; envApp: string | null }
  | { ok: false; error: string }

/**
 * Lit les options. --plateforme-youcan et --env-app <chemin> vont ensemble ;
 * les autres arguments sont ignorés, comme avant.
 */
export function parseSeedArgs(argv: readonly string[]): SeedArgs {
  const testVendors = argv.includes(TEST_VENDORS_FLAG)
  const partner = argv.includes(PARTNER_FLAG)
  const at = argv.indexOf(ENV_APP_FLAG)
  let envApp: string | null = null
  if (at !== -1) {
    const value = argv[at + 1]
    if (value === undefined || value === '' || value.startsWith('--')) {
      return { ok: false, error: `${ENV_APP_FLAG} attend le chemin du fichier .env de l'app YouCan.` }
    }
    envApp = value
  }
  if (partner && envApp === null) {
    return { ok: false, error: `${PARTNER_FLAG} demande ${ENV_APP_FLAG} <chemin du .env de l'app YouCan>.` }
  }
  if (!partner && envApp !== null) {
    return { ok: false, error: `${ENV_APP_FLAG} ne sert qu'avec ${PARTNER_FLAG}.` }
  }
  return { ok: true, testVendors, envApp }
}

// ── .env de l'app YouCan ─────────────────────────────────────────────────────

/**
 * Vérifie le fichier cible avant toute écriture : il existe, c'est un fichier
 * (pas un lien), il s'appelle .env, il est hors du dépôt Flowmerce et git
 * l'ignore dans son propre dépôt.
 */
export function checkAppEnvTarget(
  raw: string,
  repoRoot: string = REPO_ROOT,
): { ok: true; path: string } | { ok: false; error: string } {
  const target = path.resolve(raw)
  if (path.basename(target) !== '.env') {
    return { ok: false, error: `le fichier doit s'appeler .env (reçu : ${path.basename(target)}).` }
  }
  if (!existsSync(target)) return { ok: false, error: `fichier introuvable : ${target}` }
  if (!lstatSync(target).isFile()) return { ok: false, error: `ce n'est pas un fichier ordinaire : ${target}` }
  const fromRepo = path.relative(path.resolve(repoRoot), target)
  if (fromRepo === '' || (!fromRepo.startsWith('..') && !path.isAbsolute(fromRepo))) {
    return { ok: false, error: `ce fichier est dans le dépôt Flowmerce, pas dans celui de l'app YouCan : ${target}` }
  }
  // git check-ignore : 0 = ignoré, 1 = pas ignoré (ou suivi), 128 = pas un dépôt git.
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', '.env'], {
    cwd: path.dirname(target),
    stdio: 'ignore',
  })
  if (ignored.status === 1) return { ok: false, error: `git n'ignore pas ce fichier dans son dépôt : ${target}` }
  if (ignored.status !== 0) {
    return { ok: false, error: `impossible de vérifier avec git que ce fichier est ignoré (pas un dépôt git ?) : ${target}` }
  }
  return { ok: true, path: target }
}

const ENV_KEY_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/
const SAFE_ENV_VALUE = /^[A-Za-z0-9_\-.:/]+$/

/**
 * Met à jour le contenu d'un fichier .env : chaque clé de `values` remplace la
 * ligne existante (les doublons sont retirés) ou est ajoutée à la fin ; les
 * clés de `removeKeys` sont retirées. Toutes les autres lignes, commentaires
 * compris, et les fins de ligne (LF ou CRLF) restent intactes.
 */
export function updateAppEnvContent(
  content: string,
  values: Readonly<Record<string, string>>,
  removeKeys: readonly string[] = APP_ENV_OBSOLETE_KEYS,
): string {
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Nom de variable invalide : ${key}`)
    if (!SAFE_ENV_VALUE.test(value)) throw new Error(`Valeur refusée pour ${key} (caractère non autorisé).`)
  }

  const lines: { text: string; eol: string }[] = []
  const eolPattern = /\r\n|\n|\r/g
  let start = 0
  while (start < content.length) {
    eolPattern.lastIndex = start
    const m = eolPattern.exec(content)
    if (!m) {
      lines.push({ text: content.slice(start), eol: '' })
      break
    }
    lines.push({ text: content.slice(start, m.index), eol: m[0] })
    start = m.index + m[0].length
  }

  const written = new Set<string>()
  const out: { text: string; eol: string }[] = []
  for (const line of lines) {
    const key = ENV_KEY_LINE.exec(line.text)?.[1]
    if (key !== undefined && removeKeys.includes(key)) continue
    if (key !== undefined && Object.prototype.hasOwnProperty.call(values, key)) {
      if (written.has(key)) continue
      out.push({ text: `${key}=${values[key]}`, eol: line.eol })
      written.add(key)
      continue
    }
    out.push(line)
  }

  const missing = Object.keys(values).filter((key) => !written.has(key))
  if (missing.length > 0) {
    const eol = content.includes('\r\n') ? '\r\n' : '\n'
    const last = out[out.length - 1]
    if (last && last.eol === '') last.eol = eol
    for (const key of missing) out.push({ text: `${key}=${values[key]}`, eol })
  }

  return out.map((line) => line.text + line.eol).join('')
}

export type AppEnvFiles = {
  read:  (file: string) => string
  write: (file: string, content: string) => void
}

const NODE_FILES: AppEnvFiles = {
  read:  (file) => readFileSync(file, 'utf8'),
  write: (file, content) => writeFileSync(file, content, 'utf8'),
}

/**
 * Écrit les valeurs dans le .env de l'app, APRÈS la transaction : relu juste
 * avant l'écriture. En cas d'échec (EPERM sous Windows, fichier verrouillé ou
 * supprimé…), le message dit que la base a déjà reçu un nouveau secret et qu'il
 * faut relancer le seed. Il ne cite que le code de l'erreur et le chemin :
 * jamais une valeur, ni le message brut de l'erreur.
 */
export function writeAppEnv(
  file: string,
  values: Readonly<Record<string, string>>,
  files: AppEnvFiles = NODE_FILES,
): { ok: true } | { ok: false; error: string } {
  try {
    files.write(file, updateAppEnvContent(files.read(file), values))
    return { ok: true }
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    const reason = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'erreur inconnue'
    return {
      ok: false,
      error: [
        `le .env de l'app n'a pas pu être écrit (${reason}) : ${file}`,
        `La base a déjà reçu un nouveau secret pour « ${LOCAL_PARTNER_NAME} » : l'ancien secret du .env ne fonctionne plus (401 invalid_client).`,
        'Fermez ce qui garde ce fichier ouvert (éditeur, youcan app dev), puis relancez le seed : il tirera un nouveau secret et de nouvelles clés, et réécrira le fichier.',
      ].join('\n'),
    }
  }
}

// ── Base ─────────────────────────────────────────────────────────────────────

type SeedVendor = {
  label:   'A' | 'B' | 'C'
  email:   string
  name:    string
  company: string
  status:  VendorStatus
}

const VENDOR_A: SeedVendor = {
  label: 'A', email: SEED_EMAIL, name: SEED_NAME, company: SEED_COMPANY, status: VendorStatus.APPROVED,
}

// Option --vendeurs-test uniquement.
const TEST_VENDORS: SeedVendor[] = [
  {
    label: 'B', email: 'vendeur.b@flowmerce.test', name: 'Vendeur B (test)',
    company: 'Boutique B (test)', status: VendorStatus.APPROVED,
  },
  {
    label: 'C', email: 'vendeur.attente@flowmerce.test', name: 'Vendeur C en attente (test)',
    company: 'Boutique C en attente (test)', status: VendorStatus.PENDING,
  },
]

/** Utilisateur, vendeur, politique de retour et rotation de la clé d'un vendeur. */
async function seedVendor(
  tx: Prisma.TransactionClient,
  spec: SeedVendor,
  passwordHash: string,
  rawKey: string,
): Promise<{ status: VendorStatus; deactivated: number }> {
  const user = await tx.user.upsert({
    where:  { email: spec.email },
    create: { email: spec.email, name: spec.name, role: Role.VENDOR, password: passwordHash },
    update: { name: spec.name, role: Role.VENDOR, password: passwordHash },
  })

  const vendor = await tx.vendor.upsert({
    where:  { userId: user.id },
    create: {
      userId:      user.id,
      companyName: spec.company,
      phone:       SEED_PHONE,
      address:     SEED_ADDRESS,
      status:      spec.status,
    },
    update: {
      companyName: spec.company,
      phone:       SEED_PHONE,
      address:     SEED_ADDRESS,
      status:      spec.status,
    },
  })

  // À la création, le reste de la politique prend ses valeurs par défaut
  // (mode MANUAL…). À la relance, seul acceptedTypes est réécrit : les
  // réglages faits depuis le tableau de bord sont conservés.
  await tx.returnPolicy.upsert({
    where:  { vendorId: vendor.id },
    create: { vendorId: vendor.id, acceptedTypes: ACCEPTED_TYPES },
    update: { acceptedTypes: ACCEPTED_TYPES },
  })

  const deactivated = await tx.apiKey.updateMany({
    where: { vendorId: vendor.id, name: SEED_KEY_NAME, isActive: true },
    data:  { isActive: false },
  })

  await tx.apiKey.create({
    data: {
      vendorId:  vendor.id,
      name:      SEED_KEY_NAME,
      key:       hashApiKey(rawKey),
      keyPrefix: apiKeyPrefix(rawKey),
    },
  })

  return { status: vendor.status, deactivated: deactivated.count }
}

/**
 * Plateforme partenaire « YouCan (local) ». Le client_id est gardé s'il
 * existe ; le secret est remplacé (comme une génération depuis l'espace
 * partenaire, lib/partners/portal.ts).
 */
async function seedPartnerApp(
  tx: Prisma.TransactionClient,
  clientSecret: string,
): Promise<{ clientId: string; status: PartnerAppStatus; created: boolean }> {
  const existing = await tx.partnerApp.findUnique({ where: { id: LOCAL_PARTNER_ID }, select: { id: true } })
  const secretHash = hashPartnerToken(clientSecret)
  const fields = {
    name:         LOCAL_PARTNER_NAME,
    contactEmail: LOCAL_PARTNER_EMAIL,
    redirectUris: [LOCAL_PARTNER_REDIRECT],
    status:       PartnerAppStatus.APPROVED,
    secretHash,
    secretSetAt:  new Date(),
  }
  const partner = await tx.partnerApp.upsert({
    where:  { id: LOCAL_PARTNER_ID },
    create: { id: LOCAL_PARTNER_ID, clientId: generatePartnerToken('fmc'), ...fields },
    update: fields,
  })
  return { clientId: partner.clientId, status: partner.status, created: existing === null }
}

async function main(): Promise<number> {
  // jiti-cli retire le chemin du script de process.argv : les options
  // commencent à l'index 2.
  const args = parseSeedArgs(process.argv.slice(2))
  if (!args.ok) {
    console.error(`Refus : ${args.error}`)
    return 1
  }
  const withTestVendors = args.testVendors

  // 1. Garde-fous : base locale et mot de passe fourni par .env.youcan.local
  const db = describeDbUrl(process.env.DATABASE_URL)
  if (!db.ok) {
    console.error(`Refus : DATABASE_URL n'est pas une base locale (${db.error}).`)
    console.error('Lancez ce script par : node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts')
    return 1
  }
  const password = process.env.LOCAL_SEED_VENDOR_PASSWORD
  if (!password || password.trim() === '') {
    console.error('Refus : LOCAL_SEED_VENDOR_PASSWORD est absente ou vide (voir .env.youcan.local).')
    return 1
  }

  // 2. Fichier .env de l'app, vérifié avant toute écriture (base comprise)
  let appEnvPath: string | null = null
  if (args.envApp !== null) {
    const target = checkAppEnvTarget(args.envApp)
    if (!target.ok) {
      console.error(`Refus : ${target.error}`)
      console.error('Rien n\'a été écrit.')
      return 1
    }
    appEnvPath = target.path
  }

  console.log(`Base : hôte ${db.host}, port ${db.port}, base ${db.database}`)

  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

  try {
    const vendors = withTestVendors ? [VENDOR_A, ...TEST_VENDORS] : [VENDOR_A]
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
    const rawKeys = vendors.map(() => generateApiKey())
    const clientSecret = appEnvPath !== null ? generatePartnerToken('fms') : null

    const { results, partner } = await prisma.$transaction(async (tx) => {
      const out: { status: VendorStatus; deactivated: number }[] = []
      for (const [i, spec] of vendors.entries()) {
        out.push(await seedVendor(tx, spec, passwordHash, rawKeys[i]))
      }
      const app = clientSecret !== null ? await seedPartnerApp(tx, clientSecret) : null
      return { results: out, partner: app }
    })

    // 3. .env de l'app, après la transaction : relu juste avant l'écriture
    const baseUrl = localFlowmerceUrl(process.env.NEXT_PUBLIC_BASE_URL)
    if (appEnvPath !== null && clientSecret !== null && partner !== null) {
      const written = writeAppEnv(appEnvPath, {
        FLOWMERCE_BASE_URL:      baseUrl,
        FLOWMERCE_CLIENT_ID:     partner.clientId,
        FLOWMERCE_CLIENT_SECRET: clientSecret,
        FLOWMERCE_REDIRECT_URI:  LOCAL_PARTNER_REDIRECT,
      })
      if (!written.ok) {
        console.error(`Échec : ${written.error}`)
        return 1
      }
    }

    if (!withTestVendors) {
      const [result] = results
      const [rawKey] = rawKeys
      console.log('')
      console.log('Compte vendeur local prêt.')
      console.log(`  E-mail de connexion : ${SEED_EMAIL}`)
      console.log('  Mot de passe        : variable LOCAL_SEED_VENDOR_PASSWORD de .env.youcan.local')
      console.log(`  Statut du vendeur   : ${result.status}`)
      console.log(`  Clés désactivées    : ${result.deactivated}`)
      console.log('')
      console.log('┌─ Clé API « YouCan local (seed) » : affichée une seule fois, non enregistrée ─')
      console.log(`│ ${rawKey}`)
      console.log('└──────────────────────────────────────────────────────────────────────────────')
      console.log(`  Préfixe : ${apiKeyPrefix(rawKey)}`)
    } else {
      console.log('')
      console.log(`Comptes vendeurs locaux prêts (option ${TEST_VENDORS_FLAG}).`)
      console.log('  Mot de passe des trois comptes : variable LOCAL_SEED_VENDOR_PASSWORD de .env.youcan.local')
      console.log('')
      vendors.forEach((spec, i) => {
        console.log(`  Vendeur ${spec.label} : ${spec.email}`)
        console.log(`    Boutique ${spec.company}, statut ${results[i].status}, clés désactivées : ${results[i].deactivated}`)
      })
      console.log('')
      console.log('  Ces comptes servent à se connecter sur la page d\'autorisation Flowmerce')
      console.log('  (/connect/authorize) : A et B sont APPROVED, C est PENDING.')
      console.log('')
      console.log('┌─ Clés API « YouCan local (seed) » : affichées une seule fois, non enregistrées ─')
      vendors.forEach((spec, i) => {
        console.log(`│ CLE_${spec.label}=${rawKeys[i]}   (vendeur ${spec.label}, ${spec.email}, ${results[i].status})`)
      })
      console.log('└──────────────────────────────────────────────────────────────────────────────')
      console.log(`  Préfixes : ${vendors.map((spec, i) => `${spec.label} ${apiKeyPrefix(rawKeys[i])}`).join(', ')}`)
    }

    if (partner !== null && appEnvPath !== null) {
      console.log('')
      console.log(`Plateforme partenaire « ${LOCAL_PARTNER_NAME} » ${partner.created ? 'créée' : 'remise à jour'} (option ${PARTNER_FLAG}).`)
      console.log(`  Statut        : ${partner.status}`)
      console.log(`  client_id     : ${partner.clientId}`)
      console.log(`  redirect_uri  : ${LOCAL_PARTNER_REDIRECT}`)
      console.log(`  Flowmerce     : ${baseUrl} (FLOWMERCE_BASE_URL)`)
      console.log(`  secret écrit dans ${appEnvPath}`)
      console.log('  Le secret change à chaque exécution et n\'est jamais affiché.')
      console.log('  Relancez « youcan app dev » pour que l\'app relise ce fichier.')
    }
    return 0
  } finally {
    await prisma.$disconnect()
    await pool.end()
  }
}

// Lancé par jiti-cli : main(). Importé (tests) : rien n'est lancé.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`Échec du seed : ${err instanceof Error ? err.message : String(err)}`)
      process.exit(1)
    },
  )
}
