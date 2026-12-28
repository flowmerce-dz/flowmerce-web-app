// Slug public du marchand (lib/services/public-slug.ts) : base dérivée du nom,
// suffixe en cas de doublon, jamais modifié une fois attribué.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  taken:      [] as string[],
  findMany:   vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { vendor: { findMany: h.findMany, findUnique: h.findUnique, updateMany: h.updateMany } },
}))

import { ensureVendorPublicSlug, isPublicSlugShape, nextFreePublicSlug, publicSlugBase } from '@/lib/services/public-slug'
import { prisma } from '@/lib/prisma'

beforeEach(() => {
  vi.clearAllMocks()
  h.taken = []
  h.findMany.mockImplementation(async ({ where }: { where: { publicSlug: { startsWith: string } } }) =>
    h.taken.filter((s) => s.startsWith(where.publicSlug.startsWith)).map((publicSlug) => ({ publicSlug })))
})

describe('publicSlugBase', () => {
  it.each([
    ['Café Élégance',      'cafe-elegance'],
    ['  --Shop--  ',       'shop'],
    ['Boutique N°1 & Co.', 'boutique-n-1-co'],
    ['متجر الجزائر',        'boutique'],
    ['',                   'boutique'],
  ])('%j → %s', (name, slug) => {
    expect(publicSlugBase(name)).toBe(slug)
    expect(isPublicSlugShape(slug)).toBe(true)
  })

  it('60 caractères au plus, sans tiret final', () => {
    const base = publicSlugBase('Boutique Très Longue '.repeat(10))
    expect(base.length).toBeLessThanOrEqual(60)
    expect(base.endsWith('-')).toBe(false)
  })

  it('forme refusée pour une saisie d’URL hostile', () => {
    for (const s of ['../admin', 'Caba', 'a--b', '-a', 'a b', '']) expect(isPublicSlugShape(s)).toBe(false)
  })
})

describe('nextFreePublicSlug — unicité', () => {
  it('nom libre → la base', async () => {
    expect(await nextFreePublicSlug(prisma, 'Caba Store')).toBe('caba-store')
  })

  it('doublon → premier suffixe libre, en sautant ceux déjà pris', async () => {
    h.taken = ['caba-store', 'caba-store-2', 'caba-store-4', 'caba-storefront']
    expect(await nextFreePublicSlug(prisma, 'Caba  Store!')).toBe('caba-store-3')
  })

  it('deux noms arabes → boutique puis boutique-2', async () => {
    h.taken = ['boutique']
    expect(await nextFreePublicSlug(prisma, 'متجر وهران')).toBe('boutique-2')
  })
})

describe('ensureVendorPublicSlug — stabilité', () => {
  it('slug existant : renvoyé tel quel, jamais réécrit (même après un changement de nom)', async () => {
    h.findUnique.mockResolvedValue({ publicSlug: 'ancien-nom', companyName: 'Nouveau Nom' })
    expect(await ensureVendorPublicSlug('v_1')).toBe('ancien-nom')
    expect(h.updateMany).not.toHaveBeenCalled()
  })

  it('sans slug : attribué une fois, seulement s’il est encore vide', async () => {
    h.findUnique
      .mockResolvedValueOnce({ publicSlug: null, companyName: 'Caba Store' })
      .mockResolvedValueOnce({ publicSlug: 'caba-store' })
    h.updateMany.mockResolvedValue({ count: 1 })
    expect(await ensureVendorPublicSlug('v_1')).toBe('caba-store')
    expect(h.updateMany).toHaveBeenCalledWith({ where: { id: 'v_1', publicSlug: null }, data: { publicSlug: 'caba-store' } })
  })

  it('marchand inconnu → null', async () => {
    h.findUnique.mockResolvedValue(null)
    expect(await ensureVendorPublicSlug('v_x')).toBeNull()
  })
})
