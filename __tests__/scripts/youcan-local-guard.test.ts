import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import dotenv from 'dotenv'
import {
  LOCAL_HOSTS,
  describeDbUrl,
  describeHttpUrl,
  extractEnvKeys,
  buildChildEnv,
  checkEnv,
  checkLocalValues,
  parseEnvContent,
  resolveSpawn,
} from '@/scripts/youcan-local/guard.mjs'
import { buildLocalEnvContent, generateSecret } from '@/scripts/youcan-local/init-env.mjs'

const LOCAL_DB = 'postgresql://flowmerce_local:flowmerce_local@127.0.0.1:5434/flowmerce_youcan'
const NEON_DB = 'postgresql://u:p@ep-factice.neon.tech/db'

// Environnement minimal valide, tel que le lanceur le construit.
function localEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    DATABASE_URL:         LOCAL_DB,
    DIRECT_URL:           LOCAL_DB,
    SUPABASE_URL:         'http://127.0.0.1:9',
    ML_API_URL:           'http://127.0.0.1:9',
    NEXT_PUBLIC_BASE_URL: 'http://localhost:3001',
    ML_ENABLED:           'false',
    SMTP_PASS:            '',
    TELEGRAM_VENDOR_BOT_TOKEN: '',
    ...overrides,
  }
}

describe('describeDbUrl', () => {
  it('ne connaît que deux hôtes locaux', () => {
    expect(LOCAL_HOSTS).toEqual(['localhost', '127.0.0.1'])
  })

  it.each([
    ['postgresql://u:p@localhost:5434/db', 'localhost'],
    ['postgresql://u:p@127.0.0.1:5434/db', '127.0.0.1'],
    ['postgres://u:p@LOCALHOST:5434/db', 'localhost'],
  ])('accepte %s', (url, host) => {
    const d = describeDbUrl(url)
    expect(d.ok).toBe(true)
    expect(d.host).toBe(host)
    expect(d.port).toBe('5434')
    expect(d.database).toBe('db')
  })

  it('prend 5432 comme port par défaut', () => {
    expect(describeDbUrl('postgresql://u:p@localhost/db').port).toBe('5432')
  })

  it.each([
    ['Neon',                     'postgresql://u:p@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require'],
    ['Supabase',                 'postgresql://u:p@aws-0-eu.pooler.supabase.com:6543/postgres'],
    ['localhost en sous-domaine', 'postgresql://u:p@localhost.evil.com/db'],
    ['127.0.0.1 en sous-domaine', 'postgresql://u:p@127.0.0.1.nip.io/db'],
    ['@ dans l’autorité',         'postgresql://u:p@127.0.0.1:5434@evil.com/db'],
    ['paramètre host',            'postgresql://u:p@localhost/db?host=x.neon.tech'],
    ['paramètre hostaddr',        'postgresql://u:p@localhost/db?hostaddr=1.2.3.4'],
    ['paramètre HOST en capitales', 'postgresql://u:p@localhost/db?HOST=x.neon.tech'],
    ['hôte vide (socket)',        'postgresql:///db'],
    ['IPv6 ::1',                  'postgresql://u:p@[::1]:5434/db'],
    ['autre protocole',           'mysql://u:p@localhost:3306/db'],
    ['chaîne non-URL',            'pas une url'],
    ['valeur vide',               ''],
  ])('refuse : %s', (_label, url) => {
    const d = describeDbUrl(url)
    expect(d.ok).toBe(false)
    expect(d.error).toBeTruthy()
  })

  it('refuse une valeur absente', () => {
    expect(describeDbUrl(undefined).ok).toBe(false)
  })

  // La valeur vérifiée doit être exactement celle que l'enfant reçoit : le
  // parseur d'URL retire espaces et retours à la ligne sans le dire.
  it.each([
    ['espace avant',          ` ${LOCAL_DB}`],
    ['espace après',          `${LOCAL_DB} `],
    ['retour à la ligne final', `${LOCAL_DB}\n`],
    ['tabulation interne',    'postgresql://u:p@local\thost:5434/db'],
    ['retour à la ligne interne', 'postgresql://u:p@localhost:5434/flowmerce\n_youcan'],
  ])('refuse une adresse avec %s, sans la nettoyer', (_label, url) => {
    const d = describeDbUrl(url)
    expect(d.ok).toBe(false)
    expect(d.error).toMatch(/espace ou caractère de contrôle/)
  })
})

