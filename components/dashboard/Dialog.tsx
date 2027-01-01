'use client'

// Fenêtre modale du tableau de bord, sur l'élément <dialog> : le navigateur
// place le focus dedans, l'y garde, ferme avec Échap et le rend au bouton
// d'origine. Montée = ouverte. Pour fermer : `ref.current.close()` ; `onClose`
// est appelé après toute fermeture.

import { useEffect, useId, type RefObject } from 'react'

export function Dialog({
  ref, title, busy = false, onClose, children,
}: {
  ref:      RefObject<HTMLDialogElement | null>
  title:    string
  /** Envoi en cours : Échap ne ferme pas. */
  busy?:    boolean
  onClose:  () => void
  children: React.ReactNode
}) {
  const titleId = useId()

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal()
  }, [ref])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={e => { if (busy) e.preventDefault() }}
      onClose={onClose}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-card border border-line bg-surface p-5 text-ink backdrop:bg-ink/40 sm:p-6"
    >
      <h2 id={titleId} className="text-[15px] font-semibold text-ink">{title}</h2>
      {children}
    </dialog>
  )
}
