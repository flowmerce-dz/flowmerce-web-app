// scripts/youcan-local/guard.mjs — garde-fous de l'environnement local YouCan
//
// Logique pure, sans effet de bord : aucune lecture de fichier, aucun accès
// réseau, aucune sortie console. Utilisée par le lanceur (run.mjs) et par le
// seed (seed.ts), testée dans __tests__/scripts/youcan-local-guard.test.ts.
//
// Aucune dépendance npm : ce module, run.mjs et init-env.mjs doivent marcher
// dans un clone neuf, avant `npm ci`. Les fichiers .env sont lus avec
// util.parseEnv (Node.js 20.12+ ou 21.7+).
//
// Règle : aucune fonction ne renvoie la valeur d'une variable. Les résumés et
// les messages d'erreur ne contiennent que des noms de variables, des hôtes,
// des ports et des noms de base : jamais d'utilisateur, de mot de passe ni de
// secret.

import path from 'node:path'
import util from 'node:util'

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

// Paramètres de requête qui peuvent remplacer l'hôte de l'URL :
//   - host     : node-postgres (pg-connection-string) s'en sert pour remplacer
//                l'hôte, et Prisma pour désigner une socket ;
//                « …@localhost/db?host=x.neon.tech » viserait donc Neon ;
//   - hostaddr : ignoré par node-postgres, mais utilisé par libpq (psql…).
//                Refusé par prudence.
const HOST_OVERRIDE_PARAMS = ['host', 'hostaddr']

/**
 * Message affiché quand util.parseEnv manque (ajouté dans Node.js 20.12 et 21.7).
 * @returns {string}
 */
export function parseEnvMissingMessage() {
  return `Node.js 20.12+ (ou 21.7+) est requis : util.parseEnv est absent (version actuelle ${process.version}).`
}

/** @returns {boolean} */
export function hasParseEnv() {
  return typeof util.parseEnv === 'function'
}

/**
 * Lit le contenu d'un fichier .env avec util.parseEnv de Node.js.
 * @param {string} content
 * @returns {Record<string, string>}
 */
export function parseEnvContent(content) {
  if (!hasParseEnv()) {
    throw new Error(parseEnvMissingMessage())
  }
  return /** @type {Record<string, string>} */ ({ ...util.parseEnv(String(content ?? '')) })
}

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
 * Vrai si la chaîne contient un espace ou un caractère de contrôle, où que ce
 * soit. Le parseur d'URL les retire en silence : la valeur vérifiée ne serait
 * plus exactement celle que l'enfant reçoit.
 * @param {string} value
 * @returns {boolean}
 */
function hasSpaceOrControl(value) {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code <= 0x20 || code === 0x7f || /\s/u.test(ch)) return true
  }
  return false
}