describe('describeHttpUrl', () => {
  it('accepte un hôte local', () => {
    expect(describeHttpUrl('http://127.0.0.1:9').ok).toBe(true)
    expect(describeHttpUrl('http://localhost:3001').ok).toBe(true)
  })

  it('refuse un hôte distant', () => {
    expect(describeHttpUrl('https://abcd.supabase.co').ok).toBe(false)
  })

  it('refuse une adresse entourée d’espaces', () => {
    expect(describeHttpUrl(' http://127.0.0.1:9').ok).toBe(false)
    expect(describeHttpUrl('http://localhost:3001 ').ok).toBe(false)
  })
})

describe('checkEnv', () => {
  it('accepte un environnement local complet', () => {
    const r = checkEnv(localEnv())
    expect(r.errors).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.summary).toContain('DATABASE_URL → hôte 127.0.0.1, port 5434, base flowmerce_youcan')
  })

  it('refuse une DATABASE_URL absente', () => {
    const r = checkEnv(localEnv({ DATABASE_URL: undefined }))
    expect(r.ok).toBe(false)
    expect(r.errors.some((e) => e.startsWith('DATABASE_URL'))).toBe(true)
  })

  it('refuse une DIRECT_URL distante même si DATABASE_URL est locale', () => {
    const r = checkEnv(localEnv({ DIRECT_URL: 'postgresql://u:p@ep-xxx.eu-central-1.aws.neon.tech/neondb' }))
    expect(r.ok).toBe(false)
    expect(r.errors.some((e) => e.startsWith('DIRECT_URL'))).toBe(true)
  })

  it('refuse une DATABASE_URL entourée d’espaces', () => {
    const r = checkEnv(localEnv({ DATABASE_URL: `${LOCAL_DB} ` }))
    expect(r.ok).toBe(false)
  })

  it('refuse une SUPABASE_URL distante', () => {
    const r = checkEnv(localEnv({ SUPABASE_URL: 'https://abcd.supabase.co' }))
    expect(r.ok).toBe(false)
    expect(r.errors.some((e) => e.startsWith('SUPABASE_URL'))).toBe(true)
  })

  it('refuse une ML_API_URL distante', () => {
    const r = checkEnv(localEnv({ ML_API_URL: 'https://ml.flowmerce.dz' }))
    expect(r.ok).toBe(false)
    expect(r.errors.some((e) => e.startsWith('ML_API_URL'))).toBe(true)
  })

  it('refuse ML_ENABLED=true', () => {
    const r = checkEnv(localEnv({ ML_ENABLED: 'true' }))
    expect(r.ok).toBe(false)
    expect(r.errors.some((e) => e.startsWith('ML_ENABLED'))).toBe(true)
  })

  it.each(['TELEGRAM_VENDOR_BOT_TOKEN', 'GMAIL_APP_PASSWORD', 'SMTP_PASS', 'WHATSAPP_ACCESS_TOKEN', 'MAIL_FROM'])(
    'refuse %s renseignée, l’accepte vide',
    (name) => {
      const filled = checkEnv(localEnv({ [name]: 'valeur-reelle' }))
      expect(filled.ok).toBe(false)
      expect(filled.errors.some((e) => e.startsWith(name))).toBe(true)

      expect(checkEnv(localEnv({ [name]: '' })).ok).toBe(true)
    },
  )

  describe('noms sans tenir compte de la casse (Windows)', () => {
    it.each(['smtp_pass', 'gmail_app_password', 'Telegram_Vendor_Bot_Token', 'mail_from'])(
      'refuse %s renseignée',
      (name) => {
        const r = checkEnv(localEnv({ [name]: 'FAUX' }))
        expect(r.ok).toBe(false)
        expect(r.errors.some((e) => e.startsWith(name))).toBe(true)
      },
    )

    it('refuse ml_enabled=true en minuscules', () => {
      expect(checkEnv(localEnv({ ml_enabled: 'true' })).ok).toBe(false)
    })

    it('refuse une DATABASE_URL présente sous deux casses', () => {
      const r = checkEnv(localEnv({ database_url: NEON_DB }))
      expect(r.ok).toBe(false)
      expect(r.errors.some((e) => e.includes('casses différentes'))).toBe(true)
    })
  })
})

