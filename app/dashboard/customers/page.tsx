// app/dashboard/customers/page.tsx — Flowmerce
//
// Clients → tous les clients qui ont fait au moins un retour chez le vendeur,
// avec filtres (recherche, période, risque, nombre de retours, statut) et
// tris (retours, dernier retour, score de fraude, taux de refus, nom).
//
// Filtres, tri et page vivent dans l'URL : un lien partagé ou un retour
// arrière retrouve exactement la même vue.
//
// Isolation : le vendeur est résolu depuis la SESSION, jamais depuis l'URL, et
// getVendorCustomers filtre en base sur son vendorId.

import { redirect } from 'next/navigation'
import { AlertTriangle, Clock, Repeat, Search, Users, UsersRound } from 'lucide-react'
import { getSessionServer } from '@/lib/getSession'
import { prisma } from '@/lib/prisma'
import { checkVendorAccess } from '@/lib/vendorGuard'
import { getLocale, getTranslations } from 'next-intl/server'
import type { Locale } from '@/i18n/config'
import { domainLabels } from '@/i18n/domain'
import { formatDate } from '@/i18n/format'
import {
  BTN_GHOST, BTN_PRIMARY, Card, EmptyState, FIELD, FOCUS, PageHeader, Pagination, StatTile, riskBand,
} from '@/components/dashboard/ui'
import {
  DEFAULT_DIR, filterCustomers, getVendorCustomers, parseCustomerQuery, sortCustomers,
  type SortKey,
} from '@/lib/services/customer-returns'
import { CustomersTable, type CustomerRow, type SortHeader } from './CustomersTable'

const PAGE_SIZE = 20

