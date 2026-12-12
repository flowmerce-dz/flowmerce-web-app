import { describe, it, expect } from 'vitest'
import dotenv from 'dotenv'
import {
  LOCAL_HOSTS,
  describeDbUrl,
  describeHttpUrl,
  extractEnvKeys,
  buildChildEnv,
  checkEnv,
} from '@/scripts/youcan-local/guard.mjs'
import { buildLocalEnvContent, generateSecret } from '@/scripts/youcan-local/init-env.mjs'

const LOCAL_DB = 'postgresql://flowmerce_local:flowmerce_local@127.0.0.1:5434/flowmerce_youcan'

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
})

describe('describeHttpUrl', () => {
  it('accepte un hôte local', () => {
    expect(describeHttpUrl('http://127.0.0.1:9').ok).toBe(true)
    expect(describeHttpUrl('http://localhost:3001').ok).toBe(true)
  })

  it('refuse un hôte distant', () => {
    expect(describeHttpUrl('https://abcd.supabase.co').ok).toBe(false)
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
})

describe('extractEnvKeys', () => {
  const content = [
    '# commentaire : IGNORE_ME=1',
    'PLAIN=valeur-simple',
    'export EXPORTED=valeur-exportee',
    'COLON: valeur-deux-points',
    'QUOTED="valeur entre guillemets"',
    "SINGLE='autre valeur'",
    'MULTI="-----BEGIN PRIVATE KEY-----',
    'ligne secrete du milieu',
    '-----END PRIVATE KEY-----"',
    '  INDENTED = valeur-indentee',
    'DOTTED.NAME=x',
    '',
  ].join('\n')

  it('relève tous les noms, sous toutes leurs formes', () => {
    const keys = extractEnvKeys(content)
    for (const k of ['PLAIN', 'EXPORTED', 'COLON', 'QUOTED', 'SINGLE', 'MULTI', 'INDENTED', 'DOTTED.NAME']) {
      expect(keys).toContain(k)
    }
  })

  it('ignore les commentaires', () => {
    expect(extractEnvKeys(content)).not.toContain('IGNORE_ME')
  })

  it('ne renvoie que des noms, jamais de valeur', () => {
    const out = JSON.stringify(extractEnvKeys(content))
    for (const v of ['valeur-simple', 'valeur-exportee', 'valeur-deux-points', 'entre guillemets',
      'autre valeur', 'BEGIN PRIVATE KEY', 'ligne secrete', 'valeur-indentee']) {
      expect(out).not.toContain(v)
    }
  })

  it('gère les fins de ligne Windows', () => {
    expect(extractEnvKeys('A=1\r\nB=2\r\n')).toEqual(expect.arrayContaining(['A', 'B']))
  })
})

describe('buildChildEnv', () => {
  it('met à vide une clé étrangère absente du fichier local', () => {
    const env = buildChildEnv({ inherited: {}, localValues: {}, foreignKeys: ['TELEGRAM_VENDOR_BOT_TOKEN'] })
    expect(env.TELEGRAM_VENDOR_BOT_TOKEN).toBe('')
  })

  it('laisse gagner la valeur locale, même contre le shell', () => {
    const env = buildChildEnv({
      inherited:   { DATABASE_URL: 'postgresql://u:p@ep-xxx.eu-central-1.aws.neon.tech/neondb' },
      localValues: { DATABASE_URL: LOCAL_DB },
      foreignKeys: ['DATABASE_URL'],
    })
    expect(env.DATABASE_URL).toBe(LOCAL_DB)
  })

  it('conserve le reste de l’environnement hérité', () => {
    const env = buildChildEnv({ inherited: { PATH: '/usr/bin' }, localValues: {}, foreignKeys: [] })
    expect(env.PATH).toBe('/usr/bin')
  })

  it('produit, dans un cas réaliste, un environnement qui passe checkEnv', () => {
    const local = dotenv.parse(buildLocalEnvContent(generateSecret))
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
    })
    expect(env.GMAIL_APP_PASSWORD).toBe('')
    expect(checkEnv(env)).toMatchObject({ ok: true, errors: [] })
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
    ['variable d’envoi',     { SMTP_PASS: SECRET, TELEGRAM_VENDOR_BOT_TOKEN: SECRET }],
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
  const parsed = dotenv.parse(content)

  it('produit un fichier qui passe checkEnv', () => {
    expect(checkEnv(parsed)).toMatchObject({ ok: true, errors: [] })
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
    const again = dotenv.parse(buildLocalEnvContent(fake))
    expect(n).toBe(5)
    expect(again.AUTH_SECRET).toBe('secret-factice-numero-000000000001')
  })
})