describe('extractEnvKeys', () => {
  const content = [
    '# commentaire : IGNORE_ME=1',
    'PLAIN=valeur-simple',
    'export EXPORTED=valeur-exportee',
    'COLON: valeur-deux-points',
    'QUOTED="valeur entre guillemets"',
    "SINGLE='autre valeur'",
    'BACKTICK=`valeur entre backticks`',
    'MULTI="-----BEGIN PRIVATE KEY-----',
    'ligne secrete du milieu',
    '-----END PRIVATE KEY-----"',
    '  INDENTED = valeur-indentee',
    'DOTTED.NAME=x',
    '',
  ].join('\n')

  it('relève tous les noms, sous toutes leurs formes', () => {
    const keys = extractEnvKeys(content)
    for (const k of ['PLAIN', 'EXPORTED', 'COLON', 'QUOTED', 'SINGLE', 'BACKTICK', 'MULTI', 'INDENTED', 'DOTTED.NAME']) {
      expect(keys).toContain(k)
    }
  })

  it('ignore les commentaires', () => {
    expect(extractEnvKeys(content)).not.toContain('IGNORE_ME')
  })

  it('ne renvoie que des noms, jamais de valeur', () => {
    const out = JSON.stringify(extractEnvKeys(content))
    for (const v of ['valeur-simple', 'valeur-exportee', 'valeur-deux-points', 'entre guillemets',
      'autre valeur', 'backticks', 'BEGIN PRIVATE KEY', 'ligne secrete', 'valeur-indentee']) {
      expect(out).not.toContain(v)
    }
  })

  it('gère les fins de ligne Windows', () => {
    expect(extractEnvKeys('A=1\r\nB=2\r\n')).toEqual(expect.arrayContaining(['A', 'B']))
  })

  it('ne prend pas une ligne interne d’une clé PEM pour un nom', () => {
    const pem = [
      'PRIVATE_KEY="-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC=',
      'abcDEF0123456789:',
      '-----END PRIVATE KEY-----"',
      'APRES=1',
    ].join('\n')
    const keys = extractEnvKeys(pem)
    expect(keys).toEqual(expect.arrayContaining(['PRIVATE_KEY', 'APRES']))
    expect(keys).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC')
    expect(keys).not.toContain('abcDEF0123456789')
  })

  it('reprend toutes les lignes si un guillemet reste ouvert à la fin du fichier', () => {
    const open = [
      'A="debut jamais referme',
      `DATABASE_URL=${NEON_DB}`,
      'TELEGRAM_VENDOR_BOT_TOKEN: faux',
    ].join('\n')
    expect(extractEnvKeys(open)).toEqual(expect.arrayContaining(['A', 'DATABASE_URL', 'TELEGRAM_VENDOR_BOT_TOKEN']))
  })

  it('garde une clé quand la fermeture est suivie d’autre chose (dotenv relit alors ligne à ligne)', () => {
    const tricky = ['A="x', 'B=fuite" suite', 'C=1'].join('\n')
    expect(extractEnvKeys(tricky)).toEqual(expect.arrayContaining(['A', 'B', 'C']))
  })

  // Les chargeurs réels (prisma.config.ts, Next.js) utilisent dotenv : aucune
  // clé que dotenv trouve ne doit manquer.
  it.each([
    ['PEM', 'K="-----BEGIN-----\nMIIE=\n-----END-----"\nL=1'],
    ['guillemet ouvert', 'A="x\nB=2\nC: 3'],
    ['fermeture suivie de texte', 'A="x\nB=y" z\nC=1'],
    ['guillemet échappé', 'A="x\\"\nB=2\nC="y"'],
    ['valeur sur la ligne suivante', 'A=\n"x\nB=2\n"\nC=3'],
    ['deux-points sans espace', 'A:"x\nB=2\n"'],
    ['backticks et simples', "A=`x\nB=2`\nC='y\nD=3'\nE=4"],
    ['CRLF', 'A="x\r\ny"\r\nB=2\r\n'],
  ])('contient toutes les clés que dotenv trouve : %s', (_label, text) => {
    const keys = extractEnvKeys(text)
    for (const k of Object.keys(dotenv.parse(text))) expect(keys).toContain(k)
  })
})

