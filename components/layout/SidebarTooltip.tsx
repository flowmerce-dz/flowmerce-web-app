'use client'

// Infobulle des entrées du menu réduit. Le nom reste lu par les lecteurs
// d'écran via le libellé masqué de l'entrée : l'infobulle n'est que visuelle
// (`aria-hidden`).
//
// Rendue en `position: fixed` dans `document.body` : la nav défile
// (`overflow-y-auto`) et rognerait une infobulle positionnée en absolu.

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSidebar } from './sidebar-context'

type Position = { top: number; inlineOffset: number; rtl: boolean }

export function SidebarTooltip({ label, children }: { label: string; children: React.ReactNode }) {
  const { collapsed } = useSidebar()
  const ref = useRef<HTMLSpanElement>(null)
  const [position, setPosition] = useState<Position | null>(null)

  useEffect(() => {
    if (!position) return
    // Échap ferme l'infobulle sans déplacer le focus (WCAG 1.4.13).
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPosition(null)
    }
    const hide = () => setPosition(null)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', hide, true)
    }
  }, [position])

  useEffect(() => {
    if (!collapsed) setPosition(null)
  }, [collapsed])

  const show = () => {
    if (!collapsed || !ref.current) return
    const rect = ref.current.getBoundingClientRect()
    // Sens réel de l'élément : l'admin reste en français (ltr) même quand la
    // page est en arabe.
    const rtl = getComputedStyle(ref.current).direction === 'rtl'
    setPosition({
      top: rect.top + rect.height / 2,
      inlineOffset: rtl ? window.innerWidth - rect.left + 10 : rect.right + 10,
      rtl,
    })
  }
  const hide = () => setPosition(null)

  return (
    <span
      ref={ref}
      className="block"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {position &&
        createPortal(
          <span
            aria-hidden
            style={{
              top: position.top,
              ...(position.rtl ? { right: position.inlineOffset } : { left: position.inlineOffset }),
            }}
            className="pointer-events-none fixed z-[70] -translate-y-1/2 whitespace-nowrap rounded-control bg-ink px-2.5 py-1.5 text-xs font-medium text-white shadow-lg shadow-ink/20"
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  )
}
