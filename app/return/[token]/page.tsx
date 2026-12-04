'use client'

// app/return/[token]/page.tsx — page de retour hébergée Flowmerce.
//
// La page ne code AUCUN champ en dur : elle récupère la définition du
// formulaire (buildReturnForm) via /api/return/[token]/vendor-info — la même
// que celle servie aux plateformes externes par /api/v1/return-form — et la
// restitue telle quelle. Les champs déjà connus de la session sont affichés en
// récapitulatif (lecture seule) ; les autres sont saisis par le client puis
// soumis dans `answers`, comme pour l'API v1.
//
// Seule page du produit vue par les clients finaux des boutiques : elle suit
// les tokens du design system (`ink`, `line`, `surface`, `brand`…) comme la
// landing et les pages d'authentification, pas les gris bruts du back-office.

import { useState, useEffect, useRef, useMemo } from 'react'
import { useParams } from 'next/navigation'
import Image from 'next/image'
import {
  Store, Package, Hash, Calendar, User, Mail, Phone, MapPin, CreditCard, Truck,
  Banknote, Fingerprint, AlertTriangle, XCircle, CheckCircle2, RotateCcw, Loader2,
  ChevronDown, ShieldCheck, Cpu, Network, Send,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { LanguageSwitcher } from '@/components/i18n/LanguageSwitcher'
import { intlLocale, type Locale } from '@/i18n/config'
import { domainLabels } from '@/i18n/domain'

// ── Vocabulaire visuel partagé ──────────────────────────────────────────────
const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'

const CARD = 'rounded-card border border-line bg-surface'

const CARD_HEAD = 'border-b border-line bg-page px-5 py-3'

// Titres de carte et petits libellés : la police du texte, en casse normale,
// sans interlettrage, comme dans le tableau de bord.
const CARD_TITLE = 'text-[14px] font-semibold text-ink'

const META_LABEL = 'text-[12px] text-faint'

const INPUT =
  `w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-[15px] text-ink placeholder:text-faint focus-visible:border-brand ${FOCUS}`

const LABEL = 'mb-1.5 block text-[13px] font-semibold text-ink'

const BTN_PRIMARY =
  `inline-flex w-full items-center justify-center gap-2 rounded-control bg-brand px-5 py-3 text-sm font-semibold text-on-brand transition-[background-color,transform] hover:bg-brand-dark active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`

// ── Types du formulaire (miroir de lib/services/return-form-builder) ────────
type FieldType = 'text' | 'textarea' | 'select' | 'number' | 'email' | 'tel' | 'date' | 'checkbox'

interface FormOption {
  value:        string
  label:        string
  description?: string
}

// 'merchant' : valeur fournie par la boutique, jamais saisie par le client.
type FieldSource = 'customer' | 'merchant'

interface FormField {
  id:            string
  type:          FieldType
  label:         string
  source?:       FieldSource
  required:      boolean
  placeholder?:  string
  defaultValue?: string | number | boolean | null
  options:       FormOption[]
  validation: {
    minLength?: number
    maxLength?: number
    pattern?:   string
    min?:       number
    max?:       number
  }
}

interface FormSection {
  id:           string
  title:        string
  description?: string
  fields:       FormField[]
}

interface ReturnForm {
  version:     number
  title:       string
  description: string
  sections:    FormSection[]
  /** Champs fournis par la boutique : affichés en récap, jamais en saisie. */
  merchant_fields?: FormField[]
  meta: {
    shop:   { name: string; slug: string; website?: string | null }
    policy: { max_claim_days: number; processing_days: number }
  }
}

type VendorInfo = {
  valid:         boolean
  companyName:   string
  error?:        string
  form?:         ReturnForm
  prefill?:      Record<string, string>
  customerEmail: string
}

type FieldValue = string | boolean

// Le consentement fait partie de la définition du formulaire (section
// `consent`), pour que le formulaire embarqué chez la boutique l'obtienne sans
// code dédié. Ici il serait rendu deux fois : une case générique perdue dans
// une section, et le bloc explicatif ci-dessous. On retire la première et on
// envoie l'accord à la racine du body.
const CONSENT_FIELD_ID = 'data_consent'

// ── Icônes du récapitulatif, par id de champ ────────────────────────────────
const FIELD_ICONS: Record<string, LucideIcon> = {
  order_id:        Hash,
  customer_id:     Fingerprint,
  customer_name:   User,
  customer_email:  Mail,
  customer_phone:  Phone,
  customer_wilaya: MapPin,
  product_name:    Package,
  payment_method:  CreditCard,
  shipping_method: Truck,
  shipping_cost:   Banknote,
  order_date:      Calendar,
}

// ── Langue ──────────────────────────────────────────────────────────────────
// La définition du formulaire arrive en français (c'est aussi celle de l'API
// v1, dont le contrat ne change pas). En arabe et en anglais, la page traduit
// ses libellés d'après l'identifiant des champs et la valeur des options ;
// un champ ou une option inconnus gardent le texte reçu. En français, rien
// n'est remplacé : le texte du serveur fait foi.
function useFormText() {
  const t      = useTranslations('returnPortal')
  const d      = domainLabels(useTranslations('domain'))
  const locale = useLocale() as Locale
  const native = locale === 'fr'

  const pick = (key: string, fallback: string | undefined) =>
    !native && t.has(key as never) ? t(key as never) : fallback

  return {
    locale,
    formTitle:          (form: ReturnForm) => pick('form.title', form.title) ?? form.title,
    formDescription:    (form: ReturnForm) => pick('form.description', form.description) ?? form.description,
    sectionTitle:       (s: FormSection) => pick(`form.sections.${s.id}.title`, s.title) ?? s.title,
    sectionDescription: (s: FormSection) => pick(`form.sections.${s.id}.description`, s.description),
    label:              (f: FormField) => pick(`form.fields.${f.id}.label`, f.label) ?? f.label,
    placeholder:        (f: FormField) => pick(`form.fields.${f.id}.placeholder`, f.placeholder),
    option: (f: FormField, o: FormOption): FormOption => {
      if (native) return o
      if (f.id === 'reason') {
        return { ...o, label: d.reason(o.value), description: d.reasonDescription(o.value, o.description) }
      }
      if (f.id === 'desired_resolution') {
        return { ...o, label: d.claimType(o.value), description: d.claimTypeDescription(o.value, o.description) }
      }
      if (f.id === 'payment_method') return { ...o, label: d.paymentMethod(o.value) }
      return o
    },
    currency: d.currency,
  }
}

type FormText = ReturnType<typeof useFormText>

function formatValue(field: FormField, raw: string, text: FormText): string {
  if (!raw) return '—'
  if (field.type === 'date') {
    const d = new Date(raw)
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString(intlLocale(text.locale), { day: 'numeric', month: 'long', year: 'numeric' })
    }
  }
  if (field.type === 'select') {
    const option = field.options.find(o => o.value === raw)
    return option ? text.option(field, option).label : raw
  }
  if (field.id === 'order_id') return `#${raw.slice(-10).toUpperCase()}`
  if (field.id === 'shipping_cost') return text.currency(raw)
  return raw
}