describe('buildChildEnv', () => {
  it('met à vide une clé étrangère absente du fichier local', () => {
    const env = buildChildEnv({ inherited: {}, localValues: {}, foreignKeys: ['TELEGRAM_VENDOR_BOT_TOKEN'], platform: 'linux' })
    expect(env.TELEGRAM_VENDOR_BOT_TOKEN).toBe('')
  })

  it('laisse gagner la valeur locale, même contre le shell', () => {
    const env = buildChildEnv({
      inherited:   { DATABASE_URL: 'postgresql://u:p@ep-xxx.eu-central-1.aws.neon.tech/neondb' },
      localValues: { DATABASE_URL: LOCAL_DB },
      foreignKeys: ['DATABASE_URL'],
      platform:    'linux',
    })
    expect(env.DATABASE_URL).toBe(LOCAL_DB)
  })

  it('conserve le reste de l’environnement hérité', () => {
    const env = buildChildEnv({ inherited: { PATH: '/usr/bin' }, localValues: {}, foreignKeys: [], platform: 'linux' })
    expect(env.PATH).toBe('/usr/bin')
  })

  describe('sous Windows', () => {
    it('retire une variable héritée qui ne diffère d’une clé locale que par la casse', () => {
      const env = buildChildEnv({
        inherited:   { smtp_pass: 'FAUX', database_url: NEON_DB, Path: 'C:\\Windows' },
        localValues: { SMTP_PASS: '', DATABASE_URL: LOCAL_DB },
        foreignKeys: [],
        platform:    'win32',
      })
      expect(env).not.toHaveProperty('smtp_pass')
      expect(env).not.toHaveProperty('database_url')
      expect(env.SMTP_PASS).toBe('')
      expect(env.DATABASE_URL).toBe(LOCAL_DB)
      expect(env.Path).toBe('C:\\Windows')
      expect(checkEnv({ ...localEnv(), ...env }).ok).toBe(true)
    })

    it('retire une variable héritée qui ne diffère d’une clé neutralisée que par la casse', () => {
      const env = buildChildEnv({
        inherited:   { gmail_app_password: 'FAUX' },
        localValues: {},
        foreignKeys: ['GMAIL_APP_PASSWORD'],
        platform:    'win32',
      })
      expect(env).not.toHaveProperty('gmail_app_password')
      expect(env.GMAIL_APP_PASSWORD).toBe('')
    })

    it('ne retire rien hors Windows, mais checkEnv refuse alors la variable', () => {
      const env = buildChildEnv({
        inherited:   { smtp_pass: 'FAUX' },
        localValues: { SMTP_PASS: '' },
        foreignKeys: [],
        platform:    'linux',
      })
      expect(env.smtp_pass).toBe('FAUX')
      expect(checkEnv({ ...localEnv(), ...env }).ok).toBe(false)
    })
  })

  it('produit, dans un cas réaliste, un environnement qui passe checkEnv', () => {
    const local = parseEnvContent(buildLocalEnvContent(generateSecret))
    const foreign = extractEnvKeys([
      'DATABASE_URL="postgresql://u:p@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require"',
      'DIRECT_URL="postgresql://u:p@ep-xxx.eu-central-1.aws.neon.tech/neondb"',
      'SUPABASE_URL=https://abcd.supabase.co',
      'TELEGRAM_VENDOR_BOT_TOKEN=123456:ABC',
      'GMAIL_APP_PASSWORD=abcd efgh ijkl mnop',
      'ML_ENABLED=true',
    ].join('\n'))
    const env = buildChildEnv({
      inherited:   { PATH: '/usr/bin', DATABASE_URL: 'postgresql://u:p@db.supabase.co/postgres' },
      localValues: local,
      foreignKeys: foreign,
      platform:    'linux',
    })
    expect(env.GMAIL_APP_PASSWORD).toBe('')
    expect(checkEnv(env)).toMatchObject({ ok: true, errors: [] })
  })
})

