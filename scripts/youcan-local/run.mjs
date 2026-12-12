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
//   1. lit .env.youcan.local (créé par scripts/youcan-local/init-env.mjs) ;
//   2. relève les NOMS des variables de .env, .env.local, .env.development… et
//      les force à '' dans l'environnement de l'enfant : ni dotenv
//      (prisma.config.ts) ni Next.js ne remplacent une variable déjà définie,
//      même vide, donc aucune valeur de Neon ou de Supabase n'est chargée ;
//   3. contrôle l'environnement final (checkEnv) : base et adresses locales,
//      ML coupé, aucune variable d'envoi renseignée. Au moindre écart, la
//      commande n'est pas lancée.
// Les valeurs des fichiers d'environnement ne sont jamais affichées.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { buildChildEnv, checkEnv, extractEnvKeys } from './guard.mjs'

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
avoir neutralisé .env, .env.local… et vérifié que la base est locale.

Exemples :
  node scripts/youcan-local/run.mjs npx prisma migrate deploy
  node scripts/youcan-local/run.mjs npx next dev -H localhost -p 3001`

/**
 * Cite un argument pour cmd.exe (shell: true sous Windows).
 * @param {string} arg
 * @returns {string}
 */
function quoteForCmd(arg) {
  if (arg === '') return '""'
  if (!/[\s"&|<>^()%!,;=]/.test(arg)) return arg
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/**
 * Cite un argument pour l'affichage du bandeau.
 * @param {string} arg
 * @returns {string}
 */
function quoteForDisplay(arg) {
  return /[\s"']/.test(arg) || arg === '' ? JSON.stringify(arg) : arg
}

function main() {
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
  const localValues = dotenv.parse(readFileSync(localPath, 'utf8'))

  // 2. Noms des variables des autres fichiers (jamais leurs valeurs)
  const foreignKeys = new Set()
  const sourceFiles = []
  for (const file of FOREIGN_ENV_FILES) {
    const full = path.join(ROOT, file)
    if (!existsSync(full)) continue
    sourceFiles.push(file)
    for (const key of extractEnvKeys(readFileSync(full, 'utf8'))) foreignKeys.add(key)
  }
  const neutralized = [...foreignKeys].filter((k) => !Object.prototype.hasOwnProperty.call(localValues, k))

  const env = buildChildEnv({ inherited: process.env, localValues, foreignKeys })

  // 3. Contrôle de l'environnement final
  const check = checkEnv(env)
  if (!check.ok) {
    console.error('Environnement refusé : la commande n\'est pas lancée.')
    for (const e of check.errors) console.error(`  ✗ ${e}`)
    console.error(`Corrigez ${LOCAL_ENV_FILE} (ou supprimez-le puis relancez init-env.mjs).`)
    process.exit(1)
  }

  const display = [command, ...args].map(quoteForDisplay).join(' ')
  console.log('── Flowmerce × YouCan : environnement local ──')
  for (const line of check.summary) console.log(`  ${line}`)
  console.log(`  Variables neutralisées : ${neutralized.length}` +
    (sourceFiles.length ? ` (depuis ${sourceFiles.join(', ')})` : ' (aucun autre fichier .env)'))
  console.log(`  Commande : ${display}`)
  console.log('──────────────────────────────────────────────')

  // 4. Lancement
  const isWindows = process.platform === 'win32'
  const child = isWindows
    // npx et npm sont des .cmd sous Windows : il faut passer par cmd.exe. La
    // ligne est assemblée ici, arguments cités, plutôt que confiée à Node.
    ? spawn([command, ...args].map(quoteForCmd).join(' '), { cwd: ROOT, env, stdio: 'inherit', shell: true })
    : spawn(command, args, { cwd: ROOT, env, stdio: 'inherit' })

  /** @param {NodeJS.Signals} signal */
  const forward = (signal) => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  }
  process.on('SIGINT', () => forward('SIGINT'))
  process.on('SIGTERM', () => forward('SIGTERM'))

  child.on('error', (err) => {
    console.error(`Impossible de lancer « ${command} » : ${err.message}`)
    process.exit(1)
  })
  child.on('exit', (code, signal) => {
    if (code !== null) process.exit(code)
    console.error(`Commande interrompue (signal ${signal}).`)
    process.exit(1)
  })
}

main()
