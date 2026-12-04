// Retour après connexion : une page du tableau de bord vendeur (lien d'une
// notification ouvert sans session). Rien d'autre : ni site extérieur, ni
// autre chemin.

import { describe, expect, it } from 'vitest'
import { safeLoginCallback, toLoginCallback } from '@/lib/login-callback-url'

const ORIGIN = 'https://app.flowmerce.test'

describe('safeLoginCallback', () => {
  it.each([
    '/dashboard',
    '/dashboard/claims',
    '/dashboard/claims/cmx3j0dru0000y0vb7dz5xxa6',
  ])('accepte %s', (path) => {
    expect(safeLoginCallback(path)).toBe(path)
  })

  it.each([
    null,
    '',
    'https://evil.example/dashboard',
    '//evil.example/dashboard',
    '/dashboardx',
    '/dashboard/',
    '/dashboard/../admin',
    '/dashboard/claims?next=//evil.example',
    '/dashboard/%2e%2e/admin',
    '/dashboard\\evil',
    '/dashboard#x',
    '/dashboard/claims\n',
    ' /dashboard',
    '/admin',
    '/auth/login',
  ])('refuse %s', (raw) => {
    expect(safeLoginCallback(raw)).toBeNull()
  })
})

describe('toLoginCallback (page de connexion)', () => {
  it('URL absolue de même origine (posée par le proxy) → chemin relatif accepté', () => {
    expect(toLoginCallback(`${ORIGIN}/dashboard/claims`, ORIGIN)).toBe('/dashboard/claims')
  })

  it('URL de même origine avec paramètres → refusée', () => {
    expect(toLoginCallback(`${ORIGIN}/dashboard/claims?next=/admin`, ORIGIN)).toBeNull()
  })

  it('autre origine → refusée', () => {
    expect(toLoginCallback('https://evil.example/dashboard/claims', ORIGIN)).toBeNull()
  })

  it('chemin relatif → revalidé tel quel', () => {
    expect(toLoginCallback('/dashboard/claims', ORIGIN)).toBe('/dashboard/claims')
    expect(toLoginCallback('/admin', ORIGIN)).toBeNull()
  })

  it('valeur illisible → null', () => {
    expect(toLoginCallback('http://[::1', ORIGIN)).toBeNull()
    expect(toLoginCallback(null, ORIGIN)).toBeNull()
  })
})
