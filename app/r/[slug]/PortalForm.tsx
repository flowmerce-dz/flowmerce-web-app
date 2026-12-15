"use client";

// Portail de retour sans compte — les deux étapes, côté navigateur.
//
//   1. N° de suivi + téléphone + email → `lookupParcelAction`.
//   2. Choix du produit parmi les NOMS renvoyés → `startReturnAction`, qui
//      redirige vers le formulaire de retour existant (/return/<token>).
//
// Même vocabulaire visuel que /return/[token] : cartes, champs, bouton
// principal, focus et tokens de couleur du design system.

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { AlertCircle, ArrowLeft, Loader2, Package, Search } from "lucide-react";
import { CarrierSelect, type CarrierOption } from "@/components/delivery/CarrierSelect";
import {
  lookupParcelAction,
  startReturnAction,
  type LookupState,
  type StartState,
} from "./actions";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
const CARD = "rounded-card border border-line bg-surface";
const CARD_HEAD = "border-b border-line bg-page px-5 py-3";
const CARD_TITLE = "text-[14px] font-semibold text-ink";
const INPUT =
  `w-full rounded-control border border-line bg-surface px-3.5 py-3 text-[16px] text-ink placeholder:text-faint focus-visible:border-brand ${FOCUS}`;
const INPUT_INVALID = "border-error-line";
const LABEL = "mb-1.5 block text-[13px] font-semibold text-ink";
const HELP = "mt-1.5 text-[12px] text-faint";
const FIELD_ERROR = "mt-1.5 text-[12px] font-medium text-error";
const BTN_PRIMARY =
  `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-control bg-brand px-5 py-3 text-[15px] font-semibold text-on-brand transition-[background-color,transform] duration-(--dur-micro) hover:bg-brand-dark active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
const BTN_QUIET =
  `inline-flex min-h-11 items-center gap-1.5 rounded-control px-2 text-[13px] font-semibold text-body transition-colors duration-(--dur-micro) hover:text-ink ${FOCUS}`;
const ALERT =
  "flex items-start gap-2.5 rounded-control border border-error-line bg-error-soft px-4 py-3 text-[13px] text-error";

const INITIAL_LOOKUP: LookupState = { status: "idle" };
const INITIAL_START: StartState = { status: "idle" };

type FieldName = "trackingNumber" | "phone" | "email";

export function PortalForm({ slug, carriers }: { slug: string; carriers: readonly CarrierOption[] }) {
  const [lookup, lookupAction, searching] = useActionState(
    lookupParcelAction.bind(null, slug),
    INITIAL_LOOKUP,
  );
  // « Modifier ma recherche » : retour à l'étape 1 sans perdre la saisie.
  const [editing, setEditing] = useState(false);
  const [lastLookup, setLastLookup] = useState(lookup);
  if (lookup !== lastLookup) {
    setLastLookup(lookup);
    setEditing(false);
  }

  if (lookup.status === "found" && !editing) {
    return (
      <ProductStep
        slug={slug}
        tracking={lookup.values.trackingNumber.replace(/\s+/g, "")}
        products={lookup.products}
        selection={lookup.selection}
        onBack={() => setEditing(true)}
      />
    );
  }

  return <SearchStep state={lookup} action={lookupAction} pending={searching} carriers={carriers} />;
}

// ── Étape 1 : retrouver le colis ─────────────────────────────────────────────

function SearchStep({
  state,
  action,
  pending,
  carriers,
}: {
  state: LookupState;
  action: (formData: FormData) => void;
  pending: boolean;
  /** Société de livraison, facultative : affichée à partir de deux transporteurs. */
  carriers: readonly CarrierOption[];
}) {
  const id = useId();
  const alertRef = useRef<HTMLDivElement>(null);
  const fieldRefs = {
    trackingNumber: useRef<HTMLInputElement>(null),
    phone: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
  };
  const fieldErrors = state.status === "error" ? state.fieldErrors ?? {} : {};
  const values = state.status === "idle" ? null : state.values;
  const generalError = state.status === "error" && !state.fieldErrors ? state.message : null;

  // Après un envoi en erreur : le premier champ fautif, sinon le message.
  useEffect(() => {
    if (state.status !== "error") return;
    const first = (["trackingNumber", "phone", "email"] as const).find((f) => fieldErrors[f]);
    if (first) fieldRefs[first].current?.focus();
    else alertRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const field = (name: FieldName) => {
    const error = fieldErrors[name];
    return {
      id: `${id}-${name}`,
      name,
      ref: fieldRefs[name],
      defaultValue: values?.[name] ?? "",
      "aria-invalid": error ? true : undefined,
      "aria-describedby": `${id}-${name}-help${error ? ` ${id}-${name}-error` : ""}`,
      className: `${INPUT} ${error ? INPUT_INVALID : ""}`,
    };
  };
  const errorOf = (name: FieldName) =>
    fieldErrors[name] ? (
      <p id={`${id}-${name}-error`} className={FIELD_ERROR}>
        {fieldErrors[name]}
      </p>
    ) : null;

  return (
    <section className={CARD} aria-labelledby={`${id}-title`}>
      <div className={`${CARD_HEAD} rounded-t-card`}>
        <h2 id={`${id}-title`} className={CARD_TITLE}>
          Retrouver votre colis
        </h2>
      </div>

      {/* `key` : la saisie renvoyée par le serveur réinitialise les champs. */}
      <form key={values ? JSON.stringify(values) : "empty"} action={action} noValidate className="space-y-5 p-5">
        {generalError && (
          <div ref={alertRef} tabIndex={-1} role="alert" className={`${ALERT} outline-none`}>
            <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden />
            <p>{generalError}</p>
          </div>
        )}

        <div>
          <label htmlFor={`${id}-trackingNumber`} className={LABEL}>
            Numéro de suivi
          </label>
          <input
            {...field("trackingNumber")}
            type="text"
            required
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="yal-8F2K1Q"
            maxLength={80}
          />
          <p id={`${id}-trackingNumber-help`} className={HELP}>
            Sur le bordereau du colis ou dans le SMS du livreur.
          </p>
          {errorOf("trackingNumber")}
        </div>

        {/* Choix gardé après une erreur : la saisie renvoyée par le serveur le porte. */}
        <CarrierSelect
          id={`${id}-carrier`}
          name="carrier"
          carriers={carriers}
          defaultValue={values?.carrier ?? ""}
          inputClassName={`${INPUT} min-h-12`}
          labelClassName={LABEL}
          helpClassName={HELP}
        />

        <div>
          <label htmlFor={`${id}-phone`} className={LABEL}>
            Téléphone de la commande
          </label>
          <input
            {...field("phone")}
            type="tel"
            required
            inputMode="tel"
            autoComplete="tel"
            placeholder="0555 12 34 56"
            maxLength={30}
          />
          <p id={`${id}-phone-help`} className={HELP}>
            Celui donné à la boutique, avec ou sans +213.
          </p>
          {errorOf("phone")}
        </div>

        <div>
          <label htmlFor={`${id}-email`} className={LABEL}>
            Adresse e-mail
          </label>
          <input
            {...field("email")}
            type="email"
            required
            inputMode="email"
            autoComplete="email"
            placeholder="vous@exemple.com"
            maxLength={254}
          />
          <p id={`${id}-email-help`} className={HELP}>
            Vous y recevrez le suivi de votre demande.
          </p>
          {errorOf("email")}
        </div>

        <button type="submit" className={BTN_PRIMARY} disabled={pending} aria-busy={pending || undefined}>
          {pending ? (
            <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />
          ) : (
            <Search size={16} aria-hidden />
          )}
          {pending ? "Recherche en cours…" : "Retrouver mon colis"}
        </button>
      </form>
    </section>
  );
}

// ── Étape 2 : choisir le produit ─────────────────────────────────────────────

function ProductStep({
  slug,
  tracking,
  products,
  selection,
  onBack,
}: {
  slug: string;
  tracking: string;
  products: string[];
  selection: string;
  onBack: () => void;
}) {
  const id = useId();
  const [state, action, pending] = useActionState(startReturnAction.bind(null, slug), INITIAL_START);
  const [choice, setChoice] = useState<number | null>(products.length === 1 ? 0 : null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  // Arrivée sur l'étape : le focus suit le contenu qui vient de changer.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  useEffect(() => {
    if (state.status === "error") alertRef.current?.focus();
  }, [state]);

  return (
    <section className={CARD} aria-labelledby={`${id}-title`}>
      <div className={`${CARD_HEAD} flex items-center justify-between gap-3 rounded-t-card`}>
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
          Colis retrouvé
        </h2>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-body">
          <Package size={13} className="shrink-0 text-faint" aria-hidden />
          <span className="truncate font-mono">{tracking}</span>
        </span>
      </div>

      <form action={action} className="space-y-5 p-5">
        <input type="hidden" name="selection" value={selection} />

        {state.status === "error" && (
          <div ref={alertRef} tabIndex={-1} role="alert" className={`${ALERT} outline-none`}>
            <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden />
            <p>{state.message}</p>
          </div>
        )}

        <fieldset>
          <legend className="mb-3 text-[15px] font-semibold text-ink">
            Quel article souhaitez-vous retourner ?
          </legend>
          <div className="space-y-2.5">
            {products.map((name, index) => (
              <label
                key={index}
                className="flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-line bg-surface px-4 py-3 text-[15px] text-ink transition-colors duration-(--dur-micro) hover:border-brand has-[:checked]:border-brand has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand"
              >
                <input
                  type="radio"
                  name="productIndex"
                  value={index}
                  checked={choice === index}
                  onChange={() => setChoice(index)}
                  required
                  className="size-4 shrink-0 accent-brand"
                />
                <span className="min-w-0 break-words">{name}</span>
              </label>
            ))}
          </div>
          <p className="mt-3 text-[12px] text-faint">
            Vous indiquerez ensuite le motif du retour et la solution souhaitée.
          </p>
        </fieldset>

        <button
          type="submit"
          className={BTN_PRIMARY}
          disabled={pending || choice === null}
          aria-busy={pending || undefined}
        >
          {pending && <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />}
          {pending ? "Ouverture du formulaire…" : "Continuer"}
        </button>

        <div className="flex justify-center">
          <button type="button" onClick={onBack} className={BTN_QUIET}>
            <ArrowLeft size={14} aria-hidden />
            {state.status === "error" && state.expired ? "Recommencer la recherche" : "Modifier ma recherche"}
          </button>
        </div>
      </form>
    </section>
  );
}
