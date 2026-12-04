// app/dashboard/analytics/products/page.tsx — Flowmerce
//
// Analyses → Produits les plus retournés.
//
//   1. Chiffres clés.
//   2. Cercle : part de chaque produit dans les retours.
//   3. Tableau des produits, du plus retourné au moins retourné ; chaque ligne
//      se déplie sur le détail du produit.
//
// Isolation : le vendeur est résolu depuis la SESSION, jamais depuis l'URL, et
// getProductReturnAnalytics filtre en base sur son vendorId. Aucun paramètre ne
// permet de lire les retours d'une autre boutique.
//
// Flowmerce ne connaît pas les commandes livrées : aucun taux de retour n'est
// affiché. Chaque pourcentage est une part des retours.

import { redirect } from 'next/navigation'
import { Package, PackageSearch, RotateCcw, Users } from 'lucide-react'
import { getSessionServer } from '@/lib/getSession'
import { prisma } from '@/lib/prisma'
import { checkVendorAccess } from '@/lib/vendorGuard'
import { getLocale, getTranslations } from 'next-intl/server'
import { intlLocale, type Locale } from '@/i18n/config'
import { domainLabels } from '@/i18n/domain'
import { formatDate } from '@/i18n/format'
import { Card, CardTitle, EmptyState, PageHeader, StatTile } from '@/components/dashboard/ui'
import { getProductReturnAnalytics, shareSegments } from '@/lib/services/product-returns'
import { ReturnsDonut } from './ReturnsDonut'
import { ProductReturnsTable, type ProductRow } from './ProductReturnsTable'

function monthLabel(month: string, locale: Locale): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(intlLocale(locale), {
    month: 'short', timeZone: 'UTC',
  })
}

export default async function ProductReturnsAnalyticsPage() {
  await checkVendorAccess()
  const session = await getSessionServer()
  if (!session) redirect('/auth/login')

  const vendor = await prisma.vendor.findUnique({
    where:  { userId: session.user.id },
    select: { id: true },
  })
  if (!vendor) redirect('/dashboard')

  const t      = await getTranslations('productAnalytics')
  const d      = domainLabels(await getTranslations('domain'))
  const locale = (await getLocale()) as Locale

  const analytics = await getProductReturnAnalytics(vendor.id)
  const identified = analytics.totalReturns - analytics.withoutProduct
  // « Autres produits » : libellé traduit, le service ne fournit que le français.
  const baseSegments = shareSegments(analytics.products)
  const shownCount   = baseSegments.filter(s => s.rank !== null).length
  const segments     = baseSegments.map(s =>
    s.key === '__other__'
      ? { ...s, label: t('otherProducts', { count: analytics.products.length - shownCount }) }
      : s,
  )

  // Données sérialisables pour le tableau (composant client).
  const rows: ProductRow[] = analytics.products.map(p => ({
    productKey:        p.productKey,
    productName:       p.productName,
    returns:           p.returns,
    share:             identified > 0 ? p.returns / identified : 0,
    distinctCustomers: p.distinctCustomers,
    topReason:         p.topReason && { reason: d.reason(p.topReason.reason), share: p.topReason.share },
    reasons:           p.reasons.map(r => ({ ...r, reason: d.reason(r.reason) })),
    unknownReason:     p.unknownReason,
    monthly:           p.monthly.map(m => ({ ...m, label: monthLabel(m.month, locale) })),
    lastReturnLabel:   formatDate(p.lastReturnAt, locale),
  }))

  return (
    <div className="w-full max-w-6xl p-5 sm:p-10">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
      />

      {analytics.totalReturns === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={PackageSearch}
            title={t('empty')}
            hint={t('emptyHint')}
          />
        </Card>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatTile label={t('stats.returns')} value={analytics.totalReturns} icon={RotateCcw} />
            <StatTile label={t('stats.customers')} value={analytics.distinctCustomers} icon={Users} />
            <StatTile
              label={t('stats.products')}
              value={analytics.products.length}
              icon={Package}
              hint={analytics.withoutProduct > 0
                ? t('stats.withoutProduct', { count: analytics.withoutProduct })
                : undefined}
            />
          </div>

          {segments.length > 0 && (
            <Card>
              <CardTitle
                aside={
                  <span className="text-[12px] tabular-nums text-faint">
                    {t('identified', { count: identified })}
                  </span>
                }
              >
                {t('breakdown')}
              </CardTitle>
              <ReturnsDonut segments={segments} total={identified} />
            </Card>
          )}

          {rows.length > 0 && (
            <section aria-labelledby="products-table-title" className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="products-table-title" className="text-[13px] font-semibold text-ink">
                  {t('allProducts')}
                </h2>
                <p className="text-[12px] text-faint">{t('clickHint')}</p>
              </div>
              <ProductReturnsTable products={rows} />
            </section>
          )}

          <p className="text-[12px] leading-relaxed text-body">
            {t('footnote')}
          </p>
        </div>
      )}
    </div>
  )
}