describe('checkLocalValues', () => {
  it.each([
    ['accolades',      'postgresql://u:p@127.0.0.1:5434/db?application_name=a' + '${PARAM_HOTE}'],
    ['sans accolades', 'prefixe-$PARAM_HOTE'],
    ['échappé',        'valeur\\$echappee'],
    ['seul',           '$'],
  ])('refuse un « $ » (%s), en nommant la variable sans afficher sa valeur', (_label, value) => {
    const r = checkLocalValues({ DATABASE_URL: value, AUTH_SECRET: 'sans-dollar' })
    expect(r.ok).toBe(false)
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toMatch(/^DATABASE_URL contient le caractère « \$ »/)
    expect(r.errors[0]).not.toContain('PARAM_HOTE')
    expect(r.errors[0]).not.toContain('echappee')
  })

  it('accepte des valeurs sans « $ », vides comprises', () => {
    expect(checkLocalValues({ DATABASE_URL: LOCAL_DB, SMTP_PASS: '' })).toEqual({ ok: true, errors: [] })
  })

  it('accepte le fichier produit par init-env, qui ne contient jamais « $ »', () => {
    for (let i = 0; i < 20; i++) {
      const content = buildLocalEnvContent(generateSecret)
      expect(checkLocalValues(parseEnvContent(content)).ok).toBe(true)
    }
  })
})

