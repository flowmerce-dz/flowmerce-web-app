'use client'

// Sélecteur de langue : drapeau + nom de la langue écrit dans cette langue
// (« العربية », pas « Arabe »), pour que chacun reconnaisse la sienne quelle
// que soit la langue affichée.
//
// Clavier : Entrée / Espace / ↓ ouvrent le menu sur la langue active,
// ↑ ↓ Début Fin s'y déplacent, Échap le referme et rend le focus au bouton.

import { useEffect, useId, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { Check, ChevronDown, Loader2 } from 'lucide-react'
import { LOCALES, localeDir, type Locale } from '@/i18n/config'
import { setLocaleAction } from '@/i18n/actions'
import { Flag } from './Flag'

export const LANGUAGE_NAMES: Record<Locale, string> = {
  fr: 'Français',
  ar: 'العربية',
  en: 'English',
}

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'

type Props = {
  /** `full` : drapeau + nom ; `compact` : drapeau seul (menu replié, barres étroites). */
  variant?: 'full' | 'compact'
  /** Côté d'ouverture du menu. */
  side?: 'top' | 'bottom'
  /** Bord du bouton sur lequel le menu s'aligne (logique : suit le sens de lecture). */
  align?: 'start' | 'end'
  className?: string
}

export function LanguageSwitcher({ variant = 'full', side = 'bottom', align = 'start', className = '' }: Props) {
  const t = useTranslations('language')
  const current = useLocale() as Locale
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(() => {
    if (open) itemRefs.current[LOCALES.indexOf(current)]?.focus()
  }, [open, current])

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }

  const choose = (locale: Locale) => {
    close(true)
    if (locale === current) return
    startTransition(async () => {
      const result = await setLocaleAction(locale)
      if (result.ok) router.refresh()
    })
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const index = itemRefs.current.findIndex((el) => el === document.activeElement)
    const focusAt = (i: number) => itemRefs.current[(i + LOCALES.length) % LOCALES.length]?.focus()
    if (event.key === 'ArrowDown') focusAt(index + 1)
    else if (event.key === 'ArrowUp') focusAt(index - 1)
    else if (event.key === 'Home') focusAt(0)
    else if (event.key === 'End') focusAt(LOCALES.length - 1)
    else if (event.key === 'Escape') close(true)
    else if (event.key === 'Tab') close(false)
    else return
    if (event.key !== 'Tab') event.preventDefault()
  }

  const position = [
    side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2',
    align === 'start' ? 'start-0' : 'end-0',
  ].join(' ')

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-busy={pending || undefined}
        aria-label={t('current', { language: LANGUAGE_NAMES[current] })}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
        className={`inline-flex min-h-9 items-center gap-2 rounded-control border border-line bg-surface px-2.5 text-[13px] font-medium text-ink transition-colors hover:bg-page disabled:opacity-60 ${FOCUS}`}
      >
        {pending ? (
          <Loader2 size={14} className="animate-spin text-body motion-reduce:animate-none" aria-hidden />
        ) : (
          <Flag locale={current} />
        )}
        {variant === 'full' && (
          <>
            <span lang={current} dir={localeDir(current)}>
              {LANGUAGE_NAMES[current]}
            </span>
            <ChevronDown
              size={14}
              aria-hidden
              className={`text-faint transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
            />
          </>
        )}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={t('choose')}
          onKeyDown={onMenuKeyDown}
          className={`absolute z-[60] min-w-44 rounded-card border border-line bg-surface p-1 shadow-lg shadow-ink/10 ${position}`}
        >
          {LOCALES.map((locale, index) => {
            const selected = locale === current
            return (
              <button
                key={locale}
                ref={(el) => {
                  itemRefs.current[index] = el
                }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                tabIndex={-1}
                lang={locale}
                dir={localeDir(locale)}
                onClick={() => choose(locale)}
                className={`flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-start text-[13px] transition-colors hover:bg-page focus-visible:bg-brand-soft focus-visible:outline-none ${
                  selected ? 'font-semibold text-brand-ink' : 'font-medium text-ink'
                }`}
              >
                <Flag locale={locale} />
                <span className="flex-1">{LANGUAGE_NAMES[locale]}</span>
                {selected && <Check size={14} aria-hidden className="text-brand" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
