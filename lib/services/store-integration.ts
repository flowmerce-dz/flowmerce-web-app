// lib/services/store-integration.ts — Flowmerce
//
// Liaison d'une boutique externe (YouCan pour l'instant) au compte Flowmerce
// désigné par une clé API. Le vendeur vient TOUJOURS de la clé
// (validateApiKey) : aucun identifiant de vendeur n'est lu dans la requête.
//
// Une boutique (platform, externalStoreId) n'a qu'une ligne StoreIntegration,
// jamais supprimée : la déliaison la passe à DISCONNECTED, et une nouvelle
// liaison, par n'importe quel vendeur, reprend cette même ligne.
//
//   linkStore      aucune ligne                → created   (201)
//                  ligne DISCONNECTED           → relinked  (201), réattribuée
//                  ligne ACTIVE, même vendeur   → refreshed (200), apiKeyId = clé utilisée
//                  ligne ACTIVE, autre vendeur  → conflict  (409), aucune écriture
//   getStoreLink   la ligne du vendeur, ACTIVE ou DISCONNECTED ; sinon null
//   unlinkStore    passe la ligne du vendeur à DISCONNECTED (déjà DISCONNECTED :
//                  rien ne change) ; not_linked si la ligne n'est pas la sienne
//
// Courses entre deux liaisons simultanées : les deux peuvent lire « aucune
// ligne » (la seconde création échoue en P2002 sur l'unicité), ou lire la même
// ligne (chaque mise à jour est conditionnée à l'état lu : celle qui arrive
// après l'autre ne touche aucune ligne). Dans les deux cas, la ligne est
// relue : autre vendeur → conflict (409), même vendeur → unchanged (200).

import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { Prisma, StoreIntegrationStatus } from '@prisma/client'
import type { IntegrationPlatform, StoreIntegration } from '@prisma/client'
import { prisma } from '@/lib/prisma'

// ─────────────────────────────────────────────────────────────
// Secret d'application
// ─────────────────────────────────────────────────────────────
// La clé flk_ désigne le vendeur, mais ne prouve pas que l'appel vient du
// serveur de l'app YouCan : sans ce secret, n'importe quel vendeur approuvé
// pourrait lier un slug qui n'est pas le sien. L'app envoie donc aussi
// l'en-tête x-flowmerce-app-secret, comparé à YOUCAN_APP_SECRET.

export const APP_SECRET_HEADER = 'x-flowmerce-app-secret'
const APP_SECRET_MIN_LENGTH = 32

export type AppSecretCheck =
  | { ok: true }
  /** YOUCAN_APP_SECRET absent, vide ou trop court : la route refuse tout. */
  | { ok: false; reason: 'not_configured' }
  | { ok: false; reason: 'missing_header' | 'mismatch' }

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest()

/**
 * Compare l'en-tête reçu au secret du serveur, en temps constant : les deux
 * valeurs sont d'abord réduites à leur SHA-256, de même longueur, puis
 * comparées par timingSafeEqual. Le secret est relu dans process.env à chaque
 * appel. Aucune des deux valeurs n'est renvoyée ni loguée.
 */
export function checkAppSecret(provided: string | null): AppSecretCheck {
  const expected = process.env.YOUCAN_APP_SECRET
  if (!expected || expected.length < APP_SECRET_MIN_LENGTH) return { ok: false, reason: 'not_configured' }
  if (provided === null) return { ok: false, reason: 'missing_header' }
  return timingSafeEqual(sha256(provided), sha256(expected)) ? { ok: true } : { ok: false, reason: 'mismatch' }
}

// ─────────────────────────────────────────────────────────────
// Validation des entrées
// ─────────────────────────────────────────────────────────────

const STORE_SLUG_PATTERN   = /^[a-z0-9][a-z0-9_-]{0,99}$/
const STORE_DOMAIN_PATTERN = /^[A-Za-z0-9.-]+$/

const STORE_SLUG_FORMAT =
  'storeSlug invalide : 1 à 100 caractères parmi a-z, 0-9, « - » et « _ », ' +
  'le premier étant une lettre minuscule ou un chiffre'

const storeSlugSchema = z
  .string({
    required_error:     'Champ obligatoire manquant : storeSlug',
    invalid_type_error: 'storeSlug doit être une chaîne de caractères',
  })
  .regex(STORE_SLUG_PATTERN, STORE_SLUG_FORMAT)

const storeNameSchema = z
  .string({ invalid_type_error: 'storeName doit être une chaîne de caractères ou null' })
  .trim()
  .min(1, 'storeName ne peut pas être vide')
  .max(200, 'storeName ne peut pas dépasser 200 caractères')
  .nullable()
  .optional()