describe('resolveSpawn', () => {
  const WIN_NODE = 'C:\\Program Files\\nodejs\\node.exe'
  const WIN_NPM_CLI = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js'
  const WIN_NPX_CLI = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js'
  const win = { platform: 'win32', execPath: WIN_NODE, fileExists: (p: string) => p === WIN_NPM_CLI || p === WIN_NPX_CLI }

  it('lance node avec l’exécutable Node.js courant', () => {
    expect(resolveSpawn('node', ['-e', '1'], win)).toEqual({ ok: true, file: WIN_NODE, args: ['-e', '1'] })
    expect(resolveSpawn('NODE.EXE', ['x'], win)).toEqual({ ok: true, file: WIN_NODE, args: ['x'] })
  })

  it('lance npm et npx par Node.js et le npm livré avec lui', () => {
    expect(resolveSpawn('npm', ['ci'], win)).toEqual({ ok: true, file: WIN_NODE, args: [WIN_NPM_CLI, 'ci'] })
    expect(resolveSpawn('npx', ['prisma', 'migrate', 'status'], win))
      .toEqual({ ok: true, file: WIN_NODE, args: [WIN_NPX_CLI, 'prisma', 'migrate', 'status'] })
    expect(resolveSpawn('npx.cmd', ['next'], win)).toEqual({ ok: true, file: WIN_NODE, args: [WIN_NPX_CLI, 'next'] })
  })

  it('refuse npm si npm-cli.js est introuvable', () => {
    const r = resolveSpawn('npm', ['ci'], { ...win, fileExists: () => false })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/npm-cli\.js introuvable/)
  })

  it('refuse un script .cmd ou .bat et conseille npx', () => {
    const r = resolveSpawn('prisma.cmd', ['generate'], win)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/npx prisma/)
    expect(resolveSpawn('outil.BAT', [], win).ok).toBe(false)
  })

  it('lance tel quel un autre exécutable, arguments intacts', () => {
    const args = ['" & echo X', '%DATABASE_URL%', 'a\nb']
    expect(resolveSpawn('docker', args, win)).toEqual({ ok: true, file: 'docker', args })
  })

  it('refuse sous Windows un argument avec retour à la ligne pour npm et npx', () => {
    for (const tool of ['npm', 'npx', 'NPX.cmd']) {
      for (const arg of ['x\necho INJECTION', 'x\recho INJECTION', 'x\r\n']) {
        const r = resolveSpawn(tool, ['argdump', arg, 'arg-suivant'], win)
        expect(r.ok).toBe(false)
        expect(r.error).toMatch(/retour à la ligne/)
        expect(r.error).not.toContain('INJECTION')
      }
    }
  })

  it('laisse passer pour npx sous Windows « & », « % » et « ! », que npm transmet intacts', () => {
    const args = ['a & b', '%DATABASE_URL%', 'c!d']
    expect(resolveSpawn('npx', args, win)).toEqual({ ok: true, file: WIN_NODE, args: [WIN_NPX_CLI, ...args] })
  })

  it('laisse passer un retour à la ligne pour node, lancé sans aucun shell', () => {
    expect(resolveSpawn('node', ['-e', 'a\nb'], win)).toEqual({ ok: true, file: WIN_NODE, args: ['-e', 'a\nb'] })
  })

  it('cherche npm à l’emplacement habituel hors Windows', () => {
    const posix = {
      platform:   'linux',
      execPath:   '/usr/local/bin/node',
      fileExists: (p: string) => p === '/usr/local/lib/node_modules/npm/bin/npx-cli.js',
    }
    expect(resolveSpawn('npx', ['next'], posix))
      .toEqual({ ok: true, file: '/usr/local/bin/node', args: ['/usr/local/lib/node_modules/npm/bin/npx-cli.js', 'next'] })
    expect(resolveSpawn('node', [], posix)).toEqual({ ok: true, file: '/usr/local/bin/node', args: [] })
  })
})

describe('aucune fuite de secret', () => {
  const SECRET = 'S3cr3t-Pa55'

  it.each([
    ['succès',               { DATABASE_URL: `postgresql://flowmerce_local:${SECRET}@127.0.0.1:5434/flowmerce_youcan` }],
    ['hôte distant',         { DATABASE_URL: `postgresql://neondb_owner:${SECRET}@ep-xxx.eu-central-1.aws.neon.tech/neondb` }],
    ['paramètre host',       { DIRECT_URL: `postgresql://u:${SECRET}@localhost/db?host=x.neon.tech` }],
    ['autre protocole',      { DIRECT_URL: `mysql://u:${SECRET}@localhost/db` }],
    ['URL illisible',        { DATABASE_URL: `postgresql://u:${SECRET}@local host/db` }],
    ['espaces autour',       { DATABASE_URL: ` postgresql://u:${SECRET}@127.0.0.1:5434/db ` }],
    ['casses différentes',   { database_url: `postgresql://u:${SECRET}@ep-xxx.neon.tech/db` }],
    ['variable d’envoi',     { SMTP_PASS: SECRET, TELEGRAM_VENDOR_BOT_TOKEN: SECRET, smtp_user: SECRET }],
  ])('%s', (_label, overrides) => {
    const r = checkEnv(localEnv(overrides))
    const out = JSON.stringify([r.summary, r.errors])
    expect(out).not.toContain(SECRET)
  })

  it('describeDbUrl ne renvoie ni l’utilisateur ni le mot de passe', () => {
    const out = JSON.stringify(describeDbUrl(`postgresql://neondb_owner:${SECRET}@127.0.0.1:5434/db`))
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain('neondb_owner')
  })
})

