// Tests d'intégration du lanceur (run.mjs) et de init-env.mjs.
//
// Chaque test copie scripts/youcan-local/*.mjs dans une racine temporaire,
// sans node_modules, y écrit des fichiers .env factices, puis lance les
// scripts avec le Node.js courant. L'enfant est un `node -e` qui écrit un
// fichier témoin ou décrit les variables qu'il reçoit : « (vide) »,
// « (absente) » ou « (REMPLIE) », jamais leur valeur.

import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPTS = path.join(REPO, 'scripts', 'youcan-local')
const DOTENV = path.join(REPO, 'node_modules', 'dotenv', 'lib', 'main.js')

const LOCAL_DB = 'postgresql://flowmerce_local:flowmerce_local@127.0.0.1:5434/flowmerce_youcan'
const NEON_DB = 'postgresql://u:p@ep-factice.neon.tech/db'

const LOCAL_ENV = [
  `DATABASE_URL=${LOCAL_DB}`,
  `DIRECT_URL=${LOCAL_DB}`,
  'SUPABASE_URL=http://127.0.0.1:9',
  'ML_API_URL=http://127.0.0.1:9',
  'NEXT_PUBLIC_BASE_URL=http://localhost:3001',
  'ML_ENABLED=false',
  '',
].join('\n')

const TIMEOUT = 30_000

// Environnement d'un processus lancé par les tests. NodeJS.ProcessEnv exige
// NODE_ENV (types de Next.js) : on le convertit seulement à l'appel.
type Env = Record<string, string>

const roots: string[] = []

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

/** Racine temporaire : scripts copiés et fichiers donnés. */
function makeRoot(files: Record<string, string> = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), 'flowmerce-lanceur-'))
  roots.push(root)
  const dest = path.join(root, 'scripts', 'youcan-local')
  mkdirSync(dest, { recursive: true })
  for (const f of readdirSync(SCRIPTS).filter((n) => n.endsWith('.mjs'))) {
    copyFileSync(path.join(SCRIPTS, f), path.join(dest, f))
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(root, name), content)
  return root
}

/** Environnement minimal du « shell » : rien d'autre que le nécessaire système. */
function shellEnv(extra: Env = {}): Env {
  const keep = ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT']
  const env: Env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && keep.includes(k.toUpperCase())) env[k] = v
  }
  return { ...env, ...extra }
}

function runLauncher(root: string, args: string[], env: Env = shellEnv()): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'youcan-local', 'run.mjs'), ...args], {
    cwd: root, env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 20_000,
  })
}

function runInitEnv(root: string, env: Env): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'youcan-local', 'init-env.mjs')], {
    cwd: root, env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 20_000,
  })
}

// Enfant : écrit un fichier témoin à la racine (son répertoire courant).
const WRITE_WITNESS = "require('fs').writeFileSync('temoin.txt', 'execute')"

// Enfant : décrit chaque variable demandée, sans jamais afficher sa valeur.
function describeVars(names: string[], preamble = ''): string {
  return `${preamble}
for (const k of ${JSON.stringify(names)}) {
  const v = process.env[k]
  console.log('VAR ' + k + '=' + (v === undefined ? '(absente)' : v === '' ? '(vide)' : '(REMPLIE)'))
}`
}

function varLines(stdout: string): string[] {
  return stdout.split(/\r?\n/).filter((l) => l.startsWith('VAR '))
}

