// scripts/youcan-local/guard.mjs — garde-fous de l'environnement local YouCan
//
// Logique pure, sans effet de bord : aucune lecture de fichier, aucun accès
// réseau, aucune sortie console. Utilisée par le lanceur (run.mjs) et par le
// seed (seed.ts), testée dans __tests__/scripts/youcan-local-guard.test.ts.
//
// Règle : aucune fonction ne renvoie la valeur d'une variable. Les résumés et
// les messages d'erreur ne contiennent que des noms de variables, des hôtes,
// des ports et des noms de base : jamais d'utilisateur, de mot de passe ni de
// secret.

import dotenv from 'dotenv'

/** Seuls hôtes acceptés, comparés exactement (après mise en minuscules). */
export const LOCAL_HOSTS = ['localhost', '127.0.0.1']

/** Variables de base de données : PostgreSQL local obligatoire. */
export const DB_URL_VARS = ['DATABASE_URL', 'DIRECT_URL']

/** Variables d'adresse HTTP : présentes et d'hôte local. */
export const LOCAL_HTTP_VARS = ['SUPABASE_URL', 'ML_API_URL', 'NEXT_PUBLIC_BASE_URL']

/** Préfixes des variables d'envoi (notifications) : vides ou absentes. */
export const SILENT_PREFIXES = ['TELEGRAM_', 'WHATSAPP_', 'SMTP_', 'GMAIL_']

/** Variables d'envoi nommées exactement : vides ou absentes. */
export const SILENT_EXACT = ['MAIL_FROM']

// Paramètres de requête que node-postgres (et Prisma) utilisent pour remplacer
// l'hôte de l'URL : « …@localhost/db?host=x.neon.tech » viserait Neon.
const HOST_OVERRIDE_PARAMS = ['host', 'hostaddr']

/**
 * @param {string} hostname
 * @returns {boolean}
 */
export function isLocalHost(hostname) {
  return LOCAL_HOSTS.includes(String(hostname).toLowerCase())
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === ''
}

/**
 * @typedef {object} DbUrlDescription
 * @property {boolean} ok        true si l'URL est PostgreSQL et locale
 * @property {string} [host]     hôte (jamais l'utilisateur ni le mot de passe)
 * @property {string} [port]     port (5432 par défaut)
 * @property {string} [database] nom de la base
 * @property {string} [error]    raison du refus, en français
 */

/**
 * Analyse une URL PostgreSQL et dit si elle vise une base locale.
 * Ne renvoie jamais l'utilisateur ni le mot de passe.
 *
 * @param {string | undefined | null} url
 * @returns {DbUrlDescription}
 */
export function describeDbUrl(url) {
  if (isBlank(url)) return { ok: false, error: 'adresse absente' }

  let u
  try {
    u = new URL(String(url).trim())
  } catch {
    return { ok: false, error: 'adresse illisible (pas une URL valide)' }
  }

  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    return { ok: false, error: `protocole « ${u.protocol} » refusé (postgres: ou postgresql: attendu)` }
  }

  const host = u.hostname.toLowerCase()
  const port = u.port || '5432'
  let database = ''
  try {
    database = decodeURIComponent(u.pathname.replace(/^\//, ''))
  } catch {
    database = '(illisible)'
  }

  if (host === '') {
    return { ok: false, port, database, error: 'hôte vide (socket ou adresse incomplète) : hôte explicite 127.0.0.1 ou localhost attendu' }
  }
  if (!isLocalHost(host)) {
    return { ok: false, host, port, database, error: `hôte « ${host} » non local (127.0.0.1 ou localhost attendu)` }
  }

  const override = [...u.searchParams.keys()].find((k) => HOST_OVERRIDE_PARAMS.includes(k.toLowerCase()))
  if (override) {
    return { ok: false, host, port, database, error: `paramètre « ${override} » refusé : il remplacerait l'hôte de l'adresse` }
  }

  return { ok: true, host, port, database }
}

/**
 * @typedef {object} HttpUrlDescription
 * @property {boolean} ok
 * @property {string} [host]
 * @property {string} [port]
 * @property {string} [error]
 */

/**
 * Analyse une adresse HTTP(S) et dit si son hôte est local.
 *
 * @param {string | undefined | null} url
 * @returns {HttpUrlDescription}
 */
export function describeHttpUrl(url) {
  if (isBlank(url)) return { ok: false, error: 'adresse absente' }

  let u
  try {
    u = new URL(String(url).trim())
  } catch {
    return { ok: false, error: 'adresse illisible (pas une URL valide)' }
  }

  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: `protocole « ${u.protocol} » refusé (http: ou https: attendu)` }
  }

  const host = u.hostname.toLowerCase()
  const port = u.port || (u.protocol === 'https:' ? '443' : '80')
  if (!isLocalHost(host)) {
    return { ok: false, host, port, error: `hôte « ${host} » non local (127.0.0.1 ou localhost attendu)` }
  }
  return { ok: true, host, port }
}

