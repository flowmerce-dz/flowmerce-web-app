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
  /**
   * Choix calculés par le serveur (ex. sociétés Ecotrack proposées dans cet
   * environnement). Absent : aucun choix.
   */
  choices?: ReadonlyArray<{ value: string; label: string }>;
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

/**
 * Plateforme Ecotrack : la société est CHOISIE dans la liste (jamais d'URL à
 * saisir), puis le token API. Case « Je valide moi-même dans Ecotrack »
 * décochée par défaut : Flowmerce valide alors chaque colis qu'il crée.
 */
function EcotrackFields({ idPrefix, disabled, choices = [] }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Choisissez votre société de livraison. Dans son espace, ouvrez Configuration API, carte
        « API STANDARD », puis « Voir Token ». Copiez le token et collez-le ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-company`} className={LABEL}>
          Société de livraison
        </label>
        <select
          id={`${idPrefix}-company`}
          name="company"
          required
          defaultValue=""
          disabled={disabled}
          className={FIELD}
        >
          <option value="" disabled>
            Sélectionnez votre société…
          </option>
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </div>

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

      <label htmlFor={`${idPrefix}-selfValidate`} className="flex items-start gap-2 text-[13px] text-ink">
        <input
          id={`${idPrefix}-selfValidate`}
          name="selfValidate"
          type="checkbox"
          value="on"
          disabled={disabled}
          className="mt-0.5"
        />
        <span>
          Je valide moi-même dans Ecotrack
          <span className="mt-0.5 block text-[12px] text-body">
            Les colis créés par Flowmerce restent « Prêt à expédier » jusqu&apos;à votre validation
            dans l&apos;espace de votre société. Décoché : Flowmerce les valide et demande le ramassage.
          </span>
        </span>
      </label>
    </>
  );
}

/**
 * NOEST Express : API Token et User GUID (Compte > API). La connexion ne
 * vérifie que le token : le GUID est contrôlé au premier envoi de colis.
 * Aucun format imposé au GUID. Case « Je valide moi-même dans NOEST »
 * décochée par défaut : Flowmerce valide alors chaque colis qu'il crée.
 */
function NoestFields({ idPrefix, disabled }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Dans votre espace {DELIVERY_PROVIDERS.NOEST.label}, ouvrez le menu Compte &gt; API. Copiez
        l&apos;API Token et le User GUID, puis collez-les ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-apiToken`} className={LABEL}>
          API Token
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

      <div>
        <label htmlFor={`${idPrefix}-userGuid`} className={LABEL}>
          User GUID
        </label>
        <input
          id={`${idPrefix}-userGuid`}
          name="userGuid"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          aria-describedby={`${idPrefix}-userGuid-help`}
          className={FIELD}
        />
        <p id={`${idPrefix}-userGuid-help`} className="mt-1.5 text-[12px] leading-relaxed text-body">
          La connexion ne vérifie que l&apos;API Token. Le User GUID sera vérifié au premier envoi
          de colis.
        </p>
      </div>

      <label htmlFor={`${idPrefix}-selfValidate`} className="flex items-start gap-2 text-[13px] text-ink">
        <input
          id={`${idPrefix}-selfValidate`}
          name="selfValidate"
          type="checkbox"
          value="on"
          disabled={disabled}
          className="mt-0.5"
        />
        <span>
          Je valide moi-même dans NOEST
          <span className="mt-0.5 block text-[12px] text-body">
            Les colis créés par Flowmerce restent « Prêt à expédier » jusqu&apos;à votre validation
            dans votre espace NOEST. Décoché : Flowmerce les valide aussitôt.
          </span>
        </span>
      </label>
    </>
  );
}

/**
 * MDM Express : clé API et ID de la boutique (STR-…). La connexion retrouve
 * la boutique avec cette clé : elle doit être en Algérie et ne pas être
 * désactivée.
 */