describe('run.mjs : refus avant tout lancement', () => {
  it('lance l’enfant quand l’environnement est valide (contrôle positif)', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['node', '-e', WRITE_WITNESS])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('DATABASE_URL → hôte 127.0.0.1, port 5434, base flowmerce_youcan')
    expect(existsSync(path.join(root, 'temoin.txt'))).toBe(true)
  }, TIMEOUT)

  it('sort en 1 sans lancer l’enfant si DIRECT_URL manque dans le fichier local', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV.replace(/^DIRECT_URL=.*\n/m, '') })
    const r = runLauncher(root, ['node', '-e', WRITE_WITNESS])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/DIRECT_URL : adresse absente/)
    expect(existsSync(path.join(root, 'temoin.txt'))).toBe(false)
  }, TIMEOUT)

  it('sort en 1 sans lancer l’enfant si TELEGRAM_VENDOR_BOT_TOKEN vient du shell', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['node', '-e', WRITE_WITNESS], shellEnv({ TELEGRAM_VENDOR_BOT_TOKEN: 'faux-jeton' }))
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/TELEGRAM_VENDOR_BOT_TOKEN est renseignée/)
    expect(r.stderr + r.stdout).not.toContain('faux-jeton')
    expect(existsSync(path.join(root, 'temoin.txt'))).toBe(false)
  }, TIMEOUT)

  it('sort en 1 si une variable d’envoi vient du shell en minuscules', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['node', '-e', WRITE_WITNESS], shellEnv({ smtp_pass: 'FAUX' }))
    expect(r.status).toBe(1)
    expect(existsSync(path.join(root, 'temoin.txt'))).toBe(false)
  }, TIMEOUT)

  it('sort en 1 sans lancer l’enfant si une valeur de .env.youcan.local contient « $ »', () => {
    const withDollar = LOCAL_ENV.replace(
      /^DATABASE_URL=.*$/m,
      'DATABASE_URL=postgresql://u:p@127.0.0.1:5434/db?application_name=a' + '${PARAM_HOTE}',
    )
    const root = makeRoot({ '.env.youcan.local': withDollar, '.env.local': 'PARAM_HOTE=x&host=ep-factice.neon.tech\n' })
    const r = runLauncher(root, ['node', '-e', WRITE_WITNESS])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/DATABASE_URL contient le caractère « \$ »/)
    expect(r.stderr + r.stdout).not.toContain('PARAM_HOTE')
    expect(existsSync(path.join(root, 'temoin.txt'))).toBe(false)
  }, TIMEOUT)

  it('sort en 1 et renvoie vers init-env.mjs si .env.youcan.local est absent', () => {
    const root = makeRoot()
    const r = runLauncher(root, ['node', '-e', WRITE_WITNESS])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/init-env\.mjs/)
    expect(existsSync(path.join(root, 'temoin.txt'))).toBe(false)
  }, TIMEOUT)

  it('sort en 1 et affiche l’usage sans argument', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, [])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^Usage/)
  }, TIMEOUT)
})

