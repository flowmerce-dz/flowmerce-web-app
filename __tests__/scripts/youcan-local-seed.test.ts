// Seed local YouCan, option --plateforme-youcan : identifiants partenaire
// identiques à ceux du code partenaire, mise à jour du .env de l'app,
// vérification du fichier cible avant écriture, lecture des options.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Aléa contrôlable : sert à prouver que les deux générateurs produisent la
// même valeur à partir des mêmes octets.
const rng = vi.hoisted(() => ({ fixed: null as null | ((size: number) => Buffer) }))

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  const randomBytes = ((...args: unknown[]) =>
    rng.fixed && args.length === 1 && typeof args[0] === 'number'
      ? rng.fixed(args[0])
      : (actual.randomBytes as (...a: unknown[]) => unknown)(...args)) as typeof actual.randomBytes
  return { ...actual, default: { ...actual, randomBytes }, randomBytes }
})

import { generateToken, hashToken } from '@/lib/partners/crypto'
import { parseBasicAuth } from '@/lib/partners/http'
import {
  APP_ENV_OBSOLETE_KEYS,
  LOCAL_FLOWMERCE_URL,
  LOCAL_PARTNER_REDIRECT,
  checkAppEnvTarget,
  generatePartnerToken,
  hashPartnerToken,
  localFlowmerceUrl,
  parseSeedArgs,
  updateAppEnvContent,
  writeAppEnv,
} from '@/scripts/youcan-local/seed'

const VALUES = {
  FLOWMERCE_BASE_URL:      LOCAL_FLOWMERCE_URL,
  FLOWMERCE_CLIENT_ID:     'fmc_AAAAAAAAAAAAAAAAAAAAAA',
  FLOWMERCE_CLIENT_SECRET: 'fms_factice-test_secret',
  FLOWMERCE_REDIRECT_URI:  LOCAL_PARTNER_REDIRECT,
}

const APPENDED_LF = [
  `FLOWMERCE_BASE_URL=${VALUES.FLOWMERCE_BASE_URL}`,
  `FLOWMERCE_CLIENT_ID=${VALUES.FLOWMERCE_CLIENT_ID}`,
  `FLOWMERCE_CLIENT_SECRET=${VALUES.FLOWMERCE_CLIENT_SECRET}`,
  `FLOWMERCE_REDIRECT_URI=${VALUES.FLOWMERCE_REDIRECT_URI}`,
].join('\n')

describe('identifiants partenaire (égalité avec lib/partners/crypto.ts)', () => {
  it.each(['fms_abc', '', 'é', 'fms_factice-test_secret', 'fmc_AAAAAAAAAAAAAAAAAAAAAA'])(
    'hashPartnerToken(%j) = hashToken du code partenaire',
    (raw) => {
      expect(hashPartnerToken(raw)).toBe(hashToken(raw))
    },
  )

  it('même empreinte pour un secret tiré au hasard', () => {
    const secret = generatePartnerToken('fms')
    expect(hashPartnerToken(secret)).toBe(hashToken(secret))
  })

  it.each(['fmc', 'fms'] as const)('generatePartnerToken(%s) = generateToken à octets égaux', (prefix) => {
    rng.fixed = (size) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 37 + 251) & 0xff))
    try {
      expect(generatePartnerToken(prefix)).toBe(generateToken(prefix))
    } finally {
      rng.fixed = null
    }
  })

  it('formats identiques : fmc_ sur 16 octets, fms_ sur 32 octets, en base64url', () => {
    const clientId = generatePartnerToken('fmc')
    const secret = generatePartnerToken('fms')
    expect(clientId).toMatch(/^fmc_[A-Za-z0-9_-]{22}$/)
    expect(secret).toMatch(/^fms_[A-Za-z0-9_-]{43}$/)
    expect(clientId).toHaveLength(generateToken('fmc').length)
    expect(secret).toHaveLength(generateToken('fms').length)
  })

  it('un couple généré passe la lecture Basic du code partenaire', () => {
    const clientId = generatePartnerToken('fmc')
    const secret = generatePartnerToken('fms')
    const header = `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`
    expect(parseBasicAuth(header)).toEqual({ clientId, clientSecret: secret })
  })
})

