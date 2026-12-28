/* eslint-disable no-console */
// scripts/youcan-local/run.mjs — lanceur de l'environnement local YouCan
//
// Usage :
//   node scripts/youcan-local/run.mjs <commande> [args…]
//
// Exemples :
//   node scripts/youcan-local/run.mjs npx prisma migrate deploy
//   node scripts/youcan-local/run.mjs npx next dev -H localhost -p 3001
//
// Toute commande Prisma et tout lancement de l'application en local YouCan
// passent par ce lanceur. Il :
//   1. lit .env.youcan.local (créé par scripts/youcan-local/init-env.mjs) et
//      refuse toute valeur qui contient « $ » : Next.js y remplacerait ${X}
//      par des valeurs de .env.local, après le contrôle (checkLocalValues) ;
//   2. relève les NOMS des variables de .env, .env.local, .env.development… et
//      les force à '' dans l'environnement de l'enfant : ni dotenv
//      (prisma.config.ts) ni Next.js ne remplacent une variable déjà définie,
//      même vide, donc aucune valeur de Neon ou de Supabase n'est chargée ;
//   3. contrôle l'environnement final (checkEnv) : base et adresses locales,
//      ML coupé, aucune variable d'envoi renseignée. Au moindre écart, la
//      commande n'est pas lancée ;
//   4. lance la commande SANS shell (ni cmd.exe ni sh) : le lanceur
//      n'interprète aucun argument. node, npm et npx sont résolus vers le
//      Node.js courant ; un outil de node_modules/.bin se lance par
//      « npx <outil> ». Sous Windows, npm et npx relancent ensuite le binaire
//      par cmd.exe, qui couperait la ligne au premier retour à la ligne : un
//      argument qui en contient est refusé pour npm et npx.
// Les valeurs des fichiers d'environnement ne sont jamais affichées.
//
// Aucune dépendance npm : ce script marche dans un clone neuf, avant `npm ci`.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildChildEnv,
  checkEnv,
  checkLocalValues,
  extractEnvKeys,
  hasParseEnv,
  parseEnvContent,
  parseEnvMissingMessage,
  resolveSpawn,
} from './guard.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LOCAL_ENV_FILE = '.env.youcan.local'

// Fichiers que dotenv (prisma.config.ts) ou Next.js pourraient charger.
const FOREIGN_ENV_FILES = [
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local',
  '.env.production',
  '.env.production.local',
  '.env.test',
  '.env.test.local',
]

const USAGE = `Usage : node scripts/youcan-local/run.mjs <commande> [args…]

Lance la commande avec l'environnement local YouCan (.env.youcan.local), après
avoir neutralisé .env, .env.local… et vérifié que la base est locale. La
commande est lancée sans shell : node, npm et npx sont acceptés, ainsi que
tout exécutable (.exe) ; un outil de node_modules/.bin se lance par npx. Sous
Windows, npm et npx repassent par cmd.exe : pas de retour à la ligne dans
leurs arguments.

Exemples :
  node scripts/youcan-local/run.mjs npx prisma migrate deploy
  node scripts/youcan-local/run.mjs npx next dev -H localhost -p 3001`

/**
 * Cite un argument pour l'affichage du bandeau (rien n'est interprété).
 * @param {string} arg
 * @returns {string}
 */