const storeDomainSchema = z
  .string({ invalid_type_error: 'storeDomain doit être une chaîne de caractères ou null' })
  .min(1, 'storeDomain ne peut pas être vide')
  .max(253, 'storeDomain ne peut pas dépasser 253 caractères')
  .regex(STORE_DOMAIN_PATTERN, 'storeDomain invalide : seuls les lettres, les chiffres, « . » et « - » sont acceptés')
  .nullable()
  .optional()

/** Corps STRICT de POST : toute autre clé, vendorId compris, est refusée. */
export const linkBodySchema = z
  .object(
    { storeSlug: storeSlugSchema, storeName: storeNameSchema, storeDomain: storeDomainSchema },
    {
      required_error:     'Le corps de la requête doit être un objet JSON',
      invalid_type_error: 'Le corps de la requête doit être un objet JSON',
    },
  )
  .strict()

export type LinkBody = z.infer<typeof linkBodySchema>

export type Parsed<T> = { ok: true; data: T } | { ok: false; error: string }

function firstIssueMessage(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return 'Requête invalide'
  if (issue.code === z.ZodIssueCode.unrecognized_keys) {
    return issue.keys.length > 1
      ? `Champs non autorisés : ${issue.keys.join(', ')}`
      : `Champ non autorisé : ${issue.keys[0]}`
  }
  return issue.message
}

export function parseLinkBody(body: unknown): Parsed<LinkBody> {
  const parsed = linkBodySchema.safeParse(body)
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: firstIssueMessage(parsed.error) }
}

/** `storeSlug` de l'URL (GET, DELETE) ; `null` quand le paramètre est absent. */
export function parseStoreSlugQuery(value: string | null): Parsed<string> {
  if (value === null) return { ok: false, error: 'Paramètre obligatoire manquant : storeSlug' }
  const parsed = storeSlugSchema.safeParse(value)
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: firstIssueMessage(parsed.error) }
}

// ─────────────────────────────────────────────────────────────
// Représentation renvoyée à l'app (identique pour GET, POST et DELETE)
// ─────────────────────────────────────────────────────────────

export type IntegrationPayload = {
  integration: {
    platform:       IntegrationPlatform
    storeSlug:      string
    storeName:      string | null
    storeDomain:    string | null
    status:         StoreIntegrationStatus
    linkedAt:       string
    disconnectedAt: string | null
  }
  vendor: { companyName: string }
}

/** `companyName` est celui du vendeur de la clé, à qui appartient la ligne. */
export function toIntegrationPayload(row: StoreIntegration, companyName: string): IntegrationPayload {
  return {
    integration: {
      platform:       row.platform,
      storeSlug:      row.externalStoreId,
      storeName:      row.storeName,
      storeDomain:    row.storeDomain,
      status:         row.status,
      linkedAt:       row.linkedAt.toISOString(),
      disconnectedAt: row.disconnectedAt ? row.disconnectedAt.toISOString() : null,
    },
    vendor: { companyName },
  }
}

// ─────────────────────────────────────────────────────────────
// Liaison, lecture, déliaison
// ─────────────────────────────────────────────────────────────

function storeKey(platform: IntegrationPlatform, storeSlug: string) {
  return { platform_externalStoreId: { platform, externalStoreId: storeSlug } }
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
}

/** Relit une ligne qui vient d'être mise à jour dans la transaction. */
async function reread(tx: Prisma.TransactionClient, id: string): Promise<StoreIntegration> {
  const row = await tx.storeIntegration.findUnique({ where: { id } })
  if (!row) throw new Error(`StoreIntegration ${id} introuvable juste après sa mise à jour`)
  return row
}

export type LinkStoreInput = {
  platform:     IntegrationPlatform
  storeSlug:    string
  /** `undefined` : inchangé ; `null` : effacé. */
  storeName?:   string | null
  /** `undefined` : inchangé ; `null` : effacé. */
  storeDomain?: string | null
  /** Vendeur de la clé API, jamais une valeur de la requête. */
  vendorId:     string
  /** Clé API utilisée pour cette liaison. */
  apiKeyId:     string
}

export type LinkOutcome =
  | { kind: 'created';   integration: StoreIntegration }
  | { kind: 'relinked';  integration: StoreIntegration; previousVendorId: string }
  | { kind: 'refreshed'; integration: StoreIntegration }
  /** Course perdue contre une liaison du même vendeur : la ligne relue, sans écriture. */
  | { kind: 'unchanged'; integration: StoreIntegration }
  | { kind: 'conflict';  ownerVendorId: string; race: boolean }

/** Une liaison simultanée a écrit la ligne entre notre lecture et notre écriture. */
const LOST_RACE = Symbol('store-integration.lost-race')

/** Nom et domaine, seulement s'ils sont fournis (null compris). */
function storeDetails(input: LinkStoreInput) {
  return {
    ...(input.storeName   !== undefined ? { storeName:   input.storeName }   : {}),
    ...(input.storeDomain !== undefined ? { storeDomain: input.storeDomain } : {}),
  }
}

