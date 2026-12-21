// Demande refusée d'office par la politique de retour (délai dépassé,
// catégorie sans retour…). L'API répond 201 — la réclamation est enregistrée,
// refusée — avec { success: true, rejected: true, code, message } : ce n'est
// ni un succès ni une erreur technique, et la page doit le dire.

import { Mail, XCircle } from 'lucide-react'

export type Refusal = {
  claimId: string | null
  message: string
}

const FALLBACK_MESSAGE =
  'Votre demande ne peut pas être acceptée : elle est hors de la politique de retour du vendeur.'

/** Refus d'office lu dans la réponse de POST /api/v1/returns, sinon `null`. */
export function readRefusal(ok: boolean, data: unknown): Refusal | null {
  if (!ok || !data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (d.success !== true || d.rejected !== true) return null
  return {
    claimId: typeof d.claimId === 'string' && d.claimId ? d.claimId : null,
    message: typeof d.message === 'string' && d.message.trim() ? d.message : FALLBACK_MESSAGE,
  }
}

/**
 * Contenu de l'écran de refus. Ni icône de succès, ni Telegram, ni renvoi :
 * la décision est prise. Le client la reçoit aussi par e-mail — la soumission
 * notifie le client final à chaque refus d'office (claim-ingestion).
 */
export function RefusedResult({ refusal, customerEmail }: { refusal: Refusal; customerEmail: string }) {
  return (
    <>
      <span
        aria-hidden
        className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-error-soft"
      >
        <XCircle size={22} className="text-error" />
      </span>
      <h1 className="text-lg font-bold tracking-[-0.015em] text-ink">Demande refusée</h1>
      <p className="mt-1.5 text-[14px] text-body">{refusal.message}</p>

      {refusal.claimId && (
        <div className="mt-5 rounded-control border border-line bg-page px-4 py-3">
          <p className="text-[12px] text-faint">Numéro de dossier</p>
          <p className="mt-1 font-mono text-[15px] font-bold text-ink">
            #{refusal.claimId.slice(-10).toUpperCase()}
          </p>
        </div>
      )}

      {customerEmail && (
        <p className="mt-3 flex items-center justify-center gap-2 rounded-control border border-line bg-page px-4 py-3 text-[13px] text-body">
          <Mail size={14} className="shrink-0" aria-hidden />
          <span>
            Cette décision est aussi envoyée à <strong className="font-semibold text-ink">{customerEmail}</strong>
          </span>
        </p>
      )}

      <p className="mt-5 text-[13px] text-faint">Vous pouvez fermer cet onglet.</p>
    </>
  )
}
