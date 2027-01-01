'use client'

// Formulaire « Signaler un refus ». Les contrôles sont faits par le serveur
// (actions.ts), qui rend un message par champ : ici, affichage seulement.

import { useEffect, useRef, useState, useTransition } from 'react'
import { Loader2 } from 'lucide-react'
import { BTN_GHOST, BTN_PRIMARY, FIELD, FOCUS } from '@/components/dashboard/ui'
import { Dialog } from '@/components/dashboard/Dialog'
import { REFUSAL_REASON_LABELS } from '@/lib/constants'
import { REFUSAL_REASONS } from '@/lib/refusal-rules'
import { reportRefusalAction, type RefusalField, type RefusalFieldErrors, type ReportRefusalResponse } from './actions'

/** Ordre du formulaire : le premier champ en erreur reçoit le focus. */
const FIELDS: RefusalField[] = ['orderId', 'phone', 'reason', 'sharing', 'parcel']

const LABEL = 'mb-1.5 block text-[13px] font-semibold text-ink'
// 16px sur mobile : en dessous, iOS agrandit la page à la saisie.
const INPUT = `${FIELD} max-sm:min-h-11 max-sm:text-[16px]`
const CHOICE = 'flex min-h-11 cursor-pointer items-center gap-2.5 text-[14px] text-ink sm:min-h-8'
const TICK = `size-4 shrink-0 accent-brand ${FOCUS}`

type Recent = NonNullable<Extract<ReportRefusalResponse, { ok: false }>['recent']>

const errorId = (field: RefusalField) => `refusal-${field}-error`

function FieldError({ field, errors }: { field: RefusalField; errors: RefusalFieldErrors }) {
  if (!errors[field]) return null
  return <p id={errorId(field)} className="mt-1.5 text-[12px] font-medium text-error">{errors[field]}</p>
}

