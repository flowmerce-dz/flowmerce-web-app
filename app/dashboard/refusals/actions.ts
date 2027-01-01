'use server'

// Signaler un refus de livraison et annuler un signalement, depuis la page
// « Clients signalés ».
//
// La boutique vient de la session, jamais du navigateur. Les règles sont celles de
// l'API (lib/services/refusal-report.ts) ; la page exige en plus tous les champs.
// Les réponses ne portent que des messages : ni score, ni nombre de boutiques, ni
// accord de partage. Ni téléphone ni e-mail dans les logs.

import { revalidatePath } from 'next/cache'
import { cancelRefusal } from '@/lib/fraud-score'
import { log } from '@/lib/logger'
import { formatDate } from '@/lib/utils'
import { isCompletePhone } from '@/lib/phone'
import { parseRefusalReason } from '@/lib/refusal-rules'
import {
  MAX_ORDER_ID, submitRefusal, validateRefusal, type RefusalRejection, type RefusalSubmission,
} from '@/lib/services/refusal-report'
import { approvedVendorId } from './vendor'

export type RefusalField = 'orderId' | 'phone' | 'reason' | 'sharing' | 'parcel'
export type RefusalFieldErrors = Partial<Record<RefusalField, string>>
export type ReportRefusalResponse =
  | { ok: true }
  | {
      ok: false
      message?: string
      fields?:  RefusalFieldErrors
      /** Commandes de ce marchand, même téléphone : demander si c'est un autre colis. */
      recent?:  { orderId: string; date: string }[]
    }
export type CancelRefusalResponse = { ok: true } | { ok: false; message: string }

const PAGE             = '/dashboard/refusals'
const UNEXPECTED       = 'Service temporairement indisponible. Réessayez.'
const NOT_ALLOWED      = 'Votre compte ne permet pas cette action.'
const PHONE_INVALID    = 'Saisissez un numéro de téléphone complet, par exemple 0555 11 22 33.'
/** Longueur d'une saisie, séparateurs compris. */
const MAX_PHONE_LENGTH = 30

const REJECTIONS: Record<RefusalRejection, { field?: RefusalField; message: string }> = {
  ORDER_REQUIRED:       { field: 'orderId', message: 'Saisissez le numéro de commande.' },
  ORDER_TOO_LONG:       { field: 'orderId', message: `Le numéro de commande ne doit pas dépasser ${MAX_ORDER_ID} caractères.` },
  CONTACT_REQUIRED:     { field: 'phone',   message: 'Saisissez le téléphone du client.' },
  PHONE_MISMATCH:       { field: 'phone',   message: 'Ce téléphone n’est pas celui de la commande. Vérifiez le téléphone et le numéro de commande.' },
  PARCEL_NOT_CONFIRMED: { field: 'parcel',  message: 'Cochez cette case pour confirmer où est le colis.' },
  ALREADY_REPORTED:     { message: 'Cette commande est déjà signalée. Rien n’a été modifié. Pour corriger, annulez le signalement, puis signalez à nouveau.' },
  QUOTA_EXCEEDED:       { message: 'Vous avez atteint la limite de signalements sur 24 heures. Réessayez plus tard.' },
  // La page n'envoie pas d'e-mail.
  EMAIL_INVALID:        { message: UNEXPECTED },
  EMAIL_MISMATCH:       { message: UNEXPECTED },
}

const text = (form: FormData, name: RefusalField): string => {
  const value = form.get(name)
  return typeof value === 'string' ? value.trim() : ''
}

/** Lit le formulaire et rend toutes ses erreurs d'un coup. */
function readForm(form: FormData): { submission: RefusalSubmission; fields: RefusalFieldErrors } {
  const phone   = text(form, 'phone')
  const sharing = text(form, 'sharing')
  const submission: RefusalSubmission = {
    orderId:         text(form, 'orderId'),
    customerPhone:   phone,
    reason:          parseRefusalReason(text(form, 'reason')),
    parcelConfirmed: text(form, 'parcel') === 'oui',
    sharingConsent:  sharing === 'oui',
  }

  const fields: RefusalFieldErrors = {}
  for (const code of validateRefusal(submission)) {
    const { field, message } = REJECTIONS[code]
    if (field) fields[field] = message
  }
  // Facultatifs pour l'API, obligatoires ici.
  if (phone && (phone.length > MAX_PHONE_LENGTH || !isCompletePhone(phone))) fields.phone = PHONE_INVALID
  if (!submission.reason) fields.reason = 'Choisissez un motif.'
  if (!submission.parcelConfirmed) fields.parcel = REJECTIONS.PARCEL_NOT_CONFIRMED.message
  if (sharing !== 'oui' && sharing !== 'non') fields.sharing = 'Répondez Oui ou Non.'

  return { submission, fields }
}

/** Redirections de checkVendorAccess : elles doivent passer. */
const isRedirect = (err: unknown) => err instanceof Error && 'digest' in err

const errorName = (err: unknown) => (err instanceof Error ? err.name : 'unknown')

export async function reportRefusalAction(form: FormData): Promise<ReportRefusalResponse> {
  try {
    const vendorId = await approvedVendorId()
    if (!vendorId) return { ok: false, message: NOT_ALLOWED }

    const { submission, fields } = readForm(form)
    if (Object.keys(fields).length > 0) return { ok: false, fields }

    const outcome = await submitRefusal({ vendorId }, submission, {
      keepExisting:  true,
      askSameParcel: form.get('otherParcel') !== 'oui',
    })
    if (!outcome.ok) {
      if (outcome.code === 'MAYBE_SAME_PARCEL') {
        return { ok: false, recent: outcome.recent.map((r) => ({ orderId: r.orderId, date: formatDate(r.createdAt) })) }
      }
      const { field, message } = REJECTIONS[outcome.code]
      return field ? { ok: false, fields: { [field]: message } } : { ok: false, message }
    }
  } catch (err) {
    if (isRedirect(err)) throw err
    log.error('refusals.report_error', { err: errorName(err) })
    return { ok: false, message: UNEXPECTED }
  }
  revalidatePath(PAGE)
  return { ok: true }
}

export async function cancelRefusalAction(orderId: string): Promise<CancelRefusalResponse> {
  try {
    const vendorId = await approvedVendorId()
    if (!vendorId) return { ok: false, message: NOT_ALLOWED }

    // Le type n'est pas garanti : un objet serait lu comme un filtre par Prisma.
    if (typeof orderId !== 'string' || !orderId) return { ok: false, message: UNEXPECTED }

    const cancelled = await cancelRefusal(vendorId, orderId)
    if (cancelled) log.info('report-refusal.cancelled', { vendorId, orderId })
    // Déjà annulé ailleurs : la liste est relue, le résultat voulu est atteint.
  } catch (err) {
    if (isRedirect(err)) throw err
    log.error('refusals.cancel_error', { err: errorName(err) })
    return { ok: false, message: UNEXPECTED }
  }
  revalidatePath(PAGE)
  return { ok: true }
}