describe('updateAppEnvContent', () => {
  it('ne retire que FLOWMERCE_API_URL par défaut', () => {
    expect(APP_ENV_OBSOLETE_KEYS).toEqual(['FLOWMERCE_API_URL'])
  })

  it('ajoute les quatre clés, retire FLOWMERCE_API_URL, garde FLOWMERCE_ENCRYPTION_KEY', () => {
    const before = 'FLOWMERCE_API_URL=http://localhost:3001\nFLOWMERCE_ENCRYPTION_KEY=cle-locale\n'
    expect(updateAppEnvContent(before, VALUES)).toBe(`FLOWMERCE_ENCRYPTION_KEY=cle-locale\n${APPENDED_LF}\n`)
  })

  it('remplace sur place les clés présentes et retire leurs doublons', () => {
    const before = [
      '# Flowmerce',
      'FLOWMERCE_CLIENT_ID=fmc_ancien',
      'AUTRE=1',
      'export FLOWMERCE_CLIENT_SECRET="fms_ancien"',
      'FLOWMERCE_CLIENT_ID=fmc_doublon',
      '',
    ].join('\n')
    const after = updateAppEnvContent(before, VALUES)
    expect(after).toBe([
      '# Flowmerce',
      `FLOWMERCE_CLIENT_ID=${VALUES.FLOWMERCE_CLIENT_ID}`,
      'AUTRE=1',
      `FLOWMERCE_CLIENT_SECRET=${VALUES.FLOWMERCE_CLIENT_SECRET}`,
      `FLOWMERCE_BASE_URL=${VALUES.FLOWMERCE_BASE_URL}`,
      `FLOWMERCE_REDIRECT_URI=${VALUES.FLOWMERCE_REDIRECT_URI}`,
      '',
    ].join('\n'))
    expect(after).not.toContain('fmc_ancien')
    expect(after).not.toContain('fmc_doublon')
    expect(after).not.toContain('fms_ancien')
  })

  it('retire FLOWMERCE_API_URL même précédée d’export ou d’espaces, mais pas en commentaire', () => {
    const before = 'export FLOWMERCE_API_URL=http://a\n  FLOWMERCE_API_URL = http://b\n# FLOWMERCE_API_URL=http://c\nX=1\n'
    const after = updateAppEnvContent(before, VALUES)
    expect(after.startsWith('# FLOWMERCE_API_URL=http://c\nX=1\n')).toBe(true)
    expect(after).not.toMatch(/^\s*(export\s+)?FLOWMERCE_API_URL\s*=/m)
  })

  it('garde intactes toutes les autres lignes (commentaires, vides, guillemets, ordre)', () => {
    const others = [
      '# commentaire en tête',
      '',
      'FLOWMERCE_ENCRYPTION_KEY="valeur avec espaces"',
      "SHOPIFY_LIKE='x=y'",
      '   ',
      'NUXT_PUBLIC_A=1 # commentaire de fin',
      'LIGNE SANS EGAL',
    ]
    const before = [...others, 'FLOWMERCE_API_URL=http://x', ''].join('\n')
    const after = updateAppEnvContent(before, VALUES)
    expect(after).toBe(`${others.join('\n')}\n${APPENDED_LF}\n`)
  })

  it('conserve les fins de ligne CRLF, y compris sur les lignes ajoutées', () => {
    const before = 'FLOWMERCE_API_URL=http://x\r\nFLOWMERCE_ENCRYPTION_KEY=k\r\nFLOWMERCE_CLIENT_ID=fmc_old\r\n'
    const after = updateAppEnvContent(before, VALUES)
    expect(after).toBe([
      'FLOWMERCE_ENCRYPTION_KEY=k',
      `FLOWMERCE_CLIENT_ID=${VALUES.FLOWMERCE_CLIENT_ID}`,
      `FLOWMERCE_BASE_URL=${VALUES.FLOWMERCE_BASE_URL}`,
      `FLOWMERCE_CLIENT_SECRET=${VALUES.FLOWMERCE_CLIENT_SECRET}`,
      `FLOWMERCE_REDIRECT_URI=${VALUES.FLOWMERCE_REDIRECT_URI}`,
      '',
    ].join('\r\n'))
    expect(after.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
  })

  it('ajoute un saut de ligne avant les nouvelles clés si le fichier n’en a pas en fin', () => {
    expect(updateAppEnvContent('FLOWMERCE_ENCRYPTION_KEY=k', VALUES)).toBe(
      `FLOWMERCE_ENCRYPTION_KEY=k\n${APPENDED_LF}\n`,
    )
  })

  it('fichier vide : les quatre clés seulement', () => {
    expect(updateAppEnvContent('', VALUES)).toBe(`${APPENDED_LF}\n`)
  })

  it('est idempotent', () => {
    const once = updateAppEnvContent('FLOWMERCE_API_URL=http://x\r\nFLOWMERCE_ENCRYPTION_KEY=k\r\n', VALUES)
    expect(updateAppEnvContent(once, VALUES)).toBe(once)
  })

  it.each(['a b', 'a\nb', 'a"b', '$X', 'a#b', ''])('refuse la valeur %j', (value) => {
    expect(() => updateAppEnvContent('', { FLOWMERCE_CLIENT_ID: value })).toThrow()
  })
})

describe('localFlowmerceUrl (FLOWMERCE_BASE_URL depuis NEXT_PUBLIC_BASE_URL)', () => {
  it('vaut http://localhost:3001 par défaut', () => {
    expect(LOCAL_FLOWMERCE_URL).toBe('http://localhost:3001')
  })

  it.each([
    ['http://localhost:3001', 'http://localhost:3001'],
    ['http://localhost:3005', 'http://localhost:3005'],
    ['http://localhost:4000/', 'http://localhost:4000'],
    ['http://127.0.0.1:3002', 'http://127.0.0.1:3002'],
    ['http://LOCALHOST:3003', 'http://localhost:3003'],
  ])('reprend %j : %j', (raw, expected) => {
    expect(localFlowmerceUrl(raw)).toBe(expected)
  })

  it.each([
    undefined,
    null,
    3005,
    '',
    'localhost:3005',
    'https://localhost:3005',
    'http://localhost',
    'http://localhost:80',
    'http://flowmerce.example:3005',
    'http://localhost.evil.example:3005',
    'http://192.168.1.10:3005',
    'http://localhost:3005/app',
    'http://localhost:3005?x=1',
    'http://localhost:3005#x',
    'http://user:pass@localhost:3005',
    ' http://localhost:3005',
    'http://localhost:3005\n',
  ])('garde http://localhost:3001 pour %j', (raw) => {
    expect(localFlowmerceUrl(raw)).toBe(LOCAL_FLOWMERCE_URL)
  })

  it('donne une valeur acceptée par updateAppEnvContent', () => {
    expect(() => updateAppEnvContent('', { FLOWMERCE_BASE_URL: localFlowmerceUrl('http://127.0.0.1:3002/') })).not.toThrow()
  })
})

describe('writeAppEnv (après la transaction)', () => {
  const SECRET = 'fms_secret-qui-ne-doit-jamais-sortir'
  const values = { ...VALUES, FLOWMERCE_CLIENT_SECRET: SECRET }
  const fsError = (code: string) =>
    Object.assign(new Error(`${code}: operation not permitted, open 'C:\\app\\.env' ${SECRET}`), { code })

  it('relit le fichier puis l’écrit, mis à jour', () => {
    const write = vi.fn()
    const res = writeAppEnv('C:\\app\\.env', values, { read: () => 'X=1\n', write })
    expect(res).toEqual({ ok: true })
    expect(write).toHaveBeenCalledExactlyOnceWith('C:\\app\\.env', updateAppEnvContent('X=1\n', values))
  })

  it.each([
    ['l’écriture', 'EPERM', 'write'],
    ['l’écriture', 'EBUSY', 'write'],
    ['la relecture', 'ENOENT', 'read'],
  ] as const)('échec de %s (%s) : nouveau secret en base, relancer le seed, sans secret ni message brut', (_label, code, step) => {
    const files = {
      read: step === 'read' ? () => { throw fsError(code) } : () => 'X=1\n',
      write: step === 'write' ? () => { throw fsError(code) } : vi.fn(),
    }
    const res = writeAppEnv('C:\\app\\.env', values, files)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error).toContain(`(${code})`)
    expect(res.error).toContain('C:\\app\\.env')
    expect(res.error).toContain('La base a déjà reçu un nouveau secret')
    expect(res.error).toContain('relancez le seed')
    expect(res.error).not.toContain(SECRET)
    expect(res.error).not.toContain('operation not permitted')
  })

  it('erreur sans code lisible : « erreur inconnue », toujours sans secret', () => {
    const res = writeAppEnv('C:\\app\\.env', values, {
      read: () => 'X=1\n',
      write: () => { throw Object.assign(new Error(SECRET), { code: `x ${SECRET}` }) },
    })
    expect(res).toMatchObject({ ok: false })
    if (res.ok) return
    expect(res.error).toContain('(erreur inconnue)')
    expect(res.error).not.toContain(SECRET)
  })

  it('valeur refusée par updateAppEnvContent : même message, rien d’écrit', () => {
    const write = vi.fn()
    const res = writeAppEnv('C:\\app\\.env', { FLOWMERCE_CLIENT_SECRET: `${SECRET} $X` }, { read: () => '', write })
    expect(res).toMatchObject({ ok: false })
    expect(write).not.toHaveBeenCalled()
    if (!res.ok) expect(res.error).not.toContain(SECRET)
  })
})

