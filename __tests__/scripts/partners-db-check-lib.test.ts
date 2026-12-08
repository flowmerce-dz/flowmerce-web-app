// Sécurité du script de vérification sur base temporaire
// (scripts/partners-db-check.mjs), sans connexion à une base.

import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  CHECK_DB,
  MARKER,
  buildCheckUrl,
  checkServerIsLocal,
  createMarkedDatabase,
  loadDatabaseUrl,
} from '../../scripts/partners-db-check-lib.mjs'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('loadDatabaseUrl', () => {
  it('charge l’environnement en mode développement (jamais .env.production*)', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://u:p@localhost:5432/app')
    const loadEnvConfig = vi.fn()
    expect(loadDatabaseUrl('/racine', loadEnvConfig)).toBe('postgresql://u:p@localhost:5432/app')
    expect(loadEnvConfig).toHaveBeenCalledTimes(1)
    expect(loadEnvConfig.mock.calls[0][0]).toBe('/racine')
    expect(loadEnvConfig.mock.calls[0][1]).toBe(true)
  })
})

describe('checkServerIsLocal', () => {
  it.each([
    'postgresql://u:p@localhost:5432/app',
    'postgresql://u:p@LOCALHOST/app',
    'postgresql://u:p@127.0.0.1:5432/app',
    'postgresql://u:p@[::1]:5432/app',
  ])('accepte %s', (raw) => {
    expect(checkServerIsLocal(new URL(raw), false)).toEqual({ ok: true })
  })

  it.each([
    'postgresql://u:p@db.example.com:5432/app',
    'postgresql://u:p@10.0.0.5/app',
    'postgresql://u:p@127.0.0.2/app',
    'postgresql://u:p@localhost.example.com/app',
    // Le pilote pg préfère le paramètre host au nom d'hôte de l'URL.
    'postgresql://u:p@localhost/app?host=db.example.com',
    'postgresql://u:p@localhost/app?hostaddr=10.0.0.5',
    // Socket Unix / hôte vide : non vérifiable, refusé.
    'postgresql:///app?host=/var/run/postgresql',
  ])('refuse %s sans --allow-remote, sans divulguer l’URL', (raw) => {
    const r = checkServerIsLocal(new URL(raw), false)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.message).toContain('--allow-remote')
    expect(r.message).not.toContain('u:p')
    expect(r.message).not.toContain('example.com')
  })

  it('accepte un serveur distant avec --allow-remote', () => {
    expect(checkServerIsLocal(new URL('postgresql://u:p@db.example.com/app'), true)).toEqual({ ok: true })
  })
})

describe('buildCheckUrl', () => {
  it('même serveur, base temporaire', () => {
    const r = buildCheckUrl('postgresql://u:p@localhost:5432/app?schema=public')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.check!.pathname).toBe(`/${CHECK_DB}`)
    expect(r.check!.host).toBe('localhost:5432')
    expect(r.main!.pathname).toBe('/app')
  })

  it('refuse une DATABASE_URL qui pointe déjà sur la base de vérification', () => {
    expect(buildCheckUrl(`postgresql://u:p@localhost/${CHECK_DB}`).ok).toBe(false)
  })
})

describe('createMarkedDatabase', () => {
  function fakeAdmin(opts: { exists?: boolean; failComment?: boolean; failDrop?: boolean; failCreate?: boolean } = {}) {
    const statements: string[] = []
    const query = vi.fn(async (sql: string) => {
      statements.push(sql.trim().split(/\s+/).slice(0, 3).join(' '))
      if (sql.includes('FROM pg_database')) return { rows: opts.exists ? [{ datname: CHECK_DB, comment: MARKER }] : [] }
      if (sql.startsWith('CREATE DATABASE') && opts.failCreate) throw new Error('permission denied')
      if (sql.startsWith('COMMENT ON DATABASE') && opts.failComment) throw new Error('must be owner')
      if (sql.startsWith('DROP DATABASE') && opts.failDrop) throw new Error('in use')
      return { rows: [] }
    })
    return { admin: { query }, statements, query }
  }

  it('crée puis marque la base', async () => {
    const { admin, query } = fakeAdmin()
    expect(await createMarkedDatabase(admin)).toEqual({ ok: true })
    const sqls = query.mock.calls.map((c) => c[0] as string)
    expect(sqls[1]).toBe(`CREATE DATABASE "${CHECK_DB}"`)
    expect(sqls[2]).toBe(`COMMENT ON DATABASE "${CHECK_DB}" IS '${MARKER}'`)
    expect(sqls.some((s) => s.startsWith('DROP'))).toBe(false)
  })

  it('base déjà existante → exit 2, rien créé ni supprimé', async () => {
    const { admin, query } = fakeAdmin({ exists: true })
    expect(await createMarkedDatabase(admin)).toMatchObject({ ok: false, exitCode: 2 })
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('CREATE refusé → exit 3, aucune suppression', async () => {
    const { admin, query } = fakeAdmin({ failCreate: true })
    expect(await createMarkedDatabase(admin)).toMatchObject({ ok: false, exitCode: 3 })
    expect(query.mock.calls.some((c) => (c[0] as string).startsWith('DROP'))).toBe(false)
  })

  it('COMMENT refusé après CREATE → la base créée est supprimée, échec non nul', async () => {
    const { admin, query } = fakeAdmin({ failComment: true })
    const r = await createMarkedDatabase(admin)
    expect(r).toMatchObject({ ok: false, exitCode: 1 })
    const sqls = query.mock.calls.map((c) => c[0] as string)
    expect(sqls.at(-1)).toBe(`DROP DATABASE "${CHECK_DB}"`)
  })

  it('COMMENT puis DROP refusés → échec non nul qui demande une suppression manuelle', async () => {
    const { admin } = fakeAdmin({ failComment: true, failDrop: true })
    const r = await createMarkedDatabase(admin)
    expect(r).toMatchObject({ ok: false, exitCode: 1 })
    if (r.ok) return
    expect(r.message).toContain('à la main')
  })
})
