// /mes-retours — historique des retours du client final, toutes boutiques
// confondues. Accès par code e-mail ou par le bouton « Détails » de la
// notification WhatsApp ; session de 10 minutes (voir lib/customer-history).

import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { cookies } from 'next/headers'
import { LogOut, MessageSquareText } from 'lucide-react'
import { StatusBadge } from '@/components/dashboard/ui'
import { PrivacyLink } from '@/components/layout/PrivacyLink'
import { env } from '@/lib/env'
import { log } from '@/lib/logger'
import { CLAIM_STATUS_LABELS, VENDOR_DECISION_LABELS } from '@/lib/constants'
import {
  getCustomerHistory,
  readCustomerSession,
  type CustomerClaim,
  type CustomerContact,
  type CustomerHistory,
} from '@/lib/customer-history'
import { AccessForm } from './AccessForm'
import { logoutAction } from './actions'
import { CUSTOMER_SESSION_COOKIE } from './session-cookie'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title:  'Mes retours | Flowmerce',
  robots: { index: false, follow: false },
}

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'
const CARD = 'rounded-card border border-line bg-surface'
const TIME_ZONE = 'Africa/Algiers'

const statusLabel = (s: string) => CLAIM_STATUS_LABELS[s as keyof typeof CLAIM_STATUS_LABELS] ?? s
const decisionLabel = (d: string) => VENDOR_DECISION_LABELS[d as keyof typeof VENDOR_DECISION_LABELS] ?? d

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: TIME_ZONE })
const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE,
  })

/** Numéro masqué : indicatif et quatre derniers chiffres seulement. */
function displayContact(c: CustomerContact): string {
  return c.contactType === 'email' ? c.contact : `+${c.contact.slice(0, 3)} ••• ${c.contact.slice(-4)}`
}

const SUMMARY: { key: keyof CustomerHistory['summary']; label: string }[] = [
  { key: 'total',    label: 'Retours' },
  { key: 'shops',    label: 'Boutiques' },
  { key: 'approved', label: 'Acceptés' },
  { key: 'rejected', label: 'Refusés' },
  { key: 'open',     label: 'En cours' },
]

export default async function MyReturnsPage({
  searchParams,
}: {
  searchParams: Promise<{ lien?: string | string[] }>
}) {
  const { lien } = await searchParams
  const token = (await cookies()).get(CUSTOMER_SESSION_COOKIE)?.value

  let session: Awaited<ReturnType<typeof readCustomerSession>> = null
  let history: CustomerHistory | null = null
  let unavailable = false
  try {
    session = await readCustomerSession(token)
    if (session) history = await getCustomerHistory(session)
  } catch (err) {
    log.error('customer_history.page_error', { err: err instanceof Error ? err.name : 'unknown' })
    unavailable = true
  }

  const notice = unavailable
    ? 'Service temporairement indisponible. Réessayez.'
    : lien === 'invalide'
      ? 'Ce lien n’est plus valable. Connectez-vous avec votre adresse e-mail.'
      : lien === 'limite'
        ? 'Trop d’ouvertures de ce lien. Réessayez dans quelques minutes.'
        : token && !session
          ? 'Votre session a expiré. Reconnectez-vous pour voir vos retours.'
          : undefined

  return (
    <div className="min-h-dvh bg-page font-sans text-ink">
      <header className="border-b border-line bg-surface px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <Link href="/" className={`inline-flex rounded-control ${FOCUS}`}>
            <Image src="/logos/logo-lockup.svg" alt="Flowmerce" width={132} height={26} priority />
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink">Mes retours</h1>
          <p className="mt-1.5 text-[14px] text-body">
            Suivez vos demandes de retour dans toutes les boutiques qui utilisent Flowmerce.
          </p>
        </div>

        {session && history ? (
          <HistoryView session={session} history={history} />
        ) : (
          <AccessForm notice={notice} whatsappHint={env.WHATSAPP_DECISION_LINK_ENABLED === true} />
        )}

        <PrivacyLink className={`inline-flex min-h-11 items-center rounded-control text-[13px] font-semibold text-brand-ink underline decoration-1 underline-offset-4 hover:text-brand-dark ${FOCUS}`} />
      </main>
    </div>
  )
}

