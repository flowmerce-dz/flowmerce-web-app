'use client'

// app/dashboard/analytics/products/ProductReturnsTable.tsx — Flowmerce
//
// Classement des produits retournés, au format du tableau des réclamations.
// Chaque ligne se déplie sur le détail du produit : répartition des motifs et
// retours par mois.
//
// Les données arrivent déjà calculées et sérialisées depuis la page (serveur) ;
// ce composant ne gère que la pagination et l'ouverture des lignes.

import { Fragment, useState } from 'react'
import { BarChart3, ChevronDown } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { FOCUS, Pagination } from '@/components/dashboard/ui'
import { segmentColor, RANK_COLORS } from './ReturnsDonut'

export interface ProductRow {
  productKey:        string
  productName:       string
  returns:           number
  /** Part des retours avec un produit identifié, entre 0 et 1. */
  share:             number
  distinctCustomers: number
  topReason:         { reason: string; share: number } | null
  reasons:           { reason: string; count: number; share: number }[]
  unknownReason:     number
  monthly:           { month: string; label: string; count: number }[]
  lastReturnLabel:   string
}

const PAGE_SIZE = 10

function usePct() {
  const t = useTranslations('productAnalytics')
  return (share: number) => t('percent', { value: Math.round(share * 100) })
}

function Th({ children, align = 'start' }: { children?: React.ReactNode; align?: 'start' | 'end' }) {
  return (
    <th
      scope="col"
      className={`px-4 py-3 text-[12px] font-medium text-body ${
        align === 'end' ? 'text-end' : 'text-start'
      }`}
    >
      {children}
    </th>
  )
}

