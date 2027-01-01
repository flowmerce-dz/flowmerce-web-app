// Bloc « Utilisation de vos données » de la page hébergée : texte et libellés de
// lib/customer-consent.ts, les mêmes que dans le formulaire servi aux boutiques.
//
// Le client final connaît sa boutique, pas Flowmerce : l'usage de ses données est
// énoncé avant l'envoi. Deux accords séparés : le premier est obligatoire (le
// serveur le redemande), le second est libre et n'empêche jamais l'envoi.

import { Gauge, History, PackageCheck, Server, ShieldCheck } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { PrivacyLink } from '@/components/layout/PrivacyLink'
import {
  CONSENT_FIELD_ID,
  CONSENT_LABEL,
  CONSENT_POINTS,
  CONSENT_TITLE,
  TRAINING_CONSENT_FIELD_ID,
  TRAINING_CONSENT_LABEL,
  type ConsentPointId,
} from '@/lib/customer-consent'

const POINT_ICONS: Record<ConsentPointId, LucideIcon> = {
  purpose:   PackageCheck,
  history:   History,
  score:     Gauge,
  hosting:   Server,
  no_resale: ShieldCheck,
}

interface ConsentBlockProps {
  companyName:        string
  consent:            boolean
  trainingConsent:    boolean
  onConsent:          (accepted: boolean) => void
  onTrainingConsent:  (accepted: boolean) => void
}

export function ConsentBlock({ companyName, consent, trainingConsent, onConsent, onTrainingConsent }: ConsentBlockProps) {
  return (
    <section className="rounded-card border border-brand/30 bg-surface">
      <div className="rounded-t-card border-b border-line bg-page px-5 py-3">
        <h2 className="text-[14px] font-semibold text-ink">{CONSENT_TITLE}</h2>
      </div>

      <div className="p-5">
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {CONSENT_POINTS.map(({ id, text }) => {
            const Icon = POINT_ICONS[id]
            return (
              <li key={id} className="flex items-start gap-3">
                <span
                  aria-hidden
                  className="flex size-7 shrink-0 items-center justify-center rounded-control bg-brand-soft"
                >
                  <Icon size={14} className="text-brand-ink" />
                </span>
                <span className="pt-1 text-[13px] leading-relaxed text-body">{text}</span>
              </li>
            )
          })}
        </ul>

        <p className="mt-4 text-[12px] leading-relaxed text-faint">
          Pour toute question sur votre réclamation, contactez {companyName}.
        </p>

        <div className="mt-5 flex flex-col gap-3">
          <ConsentChoice
            id={CONSENT_FIELD_ID}
            label={CONSENT_LABEL}
            checked={consent}
            onChange={onConsent}
            required
          />
          <ConsentChoice
            id={TRAINING_CONSENT_FIELD_ID}
            label={TRAINING_CONSENT_LABEL}
            checked={trainingConsent}
            onChange={onTrainingConsent}
          />
        </div>

        <PrivacyLink className="mt-2 inline-flex min-h-11 items-center rounded-control text-[13px] font-semibold text-brand-ink underline decoration-1 underline-offset-4 hover:text-brand-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand" />
      </div>
    </section>
  )
}

function ConsentChoice({
  id, label, checked, onChange, required = false,
}: {
  id:        string
  label:     string
  checked:   boolean
  onChange:  (accepted: boolean) => void
  required?: boolean
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-control border p-3.5 transition-colors ${
        checked ? 'border-brand bg-brand-soft' : 'border-line hover:border-brand/40'
      }`}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        required={required}
        onChange={e => onChange(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      />
      <span className="text-[13px] leading-relaxed text-ink">
        {label}{' '}
        <span className={required ? 'text-brand-ink' : 'text-body'}>
          {required ? '(requis)' : '(optionnel)'}
        </span>
      </span>
    </label>
  )
}