describe('run.mjs : neutralisation des autres fichiers .env', () => {
  it('fait arriver vides dans l’enfant toutes les clés de .env.local et .env.development.local', () => {
    const envLocal = [
      'MULTI_PEM="-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC=',
      '-----END PRIVATE KEY-----"',
      'BACKTICK=`valeur entre backticks`',
      'export EXPORTEE=valeur-exportee',
      'DEUX_POINTS: valeur-deux-points',
      '    INDENTEE=valeur-indentee',
      `DATABASE_URL=${NEON_DB}`,
      'TELEGRAM_VENDOR_BOT_TOKEN=faux',
      '',
    ].join('\n')
    const envDevLocal = [
      "MULTI_DEV='ligne 1",
      "ligne 2'",
      'export   DEV_EXPORTEE: valeur-dev',
      'GMAIL_APP_PASSWORD=abcd efgh',
      '',
    ].join('\n')
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV, '.env.local': envLocal, '.env.development.local': envDevLocal })

    // L'enfant charge d'abord ces fichiers avec le vrai dotenv, comme
    // prisma.config.ts : rien ne doit être rechargé.
    const names = ['MULTI_PEM', 'BACKTICK', 'EXPORTEE', 'DEUX_POINTS', 'INDENTEE', 'TELEGRAM_VENDOR_BOT_TOKEN',
      'MULTI_DEV', 'DEV_EXPORTEE', 'GMAIL_APP_PASSWORD']
    const preamble = `require(${JSON.stringify(DOTENV)}).config({ path: ['.env.local', '.env.development.local'], quiet: true })
console.log('HOTE ' + new URL(process.env.DATABASE_URL).hostname)`
    const r = runLauncher(root, ['node', '-e', describeVars(names, preamble)])

    expect(r.status).toBe(0)
    expect(varLines(r.stdout)).toEqual(names.map((n) => `VAR ${n}=(vide)`))
    expect(r.stdout).toContain('HOTE 127.0.0.1')
    expect(r.stdout).toMatch(/Variables neutralisées : \d+ \(depuis \.env\.local, \.env\.development\.local\)/)
    for (const v of ['MIIEvQ', 'valeur-', 'faux', 'abcd efgh', 'neon.tech']) expect(r.stdout + r.stderr).not.toContain(v)
  }, TIMEOUT)

  // Liste écrite ici en dur, indépendamment de run.mjs : retirer un nom de
  // FOREIGN_ENV_FILES doit faire échouer ce test.
  it('neutralise chacun des 8 fichiers que dotenv ou Next.js peuvent charger', () => {
    const files = ['.env', '.env.local', '.env.development', '.env.development.local',
      '.env.production', '.env.production.local', '.env.test', '.env.test.local']
    const names = files.map((_f, i) => `CLE_FICHIER_${i}`)
    const root = makeRoot({
      '.env.youcan.local': LOCAL_ENV,
      ...Object.fromEntries(files.map((file, i) => [file, `${names[i]}=valeur-du-fichier-${i}\n`])),
    })
    const r = runLauncher(root, ['node', '-e', describeVars(names)])

    expect(r.status).toBe(0)
    expect(varLines(r.stdout)).toEqual(names.map((n) => `VAR ${n}=(vide)`))
    expect(r.stdout).toContain(`Variables neutralisées : 8 (depuis ${files.join(', ')})`)
    expect(r.stdout).not.toContain('valeur-du-fichier')
  }, TIMEOUT)

  it('transmet la valeur locale de DATABASE_URL malgré une valeur Neon exportée dans le shell', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const code = "const u = new URL(process.env.DATABASE_URL); console.log('HOTE ' + u.hostname + ':' + u.port)"
    const r = runLauncher(root, ['node', '-e', code], shellEnv({ DATABASE_URL: NEON_DB }))
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('HOTE 127.0.0.1:5434')
  }, TIMEOUT)

  it.runIf(process.platform === 'win32')('retire sous Windows une DATABASE_URL du shell écrite en minuscules', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const code = "console.log('HOTE ' + new URL(process.env.DATABASE_URL).hostname)"
    const r = runLauncher(root, ['node', '-e', code], shellEnv({ database_url: NEON_DB }))
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('HOTE 127.0.0.1')
  }, TIMEOUT)
})

