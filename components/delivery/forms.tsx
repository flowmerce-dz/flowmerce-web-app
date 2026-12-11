"use client";

// Champs de connexion propres à chaque société de livraison.
//
// Un composant par valeur de l'enum `DeliveryProvider` : TypeScript refuse un
// transporteur sans formulaire. Le bouton d'envoi, l'état d'attente et les
// erreurs sont communs (DeliveryProviderCard). Les `name` des champs doivent
// correspondre au `credentialsSchema` de l'adaptateur serveur.

import type { ComponentType } from "react";
import type { DeliveryProvider } from "@/lib/delivery/providers";
import { FIELD } from "@/components/dashboard/ui";

export interface DeliveryFieldsProps {
  /** Préfixe des `id` HTML, unique sur la page. */
  idPrefix: string;
  disabled: boolean;
}

const LABEL = "mb-1.5 block text-[12px] font-semibold text-body";

function ZrExpressFields({ idPrefix, disabled }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Dans votre dashboard ZR Express, ouvrez API Rest &gt; Jetons API et générez un jeton en
        choisissant la durée de validité maximale. Copiez la secretKey et le tenantId.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-secretKey`} className={LABEL}>
          Secret Key
        </label>
        <input
          id={`${idPrefix}-secretKey`}
          name="secretKey"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          className={FIELD}
        />
      </div>

      <div>
        <label htmlFor={`${idPrefix}-tenantId`} className={LABEL}>
          Tenant ID
        </label>
        <input
          id={`${idPrefix}-tenantId`}
          name="tenantId"
          type="text"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          disabled={disabled}
          className={`${FIELD} font-mono`}
        />
      </div>
    </>
  );
}

/** Transporteur pas encore disponible (masqué de la page) : aucun champ. */
function UnavailableFields() {
  return <p className="text-[13px] text-body">Bientôt disponible.</p>;
}

export const DELIVERY_FORM_FIELDS: Record<DeliveryProvider, ComponentType<DeliveryFieldsProps>> = {
  ZR_EXPRESS: ZrExpressFields,
  YALIDINE:   UnavailableFields,
};