// Saisies « techniques » écrites de gauche à droite même en arabe.
const LTR_TYPES: FieldType[] = ['email', 'tel', 'number']

// ── Coquille des écrans pleine page (chargement, lien mort, succès) ─────────
function Standalone({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-page px-4 font-sans text-ink">
      <div className="mx-auto flex w-full max-w-md justify-end pt-4">
        <LanguageSwitcher variant="compact" align="end" />
      </div>
      <div className="flex flex-1 items-center justify-center pb-16">
        <div className={`w-full max-w-md p-8 text-center shadow-sm shadow-ink/5 ${CARD}`}>
          {children}
        </div>
      </div>
    </div>
  )
}

// ── Select générique (piloté par les options du formulaire) ─────────────────
function SelectField({
  field, value, onChange, text,
}: {
  field:    FormField
  value:    string
  onChange: (v: string) => void
  text:     FormText
}) {
  const t = useTranslations('returnPortal')
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const options  = field.options.map(o => text.option(field, o))
  const selected = options.find(o => o.value === value)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        id={field.id}
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full items-center justify-between rounded-control border bg-surface px-3.5 py-2.5 text-[15px] transition-colors ${FOCUS} ${
          open ? 'border-brand' : 'border-line hover:border-brand/40'
        }`}
      >
        <span className={selected ? 'text-ink' : 'text-faint'}>
          {selected?.label ?? text.placeholder(field) ?? t('selectPlaceholder')}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className={`shrink-0 text-faint transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <ul
          role="listbox"
          className="absolute z-10 mt-1 max-h-72 w-full list-none overflow-y-auto rounded-control border border-line bg-surface p-0 shadow-lg shadow-ink/10"
        >
          {options.map(opt => {
            const active = value === opt.value
            return (
              <li key={opt.value} role="option" aria-selected={active}>
                <button
                  type="button"
                  onClick={() => { onChange(opt.value); setOpen(false) }}
                  className={`w-full border-b border-line px-4 py-3 text-start transition-colors last:border-0 ${FOCUS} ${
                    active ? 'bg-brand-soft' : 'hover:bg-page'
                  }`}
                >
                  <span
                    className={`block text-[14px] font-semibold ${active ? 'text-brand-ink' : 'text-ink'}`}
                  >
                    {opt.label}
                  </span>
                  {opt.description && (
                    <span className="mt-0.5 block text-[12px] text-body">{opt.description}</span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {selected?.description && !open && (
        <p className="mt-2 text-[12px] text-body">{selected.description}</p>
      )}
    </div>
  )
}

// ── Champ générique ─────────────────────────────────────────────────────────
function Field({
  field, value, onChange, text,
}: {
  field:    FormField
  value:    FieldValue
  onChange: (v: FieldValue) => void
  text:     FormText
}) {
  if (field.type === 'select') {
    return <SelectField field={field} value={String(value ?? '')} onChange={onChange} text={text} />
  }

  if (field.type === 'textarea') {
    return (
      <textarea
        id={field.id}
        value={String(value ?? '')}
        onChange={e => onChange(e.target.value)}
        rows={4}
        maxLength={field.validation.maxLength}
        placeholder={text.placeholder(field)}
        className={`${INPUT} resize-none`}
      />
    )
  }

  if (field.type === 'checkbox') {
    return (
      <label className="flex items-center gap-2.5 text-[14px] text-body">
        <input
          id={field.id}
          type="checkbox"
          checked={value === true}
          onChange={e => onChange(e.target.checked)}
          className={`size-4 shrink-0 accent-brand ${FOCUS}`}
        />
        {text.placeholder(field) ?? text.label(field)}
      </label>
    )
  }

  return (
    <input
      id={field.id}
      type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : field.type}
      value={String(value ?? '')}
      onChange={e => onChange(e.target.value)}
      maxLength={field.validation.maxLength}
      min={field.validation.min}
      max={field.validation.max}
      placeholder={text.placeholder(field)}
      dir={LTR_TYPES.includes(field.type) ? 'ltr' : undefined}
      className={INPUT}
    />
  )
}

// ── Page ────────────────────────────────────────────────────────────────────
export default function ReturnPage() {
  const params = useParams()
  const token  = params.token as string
  const t      = useTranslations('returnPortal')
  const text   = useFormText()

  const [vendor, setVendor]               = useState<VendorInfo | null>(null)
  const [loadingVendor, setLoadingVendor] = useState(true)
  const [answers, setAnswers]             = useState<Record<string, FieldValue>>({})
  const [consent, setConsent]             = useState(false)
  const [submitting, setSubmitting]       = useState(false)
  const [result, setResult]               = useState<{ success: boolean; claimId?: string; message: string; telegramUrl?: string } | null>(null)

  useEffect(() => {
    fetch(`/api/return/${token}/vendor-info`)
      .then(r => r.json())
      .then((data: VendorInfo) => { setVendor(data); setLoadingVendor(false) })
      .catch(() => {
        setVendor({ valid: false, companyName: '', customerEmail: '', error: t('errors.checkFailed') })
        setLoadingVendor(false)
      })
  }, [token, t])

  const form    = vendor?.form
  const prefill = useMemo(() => vendor?.prefill ?? {}, [vendor])

  // Champs à afficher en récapitulatif (connus de la session) vs. à saisir.
  const { recapFields, inputSections } = useMemo(() => {
    const recap: { field: FormField; value: string }[] = []
    const sections: FormSection[] = []

    // `sections` ne contient plus que des champs destinés au client : connus de
    // la session → récapitulatif en lecture seule, sinon à saisir.
    for (const section of form?.sections ?? []) {
      const fields: FormField[] = []
      for (const field of section.fields) {
        if (field.id === CONSENT_FIELD_ID) continue
        const known = prefill[field.id]
        if (known) recap.push({ field, value: known })
        else       fields.push(field)
      }
      if (fields.length > 0) sections.push({ ...section, fields })
    }

    // `merchant_fields` n'est jamais proposé à la saisie : la boutique l'a
    // transmis, on le restitue en récapitulatif ; sinon il disparaît de la page.
    for (const field of form?.merchant_fields ?? []) {
      const known = prefill[field.id]
      if (known) recap.push({ field, value: known })
    }

    return { recapFields: recap, inputSections: sections }
  }, [form, prefill])

  // Valeurs par défaut fournies par le formulaire
  useEffect(() => {
    if (!form) return
    const defaults: Record<string, FieldValue> = {}
    for (const section of form.sections) {
      for (const field of section.fields) {
        if (field.defaultValue !== null && field.defaultValue !== undefined) {
          defaults[field.id] = field.type === 'checkbox'
            ? Boolean(field.defaultValue)
            : String(field.defaultValue)
        }
      }
    }
    setAnswers(a => ({ ...defaults, ...a }))
  }, [form])

  const missingRequired = useMemo(
    () => inputSections.some(s => s.fields.some(f => {
      if (!f.required) return false
      const v = answers[f.id]
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
    })),
    [inputSections, answers],
  )

  const blocked = missingRequired || !consent

  const setAnswer = (id: string, value: FieldValue) =>
    setAnswers(a => ({ ...a, [id]: value }))

  const handleSubmit = async () => {
    if (blocked) return
    setSubmitting(true)
    try {
      // Les champs `number` sont envoyés typés : la validation serveur
      // (return-form-validation) refuse une chaîne pour ce type.
      const payload: Record<string, string | number | boolean> = {}
      for (const section of inputSections) {
        for (const field of section.fields) {
          const v = answers[field.id]
          if (v === undefined || v === null) continue
          if (typeof v === 'boolean') { payload[field.id] = v; continue }

          const text = v.trim()
          if (text === '') continue

          if (field.type === 'number') {
            const n = Number(text)
            if (Number.isFinite(n)) payload[field.id] = n
            continue
          }
          payload[field.id] = text
        }
      }

      // Canal unique : le jeton de session s'authentifie par en-tête, comme
      // une clé API côté boutique. L'URL /return/<token> reste celle de la
      // page — les liens déjà distribués aux clients ne bougent pas.
      //
      // `data_consent` voyage à la racine du body, hors `answers` : ce n'est pas
      // une réponse au formulaire du vendeur mais un accord donné à Flowmerce.
      // Le serveur refuse la soumission sans lui (400 CONSENT_REQUIRED) et
      // horodate l'acceptation sur la réclamation.
      const res  = await fetch('/api/v1/returns', {
        method:  'POST',
        headers: {
          'Content-Type':   'application/json',
          'X-Return-Token': token,
        },
        body:    JSON.stringify({ answers: payload, data_consent: true }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        // Lien Telegram accepté uniquement vers t.me (fourni par notre API).
        const telegramUrl =
          typeof data.telegramUrl === 'string' && data.telegramUrl.startsWith('https://t.me/')
            ? data.telegramUrl
            : undefined
        setResult({ success: true, claimId: data.claimId, message: t('sentMessage'), telegramUrl })
      } else {
        // Les messages de l'API v1 sont en français (contrat public inchangé) :
        // repris tels quels en français, résumés par statut sinon.
        const byStatus =
          res.status === 409 ? t('errors.duplicate')
          : res.status === 429 ? t('errors.tooMany')
          : res.status === 400 ? t('errors.invalidData')
          : t('errors.generic')
        setResult({ success: false, message: text.locale === 'fr' ? (data.error ?? byStatus) : byStatus })
      }
    } catch {
      setResult({ success: false, message: t('errors.network') })
    } finally {
      setSubmitting(false)
    }
  }

  // ── Chargement ───────────────────────────────────────────────
  if (loadingVendor) return (
    <Standalone>
      <Loader2 size={28} className="mx-auto mb-3 text-brand motion-safe:animate-spin" aria-hidden />
      <p role="status" className="text-[14px] text-body">{t('checking')}</p>
    </Standalone>
  )

  // ── Lien invalide ────────────────────────────────────────────
  if (!vendor?.valid || !form) return (
    <Standalone>
      <span
        aria-hidden
        className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-error-soft"
      >
        <XCircle size={22} className="text-error" />
      </span>
      <h1 className="text-lg font-bold tracking-[-0.015em] text-ink">{t('invalidTitle')}</h1>
      <p className="mt-1.5 text-[14px] text-body">
        {vendor?.error ?? t('invalidDefault')}
      </p>
    </Standalone>
  )

  // ── Succès ───────────────────────────────────────────────────
  if (result?.success) return (
    <Standalone>
      <span
        aria-hidden
        className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-success-soft"
      >
        <CheckCircle2 size={22} className="text-success" />
      </span>
      <h1 className="text-lg font-bold tracking-[-0.015em] text-ink">{t('sentTitle')}</h1>
      <p className="mt-1.5 text-[14px] text-body">{result.message}</p>

      {result.claimId && (
        <div className="mt-5 rounded-control border border-line bg-page px-4 py-3">
          <p className={META_LABEL}>{t('caseNumber')}</p>
          <p dir="ltr" className="mt-1 font-mono text-[15px] font-bold text-ink">
            #{result.claimId.slice(-10).toUpperCase()}
          </p>
        </div>
      )}

      <p className="mt-3 flex items-center justify-center gap-2 rounded-control bg-brand-soft px-4 py-3 text-[13px] text-brand-ink">
        <Mail size={14} className="shrink-0" aria-hidden />
        <span>
          {t.rich('confirmationSent', {
            email: vendor.customerEmail,
            b: (chunks) => <strong dir="ltr" className="font-semibold">{chunks}</strong>,
          })}
        </span>
      </p>

      {result.telegramUrl && (
        <div className="mt-3">
          <a
            href={result.telegramUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex w-full items-center justify-center gap-2 rounded-control bg-brand px-4 py-2.5 text-[14px] font-semibold text-on-brand transition-colors hover:bg-brand-dark ${FOCUS}`}
          >
            <Send size={15} aria-hidden className="rtl:-scale-x-100" />
            {t('telegramFollow')}
          </a>
          <p className="mt-1.5 text-[12px] text-faint">
            {t('telegramFollowHint')}
          </p>
        </div>
      )}

      <p className="mt-5 text-[13px] text-faint">{t('closeTab')}</p>
    </Standalone>
  )

  // ── Formulaire principal ──────────────────────────────────────
  return (
    <div className="min-h-dvh bg-page font-sans text-ink">

      <header className="border-b border-line bg-surface px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3">
          <Image
            src="/logos/logo-lockup.svg"
            alt="Flowmerce"
            width={132}
            height={26}
            priority
          />
          <div className="flex items-center gap-4">
            <div className="text-end">
              <p className={META_LABEL}>{t('partnerShop')}</p>
              <p className="mt-0.5 text-[14px] font-semibold text-ink">{vendor.companyName}</p>
            </div>
            <LanguageSwitcher variant="compact" align="end" />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-5 px-4 py-8 sm:px-6">

        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink">{text.formTitle(form)}</h1>
          <p className="mt-1.5 text-[14px] text-body">{text.formDescription(form)}</p>
        </div>

        {/* Récapitulatif commande — champs déjà connus de la boutique */}
        <section className={CARD}>
          <div className={`${CARD_HEAD} rounded-t-card`}>
            <h2 className={CARD_TITLE}>{t('orderSummary')}</h2>
          </div>
          <dl className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <div className="flex items-start gap-2.5">
              <Store size={14} className="mt-0.5 shrink-0 text-faint" aria-hidden />
              <div className="min-w-0">
                <dt className="text-[12px] text-faint">{t('shop')}</dt>
                <dd className="truncate text-[14px] font-semibold text-ink">{vendor.companyName}</dd>
              </div>
            </div>
            {recapFields.map(({ field, value }) => {
              const Icon = FIELD_ICONS[field.id] ?? Hash
              return (
                <div key={field.id} className="flex items-start gap-2.5">
                  <Icon size={14} className="mt-0.5 shrink-0 text-faint" aria-hidden />
                  <div className="min-w-0">
                    <dt className="text-[12px] text-faint">{text.label(field)}</dt>
                    <dd className="truncate text-[14px] font-semibold text-ink">
                      {LTR_TYPES.includes(field.type) || field.id === 'order_id'
                        ? <bdi dir="ltr">{formatValue(field, value, text)}</bdi>
                        : formatValue(field, value, text)}
                    </dd>
                  </div>
                </div>
              )
            })}
          </dl>
        </section>

        {/* Sections du formulaire — pilotées par la définition du vendeur.
            Pas d'`overflow-hidden` sur la carte : il découperait le panneau
            déroulant des selects, positionné en absolu hors de la carte. Les
            coins hauts sont arrondis sur l'en-tête lui-même. */}
        {inputSections.map(section => (
          <section key={section.id} className={CARD}>
            <div className={`${CARD_HEAD} rounded-t-card`}>
              <h2 className={CARD_TITLE}>
                {text.sectionTitle(section)}{' '}
                {section.fields.some(f => f.required)
                  ? <span className="font-normal text-brand-ink">{t('required')}</span>
                  : <span className="font-normal text-faint">{t('optional')}</span>}
              </h2>
              {text.sectionDescription(section) && (
                <p className="mt-1 text-[12px] text-body">{text.sectionDescription(section)}</p>
              )}
            </div>
            <div className="space-y-4 p-5">
              {section.fields.map(field => (
                <div key={field.id}>
                  {/* Le libellé n'est masqué que s'il répète le titre de section */}
                  {!(section.fields.length === 1 && field.label === section.title) && (
                    <label htmlFor={field.id} className={LABEL}>
                      {text.label(field)}
                      {field.required && (
                        <span className="ms-1 text-brand-ink" aria-hidden>*</span>
                      )}
                    </label>
                  )}
                  <Field
                    field={field}
                    value={answers[field.id] ?? ''}
                    onChange={v => setAnswer(field.id, v)}
                    text={text}
                  />
                </div>
              ))}
            </div>
          </section>
        ))}

        {/* ── Consentement ──────────────────────────────────────────────────
            Le client final n'a aucune relation contractuelle avec Flowmerce :
            il connaît sa boutique, pas nous. L'usage de ses données doit donc
            être énoncé ici, avant l'envoi, et accepté explicitement. Les trois
            finalités listées sont celles que le code applique réellement —
            décision, entraînement, score inter-boutiques (le dossier anti-fraude
            est rapproché par email et téléphone, toutes boutiques confondues).
            Le refus n'est pas un état d'erreur : le bouton reste simplement
            inactif, et le serveur redemande le consentement de son côté. */}
        <section className={`${CARD} border-brand/30`}>
          <div className={`${CARD_HEAD} rounded-t-card`}>
            <h2 className={CARD_TITLE}>{t('dataUse.title')}</h2>
          </div>

          <div className="p-5">
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {[
                { Icon: ShieldCheck, title: t('dataUse.decideTitle'),  body: t('dataUse.decideText') },
                { Icon: Cpu,         title: t('dataUse.trainTitle'),   body: t('dataUse.trainText') },
                { Icon: Network,     title: t('dataUse.historyTitle'), body: t('dataUse.historyText') },
              ].map(({ Icon, title, body }) => (
                <li key={title} className="flex items-start gap-3">
                  <span
                    aria-hidden
                    className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-control bg-brand-soft"
                  >
                    <Icon size={14} className="text-brand-ink" />
                  </span>
                  <span>
                    <span className="block text-[13px] font-semibold text-ink">{title}</span>
                    <span className="mt-0.5 block text-[13px] leading-relaxed text-body">{body}</span>
                  </span>
                </li>
              ))}
            </ul>

            <p className="mt-4 text-[12px] leading-relaxed text-faint">
              {t('dataUse.footnote', { shop: vendor.companyName })}
            </p>

            <label
              className={`mt-4 flex cursor-pointer items-start gap-3 rounded-control border p-3.5 transition-colors ${
                consent ? 'border-brand bg-brand-soft' : 'border-line hover:border-brand/40'
              }`}
            >
              <input
                type="checkbox"
                checked={consent}
                onChange={e => setConsent(e.target.checked)}
                className={`mt-0.5 size-4 shrink-0 accent-brand ${FOCUS}`}
              />
              <span className="text-[13px] leading-relaxed text-ink">
                {t('dataUse.consent')}
              </span>
            </label>
          </div>
        </section>

        {/* Avertissement */}
        <div className="flex items-start gap-3 rounded-control border border-warning-line bg-warning-soft px-4 py-3">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden />
          <p className="text-[13px] leading-relaxed text-warning">
            {t.rich('keepProduct', {
              days: form.meta.policy.processing_days,
              shop: vendor.companyName,
              b:    (chunks) => <strong className="font-semibold">{chunks}</strong>,
            })}
          </p>
        </div>

        {/* Erreur soumission */}
        {result && !result.success && (
          <p
            role="alert"
            className="flex items-start gap-3 rounded-control border border-error-line bg-error-soft px-4 py-3 text-[13px] text-error"
          >
            <XCircle size={16} className="mt-0.5 shrink-0" aria-hidden />
            {result.message}
          </p>
        )}

        {/* Bouton soumettre */}
        <div>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting || blocked}
            className={BTN_PRIMARY}
          >
            {submitting ? (
              <>
                <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />
                {t('submitting')}
              </>
            ) : (
              <>
                <RotateCcw size={16} aria-hidden />
                {t('submit')}
              </>
            )}
          </button>

          {/* Un bouton grisé sans explication laisse le client chercher. */}
          {!submitting && blocked && (
            <p className="mt-2 text-center text-[12px] text-faint">
              {missingRequired
                ? t('completeRequired')
                : t('acceptConsent')}
            </p>
          )}
        </div>

        <p className="pb-6 text-center text-[12px] text-faint">
          {t.rich('poweredBy', { b: (chunks) => <span className="font-semibold text-brand-ink">{chunks}</span> })}
        </p>

      </main>
    </div>
  )
}
