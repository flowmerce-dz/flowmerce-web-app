"use client";

// Champ facultatif « Société de livraison » des pages publiques de retour :
// portail sans compte (/r/[slug]) et formulaire hébergé (/return/[token]).
//
// Liste déroulante NATIVE : clavier, lecteurs d'écran et sélecteur du
// téléphone sans code dédié. « Je ne sais pas » (valeur vide) par défaut :
// la recherche interroge alors tous les transporteurs du marchand. Le style
// vient de la page appelante (`inputClassName`…), qui garde son propre
// vocabulaire visuel.
//
// N'affiche rien avec moins de deux sociétés : il n'y a rien à choisir.

import { ChevronDown } from "lucide-react";

export interface CarrierOption {
  value: string;
  label: string;
}

export const CARRIER_HELP =
  "Si vous n’êtes pas sûr, laissez “Je ne sais pas” : nous chercherons partout.";

type Props = {
  id:       string;
  carriers: readonly CarrierOption[];
  /** Classes du champ de saisie de la page (bordure, rayon, taille, focus). */
  inputClassName: string;
  labelClassName: string;
  helpClassName:  string;
  /** Formulaire natif (server action) : nom du champ et valeur initiale. */
  name?:         string;
  defaultValue?: string;
  /** Formulaire piloté par l'état React. */
  value?:        string;
  onChange?:     (value: string) => void;
};

export function CarrierSelect({
  id, carriers, inputClassName, labelClassName, helpClassName, name, defaultValue, value, onChange,
}: Props) {
  if (carriers.length < 2) return null;
  const known = (v: string | undefined) => (v && carriers.some((c) => c.value === v) ? v : "");
  const controlled = value !== undefined;

  return (
    <div>
      <label htmlFor={id} className={labelClassName}>
        Société de livraison <span className="font-normal text-faint">(facultatif)</span>
      </label>
      <div className="relative">
        <select
          id={id}
          name={name}
          aria-describedby={`${id}-help`}
          {...(controlled
            ? { value: known(value), onChange: (e) => onChange?.(e.target.value) }
            : { defaultValue: known(defaultValue) })}
          className={`${inputClassName} cursor-pointer appearance-none pr-10`}
        >
          <option value="">Je ne sais pas</option>
          {carriers.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <ChevronDown
          size={16}
          aria-hidden
          className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-faint"
        />
      </div>
      <p id={`${id}-help`} className={helpClassName}>
        {CARRIER_HELP}
      </p>
    </div>
  );
}