export function ReportForm({
  onClose, onReported,
}: {
  onClose:    () => void
  onReported: (orderId: string) => void
}) {
  const dialog  = useRef<HTMLDialogElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [pending, startTransition] = useTransition()
  const [reason, setReason] = useState('')
  const [parcel, setParcel] = useState(false)
  const [errors, setErrors] = useState<RefusalFieldErrors>({})
  const [message, setMessage] = useState('')
  // Même téléphone signalé récemment : question posée à la place des boutons d'envoi.
  const [recent, setRecent] = useState<Recent>([])
  const questionRef = useRef<HTMLDivElement>(null)
  // Un objet par envoi refusé : le focus ne bouge pas quand une erreur s'efface.
  const [firstInvalid, setFirstInvalid] = useState<{ field?: RefusalField }>({})

  useEffect(() => {
    if (firstInvalid.field) formRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid.field}"]`)?.focus()
  }, [firstInvalid])

  useEffect(() => {
    if (recent.length > 0) questionRef.current?.focus()
  }, [recent])

  /** Champ modifié : son erreur, et la question posée, ne valent plus. */
  function clearError(e: React.FormEvent<HTMLFormElement>) {
    const field = (e.target as HTMLInputElement).name as RefusalField
    if (errors[field]) setErrors({ ...errors, [field]: undefined })
    if (recent.length > 0) setRecent([])
  }

  function send(otherParcel: boolean) {
    if (pending || !formRef.current) return
    const form = new FormData(formRef.current)
    if (otherParcel) form.set('otherParcel', 'oui')
    setMessage('')
    startTransition(async () => {
      const result = await reportRefusalAction(form).catch(() => null)
      if (!result?.ok) {
        setRecent(result?.recent ?? [])
        if (result?.recent) return
        const fields = result?.fields ?? {}
        setErrors(fields)
        setFirstInvalid({ field: FIELDS.find(field => fields[field]) })
        setMessage(result?.fields ? '' : result?.message ?? 'Service temporairement indisponible. Réessayez.')
        return
      }
      dialog.current?.close()
      onReported(String(form.get('orderId')).trim())
    })
  }

  const invalid = (field: RefusalField, hint?: string) => ({
    'aria-invalid':     errors[field] ? true : undefined,
    'aria-describedby': [hint, errors[field] && errorId(field)].filter(Boolean).join(' ') || undefined,
  })

  return (
    <Dialog ref={dialog} title="Signaler un refus" busy={pending} onClose={onClose}>
      <form ref={formRef} noValidate onSubmit={e => { e.preventDefault(); send(false) }} onChange={clearError}>
        <p className="mt-1 text-[13px] text-body">Tous les champs sont obligatoires.</p>

        <div className="mt-5 space-y-5">
          <div>
            <label htmlFor="refusal-order" className={LABEL}>N° de commande</label>
            <input
              id="refusal-order" name="orderId" type="text" required maxLength={200} autoComplete="off"
              className={INPUT} {...invalid('orderId')}
            />
            <FieldError field="orderId" errors={errors} />
          </div>

          <div>
            <label htmlFor="refusal-phone" className={LABEL}>Téléphone du client</label>
            <input
              id="refusal-phone" name="phone" type="tel" required maxLength={30} autoComplete="off"
              className={INPUT} {...invalid('phone')}
            />
            <FieldError field="phone" errors={errors} />
          </div>

          <div>
            <label htmlFor="refusal-reason" className={LABEL}>Motif</label>
            <select
              id="refusal-reason" name="reason" required value={reason}
              // La confirmation du colis dépend du motif : elle est à refaire.
              onChange={e => { setReason(e.target.value); setParcel(false) }}
              className={`${INPUT} pr-8`} {...invalid('reason')}
            >
              <option value="" disabled>Choisir un motif</option>
              {REFUSAL_REASONS.map(code => <option key={code} value={code}>{REFUSAL_REASON_LABELS[code]}</option>)}
            </select>
            <FieldError field="reason" errors={errors} />
          </div>

          <fieldset role="radiogroup" aria-required {...invalid('sharing', 'refusal-sharing-hint')}>
            <legend className={LABEL}>Le client a-t-il accepté le partage avec les autres boutiques ?</legend>
            <p id="refusal-sharing-hint" className="text-[12px] leading-relaxed text-body">
              Répondez Oui seulement si le client a donné son accord par téléphone ou par message.
            </p>
            <div className="mt-1.5 flex gap-6">
              <label className={CHOICE}><input type="radio" name="sharing" value="oui" className={TICK} />Oui</label>
              <label className={CHOICE}><input type="radio" name="sharing" value="non" className={TICK} />Non</label>
            </div>
            <FieldError field="sharing" errors={errors} />
          </fieldset>

          <div>
            <label className={CHOICE}>
              <input
                type="checkbox" name="parcel" value="oui" required checked={parcel}
                onChange={e => setParcel(e.target.checked)}
                className={TICK} {...invalid('parcel')}
              />
              {reason === 'UNREACHABLE' ? 'Le colis m’est revenu' : 'Le colis est arrivé au stop desk ou m’est revenu'}
            </label>
            <FieldError field="parcel" errors={errors} />
          </div>
        </div>

        <div role="alert">
          {message && (
            <p className="mt-5 rounded-control bg-error-soft px-3 py-2.5 text-[13px] font-medium leading-relaxed text-error">
              {message}
            </p>
          )}
        </div>

        {recent.length > 0 ? (
          <div
            ref={questionRef}
            role="group"
            aria-labelledby="refusal-same-title"
            aria-describedby="refusal-same-list"
            tabIndex={-1}
            className={`mt-5 rounded-control bg-warning-soft p-4 ${FOCUS}`}
          >
            <div id="refusal-same-list" className="text-[13px] leading-relaxed text-ink">
              <p>Vous avez déjà signalé ce téléphone dans les 30 derniers jours :</p>
              <ul className="mt-1 list-disc pl-5">
                {recent.map(r => (
                  <li key={r.orderId} className="[overflow-wrap:anywhere]">
                    Commande <span className="font-semibold">{r.orderId}</span>, le {r.date}
                  </li>
                ))}
              </ul>
            </div>
            <p id="refusal-same-title" className="mt-3 text-[14px] font-semibold text-ink">Est-ce un autre colis ?</p>
            {/* Aucun bouton d'envoi ici : Entrée dans un champ ne doit pas répondre Oui. */}
            <div className="mt-3 flex flex-col gap-2">
              <button type="button" onClick={() => send(true)} disabled={pending} className={BTN_PRIMARY}>
                {pending && <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
                Oui, c’est un autre colis
              </button>
              <button
                type="button"
                onClick={() => { setRecent([]); setFirstInvalid({ field: 'orderId' }) }}
                disabled={pending}
                className={BTN_GHOST}
              >
                Non, annuler
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => dialog.current?.close()} disabled={pending} className={BTN_GHOST}>Fermer</button>
            <button type="submit" disabled={pending} className={BTN_PRIMARY}>
              {pending && <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
              Signaler le refus
            </button>
          </div>
        )}
      </form>
    </Dialog>
  )
}
