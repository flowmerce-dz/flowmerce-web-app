'use client'
// components/claims/AutoApproveToggle.tsx — Flowmerce
//
// Toggle ON/OFF persistant pour l'auto-approbation des réclamations.
// Lit et écrit le champ validationMode (MANUAL | AI_AUTO) dans ReturnPolicy.
// Quand activé → approuve immédiatement les claims PENDING + active le mode auto.
// Quand désactivé → repasse en mode manuel.

import { useState } from 'react'
import { Zap }      from 'lucide-react'

interface Props {
  initialMode:    'MANUAL' | 'AI_AUTO'
  pendingCount:   number
  onToggled?:     (newMode: 'MANUAL' | 'AI_AUTO', approved: number) => void
}

export function AutoApproveToggle({
  initialMode, pendingCount, onToggled,
}: Props) {
  const [mode,    setMode]    = useState<'MANUAL' | 'AI_AUTO'>(initialMode)
  const [loading, setLoading] = useState(false)
  const [toast,   setToast]   = useState<{ msg: string; type: 'success' | 'error' } | null>(null)

  const isOn = mode === 'AI_AUTO'

  function showToast(msg: string, type: 'success' | 'error') {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3500)
  }

  async function toggle() {
    if (loading) return
    const nextMode = isOn ? 'MANUAL' : 'AI_AUTO'
    setLoading(true)

    try {
      const res = await fetch('/api/claims/validation-mode', {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ validationMode: nextMode }),
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        showToast(data.error ?? 'Erreur lors de la mise à jour', 'error')
        return
      }

      setMode(nextMode)
      onToggled?.(nextMode, data.approved ?? 0)

      if (nextMode === 'AI_AUTO') {
        const n = data.approved ?? 0
        showToast(
          n > 0
            ? `Auto-approuver activé : ${n} réclamation${n > 1 ? 's' : ''} approuvée${n > 1 ? 's' : ''}`
            : 'Auto-approuver activé',
          'success'
        )
      } else {
        showToast('Auto-approuver désactivé : mode manuel', 'success')
      }
    } catch {
      showToast('Erreur réseau. Veuillez réessayer.', 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative flex items-center gap-2.5 shrink-0">

      {/* Label */}
      <div className="text-right">
        <p className="text-xs font-semibold text-body leading-tight">
          Auto-approuver
        </p>
        <p className={`text-[11px] font-medium leading-tight ${
          isOn ? 'text-success' : 'text-faint'
        }`}>
          {isOn
            ? `Actif${pendingCount > 0 ? `, ${pendingCount} en attente` : ''}`
            : 'Désactivé'}
        </p>
      </div>

      {/* Toggle switch style iOS */}
      <button
        onClick={toggle}
        disabled={loading}
        aria-pressed={isOn}
        aria-label={isOn ? 'Désactiver l\'auto-approbation' : 'Activer l\'auto-approbation'}
        className={`
          relative inline-flex h-7 w-13 items-center rounded-full
          transition-colors duration-200 ease-out
          focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand
          active:opacity-90 disabled:cursor-wait
          ${isOn
            ? 'bg-success-fill hover:bg-success'
            : 'bg-edge hover:bg-body/60'
          }
        `}
        style={{ width: '52px' }}
      >
        {/* Cercle du toggle */}
        <span
          className={`
            inline-flex items-center justify-center
            h-5 w-5 rounded-full bg-surface shadow-md
            transition-transform duration-200 ease-out motion-reduce:transition-none
            ${isOn ? 'translate-x-7' : 'translate-x-1'}
          `}
        >
          {loading ? (
            <span className="w-2.5 h-2.5 border-[1.5px] border-edge border-t-body rounded-full animate-spin motion-reduce:animate-none" />
          ) : isOn ? (
            <Zap className="w-2.5 h-2.5 text-success" aria-hidden />
          ) : (
            <span className="w-1.5 h-1.5 rounded-full bg-faint" />
          )}
        </span>
      </button>

      {/* Toast notification */}
      {toast && (
        <div
          role="status"
          className={`
            absolute right-0 top-10 z-50 whitespace-nowrap
            px-3 py-2 rounded-lg text-xs font-medium shadow-lg
            animate-in fade-in slide-in-from-top-1 duration-200 motion-reduce:animate-none
            ${toast.type === 'success'
              ? 'bg-ink text-on-brand'
              : 'bg-error-soft text-error border border-error-line'
            }
          `}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