function MdmFields({ idPrefix, disabled }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Dans votre espace {DELIVERY_PROVIDERS.MDM.label}, créez une clé API, puis copiez l&apos;ID de
        la boutique à connecter. Collez-les ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-apiKey`} className={LABEL}>
          Clé API
        </label>
        <input
          id={`${idPrefix}-apiKey`}
          name="apiKey"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          className={FIELD}
        />
      </div>

      <div>
        <label htmlFor={`${idPrefix}-storeId`} className={LABEL}>
          ID de boutique
        </label>
        <input
          id={`${idPrefix}-storeId`}
          name="storeId"
          type="text"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="STR-…"
          disabled={disabled}
          aria-describedby={`${idPrefix}-storeId-help`}
          className={`${FIELD} font-mono`}
        />
        <p id={`${idPrefix}-storeId-help`} className="mt-1.5 text-[12px] leading-relaxed text-body">
          Une boutique en Algérie, non désactivée. Si votre compte a plusieurs boutiques, indiquez
          celle dont les colis font l&apos;objet de réclamations.
        </p>
      </div>
    </>
  );
}

/**
 * E-com Delivery : KEY et Token (Développement > Identifiants API). Case « Je
 * confirme moi-même dans E-com Delivery » décochée par défaut : Flowmerce crée
 * alors ses colis déjà confirmés.
 */
function EcomDeliveryFields({ idPrefix, disabled }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Dans votre espace {DELIVERY_PROVIDERS.ECOM_DELIVERY.label}, ouvrez Développement &gt;
        Identifiants API. Copiez la KEY et le Token, puis collez-les ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-apiKey`} className={LABEL}>
          KEY
        </label>
        <input
          id={`${idPrefix}-apiKey`}
          name="apiKey"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          className={FIELD}
        />
      </div>

      <div>
        <label htmlFor={`${idPrefix}-apiToken`} className={LABEL}>
          Token
        </label>
        <input
          id={`${idPrefix}-apiToken`}
          name="apiToken"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          aria-describedby={`${idPrefix}-apiToken-help`}
          className={FIELD}
        />
        <p id={`${idPrefix}-apiToken-help`} className="mt-1.5 text-[12px] leading-relaxed text-body">
          Si vous régénérez le Token dans votre espace, reconnectez {DELIVERY_PROVIDERS.ECOM_DELIVERY.label} ici.
        </p>
      </div>

      <label htmlFor={`${idPrefix}-selfConfirm`} className="flex items-start gap-2 text-[13px] text-ink">
        <input
          id={`${idPrefix}-selfConfirm`}
          name="selfConfirm"
          type="checkbox"
          value="on"
          disabled={disabled}
          className="mt-0.5"
        />
        <span>
          Je confirme moi-même dans E-com Delivery
          <span className="mt-0.5 block text-[12px] text-body">
            Les colis créés par Flowmerce restent « En Préparation » jusqu&apos;à votre confirmation
            dans votre espace E-com Delivery. Décoché : ils sont créés déjà confirmés.
          </span>
        </span>
      </label>
    </>
  );
}

/**
 * Maystro Delivery : clé API seule (Paramètres > Clés API). L'ancien jeton de
 * boutique est obsolète chez Maystro. La clé expire après 90 jours.
 */
function MaystroFields({ idPrefix, disabled }: DeliveryFieldsProps) {
  return (
    <>
      <p className="rounded-control bg-page px-3 py-2.5 text-[12px] leading-relaxed text-body">
        Dans vos paramètres {DELIVERY_PROVIDERS.MAYSTRO.label}, ouvrez Clés API et créez une clé de
        type Personnalisée. Cochez toutes les permissions des groupes Commandes, Échange /
        Remboursement, Produit / Stock et Livraison / Catalogue. La clé n&apos;est affichée
        qu&apos;une fois : copiez-la, puis collez-la ci-dessous.
      </p>

      <div>
        <label htmlFor={`${idPrefix}-apiKey`} className={LABEL}>
          Clé API
        </label>
        <input
          id={`${idPrefix}-apiKey`}
          name="apiKey"
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          placeholder="ak_…"
          disabled={disabled}
          aria-describedby={`${idPrefix}-apiKey-help`}
          className={FIELD}
        />
        <p id={`${idPrefix}-apiKey-help`} className="mt-1.5 text-[12px] leading-relaxed text-body">
          {DELIVERY_PROVIDERS.MAYSTRO.label} désactive une clé 90 jours après sa création. Remplacez-la
          ici avant cette date, sinon les réclamations ne sont plus vérifiées ni les colis suivis.
        </p>
      </div>
    </>
  );
}

export const DELIVERY_FORM_FIELDS: Record<DeliveryProvider, ComponentType<DeliveryFieldsProps>> = {
  ZR_EXPRESS:    ZrExpressFields,
  YALIDINE:      YalidineFields,
  GUEPEX:        GuepexFields,
  ZIMOU:         ZimouFields,
  ECOTRACK:      EcotrackFields,
  NOEST:         NoestFields,
  MDM:           MdmFields,
  ECOM_DELIVERY: EcomDeliveryFields,
  MAYSTRO:       MaystroFields,
};
