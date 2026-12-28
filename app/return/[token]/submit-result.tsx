// Demande refusée d'office par la politique de retour (délai dépassé,
// catégorie sans retour…). L'API répond 201 — la réclamation est enregistrée,
// refusée — avec { success: true, rejected: true, code, message } : ce n'est
// ni un succès ni une erreur technique, et la page doit le dire.

import { CheckCircle2, ListChecks, Mail, Send, XCircle } from 'lucide-react'

export type Refusal = {
  claimId: string | null
  message: string
}

const FALLBACK_MESSAGE =
  'Votre demande ne peut pas être acceptée : elle est hors de la politique de retour du vendeur.'

/** Écran qui remplace le formulaire : le bouton cliqué a disparu, le focus passe au titre, lu par les lecteurs d'écran. */
const focusOnMount = (heading: HTMLHeadingElement | null) => heading?.focus()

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
      <h1 ref={focusOnMount} tabIndex={-1} className="text-lg font-bold tracking-[-0.015em] text-ink outline-none">Demande refusée</h1>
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

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'

const BTN = 'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-control px-4 py-2.5 text-[14px] font-semibold transition-colors'

export type Submitted = {
  claimId?:     string
  message:      string
  /** Lien d'inscription au bot (https://t.me/…), absent si Telegram n'est pas configuré. */
  telegramUrl?: string
}

/**
 * Contenu de l'écran « Demande envoyée ». Deux façons de suivre la demande :
 * Telegram (action principale, quand le lien existe) et /mes-retours, toujours
 * proposé — l'historique de toutes les boutiques, accessible par code e-mail.
 */
export function SubmittedResult({ result, customerEmail }: { result: Submitted; customerEmail: string }) {
  return (
    <>
      <span
        aria-hidden
        className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-success-soft"
      >
        <CheckCircle2 size={22} className="text-success" />
      </span>
      <h1 ref={focusOnMount} tabIndex={-1} className="text-lg font-bold tracking-[-0.015em] text-ink outline-none">Demande envoyée</h1>
      <p className="mt-1.5 text-[14px] text-body">{result.message}</p>

      {result.claimId && (
        <div className="mt-5 rounded-control border border-line bg-page px-4 py-3">
          <p className="text-[12px] text-faint">Numéro de dossier</p>
          <p className="mt-1 font-mono text-[15px] font-bold text-ink">
            #{result.claimId.slice(-10).toUpperCase()}
          </p>
        </div>
      )}

      <p className="mt-3 flex items-center justify-center gap-2 rounded-control bg-brand-soft px-4 py-3 text-[13px] text-brand-ink">
        <Mail size={14} className="shrink-0" aria-hidden />
        <span>
          Confirmation envoyée à <strong className="font-semibold">{customerEmail}</strong>
        </span>
      </p>

      <div className="mt-5 space-y-2.5">
        {result.telegramUrl && (
          <div>
            <a
              href={result.telegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`${BTN} bg-brand text-on-brand hover:bg-brand-dark ${FOCUS}`}
            >
              <Send size={15} aria-hidden />
              Suivre sur Telegram
            </a>
            <p className="mt-1.5 text-[12px] text-faint">
              Recevez la décision directement sur Telegram. Le lien est valable 30 minutes.
            </p>
          </div>
        )}

        <div>
          <a
            href="/mes-retours"
            className={`${BTN} border border-line bg-surface text-ink hover:bg-page ${FOCUS}`}
          >
            <ListChecks size={15} aria-hidden />
            Suivre mes retours
          </a>
          <p className="mt-1.5 text-[12px] text-faint">
            Toutes vos demandes, dans toutes les boutiques, avec un code reçu par e-mail.
          </p>
        </div>
      </div>

      <p className="mt-5 text-[13px] text-faint">Vous pouvez fermer cet onglet.</p>
    </>
  )
}