function quoteForDisplay(arg) {
  return /[\s"'&|<>^%$`\\]/.test(arg) || arg === '' ? JSON.stringify(arg) : arg
}

/**
 * Conseil affiché quand une commande ne peut pas être lancée sans shell.
 * @param {string} command
 * @returns {string}
 */
function npxHint(command) {
  const base = path.basename(command).replace(/\.(cmd|bat|exe)$/i, '')
  return `Sous Windows, les outils de node_modules/.bin sont des scripts .cmd : lancez « npx ${base} ».`
}

function main() {
  if (!hasParseEnv()) {
    console.error(parseEnvMissingMessage())
    process.exit(1)
  }

  const [command, ...args] = process.argv.slice(2)
  if (!command) {
    console.error(USAGE)
    process.exit(1)
  }

  // 1. Valeurs locales
  const localPath = path.join(ROOT, LOCAL_ENV_FILE)
  if (!existsSync(localPath)) {
    console.error(`Fichier ${LOCAL_ENV_FILE} introuvable à la racine du dépôt.`)
    console.error('Créez-le avec : node scripts/youcan-local/init-env.mjs')
    process.exit(1)
  }
  const localValues = parseEnvContent(readFileSync(localPath, 'utf8'))
  const localCheck = checkLocalValues(localValues)
  if (!localCheck.ok) {
    console.error(`Valeur refusée dans ${LOCAL_ENV_FILE} : la commande n'est pas lancée.`)
    for (const e of localCheck.errors) console.error(`  ✗ ${e}`)
    process.exit(1)
  }

  // 2. Noms des variables des autres fichiers (jamais leurs valeurs)
  /** @type {Set<string>} */
  const foreignKeys = new Set()
  const sourceFiles = []
  for (const file of FOREIGN_ENV_FILES) {
    const full = path.join(ROOT, file)
    if (!existsSync(full)) continue
    sourceFiles.push(file)
    for (const key of extractEnvKeys(readFileSync(full, 'utf8'))) foreignKeys.add(key)
  }
  const neutralized = [...foreignKeys].filter((k) => !Object.prototype.hasOwnProperty.call(localValues, k))

  const env = buildChildEnv({ inherited: process.env, localValues, foreignKeys, platform: process.platform })

  // 3. Contrôle de l'environnement final
  const check = checkEnv(env)
  if (!check.ok) {
    console.error('Environnement refusé : la commande n\'est pas lancée.')
    for (const e of check.errors) console.error(`  ✗ ${e}`)
    console.error(`Corrigez ${LOCAL_ENV_FILE} ou l'environnement du shell (ou supprimez ${LOCAL_ENV_FILE} puis relancez init-env.mjs).`)
    process.exit(1)
  }

  // 4. Résolution de la commande, sans shell
  const plan = resolveSpawn(command, args, { platform: process.platform, execPath: process.execPath, fileExists: existsSync })
  if (!plan.ok || !plan.file || !plan.args) {
    console.error(`Commande refusée : ${plan.error}`)
    process.exit(1)
  }

  const display = [command, ...args].map(quoteForDisplay).join(' ')
  console.log('── Flowmerce × YouCan : environnement local ──')
  for (const line of check.summary) console.log(`  ${line}`)
  console.log(`  Variables neutralisées : ${neutralized.length}` +
    (sourceFiles.length ? ` (depuis ${sourceFiles.join(', ')})` : ' (aucun autre fichier .env)'))
  console.log(`  Commande : ${display}`)
  console.log('──────────────────────────────────────────────')

  // 5. Lancement, sans shell
  let child
  try {
    child = spawn(plan.file, plan.args, { cwd: ROOT, env, stdio: 'inherit', shell: false })
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code
    console.error(`Impossible de lancer « ${command} »${code ? ` (${code})` : ''}. ${npxHint(command)}`)
    process.exit(1)
  }

  /** @param {NodeJS.Signals} signal */
  const forward = (signal) => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  }
  process.on('SIGINT', () => forward('SIGINT'))
  process.on('SIGTERM', () => forward('SIGTERM'))

  child.on('error', (err) => {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code
    const hint = code === 'ENOENT' || code === 'EINVAL' ? ` ${npxHint(command)}` : ''
    console.error(`Impossible de lancer « ${command} »${code ? ` (${code})` : ''} : ${err.message}.${hint}`)
    process.exit(1)
  })
  child.on('exit', (code, signal) => {
    if (code !== null) process.exit(code)
    console.error(`Commande interrompue (signal ${signal}).`)
    process.exit(1)
  })
}

main()