async function linkInTransaction(
  tx: Prisma.TransactionClient,
  input: LinkStoreInput,
  now: Date,
): Promise<LinkOutcome | typeof LOST_RACE> {
  const { platform, storeSlug, vendorId, apiKeyId } = input
  const details = storeDetails(input)
  const existing = await tx.storeIntegration.findUnique({ where: storeKey(platform, storeSlug) })

  if (!existing) {
    const integration = await tx.storeIntegration.create({
      data: {
        platform,
        externalStoreId: storeSlug,
        vendorId,
        apiKeyId,
        status:   StoreIntegrationStatus.ACTIVE,
        linkedAt: now,
        ...details,
      },
    })
    return { kind: 'created', integration }
  }

  // Décision 1a : une ligne DISCONNECTED est reprise, quel que soit son vendeur.
  if (existing.status === StoreIntegrationStatus.DISCONNECTED) {
    const { count } = await tx.storeIntegration.updateMany({
      where: { id: existing.id, status: StoreIntegrationStatus.DISCONNECTED },
      data: {
        vendorId,
        apiKeyId,
        status:         StoreIntegrationStatus.ACTIVE,
        linkedAt:       now,
        disconnectedAt: null,
        ...details,
      },
    })
    if (count === 0) return LOST_RACE
    return { kind: 'relinked', integration: await reread(tx, existing.id), previousVendorId: existing.vendorId }
  }

  if (existing.vendorId !== vendorId) {
    return { kind: 'conflict', ownerVendorId: existing.vendorId, race: false }
  }

  // Même vendeur, déjà ACTIVE : idempotent, linkedAt inchangé.
  const { count } = await tx.storeIntegration.updateMany({
    where: { id: existing.id, vendorId, status: StoreIntegrationStatus.ACTIVE },
    data:  { apiKeyId, ...details },
  })
  if (count === 0) return LOST_RACE
  return { kind: 'refreshed', integration: await reread(tx, existing.id) }
}

export async function linkStore(input: LinkStoreInput, now: Date = new Date()): Promise<LinkOutcome> {
  let result: LinkOutcome | typeof LOST_RACE
  try {
    result = await prisma.$transaction((tx) => linkInTransaction(tx, input, now))
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    result = LOST_RACE
  }
  if (result !== LOST_RACE) return result

  // Course perdue : la ligne relue tranche, sans nouvelle écriture.
  const current = await prisma.storeIntegration.findUnique({ where: storeKey(input.platform, input.storeSlug) })
  if (!current) throw new Error('StoreIntegration introuvable après une liaison simultanée')
  return current.vendorId === input.vendorId
    ? { kind: 'unchanged', integration: current }
    : { kind: 'conflict', ownerVendorId: current.vendorId, race: true }
}

/** La ligne de ce vendeur, ACTIVE ou DISCONNECTED ; null si elle n'existe pas ou n'est pas la sienne. */
export async function getStoreLink(
  platform: IntegrationPlatform,
  storeSlug: string,
  vendorId: string,
): Promise<StoreIntegration | null> {
  const row = await prisma.storeIntegration.findUnique({ where: storeKey(platform, storeSlug) })
  return row && row.vendorId === vendorId ? row : null
}

export type UnlinkOutcome =
  | { kind: 'disconnected'; integration: StoreIntegration }
  /** Déjà DISCONNECTED : rien n'est écrit, disconnectedAt est conservé. */
  | { kind: 'unchanged';    integration: StoreIntegration }
  | { kind: 'not_linked' }

/** Passe la ligne du vendeur à DISCONNECTED. La ligne n'est jamais supprimée. */
export async function unlinkStore(
  platform: IntegrationPlatform,
  storeSlug: string,
  vendorId: string,
  now: Date = new Date(),
): Promise<UnlinkOutcome> {
  return prisma.$transaction(async (tx): Promise<UnlinkOutcome> => {
    const row = await tx.storeIntegration.findUnique({ where: storeKey(platform, storeSlug) })
    if (!row || row.vendorId !== vendorId) return { kind: 'not_linked' }
    if (row.status === StoreIntegrationStatus.DISCONNECTED) return { kind: 'unchanged', integration: row }

    const { count } = await tx.storeIntegration.updateMany({
      where: { id: row.id, vendorId, status: StoreIntegrationStatus.ACTIVE },
      data:  { status: StoreIntegrationStatus.DISCONNECTED, disconnectedAt: now },
    })

    // count = 0 : une requête simultanée a changé la ligne entre-temps ; la
    // relecture dit si elle est encore à ce vendeur.
    const current = await tx.storeIntegration.findUnique({ where: { id: row.id } })
    if (!current || current.vendorId !== vendorId) return { kind: 'not_linked' }
    return count === 1 ? { kind: 'disconnected', integration: current } : { kind: 'unchanged', integration: current }
  })
}