const SELECT = `${FIELD} pe-8`

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await checkVendorAccess()
  const session = await getSessionServer()
  if (!session) redirect('/auth/login')

  const vendor = await prisma.vendor.findUnique({
    where:  { userId: session.user.id },
    select: { id: true },
  })
  if (!vendor) redirect('/dashboard')

  const t         = await getTranslations('customers')
  const tUi       = await getTranslations('ui')
  const d         = domainLabels(await getTranslations('domain'))
  const locale    = (await getLocale()) as Locale
  const query     = parseCustomerQuery(await searchParams)
  const all       = await getVendorCustomers(vendor.id)
  const filtered  = sortCustomers(filterCustomers(all, query), query.sort, query.dir)

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  // Une page hors bornes (filtre resserré, lien périmé) retombe sur la dernière.
  const page       = Math.min(query.page, totalPages)
  const pageItems  = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const repeat   = all.filter(c => c.returns >= 2).length
  const alert    = all.filter(c => (c.fraudScore ?? 0) > 70).length
  const openRets = all.reduce((sum, c) => sum + c.open, 0)

  const activeFilters = Boolean(query.q || query.risk || query.period || query.minReturns || query.status)

  // ── URL ──────────────────────────────────────────────────────────────────
  function buildUrl(overrides: Partial<Record<'q' | 'risque' | 'periode' | 'min' | 'statut' | 'tri' | 'ordre' | 'page', string | undefined>>): string {
    const base: Record<string, string | undefined> = {
      q:       query.q,
      risque:  query.risk,
      periode: query.period,
      min:     query.minReturns ? String(query.minReturns) : undefined,
      statut:  query.status,
      tri:     query.sort !== 'returns' ? query.sort : undefined,
      ordre:   query.dir !== DEFAULT_DIR[query.sort] ? query.dir : undefined,
    }
    const merged = { ...base, ...overrides }
    const qs = new URLSearchParams(
      Object.entries(merged).filter((e): e is [string, string] => !!e[1]),
    ).toString()
    return `/dashboard/customers${qs ? `?${qs}` : ''}`
  }

  function header(key: SortKey, label: string, align: 'start' | 'end' = 'start'): SortHeader {
    const isActive = query.sort === key
    const nextDir  = isActive ? (query.dir === 'asc' ? 'desc' : 'asc') : DEFAULT_DIR[key]
    return {
      key, label, align,
      active: isActive ? query.dir : null,
      // Changer de tri renvoie à la première page.
      href: buildUrl({
        tri:   key !== 'returns' ? key : undefined,
        ordre: nextDir !== DEFAULT_DIR[key] ? nextDir : undefined,
        page:  undefined,
      }),
    }
  }

  const headers: Record<string, SortHeader> = {
    name:       header('name', t('columns.customer')),
    returns:    header('returns', t('columns.returns')),
    rejectRate: header('rejectRate', t('columns.rejectRate')),
    fraud:      header('fraud', t('columns.risk')),
    last:       header('last', t('columns.last')),
  }

  // ── Données sérialisables pour le tableau (composant client) ─────────────
  const rows: CustomerRow[] = pageItems.map(c => {
    const band = riskBand(c.fraudScore === null ? null : Math.round(c.fraudScore))
    return {
      key:        c.key,
      name:       c.name,
      email:      c.email,
      phone:      c.phone,
      returns:    c.returns,
      approved:   c.approved,
      rejected:   c.rejected,
      open:       c.open,
      rejectRate: c.rejectRate,
      fraudScore: c.fraudScore,
      riskLabel:  band ? tUi(`risk.${band.level}`) : null,
      riskText:   band?.text ?? null,
      topReason:  c.topReason ? d.reason(c.topReason) : null,
      firstLabel: formatDate(c.firstReturnAt, locale),
      lastLabel:  formatDate(c.lastReturnAt, locale),
      claims: c.claims.map(claim => ({
        id:            claim.id,
        orderId:       claim.orderId,
        productName:   claim.productName,
        reason:        claim.reason ? d.reason(claim.reason) : null,
        status:        claim.status,
        statusLabel:   d.claimStatus(claim.status),
        decisionLabel: claim.aiDecision ? d.decision(claim.aiDecision) : null,
        dateLabel:     formatDate(claim.createdAt, locale),
      })),
    }
  })

  return (
    <div className="w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
      />

      {all.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={UsersRound}
            title={t('empty')}
            hint={t('emptyHint')}
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {/* ── Chiffres clés ── */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile label={t('stats.customers')} value={all.length} icon={Users} />
            <StatTile
              label={t('stats.repeat')}
              value={repeat}
              icon={Repeat}
              hint={all.length > 0 ? t('stats.repeatHint', { value: Math.round((repeat / all.length) * 100) }) : undefined}
            />
            <StatTile
              label={t('stats.alert')}
              value={alert}
              icon={AlertTriangle}
              tone={alert > 0 ? 'danger' : 'neutral'}
              hint={alert > 0 ? t('stats.alertHint') : undefined}
            />
            <StatTile
              label={t('stats.open')}
              value={openRets}
              icon={Clock}
              tone={openRets > 0 ? 'warning' : 'neutral'}
            />
          </div>

          {/* ── Filtres ── */}
          <form method="get" action="/dashboard/customers" className="rounded-card border border-line bg-surface p-4">
            {/* Le tri en cours survit à un changement de filtre. */}
            {query.sort !== 'returns' && <input type="hidden" name="tri" value={query.sort} />}
            {query.dir !== DEFAULT_DIR[query.sort] && <input type="hidden" name="ordre" value={query.dir} />}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))]">
              <label className="relative block">
                <span className="sr-only">{t('search')}</span>
                <Search size={15} aria-hidden className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  type="search"
                  name="q"
                  defaultValue={query.q ?? ''}
                  maxLength={200}
                  placeholder={t('searchPlaceholder')}
                  className={`${FIELD} ps-9`}
                />
              </label>

              <FilterSelect label={t('period')} name="periode" value={query.period} options={[
                ['', t('periods.all')], ['30', t('periods.30')], ['90', t('periods.90')], ['365', t('periods.365')],
              ]} />
              <FilterSelect label={t('risk')} name="risque" value={query.risk} options={[
                ['', t('risks.all')], ['low', t('risks.low')], ['watch', t('risks.watch')], ['alert', t('risks.alert')],
              ]} />
              <FilterSelect label={t('returnsCount')} name="min" value={query.minReturns ? String(query.minReturns) : undefined} options={[
                ['', t('returnsCounts.all')], ['2', t('returnsCounts.2')], ['3', t('returnsCounts.3')], ['5', t('returnsCounts.5')],
              ]} />
              <FilterSelect label={t('status')} name="statut" value={query.status} options={[
                ['', t('statuses.all')], ['open', t('statuses.open')], ['rejected', t('statuses.rejected')],
              ]} />
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-[12px] tabular-nums text-body">
                {t.rich(activeFilters ? 'countOf' : 'count', {
                  count: filtered.length,
                  total: all.length,
                  b: (chunks) => <span className="font-semibold text-ink">{chunks}</span>,
                })}
              </p>
              <div className="flex items-center gap-2">
                {activeFilters && (
                  <a href={buildUrl({ q: undefined, risque: undefined, periode: undefined, min: undefined, statut: undefined, page: undefined })} className={BTN_GHOST}>
                    {t('reset')}
                  </a>
                )}
                <button type="submit" className={BTN_PRIMARY}>{t('filter')}</button>
              </div>
            </div>
          </form>

          {/* ── Tableau ── */}
          {filtered.length === 0 ? (
            <Card padded={false}>
              <EmptyState
                icon={Search}
                title={t('noMatch')}
                hint={t('noMatchHint')}
              />
            </Card>
          ) : (
            <div className="overflow-hidden rounded-card border border-line bg-surface">
              <CustomersTable customers={rows} headers={headers} />
              <Pagination
                page={page}
                pageSize={PAGE_SIZE}
                total={filtered.length}
                label={t('paginationLabel', { count: filtered.length })}
                hrefFor={p => buildUrl({ page: p > 1 ? String(p) : undefined })}
              />
            </div>
          )}

          <p className="text-[12px] leading-relaxed text-body">
            {t('footnote')}
          </p>
        </div>
      )}
    </div>
  )
}

function FilterSelect({
  label, name, value, options,
}: {
  label:   string
  name:    string
  value:   string | undefined
  options: [string, string][]
}) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <select name={name} defaultValue={value ?? ''} className={SELECT} aria-label={label}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  )
}