function HistoryView({
  session,
  history,
}: {
  session: CustomerContact & { expiresAt: Date }
  history: CustomerHistory
}) {
  const expires = session.expiresAt.toLocaleTimeString('fr-FR', {
    hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE,
  })

  return (
    <>
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 px-5 py-4`}>
        <div className="min-w-0 text-[13px]">
          <p className="truncate text-ink">
            Connecté avec <b>{displayContact(session)}</b>
          </p>
          <p className="mt-0.5 text-faint">Session valable jusqu’à {expires}</p>
        </div>
        <form action={logoutAction}>
          <button
            type="submit"
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-control border border-line px-3 py-2 text-[13px] font-semibold text-body transition-colors hover:bg-page hover:text-ink ${FOCUS}`}
          >
            <LogOut size={14} aria-hidden />
            Se déconnecter
          </button>
        </form>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {SUMMARY.map(({ key, label }) => (
          <div key={key} className={`${CARD} px-4 py-3`}>
            <dt className="text-[12px] text-faint">{label}</dt>
            <dd className="m-0 mt-1.5 text-[22px] font-bold leading-none tabular-nums text-ink">{history.summary[key]}</dd>
          </div>
        ))}
      </dl>

      {history.claims.length === 0 ? (
        <p className={`${CARD} px-5 py-10 text-center text-[14px] text-body`}>
          Aucun retour n’est associé à ce contact.
        </p>
      ) : (
        <ol className="m-0 list-none space-y-4 p-0">
          {history.claims.map((claim) => (
            <li key={`${claim.reference}-${claim.orderId}`}>
              <ClaimCard claim={claim} />
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

function ClaimCard({ claim }: { claim: CustomerClaim }) {
  return (
    <article className={CARD}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold text-ink">{claim.shop}</h2>
          <p className="mt-0.5 text-[12px] text-faint">Demande du {formatDate(claim.createdAt)}</p>
        </div>
        <StatusBadge status={claim.status} label={statusLabel(claim.status)} />
      </header>

      <div className="space-y-4 px-5 py-4">
        <dl className="m-0 grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
          <Field label="Dossier"><span className="font-mono">#{claim.reference}</span></Field>
          <Field label="Commande"><span className="font-mono">{claim.orderId}</span></Field>
          {claim.product && <Field label="Produit">{claim.product}</Field>}
          {claim.reason && <Field label="Motif">{claim.reason}</Field>}
          <Field label="Décision">
            {claim.decision ? decisionLabel(claim.decision) : <span className="text-faint">En attente de décision</span>}
          </Field>
        </dl>

        {claim.shopMessage && (
          <div className="flex items-start gap-2.5 rounded-control bg-brand-soft px-3.5 py-3 text-[13px] text-ink">
            <MessageSquareText size={15} className="mt-px shrink-0 text-brand-ink" aria-hidden />
            <div>
              <p className="font-semibold">Message de la boutique</p>
              <p dir="auto" className="mt-0.5 leading-relaxed">{claim.shopMessage}</p>
            </div>
          </div>
        )}

        <div>
          <h3 className="mb-2 text-[12px] font-semibold text-body">Historique</h3>
          <ol className="m-0 list-none space-y-2 border-s-2 border-line p-0 ps-3">
            {claim.timeline.map((item, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[13px]">
                <span className="text-ink">
                  {item.kind === 'received'
                    ? 'Demande reçue'
                    : item.decision
                      ? `${statusLabel(item.status)} · ${decisionLabel(item.decision)}`
                      : statusLabel(item.status)}
                </span>
                <span className="ms-auto shrink-0 tabular-nums text-faint">{formatDateTime(item.at)}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </article>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-faint">{label}</dt>
      <dd className="m-0 mt-0.5 font-medium text-ink">{children}</dd>
    </div>
  )
}