describe('buildLocalEnvContent', () => {
  const content = buildLocalEnvContent(generateSecret)
  const parsed = parseEnvContent(content)

  it('produit un fichier qui passe checkEnv (lu avec util.parseEnv, comme le lanceur)', () => {
    expect(checkEnv(parsed)).toMatchObject({ ok: true, errors: [] })
  })

  it('est lu de la même façon par dotenv', () => {
    expect(dotenv.parse(content)).toEqual(parsed)
  })

  it('contient 4 secrets distincts d’au moins 32 caractères', () => {
    const secrets = ['AUTH_SECRET', 'NEXTAUTH_SECRET', 'CRON_SECRET', 'ML_INTERNAL_SECRET'].map((k) => parsed[k])
    expect(new Set(secrets).size).toBe(4)
    for (const s of secrets) expect(s.length).toBeGreaterThanOrEqual(32)
  })

  it('fournit un mot de passe vendeur et des variables d’envoi vides', () => {
    expect(parsed.LOCAL_SEED_VENDOR_PASSWORD.length).toBeGreaterThanOrEqual(16)
    for (const k of ['SMTP_PASS', 'MAIL_FROM', 'WHATSAPP_ACCESS_TOKEN', 'TELEGRAM_VENDOR_BOT_TOKEN', 'TELEGRAM_CUSTOMER_BOT_TOKEN']) {
      expect(parsed[k]).toBe('')
    }
  })

  it('n’utilise que le générateur fourni (fonction pure)', () => {
    let n = 0
    const fake = () => `secret-factice-numero-${String(++n).padStart(12, '0')}`
    const again = parseEnvContent(buildLocalEnvContent(fake))
    expect(n).toBe(6)
    expect(again.AUTH_SECRET).toBe('secret-factice-numero-000000000001')
  })

  it('génère YOUCAN_APP_SECRET : 43 caractères base64url (32 octets), sans « $ », distinct des autres secrets', () => {
    const secret = parsed.YOUCAN_APP_SECRET
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(secret).not.toContain('$')
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32)
    for (const k of ['AUTH_SECRET', 'NEXTAUTH_SECRET', 'CRON_SECRET', 'ML_INTERNAL_SECRET']) {
      expect(parsed[k]).not.toBe(secret)
    }
    // Une nouvelle génération donne une autre valeur.
    expect(parseEnvContent(buildLocalEnvContent(generateSecret)).YOUCAN_APP_SECRET).not.toBe(secret)
  })
})

