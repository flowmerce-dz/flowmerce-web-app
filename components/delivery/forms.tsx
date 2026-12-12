"use client";

// Champs de connexion propres à chaque société de livraison.
//
// Un composant par valeur de l'enum `DeliveryProvider` : TypeScript refuse un
// transporteur sans formulaire. Le bouton d'envoi, l'état d'attente et les
// erreurs sont communs (DeliveryProviderCard). Les `name` des champs doivent
// correspondre au `credentialsSchema` de l'adaptateur serveur.

import type { ComponentType } from "react";
import { DELIVERY_PROVIDERS, type DeliveryProvider } from "@/lib/delivery/providers";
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

/** Champs d'un transporteur de la famille Yalidine (Yalidine, Guepex) : même API. */
function YalidineFamilyFields({ idPrefix, disabled, carrier }: DeliveryFieldsProps & { carrier: string }) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Récupérez dans votre espace {carrier} votre API ID et votre API token, puis collez-les
        ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-apiId`} className={LABEL}>
          API ID
        </label>
        <input
          id={`${idPrefix}-apiId`}
          name="apiId"
          type="text"
          required
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          className={`${FIELD} font-mono`}
        />
      </div>

      <div>
        <label htmlFor={`${idPrefix}-apiToken`} className={LABEL}>
          API token
        </label>
        <input
          id={`${idPrefix}-apiToken`}
          name="apiToken"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          className={FIELD}
        />
      </div>
    </>
  );
}

function YalidineFields(props: DeliveryFieldsProps) {
  return <YalidineFamilyFields {...props} carrier={DELIVERY_PROVIDERS.YALIDINE.label} />;
}

function GuepexFields(props: DeliveryFieldsProps) {
  return <YalidineFamilyFields {...props} carrier={DELIVERY_PROVIDERS.GUEPEX.label} />;
}

/** Zimou Express : un seul token API (Profile > API token). */
function ZimouFields({ idPrefix, disabled }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Dans votre dashboard {DELIVERY_PROVIDERS.ZIMOU.label}, ouvrez Profile, bloc « API token »,
        puis cliquez sur « Générer un nouveau token ». Copiez le token et collez-le ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-apiToken`} className={LABEL}>
          Token API
        </label>
        <input
          id={`${idPrefix}-apiToken`}
          name="apiToken"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          className={FIELD}
        />
      </div>
    </>
  );
}

export const DELIVERY_FORM_FIELDS: Record<DeliveryProvider, ComponentType<DeliveryFieldsProps>> = {
  ZR_EXPRESS: ZrExpressFields,
  YALIDINE:   YalidineFields,
  GUEPEX:     GuepexFields,
  ZIMOU:      ZimouFields,
};
