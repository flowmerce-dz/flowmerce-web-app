// app/dashboard/claims/[claimId]/page.tsx — Flowmerce
//
// Détail d'une réclamation.
//
//   1. En-tête : commande, statut, dates, action disponible (traiter tant que
//      la réclamation est ouverte, corriger une fois tranchée).
//   2. Bandeau de décision : décision actuelle, demande du client,
//      recommandation IA, risque de fraude, montant — ce qu'il faut voir pour
//      trancher, sans défiler.
//   3. Deux colonnes : à gauche le récit (description, analyse IA,
//      historique), à droite les fiches (client, commande, fraude).

import { getSessionServer }   from '@/lib/getSession'
import { prisma }             from '@/lib/prisma'
import { redirect, notFound } from 'next/navigation'
import Link                   from 'next/link'
import { checkVendorAccess }  from '@/lib/vendorGuard'
import { ClaimActions }       from '@/components/claims/ClaimActions'
import { AmendDecision }      from '@/components/claims/AmendDecision'
import { Card, CardTitle, FOCUS, Notice, StatusBadge, riskBand } from '@/components/dashboard/ui'
import { getLocale, getTranslations } from 'next-intl/server'
import { domainLabels } from '@/i18n/domain'
import { formatDate, formatDateTime, formatNumber } from '@/i18n/format'
import type { Locale } from '@/i18n/config'
import type { VendorDecision } from '@/lib/constants'
import { grantableResolutions } from '@/lib/claim-transitions'
import {
  AlertTriangle, ArrowLeft, Bell, Brain, FileText, History, Package, ShieldAlert, Sparkles, User,
} from 'lucide-react'

// Mêmes pastilles que le tableau des réclamations. 'Refund' n'apparaît que si
// le vendeur a tranché pour un remboursement — le modèle ne le recommande jamais.
// Libellé : `domain.decisions`.
const RESOLUTION_CONFIG: Record<string, { cls: string; dot: string }> = {
  Exchange: { cls: 'text-brand-ink bg-brand-soft ring-1 ring-brand/25',          dot: 'bg-brand'    },
  Repair:   { cls: 'text-warning bg-warning-soft ring-1 ring-warning-line',       dot: 'bg-warning-fill'   },
  Refund:   { cls: 'text-success bg-success-soft ring-1 ring-success-line', dot: 'bg-success-fill' },
  Reject:   { cls: 'text-error bg-error-soft ring-1 ring-error-line',             dot: 'bg-error-fill'     },
}

const RISK_BAR: Record<string, string> = {
  'text-risk-high': 'bg-risk-high',
  'text-risk-mid':  'bg-risk-mid',
  'text-risk-low':  'bg-risk-low',
}

