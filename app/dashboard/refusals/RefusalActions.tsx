'use client'

// En-tête de la page « Clients signalés », et ses deux actions : signaler un
// refus et annuler un signalement. La liste est rendue par le serveur
// (`children`) ; chaque ligne y pose un CancelRefusalButton.

import { createContext, useContext, useEffect, useRef, useState, useTransition } from 'react'
import { CheckCircle2, Loader2, Plus } from 'lucide-react'
import { BTN_GHOST, BTN_PRIMARY, FOCUS, PageHeader } from '@/components/dashboard/ui'
import { Dialog } from '@/components/dashboard/Dialog'
import { cancelRefusalAction } from './actions'
import { ReportForm } from './ReportForm'

const AskCancel = createContext<(orderId: string) => void>(() => {})

type Open = { kind: 'report' } | { kind: 'cancel'; orderId: string } | null

export function RefusalActions({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState<Open>(null)
  // Un objet par message : le même texte deux fois de suite est annoncé deux fois.
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  const noticeRef = useRef<HTMLParagraphElement>(null)

  // Après une annulation, le bouton d'origine n'existe plus : le focus va au message.
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  function show(next: Open) {
    setNotice(null)
    setOpen(next)
  }

  return (
    <AskCancel.Provider value={orderId => show({ kind: 'cancel', orderId })}>
      <PageHeader
        title="Clients signalés"
        subtitle="Les refus à la livraison que vous avez signalés, une ligne par commande."
        action={
          <button type="button" onClick={() => show({ kind: 'report' })} className={`${BTN_PRIMARY} max-sm:w-full`}>
            <Plus size={15} aria-hidden />
            Signaler un refus
          </button>
        }
      />

      <div role="status">
        {notice && (
          <p
            ref={noticeRef}
            tabIndex={-1}
            className={`mb-6 flex items-start gap-2.5 rounded-card bg-success-soft px-4 py-3 text-[13px] font-medium text-success [overflow-wrap:anywhere] ${FOCUS}`}
          >
            <CheckCircle2 size={16} strokeWidth={1.75} className="mt-px shrink-0" aria-hidden />
            {notice.text}
          </p>
        )}
      </div>

      {children}

      {open?.kind === 'report' && (
        <ReportForm
          onClose={() => setOpen(null)}
          onReported={orderId => setNotice({ text: `Refus signalé pour la commande ${orderId}.` })}
        />
      )}
      {open?.kind === 'cancel' && (
        <CancelDialog
          orderId={open.orderId}
          onClose={() => setOpen(null)}
          onCancelled={() => setNotice({ text: `Signalement de la commande ${open.orderId} annulé.` })}
        />
      )}
    </AskCancel.Provider>
  )
}

export function CancelRefusalButton({ orderId }: { orderId: string }) {
  const askCancel = useContext(AskCancel)
  return (
    <button
      type="button"
      onClick={() => askCancel(orderId)}
      aria-label={`Annuler le signalement de la commande ${orderId}`}
      className={`inline-flex min-h-11 items-center rounded-control px-3 text-[12px] font-semibold text-error transition-colors hover:bg-error-soft active:bg-error-soft sm:min-h-8 ${FOCUS}`}
    >
      Annuler
    </button>
  )
}

function CancelDialog({
  orderId, onClose, onCancelled,
}: {
  orderId:     string
  onClose:     () => void
  onCancelled: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')

  function confirmCancel() {
    setError('')
    startTransition(async () => {
      const result = await cancelRefusalAction(orderId).catch(() => null)
      if (!result?.ok) {
        setError(result?.message ?? 'Service temporairement indisponible. Réessayez.')
        return
      }
      dialog.current?.close()
      onCancelled()
    })
  }

  return (
    <Dialog ref={dialog} title="Annuler ce signalement ?" busy={pending} onClose={onClose}>
      <p className="mt-2 text-[13px] leading-relaxed text-body [overflow-wrap:anywhere]">
        Commande <span className="font-semibold text-ink">{orderId}</span>. Le refus sera supprimé de votre
        liste et ne comptera plus.
      </p>
      {error && <p role="alert" className="mt-3 text-[13px] font-medium text-error">{error}</p>}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={() => dialog.current?.close()} disabled={pending} className={BTN_GHOST}>Garder</button>
        <button type="button" onClick={confirmCancel} disabled={pending} className={BTN_PRIMARY}>
          {pending && <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
          Annuler le signalement
        </button>
      </div>
    </Dialog>
  )
}
