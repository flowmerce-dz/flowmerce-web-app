// lib/crypto/encryption.ts — Flowmerce
//
// Chiffrement symétrique des secrets stockés en base (identifiants API des
// intégrations tierces). STRICTEMENT SERVEUR : la clé vient de
// INTEGRATION_ENCRYPTION_KEY, que lib/env refuse de servir au navigateur.
//
// Algorithme : AES-256-GCM (node:crypto), IV aléatoire de 12 octets par
// chiffrement, tag d'authentification de 16 octets. Toute altération du texte
// chiffré, de l'IV, du tag ou du contexte fait échouer le déchiffrement.
//
// Format stocké (texte, une seule colonne) :
//   v1:<iv base64url>:<tag base64url>:<chiffré base64url>
// Le préfixe de version permet une rotation de clé ultérieure sans ambiguïté.
//
// `context` (données associées, AAD) : chaîne non secrète qui lie le texte
// chiffré à son propriétaire, par exemple `delivery:<vendorId>:<provider>`.
// Un texte chiffré recopié sur la ligne d'un autre marchand ne se déchiffre
// pas.
//
// Aucune fonction de ce module n'écrit de journal, et aucun message d'erreur
// ne contient le texte clair.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { env } from '@/lib/env'

const ALGORITHM = 'aes-256-gcm'
const VERSION   = 'v1'
const IV_BYTES  = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

/** Clé absente ou invalide : erreur de configuration, jamais une valeur par défaut. */
export class EncryptionKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EncryptionKeyError'
  }
}

/** Texte chiffré mal formé, altéré, ou chiffré avec une autre clé / un autre contexte. */
export class DecryptionError extends Error {
  constructor() {
    super('Déchiffrement impossible : donnée altérée, autre clé ou autre contexte.')
    this.name = 'DecryptionError'
  }
}

function assertServer(): void {
  if (typeof window !== 'undefined') {
    throw new Error('lib/crypto/encryption est réservé au serveur.')
  }
}

function loadKey(): Buffer {
  assertServer()
  const raw = env.INTEGRATION_ENCRYPTION_KEY
  if (!raw) {
    throw new EncryptionKeyError(
      'INTEGRATION_ENCRYPTION_KEY est absente : impossible de chiffrer ou déchiffrer les identifiants ' +
        "d'intégration. Générez une clé avec « openssl rand -base64 32 ».",
    )
  }
  const key = Buffer.from(raw, 'base64')
  if (key.length !== KEY_BYTES) {
    throw new EncryptionKeyError(`INTEGRATION_ENCRYPTION_KEY doit décoder vers ${KEY_BYTES} octets.`)
  }
  return key
}

/** Lève EncryptionKeyError si la clé n'est pas utilisable. À appeler avant tout appel externe coûteux. */
export function assertEncryptionKey(): void {
  loadKey()
}

export function encrypt(plaintext: string, context = ''): string {
  const key    = loadKey()
  const iv     = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
  cipher.setAAD(Buffer.from(context, 'utf8'))
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag  = cipher.getAuthTag()
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join(':')
}

export function decrypt(payload: string, context = ''): string {
  const key   = loadKey()
  const parts = payload.split(':')
  if (parts.length !== 4 || parts[0] !== VERSION) throw new DecryptionError()

  const iv   = Buffer.from(parts[1], 'base64url')
  const tag  = Buffer.from(parts[2], 'base64url')
  const data = Buffer.from(parts[3], 'base64url')
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new DecryptionError()

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
    decipher.setAAD(Buffer.from(context, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    throw new DecryptionError()
  }
}
