import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

type EnvModule = typeof import('@/lib/env')

function validEnv(): Record<string, string> {
  return {
    NODE_ENV: 'test',
    DATABASE_URL: 'https://db.example.com',
    DIRECT_URL: 'https://direct.example.com',
    NEXTAUTH_SECRET: 'a'.repeat(32),
    AUTH_SECRET: 'b'.repeat(32),
    SUPABASE_URL: 'https://supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY: 'some-key',
    CRON_SECRET: 'c'.repeat(32),
    ML_API_URL: 'https://ml.example.com/predict',
    ML_INTERNAL_SECRET: '12345678',
    NEXT_PUBLIC_BASE_URL: 'https://app.example.com',
  }
}

function setEnv(vars: Record<string, string>) {
  Object.entries(vars).forEach(([k, v]) => {
    process.env[k] = v
  })
}

function clearEnv(vars: Record<string, string>) {
  Object.keys(vars).forEach((k) => {
    delete process.env[k]
  })
}

describe('env', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    clearEnv(validEnv())
  })

  it('valide des variables d\'environnement correctes', async () => {
    setEnv(validEnv())
    const mod: EnvModule = await import('@/lib/env')
    expect(mod.env.DATABASE_URL).toBe('https://db.example.com')
    expect(mod.env.NODE_ENV).toBe('test')
    expect(mod.env.NEXT_PUBLIC_BASE_URL).toBe('https://app.example.com')
  })

  it('utilise development comme NODE_ENV par défaut', async () => {
    const vars = validEnv()
    delete vars.NODE_ENV
    setEnv(vars)
    const mod: EnvModule = await import('@/lib/env')
    expect(mod.env.NODE_ENV).toBe('development')
  })

  describe('variables WhatsApp (facultatives)', () => {
    const WA = ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_BUSINESS_ACCOUNT_ID']
    afterEach(() => WA.forEach((k) => delete process.env[k]))

    it('une valeur vide vaut absence et ne bloque pas le démarrage', async () => {
      setEnv(validEnv())
      WA.forEach((k) => { process.env[k] = '' })
      const mod: EnvModule = await import('@/lib/env')
      expect(mod.env.WHATSAPP_ACCESS_TOKEN).toBeUndefined()
      expect(mod.env.WHATSAPP_PHONE_NUMBER_ID).toBeUndefined()
    })

    it('conserve une valeur renseignée', async () => {
      setEnv({ ...validEnv(), WHATSAPP_PHONE_NUMBER_ID: '1481661498359966' })
      const mod: EnvModule = await import('@/lib/env')
      expect(mod.env.WHATSAPP_PHONE_NUMBER_ID).toBe('1481661498359966')
    })
  })

  describe('variables DZBuild (facultatives)', () => {
    const DZ = ['DZBUILD_CLIENT_ID', 'DZBUILD_CLIENT_SECRET', 'DZBUILD_REDIRECT_URI']
    afterEach(() => DZ.forEach((k) => delete process.env[k]))

    it('absentes ou vides : l\'application démarre', async () => {
      setEnv(validEnv())
      DZ.forEach((k) => { process.env[k] = '' })
      const mod: EnvModule = await import('@/lib/env')
      expect(mod.env.DZBUILD_CLIENT_ID).toBeUndefined()
      expect(mod.env.DZBUILD_CLIENT_SECRET).toBeUndefined()
      expect(mod.env.DZBUILD_REDIRECT_URI).toBeUndefined()
    })

    it('rejette une URL de redirection mal formée', async () => {
      setEnv({ ...validEnv(), DZBUILD_REDIRECT_URI: 'pas-une-url' })
      await expect(import('@/lib/env')).rejects.toThrow(/DZBUILD_REDIRECT_URI/)
    })
  })

  describe('validation DATABASE_URL', () => {
    it('rejette une DATABASE_URL manquante', async () => {
      const vars = validEnv()
      delete vars.DATABASE_URL
      setEnv(vars)
      await expect(import('@/lib/env')).rejects.toThrow()
    })

    it('rejette une DATABASE_URL invalide', async () => {
      const vars = validEnv()
      vars.DATABASE_URL = 'pas-une-url'
      setEnv(vars)
      await expect(import('@/lib/env')).rejects.toThrow()
    })
  })

  describe('validation NEXTAUTH_SECRET', () => {
    it('rejette un secret trop court', async () => {
      const vars = validEnv()
      vars.NEXTAUTH_SECRET = 'too-short'
      setEnv(vars)
      await expect(import('@/lib/env')).rejects.toThrow(
        /NEXTAUTH_SECRET must be at least 32 characters/,
      )
    })
  })

  describe('validation ML_ENABLED', () => {
    it('vaut "false" par défaut si absente', async () => {
      setEnv(validEnv())
      const mod: EnvModule = await import('@/lib/env')
      expect(mod.env.ML_ENABLED).toBe('false')
    })

    it('accepte "true"', async () => {
      const vars = { ...validEnv(), ML_ENABLED: 'true' }
      setEnv(vars)
      const mod: EnvModule = await import('@/lib/env')
      expect(mod.env.ML_ENABLED).toBe('true')
      clearEnv(vars)
    })

    it('rejette une autre valeur', async () => {
      const vars = { ...validEnv(), ML_ENABLED: 'oui' }
      setEnv(vars)
      await expect(import('@/lib/env')).rejects.toThrow()
      clearEnv(vars)
    })
  })

  describe('validation ML_API_URL', () => {
    it('rejette une URL invalide', async () => {
      const vars = validEnv()
      vars.ML_API_URL = 'not-a-url'
      setEnv(vars)
      await expect(import('@/lib/env')).rejects.toThrow()
    })
  })
})

describe('env - client-side guard', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    clearEnv(validEnv())
    vi.unstubAllGlobals()
  })

  it('interdit l\'accès à une variable serveur depuis le client', async () => {
    vi.stubGlobal('window', {})
    setEnv(validEnv())
    const mod: EnvModule = await import('@/lib/env')
    expect(() => mod.env.DATABASE_URL).toThrow(
      /Server-only variable "DATABASE_URL"/,
    )
  })

  it('autorise l\'accès à NEXT_PUBLIC_ depuis le client', async () => {
    vi.stubGlobal('window', {})
    setEnv(validEnv())
    const mod: EnvModule = await import('@/lib/env')
    expect(mod.env.NEXT_PUBLIC_BASE_URL).toBe('https://app.example.com')
  })
})

describe('env - INTEGRATION_ENCRYPTION_KEY', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    clearEnv(validEnv())
    delete process.env.INTEGRATION_ENCRYPTION_KEY
  })

  it('accepte 32 octets en base64', async () => {
    setEnv({ ...validEnv(), INTEGRATION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') })
    const mod: EnvModule = await import('@/lib/env')
    expect(mod.env.INTEGRATION_ENCRYPTION_KEY).toBe(Buffer.alloc(32, 7).toString('base64'))
  })

  it("démarre sans elle (le chiffrement lèvera alors une erreur explicite)", async () => {
    setEnv(validEnv())
    const mod: EnvModule = await import('@/lib/env')
    expect(mod.env.INTEGRATION_ENCRYPTION_KEY).toBeUndefined()
  })

  it('refuse de démarrer avec une clé de mauvaise taille', async () => {
    setEnv({ ...validEnv(), INTEGRATION_ENCRYPTION_KEY: Buffer.alloc(16, 7).toString('base64') })
    await expect(import('@/lib/env')).rejects.toThrow(/INTEGRATION_ENCRYPTION_KEY/)
  })
})