const SPACE_ERROR = 'espace ou caractère de contrôle dans l\'adresse : elle est refusée telle quelle, sans nettoyage'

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
  const raw = String(url)
  if (hasSpaceOrControl(raw)) return { ok: false, error: SPACE_ERROR }

  let u
  try {
    u = new URL(raw)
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
    return { ok: false, host, port, database, error: `paramètre « ${override} » refusé : il peut remplacer l'hôte de l'adresse` }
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
  const raw = String(url)
  if (hasSpaceOrControl(raw)) return { ok: false, error: SPACE_ERROR }

  let u
  try {
    u = new URL(raw)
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

// ── Noms des variables d'un fichier .env ─────────────────────────────────────

// Lecture large, ligne à ligne : « NOM=… », « export NOM=… », « NOM: … ».
const KEY_LINE = /^\s*(?:export\s+)?([\w.-]+)\s*(?:=|:)/

// Début d'une valeur entre guillemets sur la ligne de la clé, avec le
// séparateur exact de dotenv (« = », ou « : » suivi d'un espace).
const QUOTED_OPEN = /^\s*(?:export\s+)?[\w.-]+(?:\s*=\s*|:\s+)(["'`])/

// Expression de dotenv (lib/main.js de dotenv 16 et 17, la même dans le
// dotenv 16.3.1 embarqué par @next/env), recopiée : c'est elle qui décide des
// clés que prisma.config.ts et Next.js chargent réellement.
const DOTENV_LINE = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/mg

/**
 * Position du guillemet fermant `quote` dans `str` à partir de `from`, comme
 * dotenv : un guillemet précédé d'une barre oblique inverse ne ferme pas.
 * @param {string} str
 * @param {string} quote
 * @param {number} from
 * @returns {number}
 */
function closingQuoteIndex(str, quote, from) {
  for (let i = from; i < str.length; i++) {
    if (str[i] === '\\' && str[i + 1] === quote) { i++; continue }
    if (str[i] === quote) return i
  }
  return -1
}

/**
 * Lecture large, en sautant les lignes internes d'une valeur entre guillemets
 * sur plusieurs lignes (fin de clé PEM, par exemple), là où dotenv les saute.
 * `balanced` est faux si un guillemet ouvert n'est jamais refermé.
 *
 * @param {string[]} lines
 * @returns {{ keys: Set<string>, balanced: boolean }}
 */
function scanKeyLines(lines) {
  /** @type {Set<string>} */
  const keys = new Set()
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const m = KEY_LINE.exec(line)
    if (m) {
      keys.add(m[1])
      const open = QUOTED_OPEN.exec(line)
      if (open && closingQuoteIndex(line, open[1], open[0].length) === -1) {
        // Valeur sur plusieurs lignes : chercher la ligne qui la ferme.
        let closedAt = -1
        let cleanClose = false
        for (let j = i + 1; j < lines.length; j++) {
          const c = closingQuoteIndex(lines[j], open[1], 0)
          if (c !== -1) {
            closedAt = j
            // dotenv n'accepte la valeur que si la fermeture n'est suivie que
            // d'espaces ou d'un commentaire ; sinon il relit la clé sur une
            // seule ligne, et les lignes suivantes redeviennent des clés.
            cleanClose = /^\s*(?:#.*)?$/.test(lines[j].slice(c + 1))
            break
          }
        }
        if (closedAt === -1) return { keys, balanced: false }
        if (cleanClose) { i = closedAt + 1; continue }
      }
    }
    i++
  }
  return { keys, balanced: true }
}

/**
 * Noms des variables d'un contenu de fichier .env, jamais leurs valeurs.
 *
 * Union de trois lectures, pour qu'aucune vraie clé ne soit oubliée :
 *   - util.parseEnv (Node.js) ;
 *   - l'expression de dotenv, celle des chargeurs réels ;
 *   - une lecture ligne à ligne volontairement large, qui saute l'intérieur
 *     des valeurs entre guillemets sur plusieurs lignes, sauf si un guillemet
 *     reste ouvert à la fin du fichier : alors toutes les lignes comptent.
 * Un nom en trop sera seulement neutralisé ; un nom oublié laisserait passer
 * une valeur distante.
 *
 * @param {string} content
 * @returns {string[]}
 */
export function extractEnvKeys(content) {
  const text = String(content ?? '').replace(/\r\n?/g, '\n')
  const keys = new Set(Object.keys(parseEnvContent(text)))

  for (const m of text.matchAll(DOTENV_LINE)) keys.add(m[1])

  const lines = text.split('\n')
  const scan = scanKeyLines(lines)
  if (scan.balanced) {
    for (const k of scan.keys) keys.add(k)
  } else {
    for (const line of lines) {
      const m = KEY_LINE.exec(line)
      if (m) keys.add(m[1])
    }
  }
  return [...keys]
}

// ── Valeurs de .env.youcan.local ─────────────────────────────────────────────

/**
 * Refuse tout « $ » dans les valeurs de .env.youcan.local.
 *
 * Pourquoi : pour chaque clé de .env.local, Next.js (dotenv-expand 10, embarqué
 * par @next/env) reprend la valeur déjà présente dans process.env, donc la
 * valeur locale, et y remplace ${X} et $X par « process.env.X || défaut ||
 * valeur de X dans .env.local ». Une variable neutralisée vaut '', compte
 * comme absente, et c'est alors la vraie valeur de .env.local qui est insérée,
 * APRÈS checkEnv. Il transforme aussi « \$ » en « $ ». Une valeur sans « $ »
 * ressort inchangée. init-env.mjs n'en produit jamais.
 *
 * @param {Record<string, string>} localValues
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function checkLocalValues(localValues) {
  const errors = Object.keys(localValues)
    .filter((name) => String(localValues[name] ?? '').includes('$'))
    .sort()
    .map((name) => `${name} contient le caractère « $ » : Next.js le remplacerait par des valeurs de .env.local, après ce contrôle (\${X}, $X). Retirez-le de .env.youcan.local`)
  return { ok: errors.length === 0, errors }
}

// ── Environnement de l'enfant ────────────────────────────────────────────────

/**
 * Environnement de l'enfant : l'environnement hérité, chaque nom de
 * `foreignKeys` absent du fichier local forcé à '' (ni dotenv ni Next.js ne
 * remplacent une variable déjà définie, même vide), puis les valeurs locales,
 * qui gagnent toujours, y compris contre une variable héritée du shell.
 *
 * Sous Windows, les noms ne tiennent pas compte de la casse : une variable
 * héritée qui ne diffère d'une clé locale ou neutralisée que par la casse
 * (« smtp_pass ») est retirée, pour que l'enfant ne la voie pas.
 *
 * @param {{
 *   inherited?: Record<string, string | undefined>,
 *   localValues?: Record<string, string>,
 *   foreignKeys?: Iterable<string>,
 *   platform?: string,
 * }} params
 * @returns {Record<string, string | undefined>}
 */
export function buildChildEnv({ inherited = {}, localValues = {}, foreignKeys = [], platform = process.platform }) {
  const foreign = [...foreignKeys]
  /** @type {Record<string, string | undefined>} */
  const env = { ...inherited }

  if (platform === 'win32') {
    const controlled = new Set([...foreign, ...Object.keys(localValues)].map((k) => k.toUpperCase()))
    for (const key of Object.keys(env)) {
      if (controlled.has(key.toUpperCase())) delete env[key]
    }
  }

  for (const key of foreign) {
    if (!Object.prototype.hasOwnProperty.call(localValues, key)) env[key] = ''
  }
  Object.assign(env, localValues)
  return env
}

/**
 * Variable d'envoi (Telegram, WhatsApp, e-mail), quelle que soit la casse.
 * @param {string} name
 * @returns {boolean}
 */
export function isSilentVar(name) {
  const upper = name.toUpperCase()
  return SILENT_EXACT.includes(upper) || SILENT_PREFIXES.some((p) => upper.startsWith(p))
}

/**
 * @typedef {object} EnvCheck
 * @property {boolean} ok
 * @property {string[]} errors   messages en français, sans aucune valeur
 * @property {string[]} summary  une ligne par contrôle réussi, sans aucun secret
 */

/**
 * Contrôle l'environnement FINAL de l'enfant, juste avant le lancement. Les
 * noms sont comparés en majuscules : sous Windows, « database_url » et
 * « DATABASE_URL » désignent la même variable.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {EnvCheck}
 */
export function checkEnv(env) {
  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const summary = []

  /** @type {Map<string, string[]>} nom en majuscules → noms réels */
  const byUpper = new Map()
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase()
    byUpper.set(upper, [...(byUpper.get(upper) ?? []), key])
  }

  /**
   * Valeur unique d'une variable, ou erreur si elle existe sous plusieurs casses.
   * @param {string} name
   * @returns {{ value: string | undefined, error?: string }}
   */
  const single = (name) => {
    const keys = byUpper.get(name) ?? []
    if (keys.length > 1) return { value: undefined, error: `${name} : définie plusieurs fois avec des casses différentes (${keys.join(', ')})` }
    return { value: keys.length === 1 ? env[keys[0]] : undefined }
  }

  for (const name of DB_URL_VARS) {
    const { value, error } = single(name)
    if (error) { errors.push(error); continue }
    const d = describeDbUrl(value)
    if (d.ok) {
      summary.push(`${name} → hôte ${d.host}, port ${d.port}, base ${d.database || '(par défaut)'}`)
    } else {
      errors.push(`${name} : ${d.error}`)
    }
  }

  for (const name of LOCAL_HTTP_VARS) {
    const { value, error } = single(name)
    if (error) { errors.push(error); continue }
    const d = describeHttpUrl(value)
    if (d.ok) {
      summary.push(`${name} → hôte ${d.host}, port ${d.port}`)
    } else {
      errors.push(`${name} : ${d.error}`)
    }
  }

  const mlKeys = byUpper.get('ML_ENABLED') ?? []
  if (mlKeys.some((k) => String(env[k] ?? '').trim().toLowerCase() === 'true')) {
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

// ── Résolution de la commande à lancer, sans shell ───────────────────────────

/**
 * @typedef {object} SpawnPlan
 * @property {boolean} ok
 * @property {string} [file]    exécutable à lancer avec shell: false
 * @property {string[]} [args]  arguments, transmis tels quels
 * @property {string} [error]   raison du refus, en français
 */

/**
 * Traduit `<commande> [args…]` en un exécutable et ses arguments, que le
 * lanceur démarre SANS shell : lui-même n'interprète aucun argument (ni « & »,
 * ni « %VAR% », ni retour à la ligne).
 *   - node        → l'exécutable Node.js courant ;
 *   - npm et npx  → Node.js courant + npm-cli.js ou npx-cli.js du npm livré
 *                   avec ce Node.js. Attention : sous Windows, npm et npx
 *                   relancent ensuite le binaire demandé par
 *                   « cmd.exe /d /s /c », qui coupe la ligne au premier retour
 *                   à la ligne. Un argument qui contient CR ou LF est donc
 *                   refusé pour npm et npx sous Windows (« & », « % » et « ! »
 *                   sont, eux, transmis intacts par npm) ;
 *   - autre       → lancé tel quel (un .exe comme docker). Un script .cmd ou
 *                   .bat ne peut pas être lancé sans shell : passer par npx.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ platform: string, execPath: string, fileExists: (p: string) => boolean }} options
 * @returns {SpawnPlan}
 */
export function resolveSpawn(command, args, { platform, execPath, fileExists }) {
  const isWin = platform === 'win32'
  const p = isWin ? path.win32 : path.posix
  const name = isWin ? command.toLowerCase() : command

  const isNode = isWin ? name === 'node' || name === 'node.exe' : name === 'node'
  if (isNode) return { ok: true, file: execPath, args: [...args] }

  const tool = isWin ? name.replace(/\.cmd$/, '') : name
  if (tool === 'npm' || tool === 'npx') {
    if (isWin && args.some((a) => /[\r\n]/.test(a))) {
      return { ok: false, error: `un argument contient un retour à la ligne : sous Windows, ${tool} relance la commande par cmd.exe, qui couperait la ligne à cet endroit sans le signaler. Retirez les retours à la ligne des arguments.` }
    }
    const binDir = p.dirname(execPath)
    const cli = `${tool}-cli.js`
    const candidates = isWin
      ? [p.join(binDir, 'node_modules', 'npm', 'bin', cli)]
      : [p.join(binDir, '..', 'lib', 'node_modules', 'npm', 'bin', cli), p.join(binDir, 'node_modules', 'npm', 'bin', cli)]
    const found = candidates.find((c) => fileExists(c))
    if (!found) {
      return { ok: false, error: `${cli} introuvable à côté de Node.js (cherché : ${candidates.join(' ; ')}). Réinstallez Node.js avec npm, ou lancez la commande sans « ${tool} ».` }
    }
    return { ok: true, file: execPath, args: [found, ...args] }
  }

  if (/\.(cmd|bat)$/i.test(command)) {
    const base = p.basename(command).replace(/\.(cmd|bat)$/i, '')
    return { ok: false, error: `« ${command} » est un script .cmd ou .bat : sans shell, il ne peut pas être lancé. Utilisez « npx ${base} ».` }
  }

  return { ok: true, file: command, args: [...args] }
}
