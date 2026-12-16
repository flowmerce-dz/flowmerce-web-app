'use client'

// Connexion du client final par code e-mail, en deux étapes : adresse, puis
// code à 6 chiffres. Le message après l'envoi est le même qu'il existe des
// retours ou non pour l'adresse.

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { AlertCircle, Loader2, Mail } from 'lucide-react'
import { requestCodeAction, verifyCodeAction } from './actions'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'
const INPUT = `w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-[15px] text-ink placeholder:text-faint focus-visible:border-brand ${FOCUS}`
const LABEL = 'mb-1.5 block text-[13px] font-semibold text-ink'
const BTN_PRIMARY = `inline-flex w-full items-center justify-center gap-2 rounded-control bg-brand px-5 py-3 text-sm font-semibold text-on-brand transition-[background-color,transform] hover:bg-brand-dark active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`
const BTN_LINK = `inline-flex min-h-11 items-center rounded-control text-[13px] font-semibold text-brand-ink hover:underline disabled:opacity-50 ${FOCUS}`

const UNEXPECTED = 'Service temporairement indisponible. Réessayez.'

export function AccessForm({ notice, whatsappHint }: {
  notice?: string
  /** Bouton « Détails » actif dans la notification WhatsApp de décision. */
  whatsappHint: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState('')

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, onOk: () => void) => {
    setError('')
    startTransition(async () => {
      try {
        const result = await fn()
        if (result.ok) onOk()
        else setError(result.error)
      } catch {
        setError(UNEXPECTED)
      }
    })
  }

  const sendCode = (e?: React.FormEvent) => {
    e?.preventDefault()
    run(() => requestCodeAction(email), () => {
      setSentTo(email.trim())
      setCode('')
    })
  }

  const verify = (e: React.FormEvent) => {
    e.preventDefault()
    run(() => verifyCodeAction(sentTo ?? email, code), () => router.refresh())
  }

  return (
    <section className="rounded-card border border-line bg-surface p-6 shadow-sm shadow-ink/5 sm:p-8">
      <h2 className="text-lg font-bold text-ink">Accéder à mes retours</h2>
      <p className="mt-1.5 text-[14px] leading-relaxed text-body">
        Saisissez l’adresse e-mail utilisée lors de vos demandes de retour. Nous vous enverrons un code de connexion.
      </p>

      {notice && (
        <p role="status" className="mt-5 flex items-start gap-2.5 rounded-control bg-warning-soft px-3.5 py-3 text-[13px] text-warning">
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          {notice}
        </p>
      )}

      {error && (
        <p role="alert" className="mt-5 flex items-start gap-2.5 rounded-control bg-error-soft px-3.5 py-3 text-[13px] text-error">
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          {error}
        </p>
      )}

      {sentTo === null ? (
        <form onSubmit={sendCode} className="mt-6 flex flex-col gap-4" noValidate>
          <div>
            <label htmlFor="customer-email" className={LABEL}>Adresse e-mail</label>
            <input
              id="customer-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              disabled={pending}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={INPUT}
            />
          </div>
          <button type="submit" disabled={pending || email.trim() === ''} className={BTN_PRIMARY}>
            {pending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Mail size={16} aria-hidden />}
            {pending ? 'Envoi…' : 'Recevoir un code'}
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="mt-6 flex flex-col gap-4" noValidate>
          <p role="status" className="rounded-control bg-brand-soft px-3.5 py-3 text-[13px] leading-relaxed text-ink">
            Si des retours sont associés à <b className="font-semibold">{sentTo}</b>, un code vient de vous être
            envoyé. Il est valable 10 minutes.
          </p>
          <div>
            <label htmlFor="customer-code" className={LABEL}>Code à 6 chiffres</label>
            <input
              id="customer-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              disabled={pending}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className={`${INPUT} tracking-[0.3em]`}
            />
          </div>
          <button type="submit" disabled={pending || code.length !== 6} className={BTN_PRIMARY}>
            {pending && <Loader2 size={16} className="animate-spin" aria-hidden />}
            {pending ? 'Vérification…' : 'Voir mes retours'}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={() => sendCode()} disabled={pending} className={BTN_LINK}>
              Renvoyer un code
            </button>
            <button
              type="button"
              onClick={() => { setSentTo(null); setCode(''); setError('') }}
              disabled={pending}
              className={BTN_LINK}
            >
              Utiliser une autre adresse
            </button>
          </div>
        </form>
      )}

      {whatsappHint && (
        <p className="mt-6 border-t border-line pt-4 text-[12px] leading-relaxed text-faint">
          Vous avez reçu une décision sur WhatsApp ? Le bouton « Détails » du message ouvre directement cette page.
        </p>
      )}
    </section>
  )
}