export default async function ClaimDetailPage({
  params,
}: {
  params: Promise<{ claimId: string }>
}) {
  await checkVendorAccess()
  const session = await getSessionServer()
  if (!session) redirect('/auth/login')

  const { claimId } = await params
  const user    = session.user
  const isAdmin = user?.role === 'ADMIN'
  const t       = await getTranslations('claimDetail')
  const tUi     = await getTranslations('ui')
  const d       = domainLabels(await getTranslations('domain'))
  const locale  = (await getLocale()) as Locale

  const formatAmount = (n: number) =>
    d.currency(formatNumber(n, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
  const statusLabel   = (status: string) => d.claimStatus(status)
  const decisionLabel = (value: string) => d.decision(value)
  const originLabel   = (origin: string) =>
    t.has(`origins.${origin}` as 'origins.policy') ? t(`origins.${origin}` as 'origins.policy') : origin
  const actorLabel = (actorType: string, actor: string, origin: string) => {
    const where = originLabel(origin)
    if (actorType === 'SYSTEM') return t('actorSystem', { where })
    if (actorType === 'ADMIN')  return t('actorAdmin', { actor, where })
    return t('actorOther', { actor, where })
  }
  const actorShort = (actorType: string, actor: string) => {
    if (actorType === 'SYSTEM') return 'Flowmerce'
    if (actorType === 'ADMIN')  return t('admin')
    return actor
  }

  let vendorId: string | undefined
  if (!isAdmin) {
    const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } })
    if (!vendor) redirect('/auth/register')
    vendorId = vendor.id
  }

  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: {
      vendor:         { select: { companyName: true } },
      decisionEvents: { orderBy: { createdAt: 'asc' } },
      notifications:  {
        orderBy: { createdAt: 'desc' },
        take:    50,
        select:  { id: true, channel: true, kind: true, recipient: true, status: true, error: true, openedAt: true, createdAt: true },
      },
    },
  })

  if (!claim) notFound()
  if (!isAdmin && claim.vendorId !== vendorId) notFound()
  // Hors politique : refusée d'office, invisible du vendeur jusque dans l'URL
  // directe — sinon elle resterait atteignable en devinant l'identifiant.
  if (!isAdmin && claim.policyRejected) notFound()

  const prediction   = claim.prediction as Record<string, unknown> | null
  const overrideData = prediction?.override as Record<string, unknown> | undefined
  const isOverridden = !!overrideData
  const displayDecision = typeof overrideData?.resolution === 'string'
    ? overrideData.resolution
    : claim.aiDecision

  const productPrice = typeof prediction?.productPrice    === 'number' ? prediction.productPrice    : null
  const productQty   = typeof prediction?.productQuantity === 'number' ? prediction.productQuantity : null
  const orderTotal   = typeof prediction?.orderTotal      === 'number' ? prediction.orderTotal      : null
  const amount       = productPrice != null ? productPrice * (productQty && productQty > 1 ? productQty : 1) : orderTotal

  // Données client transmises par la boutique / saisies dans le formulaire.
  const unknown = (v: unknown) =>
    typeof v === 'string' && v.trim() !== '' && v !== 'Unknown' ? v : null
  const customerWilaya = unknown(prediction?.customerWilaya)
  const paymentMethod  = unknown(prediction?.paymentMethod)
  const customerGender = d.gender(prediction?.customerGender)
  const customerAge    = typeof prediction?.customerAge === 'number' && prediction.customerAge > 0
    ? prediction.customerAge
    : null

  // Drapeau informatif calculé côté web app (jamais par le ML)
  const refundEligible = prediction?.refundEligible === true
  const confidence     = claim.aiScore != null ? Math.round(claim.aiScore * 100) : null
  const fraudScore     = claim.fraudScore != null ? Math.round(claim.fraudScore) : null
  const risk           = riskBand(fraudScore)

  // Arbitrage recommandation / résolutions autorisées, calculé côté serveur
  // (claim-decision). Le modèle a pu noter au plus haut une résolution que ce
  // vendeur n'offre pas : on affiche celle qu'il offre, et on dit pourquoi.
  const recommendation      = prediction?.recommendation as Record<string, unknown> | undefined
  const noAllowedResolution = recommendation?.reason === 'NO_ALLOWED_RESOLUTION'
  const mlTopLabel          = typeof recommendation?.mlTop === 'string' ? recommendation.mlTop : null
  const wasFiltered         = recommendation?.filtered === true && !noAllowedResolution && !!mlTopLabel
  // Recommandation d'origine du modèle : le bloc `recommendation` quand il
  // existe ; sinon la trace gardée par une révision, ou la décision elle-même
  // quand c'est le modèle qui l'a posée (réclamations plus anciennes).
  const mlRecommended =
    typeof recommendation?.resolution === 'string' ? recommendation.resolution
    : typeof overrideData?.mlDecision === 'string' ? overrideData.mlDecision
    : claim.resolutionSource === 'MODEL'           ? claim.aiDecision
    : null

  const isDecided = claim.status === 'APPROVED' || claim.status === 'REJECTED'

  // Résolutions qu'une correction peut accorder : même règle que le serveur
  // (lib/claim-transitions.ts), plus le refus, toujours possible.
  const returnPolicy = isDecided
    ? await prisma.returnPolicy.findUnique({ where: { vendorId: claim.vendorId }, select: { acceptedTypes: true } })
    : null
  const amendable: VendorDecision[] = [
    ...new Set<VendorDecision>([...grantableResolutions(returnPolicy?.acceptedTypes, claim.type), 'Reject']),
  ]
  const decision  = displayDecision ? RESOLUTION_CONFIG[displayDecision] : null
  const lastEvent = claim.decisionEvents.at(-1)

  return (
    <div className="w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">

      {/* ── Fil d'Ariane ── */}
      <Link
        href="/dashboard/claims"
        className={`mb-5 inline-flex items-center gap-1.5 rounded-control text-[13px] font-medium text-body transition-colors hover:text-ink ${FOCUS}`}
      >
        <ArrowLeft size={15} aria-hidden className="rtl:-scale-x-100" />
        {t('back')}
      </Link>

      {/* ── En-tête ── */}
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-[-0.015em] text-ink">
              {t.rich('title', { orderId: claim.orderId, code: (chunks) => <span className="font-mono">{chunks}</span> })}
            </h1>
            <StatusBadge status={claim.status} label={statusLabel(claim.status)} />
            {isAdmin && (
              <span className="rounded-full bg-page px-2.5 py-1 text-[11px] font-semibold text-body">
                {claim.vendor.companyName}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-[13px] text-body">
            {t('receivedVia', {
              date:   formatDate(claim.createdAt, locale),
              source: claim.source === 'HOSTED_PAGE' ? t('viaHosted') : t('viaApi'),
            })}
            {claim.processedAt && t('processedSuffix', { date: formatDate(claim.processedAt, locale) })}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isDecided ? (
            !claim.policyRejected && (
              <AmendDecision
                claimId={claim.id}
                currentDecision={claim.aiDecision}
                scope={isAdmin ? 'admin' : 'vendor'}
                allowed={amendable}
              />
            )
          ) : (
            <ClaimActions
              claimId={claim.id}
              currentStatus={claim.status}
              aiDecision={displayDecision}
              aiScore={claim.aiScore}
              claimType={claim.type}
            />
          )}
        </div>
      </header>

      {/* ── Bandeau de décision ── */}
      <section
        aria-label={t('summaryAria')}
        className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line lg:grid-cols-5"
      >
        <Summary label={isDecided ? t('decision') : t('proposedDecision')} className="col-span-2 lg:col-span-1">
          {decision ? (
            <span className={`inline-flex items-center rounded-md px-2.5 py-1 text-[12px] font-semibold ${decision.cls}`}>
              {decisionLabel(displayDecision!)}
            </span>
          ) : (
            <span className="text-[13px] text-faint">{t('toDecide')}</span>
          )}
          {isDecided && lastEvent && (
            <p className="mt-1.5 text-[11px] text-faint">
              {t('timelineMeta', { date: actorShort(lastEvent.actorType, lastEvent.actor), source: formatDateTime(lastEvent.createdAt, locale) })}
            </p>
          )}
        </Summary>

        <Summary label={t('customerRequest')}>
          <span className="text-[14px] font-semibold text-ink">{d.claimType(claim.type)}</span>
        </Summary>

        <Summary label={t('aiRecommendation')}>
          {noAllowedResolution ? (
            <span className="text-[13px] text-faint">{t('noneAllowed')}</span>
          ) : mlRecommended || confidence !== null ? (
            <>
              <span className="text-[14px] font-semibold text-ink">
                {mlRecommended ? decisionLabel(mlRecommended) : t('none')}
              </span>
              {confidence !== null && (
                <span className="ms-1.5 text-[12px] tabular-nums text-faint">{t('percent', { value: confidence })}</span>
              )}
            </>
          ) : (
            <span className="text-[13px] text-faint">{t('notCalculated')}</span>
          )}
        </Summary>

        <Summary label={t('fraudRisk')}>
          {risk ? (
            <span className={`text-[14px] font-semibold tabular-nums ${risk.text}`}>
              {fraudScore} <span className="font-medium">{tUi(`risk.${risk.level}`)}</span>
            </span>
          ) : (
            <span className="text-[13px] text-faint">{tUi('risk.none')}</span>
          )}
        </Summary>

        <Summary label={t('amount')}>
          <span className="text-[14px] font-semibold tabular-nums text-ink">
            {amount != null ? formatAmount(amount) : t('notSpecified')}
          </span>
        </Summary>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">

        {/* ═════ Colonne principale ═════ */}
        <div className="min-w-0 space-y-6 lg:col-span-2">

          {/* ── Description ── */}
          <Card>
            <CardTitle><TitleIcon icon={FileText} />{t('description')}</CardTitle>
            <blockquote className="m-0 border-s-2 border-brand/30 ps-4 text-[14px] leading-relaxed text-ink whitespace-pre-wrap">
              {claim.description}
            </blockquote>
          </Card>

          {/* ── Analyse IA ── */}
          {(claim.aiDecision || claim.aiScore != null || noAllowedResolution) && (
            <Card>
              <CardTitle><TitleIcon icon={Brain} />{t('aiAnalysis')}</CardTitle>
              <div className="space-y-5">
                {noAllowedResolution ? (
                  <p className="text-[13px] leading-relaxed text-body">
                    {mlTopLabel
                      ? t('noAllowedResolutionTop', { top: decisionLabel(mlTopLabel) })
                      : t('noAllowedResolution')}
                  </p>
                ) : decision && (
                  <div>
                    <p className="mb-1.5 text-[12px] text-body">
                      {isOverridden ? t('retainedDecision') : t('recommendedDecision')}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center rounded-md px-2.5 py-1 text-[12px] font-semibold ${decision.cls}`}>
                        {decisionLabel(displayDecision!)}
                      </span>
                      {isOverridden && (
                        <span className="inline-flex items-center gap-1 text-[12px] text-warning">
                          <Sparkles size={12} aria-hidden />
                          {t('manuallyModified')}
                        </span>
                      )}
                    </div>
                    {wasFiltered && !isOverridden && (
                      <p className="mt-2 text-[12px] text-body">
                        {t('filtered', { top: decisionLabel(mlTopLabel!) })}
                      </p>
                    )}
                  </div>
                )}

                {confidence !== null && (
                  <div>
                    <div className="mb-1.5 flex items-baseline justify-between">
                      <p className="text-[12px] text-body">{t('modelConfidence')}</p>
                      <span className="text-[13px] font-semibold tabular-nums text-ink">{t('percent', { value: confidence })}</span>
                    </div>
                    <div
                      role="img"
                      aria-label={t('modelConfidenceAria', { value: confidence })}
                      className="h-1.5 overflow-hidden rounded-full bg-page"
                    >
                      <div className="h-full rounded-full bg-brand" style={{ width: `${confidence}%` }} />
                    </div>
                  </div>
                )}

                {refundEligible && (
                  <p className="inline-flex items-center gap-1.5 rounded-md bg-success-soft px-2.5 py-1 text-[12px] font-medium text-success ring-1 ring-success-line">
                    <span aria-hidden className="size-1.5 rounded-full bg-success-fill" />
                    {t('refundPossible')}
                  </p>
                )}

                {isOverridden && typeof overrideData?.note === 'string' && overrideData.note.trim() !== '' && (
                  <div>
                    <p className="mb-1 text-[12px] text-body">{t('revisionNote')}</p>
                    <p className="text-[13px] italic text-ink">{overrideData.note}</p>
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* ── Historique (en ajout seul, audit RS-01) ── */}
          <Card>
            <CardTitle><TitleIcon icon={History} />{t('history')}</CardTitle>
            <ol className="m-0 list-none p-0">
              <TimelineItem
                title={t('claimReceived')}
                meta={t('timelineMeta', {
                  date:   formatDateTime(claim.createdAt, locale),
                  source: claim.source === 'HOSTED_PAGE' ? t('sourceHosted') : t('sourceApi'),
                })}
                last={claim.decisionEvents.length === 0}
              />
              {claim.decisionEvents.map((event, i) => (
                <TimelineItem
                  key={event.id}
                  title={
                    <>
                      {event.previousStatus && <span className="font-normal text-body">{statusLabel(event.previousStatus)} → </span>}
                      {statusLabel(event.newStatus)}
                      {event.newDecision && <span className="font-normal text-body">, {decisionLabel(event.newDecision).toLowerCase()}</span>}
                    </>
                  }
                  meta={t('timelineMeta', { date: formatDateTime(event.createdAt, locale), source: actorLabel(event.actorType, event.actor, event.origin) })}
                  note={event.reason}
                  accent={event.origin === 'admin_amendment' || event.origin === 'vendor_amendment'}
                  last={i === claim.decisionEvents.length - 1}
                />
              ))}
            </ol>
          </Card>

          {/* ── Notifications envoyées (e-mail, WhatsApp, Telegram) ── */}
          <Card>
            <CardTitle><TitleIcon icon={Bell} />{t('notifications.title')}</CardTitle>
            {claim.notifications.length === 0 ? (
              <p className="text-[13px] text-faint">{t('notifications.empty')}</p>
            ) : (
              <ul className="m-0 list-none divide-y divide-line p-0">
                {claim.notifications.map((n) => (
                  <li key={n.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-[13px]">
                    <span className="min-w-0 text-ink">
                      <span className="font-semibold">{t(`notifications.channels.${n.channel}`)}</span>
                      <span className="text-body">
                        {' · '}{t(`notifications.kinds.${n.kind}`)} · {t(`notifications.recipients.${n.recipient}`)}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          n.status === 'SENT' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'
                        }`}
                        title={n.status === 'FAILED' && n.error ? n.error : undefined}
                      >
                        {n.status === 'SENT' ? t('notifications.sent') : t('notifications.failed')}
                      </span>
                      {n.openedAt && (
                        <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-ink">
                          {t('notifications.opened')}
                        </span>
                      )}
                      <span className="tabular-nums text-faint">{formatDateTime(n.createdAt, locale)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-[12px] text-faint">{t('notifications.legend')}</p>
          </Card>
        </div>

        {/* ═════ Colonne latérale ═════ */}
        <div className="min-w-0 space-y-6">

          {/* ── Client ── */}
          <Card>
            <CardTitle><TitleIcon icon={User} />{t('customer')}</CardTitle>
            <dl className="m-0 divide-y divide-line">
              <Field label={t('name')}>{claim.customerName}</Field>
              <Field label={t('email')}><bdi className="break-all">{claim.customerEmail}</bdi></Field>
              {claim.customerPhone && <Field label={t('phone')}><bdi dir="ltr">{claim.customerPhone}</bdi></Field>}
              {customerWilaya && <Field label={t('wilaya')}>{customerWilaya}</Field>}
              {customerAge !== null && <Field label={t('age')}>{t('ageValue', { age: customerAge })}</Field>}
              {customerGender && <Field label={t('gender')}>{customerGender}</Field>}
              {claim.customerId && <Field label={t('customerId')} mono><bdi>{claim.customerId}</bdi></Field>}
            </dl>
          </Card>

          {/* ── Commande ── */}
          <Card>
            <CardTitle><TitleIcon icon={Package} />{t('order')}</CardTitle>
            <dl className="m-0 divide-y divide-line">
              <Field label={t('product')}>{claim.productName ?? t('notSpecified')}</Field>
              <Field label={t('order')} mono><bdi>{claim.orderId}</bdi></Field>
              {claim.orderDate && <Field label={t('date')}>{formatDate(claim.orderDate, locale)}</Field>}
              {productPrice != null && (
                <Field label={t('unitPrice')}>
                  {formatAmount(productPrice)}
                  {productQty && productQty > 1 && <span className="text-body"> × {productQty}</span>}
                </Field>
              )}
              {amount != null && <Field label={t('amount')}>{formatAmount(amount)}</Field>}
              {paymentMethod && <Field label={t('payment')}>{paymentMethod}</Field>}
            </dl>
          </Card>

          {/* ── Fraude ── */}
          {fraudScore !== null && risk && (
            <Card>
              <CardTitle><TitleIcon icon={ShieldAlert} />{t('fraudAnalysis')}</CardTitle>
              <div className="space-y-4">
                <div>
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <p className="text-[12px] text-body">{t('score')}</p>
                    <span className={`text-[13px] font-semibold tabular-nums ${risk.text}`}>
                      {fraudScore}/100 <span className="font-medium">{tUi(`risk.${risk.level}`)}</span>
                    </span>
                  </div>
                  <div
                    role="img"
                    aria-label={t('scoreAria', { score: fraudScore, level: tUi(`risk.${risk.level}`) })}
                    className="h-1.5 overflow-hidden rounded-full bg-page"
                  >
                    <div
                      className={`h-full rounded-full ${RISK_BAR[risk.text] ?? 'bg-brand'}`}
                      style={{ width: `${Math.min(fraudScore, 100)}%` }}
                    />
                  </div>
                </div>
                {claim.ipAddress && (
                  <dl className="m-0">
                    <Field label={t('ipAddress')} mono><bdi>{claim.ipAddress}</bdi></Field>
                  </dl>
                )}
              </div>
              {fraudScore > 70 && (
                <div className="mt-4">
                  <Notice tone="danger" icon={AlertTriangle} title={t('manualCheck')}>
                    {t('manualCheckHint')}
                  </Notice>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Pièces de la page ──────────────────────────────────────────────────────

function Summary({
  label, children, className = '',
}: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 bg-surface px-5 py-4 ${className}`}>
      <p className="mb-2 text-[12px] font-medium text-body">{label}</p>
      {children}
    </div>
  )
}

function TitleIcon({ icon: Icon }: { icon: React.ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }> }) {
  return <Icon size={14} className="me-2 inline-block -translate-y-px text-faint" aria-hidden />
}

function Field({ label, children, mono = false }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <dt className="shrink-0 text-[12px] text-body">{label}</dt>
      <dd className={`m-0 min-w-0 text-end text-[13px] font-medium text-ink ${mono ? 'font-mono text-[12px]' : ''}`}>
        {children}
      </dd>
    </div>
  )
}

function TimelineItem({
  title, meta, note, accent = false, last = false,
}: {
  title:   React.ReactNode
  meta:    string
  note?:   string | null
  accent?: boolean
  last?:   boolean
}) {
  return (
    <li className="relative ps-6">
      {!last && <span aria-hidden className="absolute start-[5px] top-4 h-full w-px bg-line" />}
      <span
        aria-hidden
        className={`absolute start-0 top-1.5 size-[11px] rounded-full border-2 ${
          accent ? 'border-warning bg-warning-soft' : 'border-brand bg-surface'
        }`}
      />
      <div className={last ? '' : 'pb-5'}>
        <p className="text-[13px] font-semibold text-ink">{title}</p>
        <p className="mt-0.5 text-[12px] text-faint">{meta}</p>
        {note && (
          <p className="mt-2 rounded-control bg-page px-3 py-2 text-[12px] italic leading-relaxed text-body">
            {note}
          </p>
        )}
      </div>
    </li>
  )
}