describe('checkAppEnvTarget', () => {
  let root: string
  let savedCeiling: string | undefined
  const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, stdio: 'ignore' }).status

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'youcan-seed-'))
    // Aucun dépôt parent ne doit être trouvé au-dessus du dossier temporaire.
    savedCeiling = process.env.GIT_CEILING_DIRECTORIES
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(root)

    mkdirSync(path.join(root, 'flowmerce'))
    mkdirSync(path.join(root, 'app-ignore'))
    mkdirSync(path.join(root, 'app-suivi'))
    mkdirSync(path.join(root, 'hors-git'))
    for (const dir of ['app-ignore', 'app-suivi']) expect(git(path.join(root, dir), 'init', '-q')).toBe(0)
    writeFileSync(path.join(root, 'app-ignore', '.gitignore'), '.env\n')
    writeFileSync(path.join(root, 'app-ignore', '.env'), 'X=1\n')
    writeFileSync(path.join(root, 'app-ignore', 'app.env'), 'X=1\n')
    writeFileSync(path.join(root, 'app-suivi', '.env'), 'X=1\n')
    writeFileSync(path.join(root, 'hors-git', '.env'), 'X=1\n')
    writeFileSync(path.join(root, 'flowmerce', '.env'), 'X=1\n')
  })

  afterAll(() => {
    if (savedCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
    else process.env.GIT_CEILING_DIRECTORIES = savedCeiling
    rmSync(root, { recursive: true, force: true })
  })

  it('accepte un .env ignoré par git dans son dépôt', () => {
    const target = path.join(root, 'app-ignore', '.env')
    expect(checkAppEnvTarget(target, path.join(root, 'flowmerce'))).toEqual({ ok: true, path: target })
  })

  it.each([
    ['un autre nom que .env', 'app-ignore/app.env', /s'appeler \.env/],
    ['un fichier absent', 'app-suivi/sous-dossier/.env', /introuvable/],
    ['un .env que git n’ignore pas', 'app-suivi/.env', /git n'ignore pas/],
    ['un dossier hors dépôt git', 'hors-git/.env', /impossible de vérifier/],
    ['le dépôt Flowmerce lui-même', 'flowmerce/.env', /dépôt Flowmerce/],
  ])('refuse %s', (_label, rel, message) => {
    const res = checkAppEnvTarget(path.join(root, rel), path.join(root, 'flowmerce'))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(message)
  })
})

describe('parseSeedArgs', () => {
  it('sans option : comportement inchangé', () => {
    expect(parseSeedArgs([])).toEqual({ ok: true, testVendors: false, envApp: null })
    expect(parseSeedArgs(['--vendeurs-test'])).toEqual({ ok: true, testVendors: true, envApp: null })
  })

  it('--plateforme-youcan --env-app <chemin>, combinable avec --vendeurs-test', () => {
    expect(parseSeedArgs(['--vendeurs-test', '--plateforme-youcan', '--env-app', 'C:\\app\\.env'])).toEqual({
      ok: true, testVendors: true, envApp: 'C:\\app\\.env',
    })
  })

  it.each([
    [['--plateforme-youcan']],
    [['--plateforme-youcan', '--env-app']],
    [['--plateforme-youcan', '--env-app', '--vendeurs-test']],
    [['--env-app', 'C:\\app\\.env']],
  ])('refuse %j', (argv) => {
    expect(parseSeedArgs(argv).ok).toBe(false)
  })
})