/**
 * Noms des variables d'un contenu de fichier .env, jamais leurs valeurs.
 *
 * Union de dotenv.parse et d'une lecture ligne à ligne volontairement large :
 * un nom en trop sera seulement neutralisé, un nom oublié laisserait passer
 * une valeur distante.
 *
 * @param {string} content
 * @returns {string[]}
 */
export function extractEnvKeys(content) {
  const text = String(content ?? '')
  const keys = new Set(Object.keys(dotenv.parse(text)))
  const lineRe = /^\s*(?:export\s+)?([\w.-]+)\s*(?:=|:)/
  for (const line of text.split(/\r?\n/)) {
    const m = lineRe.exec(line)
    if (m) keys.add(m[1])
  }
  return [...keys]
}

/**
 * Environnement de l'enfant : l'environnement hérité, chaque nom de
 * `foreignKeys` absent du fichier local forcé à '' (ni dotenv ni Next.js ne
 * remplacent une variable déjà définie, même vide), puis les valeurs locales,
 * qui gagnent toujours, y compris contre une variable héritée du shell.
 *
 * @param {{
 *   inherited?: Record<string, string | undefined>,
 *   localValues?: Record<string, string>,
 *   foreignKeys?: Iterable<string>,
 * }} params
 * @returns {Record<string, string | undefined>}
 */
export function buildChildEnv({ inherited = {}, localValues = {}, foreignKeys = [] }) {
  /** @type {Record<string, string | undefined>} */
  const env = { ...inherited }
  for (const key of foreignKeys) {
    if (!Object.prototype.hasOwnProperty.call(localValues, key)) env[key] = ''
  }
  Object.assign(env, localValues)
  return env
}

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isSilentVar(name) {
  return SILENT_EXACT.includes(name) || SILENT_PREFIXES.some((p) => name.startsWith(p))
}

/**
 * @typedef {object} EnvCheck
 * @property {boolean} ok
 * @property {string[]} errors   messages en français, sans aucune valeur
 * @property {string[]} summary  une ligne par contrôle réussi, sans aucun secret
 */

/**
 * Contrôle l'environnement FINAL de l'enfant, juste avant le lancement.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {EnvCheck}
 */
export function checkEnv(env) {
  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const summary = []

  for (const name of DB_URL_VARS) {
    const d = describeDbUrl(env[name])
    if (d.ok) {
      summary.push(`${name} → hôte ${d.host}, port ${d.port}, base ${d.database || '(par défaut)'}`)
    } else {
      errors.push(`${name} : ${d.error}`)
    }
  }

  for (const name of LOCAL_HTTP_VARS) {
    const d = describeHttpUrl(env[name])
    if (d.ok) {
      summary.push(`${name} → hôte ${d.host}, port ${d.port}`)
    } else {
      errors.push(`${name} : ${d.error}`)
    }
  }

  const ml = String(env.ML_ENABLED ?? '').trim().toLowerCase()
  if (ml === 'true') {
    errors.push('ML_ENABLED vaut "true" : le modèle ML doit rester coupé en local')
  } else {
    summary.push('ML_ENABLED → coupé')
  }

  const silentNames = Object.keys(env).filter(isSilentVar).sort()
  const filled = silentNames.filter((name) => !isBlank(env[name]))
  for (const name of filled) {
    errors.push(`${name} est renseignée : elle doit rester vide en local (aucun envoi Telegram, WhatsApp ou e-mail)`)
  }
  if (filled.length === 0) {
    summary.push(`Notifications (TELEGRAM_*, WHATSAPP_*, SMTP_*, GMAIL_*, MAIL_FROM) → ${silentNames.length} variable(s), toutes vides`)
  }

  return { ok: errors.length === 0, errors, summary }
}