// ── Isolement réel : modules installés ───────────────────────────────────────
// Le lanceur met à '' chaque variable de .env.local absente du fichier local.
// L'isolement repose sur un comportement des chargeurs installés : ils ne
// remplacent pas une variable déjà définie, même vide. Pour Next.js, c'est le
// dotenv-expand 10 embarqué par @next/env (hasOwnProperty) ; dotenv-expand 12
// traiterait '' comme absente.
// Si ce test casse après une mise à jour de Next ou de dotenv, l'isolement ne
// tient plus.
describe('isolement réel : les chargeurs installés gardent les valeurs du lanceur', () => {
  let saved: Record<string, string | undefined>
  let dir: string
  const env = process.env as Record<string, string | undefined>

  beforeEach(() => {
    saved = { ...process.env }
    dir = mkdtempSync(path.join(tmpdir(), 'flowmerce-isolement-'))
    writeFileSync(path.join(dir, '.env.local'), [
      `DATABASE_URL=${NEON_DB}`,
      'TELEGRAM_VENDOR_BOT_TOKEN=faux',
      'CLE_TEMOIN_CHARGEE=oui',
      '',
    ].join('\n'))
    writeFileSync(path.join(dir, '.env'), '# vide\n')

    // État préparé par le lanceur : une URL locale, une variable vidée.
    env.DATABASE_URL = LOCAL_DB
    env.TELEGRAM_VENDOR_BOT_TOKEN = ''
    delete env.CLE_TEMOIN_CHARGEE
  })

  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!Object.prototype.hasOwnProperty.call(saved, k)) delete env[k]
    }
    Object.assign(env, saved)
    rmSync(dir, { recursive: true, force: true })
  })

  // Appelle le vrai loadEnvConfig de @next/env, comme next dev, sur `dir`.
  function nextLoadEnv() {
    // Sous vitest, NODE_ENV vaut « test » et Next.js ignorerait .env.local.
    env.NODE_ENV = 'development'

    // Module rechargé à neuf : @next/env mémorise l'environnement initial au
    // premier appel.
    const req = createRequire(import.meta.url)
    delete req.cache[req.resolve('@next/env')]
    const { loadEnvConfig } = req('@next/env') as typeof import('@next/env')

    const silent = { info: () => {}, error: () => {} }
    return loadEnvConfig(dir, true, silent, true)
  }

  it('@next/env (loadEnvConfig, comme next dev) ne remplace ni la valeur locale ni la valeur vide', () => {
    const { loadedEnvFiles } = nextLoadEnv()

    expect(loadedEnvFiles.map((f) => f.path)).toContain('.env.local')
    expect(env.CLE_TEMOIN_CHARGEE).toBe('oui') // le fichier a bien été chargé
    expect(env.DATABASE_URL).toBe(LOCAL_DB)
    expect(env.TELEGRAM_VENDOR_BOT_TOKEN).toBe('')
  })

  // Raison du refus de « $ » dans .env.youcan.local (checkLocalValues) : pour
  // une clé de .env.local, @next/env reprend la valeur locale et y remplace
  // ${X} par « process.env.X || valeur de X dans .env.local ». X neutralisée
  // vaut '' : c'est la vraie valeur de .env.local qui est insérée, après
  // checkEnv. Si ce test casse, le mécanisme a changé : le refus reste sans
  // danger, mais il faut réexaminer l'isolement.
  it('@next/env réinterprète les ${X} d’une valeur locale avec .env.local (d’où le refus de « $ »)', () => {
    writeFileSync(path.join(dir, '.env.local'), [
      `DATABASE_URL=${NEON_DB}`,
      'PARAM_HOTE=x&host=ep-factice.neon.tech',
      '',
    ].join('\n'))
    const before = 'postgresql://u:p@127.0.0.1:5434/db?application_name=a' + '${PARAM_HOTE}'
    env.DATABASE_URL = before
    env.PARAM_HOTE = '' // neutralisée par le lanceur

    expect(describeDbUrl(before).ok).toBe(true) // checkEnv l'aurait acceptée
    nextLoadEnv()

    expect(env.DATABASE_URL).toBe('postgresql://u:p@127.0.0.1:5434/db?application_name=ax&host=ep-factice.neon.tech')
    expect(describeDbUrl(env.DATABASE_URL).ok).toBe(false) // node-postgres viserait Neon
    expect(env.PARAM_HOTE).toBe('')
  })

  it('dotenv.config (comme prisma.config.ts) ne remplace ni la valeur locale ni la valeur vide', () => {
    dotenv.config({ path: [path.join(dir, '.env.local'), path.join(dir, '.env')], quiet: true })

    expect(env.CLE_TEMOIN_CHARGEE).toBe('oui') // le fichier a bien été chargé
    expect(env.DATABASE_URL).toBe(LOCAL_DB)
    expect(env.TELEGRAM_VENDOR_BOT_TOKEN).toBe('')
  })
})