export function ProductReturnsTable({ products }: { products: ProductRow[] }) {
  const t = useTranslations('productAnalytics')
  const pct = usePct()
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<Set<string>>(() => new Set())

  const rows = products.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  // Les barres de part sont à l'échelle du produit le plus retourné : elles
  // comparent les produits entre eux ; le pourcentage exact est écrit à côté.
  const maxShare = Math.max(...products.map(p => p.share), 0) || 1
  const firstRank = (page - 1) * PAGE_SIZE + 1

  function toggle(key: string) {
    setOpen(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="overflow-x-auto">
        <table className="w-full text-start">
          <caption className="sr-only">
            {t('caption', { count: products.length, page })}
          </caption>
          <thead>
            <tr className="border-b border-line bg-page">
              <Th>{t('columns.rank')}</Th>
              <Th>{t('columns.product')}</Th>
              <Th align="end">{t('columns.returns')}</Th>
              <Th>{t('columns.share')}</Th>
              <Th align="end">{t('columns.customers')}</Th>
              <Th>{t('columns.topReason')}</Th>
              <Th align="end">{t('columns.last')}</Th>
              <Th><span className="sr-only">{t('columns.detail')}</span></Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((p, i) => {
              const rank     = firstRank + i
              const expanded = open.has(p.productKey)
              const detailId = `product-detail-${rank}`
              return (
                <Fragment key={p.productKey}>
                  <tr
                    onClick={() => toggle(p.productKey)}
                    className={`cursor-pointer transition-colors hover:bg-page active:bg-line/60 ${expanded ? 'bg-page/60' : ''}`}
                  >
                    <td className="whitespace-nowrap px-4 py-3.5 text-[13px] font-semibold tabular-nums text-faint">
                      #{rank}
                    </td>
                    <td className="max-w-[280px] px-4 py-3.5">
                      <div className="flex items-center gap-2.5">
                        {/* Même pastille que dans le cercle, pour les produits qui y figurent. */}
                        {rank <= RANK_COLORS.length && (
                          <span
                            aria-hidden
                            className="size-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: segmentColor(rank) }}
                          />
                        )}
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-controls={detailId}
                          onClick={e => { e.stopPropagation(); toggle(p.productKey) }}
                          className={`min-w-0 truncate rounded-control text-start text-[13px] font-semibold text-ink hover:text-brand-ink ${FOCUS}`}
                          title={p.productName}
                        >
                          {p.productName}
                        </button>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-end text-[13px] font-bold tabular-nums text-ink">
                      {p.returns}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <div className="flex items-center gap-2.5">
                        <div aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-page">
                          <div className="h-full rounded-full bg-brand" style={{ width: `${(p.share / maxShare) * 100}%` }} />
                        </div>
                        <span className="text-[12px] font-semibold tabular-nums text-ink">{pct(p.share)}</span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-end text-[13px] tabular-nums text-body">
                      {p.distinctCustomers}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-[13px] text-body">
                      {p.topReason ? (
                        <>
                          <span className="text-ink">{p.topReason.reason}</span>
                          <span className="ms-1.5 text-[11px] tabular-nums text-faint">{pct(p.topReason.share)}</span>
                        </>
                      ) : (
                        <span className="text-faint">{t('notProvided')}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-end text-[12px] tabular-nums text-body">
                      {p.lastReturnLabel}
                    </td>
                    <td className="px-4 py-3.5 text-end">
                      <ChevronDown
                        aria-hidden
                        size={16}
                        className={`inline text-faint transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
                      />
                    </td>
                  </tr>

                  {expanded && (
                    <tr id={detailId} className="bg-page/40">
                      <td colSpan={8} className="px-4 py-5 sm:px-6">
                        <ProductDetail product={p} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {products.length > PAGE_SIZE && (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={products.length}
          label={t('paginationLabel', { count: products.length })}
          onPageChange={setPage}
        />
      )}
    </div>
  )
}

function ProductDetail({ product }: { product: ProductRow }) {
  const t = useTranslations('productAnalytics')
  const pct = usePct()
  const maxMonthly = Math.max(1, ...product.monthly.map(m => m.count))

  return (
    <div className="grid gap-8 lg:grid-cols-3">
      {/* Répartition des motifs */}
      <div className="lg:col-span-2">
        <h3 className="mb-3 text-[12px] font-semibold text-ink">{t('reasonsBreakdown')}</h3>
        {product.reasons.length === 0 && product.unknownReason === 0 ? (
          <p className="text-[13px] text-faint">{t('noReason')}</p>
        ) : (
          <ul className="m-0 list-none space-y-3.5 p-0">
            {product.reasons.map(r => (
              <li key={r.reason}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3">
                  <span className="text-[13px] font-medium text-ink">{r.reason}</span>
                  <span className="text-[13px] font-bold tabular-nums text-ink">
                    {r.count}
                    <span className="ms-1 text-[11px] font-medium text-faint">{pct(r.share)}</span>
                  </span>
                </div>
                <div
                  role="img"
                  aria-label={t('reasonAria', { reason: r.reason, count: r.count, share: pct(r.share) })}
                  className="flex h-2 overflow-hidden rounded-full bg-surface"
                >
                  <div className="rounded-full bg-brand" style={{ width: `${r.share * 100}%` }} />
                </div>
              </li>
            ))}
            {product.unknownReason > 0 && (
              <li className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="text-faint">{t('unknownReason')}</span>
                <span className="tabular-nums text-faint">{product.unknownReason}</span>
              </li>
            )}
          </ul>
        )}
      </div>

      {/* Évolution dans le temps */}
      <div>
        <h3 className="mb-3 flex items-center gap-1.5 text-[12px] font-semibold text-ink">
          <BarChart3 size={13} strokeWidth={1.75} className="text-faint" aria-hidden />
          {t('monthly')}
        </h3>
        <div
          role="img"
          aria-label={product.monthly.map(m => t('monthAria', { month: m.label, count: m.count })).join(', ')}
          className="flex h-24 items-end gap-2"
        >
          {product.monthly.map(m => (
            <div
              key={m.month}
              title={t('monthTitle', { month: m.label, count: m.count })}
              className="flex h-full flex-1 flex-col items-center justify-end gap-1"
            >
              <span className="text-[11px] tabular-nums text-faint">{m.count || ''}</span>
              <div
                className={`w-full max-w-6 rounded-t-[4px] ${m.count > 0 ? 'bg-brand' : 'bg-line'}`}
                style={{ height: `${Math.max((m.count / maxMonthly) * 100, 4)}%` }}
              />
            </div>
          ))}
        </div>
        <div className="mt-1.5 flex gap-2" aria-hidden>
          {product.monthly.map(m => (
            <span key={m.month} className="flex-1 text-center text-[11px] text-faint">{m.label}</span>
          ))}
        </div>
      </div>
    </div>
  )
}
