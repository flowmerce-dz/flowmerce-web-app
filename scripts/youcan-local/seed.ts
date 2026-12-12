/* eslint-disable no-console */
// scripts/youcan-local/seed.ts — compte vendeur local pour l'intégration YouCan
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
// La clé brute est affichée une seule fois, et seule son empreinte SHA-256 est
// enregistrée. Ce script ne charge aucun fichier .env : son environnement vient
// du lanceur, et il refuse toute base qui n'est pas locale.

import { PrismaClient, ClaimType, Role, VendorStatus } from '@prisma/client'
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

async function main(): Promise<number> {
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

  console.log(`Base : hôte ${db.host}, port ${db.port}, base ${db.database}`)

  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

  try {
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
    const rawKey = generateApiKey()

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.upsert({
        where:  { email: SEED_EMAIL },
        create: { email: SEED_EMAIL, name: SEED_NAME, role: Role.VENDOR, password: passwordHash },
        update: { name: SEED_NAME, role: Role.VENDOR, password: passwordHash },
      })

      const vendor = await tx.vendor.upsert({
        where:  { userId: user.id },
        create: {
          userId:      user.id,
          companyName: SEED_COMPANY,
          phone:       SEED_PHONE,
          address:     SEED_ADDRESS,
          status:      VendorStatus.APPROVED,
        },
        update: {
          companyName: SEED_COMPANY,
          phone:       SEED_PHONE,
          address:     SEED_ADDRESS,
          status:      VendorStatus.APPROVED,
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
    })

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
    return 0
  } finally {
    await prisma.$disconnect()
    await pool.end()
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`Échec du seed : ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  },
)