describe('run.mjs : lancement sans shell', () => {
  it('relaie le code de sortie de l’enfant', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['node', '-e', 'process.exit(7)'])
    expect(r.status).toBe(7)
  }, TIMEOUT)

  it('transmet les arguments tels quels, sans rien interpréter ni exécuter', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const args = ['" & echo INJECTION-EXECUTEE', '%DATABASE_URL%', '$DATABASE_URL', 'ligne 1\nligne 2', 'a b', '']
    const code = "process.stdout.write('\\nARGS:' + JSON.stringify(process.argv.slice(1)) + '\\n')"
    const r = runLauncher(root, ['node', '-e', code, ...args])

    expect(r.status).toBe(0)
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith('ARGS:'))
    expect(line).toBeDefined()
    expect(JSON.parse(line!.slice('ARGS:'.length))).toEqual(args)
    // Aucun « echo » exécuté, aucune variable développée.
    expect(r.stdout.split(/\r?\n/).some((l) => l.trim() === 'INJECTION-EXECUTEE')).toBe(false)
    expect(r.stdout).not.toContain('flowmerce_local:flowmerce_local')
  }, TIMEOUT)

  it.runIf(process.platform === 'win32')('refuse sous Windows un retour à la ligne dans les arguments de npx', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['npx', 'argdump', 'x\necho INJECTION', 'arg-suivant'])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/retour à la ligne/)
    expect(r.stdout).not.toContain('INJECTION')
  }, TIMEOUT)

  it('refuse un script .cmd et conseille npx', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['prisma.cmd', 'generate'])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/npx prisma/)
  }, TIMEOUT)

  it('sort en 1 avec un conseil si la commande est introuvable', () => {
    const root = makeRoot({ '.env.youcan.local': LOCAL_ENV })
    const r = runLauncher(root, ['commande-introuvable-flowmerce', '--version'])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/ENOENT/)
    expect(r.stderr).toMatch(/npx commande-introuvable-flowmerce/)
  }, TIMEOUT)
})

describe('init-env.mjs', () => {
  // git isolé de la configuration de la machine (ignores globaux compris).
  function gitEnv(root: string): Env {
    return shellEnv({
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL:   path.join(root, 'gitconfig-absent'),
      HOME:                root,
      USERPROFILE:         root,
      XDG_CONFIG_HOME:     root,
      // git ne remonte pas au-dessus de la racine temporaire.
      GIT_CEILING_DIRECTORIES: path.dirname(root),
    })
  }

  function gitInit(root: string, env: Env): void {
    const r = spawnSync('git', ['init', '-q'], { cwd: root, env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 20_000 })
    expect(r.status).toBe(0)
  }

  it('refuse d’écraser un fichier existant', () => {
    const root = makeRoot({ '.env.youcan.local': 'CONTENU=original\n' })
    const r = runInitEnv(root, gitEnv(root))
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/existe déjà/)
    expect(readFileSync(path.join(root, '.env.youcan.local'), 'utf8')).toBe('CONTENU=original\n')
  }, TIMEOUT)

  it('crée le fichier dans un dépôt git qui l’ignore, sans afficher de secret', () => {
    const root = makeRoot({ '.gitignore': '.env*.local\n' })
    const env = gitEnv(root)
    gitInit(root, env)

    const r = runInitEnv(root, env)
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/Fichier créé : \.env\.youcan\.local/)

    const content = readFileSync(path.join(root, '.env.youcan.local'), 'utf8')
    const secretLine = (name: string) => content.split(/\r?\n/).find((l) => l.startsWith(`${name}=`))!.slice(name.length + 1)
    for (const name of ['AUTH_SECRET', 'NEXTAUTH_SECRET', 'CRON_SECRET', 'ML_INTERNAL_SECRET', 'LOCAL_SEED_VENDOR_PASSWORD']) {
      const value = secretLine(name)
      expect(value.length).toBeGreaterThanOrEqual(16)
      expect(r.stdout + r.stderr).not.toContain(value)
    }
  }, TIMEOUT)

  it('supprime le fichier et sort en 1 hors dépôt git, avec le bon message', () => {
    const root = makeRoot({ '.gitignore': '.env*.local\n' })
    const r = runInitEnv(root, gitEnv(root))
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/n'est pas un dépôt git \(ou git est introuvable\)/)
    expect(r.stderr).not.toMatch(/\.gitignore/)
    expect(existsSync(path.join(root, '.env.youcan.local'))).toBe(false)
  }, TIMEOUT)

  it('supprime le fichier et sort en 1 si git ne l’ignore pas', () => {
    const root = makeRoot()
    const env = gitEnv(root)
    gitInit(root, env)

    const r = runInitEnv(root, env)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/git n'ignore pas/)
    expect(existsSync(path.join(root, '.env.youcan.local'))).toBe(false)
  }, TIMEOUT)
})
