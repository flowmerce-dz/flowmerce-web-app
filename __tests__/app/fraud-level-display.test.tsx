// Niveau de protection contre les abus : la fiche admin
// (app/admin/clients/[vendorId]) et la page marchand
// (app/dashboard/return-policy) affichent le même mot pour un même seuil.
// L'admin disait « Tolérant » là où le marchand lisait « Strict ».
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { fraudLevelFor } from '@/lib/fraud-levels'

const mockPrisma = {
  vendor: { findUnique: vi.fn() },
  claim:  { groupBy: vi.fn() },
}

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/getSession', () => ({
  getSessionServer: vi.fn().mockResolvedValue({ user: { role: 'ADMIN' } }),
}))
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => { throw new Error(`redirect ${url}`) }),
}))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}))
// Composants clients de la fiche, sans rapport avec la politique.
vi.mock('@/components/admin/VendorDetailActions', () => ({ VendorDetailActions: () => null }))
vi.mock('@/components/admin/DocumentReviewSection', () => ({ DocumentReviewSection: () => null }))
vi.mock('@/components/admin/VendorClaimsTable', () => ({ VendorClaimsTable: () => null }))

function vendorWithThreshold(fraudScoreThreshold: number) {
  const createdAt = new Date('2026-01-01T00:00:00Z')
  return {
    id: 'vendor-1', companyName: 'Boutique Test', phone: '0555000000', address: 'Alger',
    website: null, status: 'APPROVED', rejectionReason: null, requestedDocuments: [], createdAt,
    user: { email: 'vendeur@example.com', name: 'Vendeur', createdAt },
    returnPolicy: {
      maxClaimDays: 14, acceptedTypes: ['EXCHANGE'], validationMode: 'MANUAL',
      allowRefusalOnDelivery: false, fraudScoreThreshold,
    },
    apiKeys: [], documents: [], claims: [],
  }
}

/** Libellé du badge « Seuil anti-fraude » de la fiche admin, rendue pour de vrai. */
async function adminLabel(threshold: number) {
  mockPrisma.vendor.findUnique.mockResolvedValue(vendorWithThreshold(threshold))
  const { default: AdminVendorDetailPage } = await import('@/app/admin/clients/[vendorId]/page')
  const html = renderToStaticMarkup(
    await AdminVendorDetailPage({ params: Promise.resolve({ vendorId: 'vendor-1' }) }),
  )
  expect(html).not.toContain('Tolérant')
  return html.match(new RegExp(`>${threshold}/100, ([^<]+)<`))?.[1]
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.claim.groupBy.mockResolvedValue([])
})

describe('niveau de protection, admin et marchand', () => {
  it.each([
    [40, 'Strict'],
    [54, 'Strict'],
    [55, 'Équilibré'],
    [70, 'Équilibré'],
    [79, 'Équilibré'],
    [80, 'Flexible'],
    [85, 'Flexible'],
  ])('seuil %i : « %s » dans la fiche admin, comme sur la page marchand', async (threshold, label) => {
    expect(await adminLabel(threshold)).toBe(label)
    // La page marchand affiche fraudLevelFor(seuil).label (résumé « Protection »).
    expect(fraudLevelFor(threshold).label).toBe(label)
  })

  it('les deux pages lisent lib/fraud-levels, sans copie locale des niveaux', () => {
    for (const file of ['app/dashboard/return-policy/page.tsx', 'app/admin/clients/[vendorId]/page.tsx']) {
      const src = readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
      expect(src, file).toMatch(/from "@\/lib\/fraud-levels"/)
      expect(src, file).not.toMatch(/const FRAUD_LEVELS|function thresholdToLevel/)
      expect(src, file).not.toMatch(/fraudScoreThreshold\s*>=?\s*\d/)
    }
  })
})
