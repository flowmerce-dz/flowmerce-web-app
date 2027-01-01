// lib/delivery/types.ts — Flowmerce
//
// Contrat qu'implémente chaque transporteur côté serveur (lib/delivery/adapters.ts).
// Le code métier (vérification d'une réclamation, opérations logistiques,
// statut des colis, webhooks) ne passe que par ce contrat : aucun import d'un
// client de transporteur hors de lib/delivery/<transporteur>/.
//
// Ce fichier ne contient que des types et des constantes pures : il reste
// importable côté client.

import type { z } from 'zod'
import type { DeliveryFeePayer, DeliveryManualStep, DeliveryOperationType, DeliveryParcelRole } from '@prisma/client'
import type { DeliveryErrorCode, TrackingLookupDiagnostic } from './errors'

/** Ligne affichée au marchand une fois connecté. Jamais un secret en clair. */
export interface DeliveryDisplayField {
  label: string
  value: string
}

export type DeliveryVerifyResult =
  | { ok: true; accountName: string | null }
  /** `reason` : code court pour les journaux ; `message` : texte affiché au marchand. */
  | { ok: false; reason: string; message: string }

// ── Capacités ────────────────────────────────────────────────────────────────

/** Ce que Flowmerce sait faire avec ce transporteur. */
export interface DeliveryCapabilities {
  /** Vérification d'une réclamation : recherche du colis d'origine (`findOriginalShipment`). */
  verifyShipment: boolean
  /** Échange : nouveau colis vers le client, colis retour vers le marchand. */
  exchange:       boolean
  /** Remboursement : colis retour vers le marchand, montant rendu au client. */
  refund:         boolean
  /** Réparation, étape 1 : récupération du produit chez le client. */
  repairPickup:   boolean
  /** Réparation, étape 2 : renvoi du produit réparé. */
  resend:         boolean
  /** Endpoint de webhook déclaré par Flowmerce via l'API (`webhook.mode === 'auto'`). */
  autoWebhook:    boolean
  /** Statut d'un colis lisible à la demande (`fetchParcelStatus`). */
  polling:        boolean
}

/**
 * Étapes faites par le marchand lui-même, faute d'API chez le transporteur
 * (ex. remboursement en main propre, produit envoyé par le client). Une telle
 * opération n'appelle jamais le transporteur : elle est enregistrée « à faire »,
 * puis le marchand la confirme (`DeliveryOperation.manualConfirmedAt`).
 * Une opération est proposée si le transporteur la prend en charge
 * (`capabilities`) OU si elle figure ici.
 */
export type DeliveryManualSteps = Readonly<Partial<Record<DeliveryOperationType, DeliveryManualStep>>>

/** Capacité requise par chaque type d'opération. */
export const OPERATION_CAPABILITY: Readonly<Record<DeliveryOperationType, keyof DeliveryCapabilities>> = {
  EXCHANGE:      'exchange',
  REFUND:        'refund',
  REPAIR_PICKUP: 'repairPickup',
  REPAIR_RESEND: 'resend',
}

// ── Étapes d'un colis ────────────────────────────────────────────────────────

/** Étape d'un colis, indépendante du transporteur. */
export type ParcelPhase =
  | 'CREATED'
  | 'IN_TRANSIT'
  | 'DELIVERED'
  | 'PICKED_UP'
  | 'AWAITING_AT_OFFICE'
  | 'BACK_TO_VENDOR'
  /** Fin sans livraison (annulé, abandonné, échange échoué). ZR ne l'emploie pas. */
  | 'FAILED'
  | 'UNKNOWN'

export const PARCEL_PHASE_LABELS: Record<ParcelPhase, string> = {
  CREATED:            'Opération créée',
  IN_TRANSIT:         'En cours',
  DELIVERED:          'Livré au client',
  PICKED_UP:          'Récupéré chez le client',
  AWAITING_AT_OFFICE: 'En attente au bureau',
  BACK_TO_VENDOR:     'Revenu chez le marchand',
  FAILED:             'Échec définitif',
  UNKNOWN:            'État inconnu',
}

/** Statut d'un colis lu à la demande (suivi par interrogation). */
export interface ParcelStatus {
  /** Nom brut de l'état chez le transporteur ; null s'il n'en donne pas. */
  rawStatus: string | null
  /** Colis passé en retour ; null si le transporteur ne le dit pas. */
  isReturn:  boolean | null
  /** Date du dernier changement d'état ; null si inconnue. */
  updatedAt: Date | null
}

/** Entrée de l'historique d'un colis, lue à la demande (suivi sans webhook). */
export interface ParcelHistoryEntry {
  /** Nom brut de l'état chez le transporteur. */
  rawStatus:  string
  /** Colis passé en retour ; null si le transporteur ne le dit pas. */
  isReturn:   boolean | null
  /** Date de l'état, côté transporteur. */
  occurredAt: Date
  /**
   * Événement historisé SANS devenir l'état courant du colis (événement
   * inconnu ou ambigu, ex. NOEST `edit_price`) : il n'avance ni ne recule
   * l'étape. Absent : l'entrée peut devenir l'état courant.
   */
  keepState?: boolean
}

// ── Colis d'origine d'une réclamation ────────────────────────────────────────

/** Produit du colis d'origine, tel que le transporteur le décrit. */
export interface ShipmentProduct {
  productSku:  string | null
  productName: string | null
}

/** Colis d'origine, normalisé. Les téléphones ne servent qu'à la comparaison. */
export interface OriginalShipment {
  externalParcelId: string
  trackingNumber:   string | null
  /** Colis revenu ou marqué en retour : il n'a jamais été remis au client. */
  returned:         boolean
  delivered:        boolean
  /** Date de livraison ; null si inconnue ou pas encore livré. */
  deliveredAt:      Date | null
  /** Produits commandés ; null si le transporteur ne les fournit pas (pas de rapprochement). */
  products:         ShipmentProduct[] | null
  /**
   * Le transporteur porte le SKU de chaque produit. false (texte libre) : le
   * SKU de la réclamation est ignoré, le produit est rapproché par son nom.
   */
  productSkus:      boolean
  /** Téléphones du destinataire ; null si le transporteur ne les fournit pas (pas de comparaison). */
  customerPhones:   ReadonlyArray<string | null> | null
}

export type OriginalShipmentLookup =
  | { status: 'found'; shipment: OriginalShipment }
  | { status: 'not_found' }
  /** Plusieurs envois pour ce n° de commande : impossible de choisir. */
  | { status: 'multiple'; count: number }
  /**
   * Colis non vérifiable automatiquement, réclamation acceptée « non
   * vérifiée » et traitée à la main (NOEST) :
   *   · `tracking_missing`        aucun n° de suivi transmis, et le
   *                               transporteur ne sait pas chercher par n° de commande ;
   *   · `reference_mismatch`      colis lu, mais sa référence n'est pas le n°
   *                               de commande (avertissement sur la réclamation) ;
   *   · `returned_after_delivery` livré, puis un événement de retour.
   * `parcel` : colis lu (identifiants seulement) ; `customerPhones` : pour la
   * seule comparaison avec la réclamation, null si non lus.
   */
  | {
      status:         'unverified'
      reason:         'tracking_missing' | 'reference_mismatch' | 'returned_after_delivery'
      parcel:         { externalParcelId: string; trackingNumber: string | null } | null
      customerPhones: ReadonlyArray<string | null> | null
    }
  /**
   * Transporteur en erreur. `parcel` : colis déjà identifié avant l'erreur
   * (identifiants seulement, rien n'a pu être contrôlé).
   */
  | {
      status: 'error'
      code:   DeliveryErrorCode | 'internal'
      parcel: { externalParcelId: string; trackingNumber: string | null } | null
    }
  /**
   * Recherche incomplète (pagination tronquée) : on ne peut pas affirmer
   * l'absence ni la présence du colis.
   */
  | {
      status: 'incomplete'
      code:   'search_truncated'
      parcel: null
    }

// ── Colis retrouvé par son seul n° de suivi (portail sans compte) ────────────

/**
 * Colis lu par son n° de suivi, sans n° de commande connu à l'avance : le
 * client du portail de retour sans compte n'a que son n° de suivi.
 * `orderReference` : n° de commande du marchand porté par le colis
 * (`order_id` Yalidine, `reference` Ecotrack et NOEST) ; null si absent.
 */
export interface TrackedShipment extends OriginalShipment {
  orderReference: string | null
}

export type TrackedShipmentLookup =
  | { status: 'found'; shipment: TrackedShipment }
  /** Aucun colis de ce compte transporteur sous ce n° de suivi. */
  | { status: 'not_found' }
  /**
   * Transporteur en erreur : rien n'est conclu. `diagnostic` (code
   * `unexpected` seulement) : pour le journal, jamais affiché.
   */
  | { status: 'error'; code: DeliveryErrorCode | 'internal'; diagnostic?: TrackingLookupDiagnostic }

// ── Opérations logistiques ───────────────────────────────────────────────────

/** Produit proposé au marchand dans la fenêtre de confirmation (nom et SKU seulement). */
export interface DraftProduct {
  productId: string
  name:      string | null
  sku:       string | null
}

/** Produit du catalogue du marchand chez le transporteur (échange vers un autre produit). */
export interface CatalogProduct {
  productId: string
  name:      string | null
  sku:       string | null
  price:     number | null
  length:    number | null
  width:     number | null
  height:    number | null
  weight:    number | null
}

/** Colis d'origine visé par une opération. */
export interface OperationTarget {
  /** Identifiant du colis chez le transporteur (`ClaimShipment.externalParcelId`). */
  externalParcelId:  string
  /** SKU du produit réclamé, rapproché à la vérification. */
  matchedProductSku: string | null
}

/** Mode de livraison d'un colis créé : à domicile ou au bureau (stop desk). */
export type DeliveryMode = 'HOME' | 'STOP_DESK'
export const DELIVERY_MODES: readonly DeliveryMode[] = ['HOME', 'STOP_DESK']

/**
 * Mode de livraison proposé dans la fenêtre de confirmation, que le marchand
 * peut changer. `value` : mode du colis d'origine s'il a été lu, sinon
 * domicile (`detected: false` : « mode non détecté, vérifiez »).
 */
export interface DeliveryModeChoice {
  value:    DeliveryMode
  detected: boolean
  /** Frais estimés selon le mode choisi (null : inconnus). */
  fees:     Record<DeliveryMode, number | null>
  /**
   * Bureaux proposés en stop desk (NOEST, Yalidine : ceux de la wilaya du colis
   * d'origine) : le marchand en choisit un. Vide : aucun bureau, stop desk
   * impossible. Absent : pas de choix de bureau (le transporteur le déduit).
   */
  desks?:   DeliveryDesk[]
  /** Bureau présélectionné (`DeliveryDesk.code`) ; null : à choisir. */
  desk?:    string | null
  /**
   * Communes livrables de la wilaya du colis d'origine, quand le transporteur
   * ne communique pas celle du colis (Ecotrack) : le marchand doit en choisir
   * une, dans les deux modes. En stop desk, seulement celles qui ont un bureau
   * (`communesForMode`). Avec `desks` (E-com Delivery), le bureau choisi fixe la
   * commune : elle n'est demandée qu'à domicile. Absent : commune reprise du
   * colis, rien n'est demandé.
   */
  communes?: DeliveryCommune[]
  /** Texte propre au transporteur, à la place de « prérempli / non détecté ». */
  note?:    string
  /**
   * Le transporteur ne crée ce colis qu'en stop desk (Yalidine, Guepex) : « à
   * domicile » n'est pas proposé, seul le bureau est à choisir. Absent : les
   * deux modes au choix.
   */
  stopDeskOnly?: boolean
}

/** Bureau (stop desk) proposé au marchand. `code` : valeur envoyée au transporteur. */
export interface DeliveryDesk {
  code:    string
  name:    string
  commune: string | null
  /** Frais de livraison estimés vers ce bureau ; null ou absent : inconnus. */
  fee?:    number | null
}

/** Commune livrable proposée au marchand. `name` : nom exact chez le transporteur, envoyé tel quel. */
export interface DeliveryCommune {
  name:        string
  hasStopDesk: boolean
}

/** Communes à proposer dans ce mode : à domicile toutes, en stop desk celles qui ont un bureau. */
export function communesForMode(communes: readonly DeliveryCommune[], mode: DeliveryMode): DeliveryCommune[] {
  return communes.filter((c) => mode === 'HOME' || c.hasStopDesk)
}

/**
 * Le marchand doit choisir la commune : une liste est proposée, et ce n'est pas
 * un stop desk dont il choisit le bureau (le bureau fixe déjà la commune).
 */
export function communeRequired(choice: DeliveryModeChoice | undefined, mode: DeliveryMode | null): boolean {
  return !!choice?.communes && !(mode === 'STOP_DESK' && !!choice.desks)
}

/** Bureau (stop desk) où le client retire un colis créé, pour le lui indiquer. */
export interface PickupDesk {
  name:    string
  address: string | null
  commune: string | null
}

/** Données de la fenêtre de confirmation, lues chez le transporteur. */
export interface OperationPreview {
  products:             DraftProduct[]
  preselectedProductId: string | null
  /** Échange : prix du retour ; autres opérations : frais estimés. null : inconnus. */
  estimatedFees:        number | null
  /**
   * Le marchand doit saisir le destinataire (le transporteur masque nom,
   * téléphone et adresse du colis d'origine). Absent : non demandé.
   */
  recipientRequired?:   boolean
  /**
   * Avec `recipientRequired` : l'adresse est aussi à saisir. false : le
   * transporteur la déduit lui-même (point relais). Absent : à saisir, sauf en
   * stop desk où elle ne sert pas (E-com Delivery).
   */
  recipientAddress?:    boolean
  /**
   * Mode de livraison à confirmer par le marchand (domicile / stop desk).
   * Absent : le transporteur ne le propose pas, rien n'est demandé.
   */
  deliveryMode?:        DeliveryModeChoice
  /**
   * Le transporteur n'encaisse rien pour cette opération (NOEST : échange et
   * renvoi à montant 0) : montant fixé à 0, non modifiable.
   */
  amountLocked?:        boolean
  /**
   * Remboursement et renvoi : le marchand choisit le produit concerné parmi
   * ceux du colis d'origine (`products`), présélectionné s'il est certain
   * (MDM). Absent : le produit réclamé, sans choix (échange : toujours au choix).
   */
  productChoice?:       boolean
}

/**
 * Destinataire saisi par le marchand dans la fenêtre de confirmation, quand
 * le transporteur ne permet pas de reprendre celui du colis d'origine.
 */
export interface OperationRecipient {
  firstName: string
  lastName:  string
  phone:     string
  /** Absente quand le transporteur ne la demande pas (`recipientAddress: false`). */
  address?:  string
}

/** Choix du marchand, déjà validés (montant, quantité, payeur). */
export interface OperationInput extends OperationTarget {
  claimId:        string
  amount:         number
  quantity:       number
  /** Produit du colis d'origine (échange) ; null : le produit réclamé. */
  productId:      string | null
  /** Autre produit, choisi dans le catalogue (échange seulement). */
  catalogProduct: CatalogProduct | null
  /** Prix du produit enregistré dans Flowmerce, à défaut d'un prix chez le transporteur. */
  flowmercePrice: number | null
  /** Payeur des frais de livraison. */
  feePayer:       DeliveryFeePayer
  /** Destinataire saisi par le marchand ; null s'il n'a pas été demandé. */
  recipient:      OperationRecipient | null
  /**
   * Mode choisi par le marchand (`OperationPreview.deliveryMode`) ; null :
   * non transmis, le transporteur reprend celui du colis d'origine.
   */
  deliveryMode?:  DeliveryMode | null
  /**
   * Bureau choisi en stop desk (`DeliveryDesk.code`), quand le transporteur
   * propose une liste. Revérifié par l'adaptateur ; null : aucun.
   */
  stationCode?:   string | null
  /**
   * Commune choisie (`DeliveryCommune.name`), quand le transporteur propose
   * une liste (`DeliveryModeChoice.communes`). Revérifiée par l'adaptateur ;
   * null : aucune.
   */
  commune?:       string | null
}

/** Colis créé par une opération. */
export interface CreatedParcel {
  role:             DeliveryParcelRole
  externalParcelId: string
  trackingNumber:   string | null
  /**
   * État brut connu dès la création (ex. Ecotrack : `prete_a_expedier`, colis
   * à valider par le marchand), enregistré comme état courant du colis.
   * Absent : aucun état tant que le transporteur n'en a pas donné.
   */
  initialState?:    string | null
  /**
   * Colis à valider par Flowmerce (`adapter.validateParcel`) APRÈS son
   * enregistrement en base (NOEST) : un échec de validation laisse le colis
   * enregistré, validation à relancer seule.
   */
  awaitingValidation?: boolean
}

export interface CreatedOperation {
  /** Vide si le transporteur n'a renvoyé aucun identifiant de colis (suivi impossible). */
  parcels:       CreatedParcel[]
  deliveryPrice: number | null
  returnPrice:   number | null
}

// ── Webhooks ─────────────────────────────────────────────────────────────────

export type DeliveryWebhookAdapter<C> =
  | {
      /** Flowmerce déclare et supprime lui-même l'endpoint via l'API du transporteur. */
      mode: 'auto'
      /**
       * URL publique du webhook de cette intégration (l'identifiant y figure) ;
       * null si le serveur n'est pas configuré pour.
       */
      webhookUrl(integrationId: string): string | null
      /**
       * Déclare l'endpoint chez le transporteur et renvoie son secret de
       * signature. `integrationId` voyage aussi dans un en-tête de chaque
       * événement, vérifié par cohérence avec l'URL.
       * Lève l'erreur du transporteur ; ne laisse pas d'endpoint sans secret.
       */
      register(credentials: C, input: { url: string; integrationId: string }): Promise<{ endpointId: string; secret: string }>
      /** Supprime l'endpoint. Lève l'erreur du transporteur. */
      unregister(credentials: C, endpointId: string): Promise<void>
    }
  | {
      /** Le marchand colle lui-même l'URL dans l'espace du transporteur. */
      mode: 'manual'
      webhookUrl(integrationId: string): string | null
    }

// ── Contrat ──────────────────────────────────────────────────────────────────

/**
 * Un transporteur. `C` : forme de ses identifiants ; `R` : demande de création
 * préparée par `buildOperation`, opaque pour le code métier.
 *
 * Erreurs : les méthodes qui « lèvent » lèvent une `DeliveryProviderError`
 * (transporteur) ou une `OperationInputError` (demande impossible à construire).
 */
export interface DeliveryProviderAdapter<C, R = unknown> {
  capabilities: DeliveryCapabilities

  /** Validation du formulaire. Les messages d'erreur ne citent jamais la valeur saisie. */
  credentialsSchema: z.ZodType<C>
  /** Vérification auprès du transporteur. Ne lève jamais. */
  verify(credentials: C): Promise<DeliveryVerifyResult>
  /** Champs affichés une fois connecté ; les secrets y sont masqués. */
  display(credentials: C): DeliveryDisplayField[]
  /**
   * Téléphone du client exigé à la soumission d'une réclamation, pour les
   * marchands connectés à ce transporteur (ex. il masque celui du colis).
   */
  requiresCustomerPhone?: boolean

  /** Opérations faites par le marchand, sans appel au transporteur. */
  manualSteps?: DeliveryManualSteps
  /**
   * Opérations qui créent un colis chez le transporteur PUIS laissent une
   * étape au marchand (ex. Ecotrack, remboursement : le livreur récupère le
   * produit, le marchand rend l'argent lui-même). L'opération est suivie par
   * ses colis et ne se termine qu'à la confirmation de l'étape.
   */
  parcelManualSteps?: DeliveryManualSteps
  /**
   * Réparation, étape 1 manuelle (`manualSteps.REPAIR_PICKUP`) : le client
   * envoie LUI-MÊME le produit à la boutique, avec le transporteur de son
   * choix et à ses frais. Il en est prévenu (e-mail, Telegram) dès que
   * l'étape est enregistrée. Absent : aucune notification à l'enregistrement
   * d'une étape manuelle (comportement d'origine).
   */
  customerShipsRepairPickup?: boolean
  /**
   * Plateforme partagée par plusieurs sociétés (Ecotrack) : clé de la société
   * choisie, enregistrée en clair dans `DeliveryIntegration.carrierKey` pour
   * afficher son nom (lib/delivery/providers.ts, `deliveryCarrierLabel`).
   */
  carrierKey?(credentials: C): string | null
  /**
   * Les colis créés par Flowmerce partent en point relais (stop desk) : le
   * client va les retirer, aucun livreur ne passe chez lui.
   */
  stopdeskOnly?: boolean
  /**
   * Échange : le colis retour peut rester inconnu (le transporteur ne le
   * renvoie pas toujours). Sans colis retour, l'échange est suivi sur le
   * seul nouveau colis : terminé quand il est livré.
   */
  exchangeReturnOptional?: boolean

  /**
   * Aucune recherche d'une opération par sa référence chez le transporteur
   * (NOEST) : `findExistingOperation` ne trouve jamais rien. Une issue
   * inconnue reste UNKNOWN (jamais relancée ni passée en FAILED
   * automatiquement) : le marchand vérifie dans son espace transporteur
   * (`uncertainMessage`).
   */
  noOperationLookup?: boolean
  /** Message d'une issue inconnue, à la place de « Statut incertain, vérification en cours. » */
  uncertainMessage?(reference: string | null): string

  /** Textes affichés au marchand, propres au transporteur. */
  messages: {
    /** Identifiants enregistrés indéchiffrables. */
    credentialsUnreadable: string
  }
  /** Message affichable pour une erreur levée par cet adaptateur. Jamais de secret. */
  errorMessage(err: unknown, phase: 'read' | 'create'): string

  /**
   * Colis d'origine d'une commande (vérification d'une réclamation). Ne lève jamais.
   * `trackingNumber` : n° de suivi transmis avec la réclamation, facultatif ;
   * un transporteur qui sait lire un colis par son n° de suivi l'utilise.
   */
  findOriginalShipment(
    credentials: C,
    orderId:     string,
    options?:    {
      signal?:         AbortSignal
      trackingNumber?: string | null
      /** Date de commande de la réclamation : resserre la recherche par n° de commande. */
      orderDate?:      Date | null
    },
  ): Promise<OriginalShipmentLookup>

  /**
   * Colis de CE compte transporteur lu par son seul n° de suivi (portail de
   * retour sans compte). Ne lève jamais. Absent : le transporteur ne sait pas
   * lire un colis par son n° de suivi et n'est pas interrogé par le portail.
   */
  findShipmentByTracking?(
    credentials:    C,
    trackingNumber: string,
    options?:       { signal?: AbortSignal },
  ): Promise<TrackedShipmentLookup>

  /** Données de la fenêtre de confirmation. Relit le colis d'origine ; ne crée rien. Lève. */
  previewOperation(credentials: C, type: DeliveryOperationType, target: OperationTarget): Promise<OperationPreview>
  /**
   * Relit le colis d'origine et construit la demande de création, SANS rien
   * créer : appelée avant la prise du verrou anti double soumission. Lève.
   */
  buildOperation(credentials: C, type: DeliveryOperationType, input: OperationInput): Promise<R>
  /** Crée l'opération chez le transporteur. Lève. */
  createOperation(credentials: C, type: DeliveryOperationType, request: R): Promise<CreatedOperation>
  /**
   * Référence DÉTERMINISTE de l'opération chez le transporteur (n° de
   * commande suffixé, `externalId` ZR…), portée par `request` : la même
   * réclamation et le même type donnent toujours la même. Enregistrée avant
   * la création (`DeliveryOperation.externalReference`).
   */
  operationReference(request: R): string
  /**
   * Opération déjà créée sous cette référence, telle que `createOperation`
   * l'aurait renvoyée ; `null` si le transporteur n'en a aucune. Appelée avant
   * toute nouvelle tentative et pour lever une issue inconnue (délai dépassé,
   * réseau…) : jamais de relance sans elle. Plusieurs opérations sous la même
   * référence : `OperationInputError` (le marchand vérifie). `since` : date de
   * la première demande (resserre la recherche). Lève.
   */
  findExistingOperation(
    credentials: C,
    type:        DeliveryOperationType,
    lookup:      { reference: string; since: Date; signal?: AbortSignal },
  ): Promise<CreatedOperation | null>
  /** Recherche dans le catalogue du marchand (échange vers un autre produit). Lève. */
  searchCatalog?(credentials: C, keyword: string): Promise<CatalogProduct[]>

  /**
   * Étape d'un colis d'après le nom brut de son état. `null` : aucun événement
   * reçu. `role` : sens du colis, pour un transporteur dont le même état n'a
   * pas le même sens à l'aller et au retour (Ecotrack : un enlèvement « livré »
   * est arrivé chez le marchand). Absent : rôle inconnu.
   */
  parcelPhase(rawStatus: string | null, role?: DeliveryParcelRole): ParcelPhase
  /**
   * Libellé propre au transporteur pour un état, à la place du libellé de son
   * étape (ex. Ecotrack : « À valider dans Ecotrack »). null : libellé commun.
   */
  parcelStateLabel?(rawStatus: string | null): string | null
  /**
   * Validation séparée de la création (NOEST `valid/order`), appelée par le
   * code métier APRÈS l'enregistrement du colis (`awaitingValidation`), puis
   * à chaque relance du marchand. Renvoie l'état brut à enregistrer une fois
   * validé. Une commande déjà validée n'est pas une erreur. Lève.
   */
  validateParcel?(credentials: C, externalParcelId: string): Promise<string>
  /** Colis créé mais pas encore validé chez le transporteur (validation à relancer). */
  parcelAwaitingValidation?(rawStatus: string | null): boolean

  /** Statut actuel d'un colis, pour le suivi par interrogation (`capabilities.polling`). Lève. */
  fetchParcelStatus?(credentials: C, externalParcelId: string): Promise<ParcelStatus>
  /**
   * Historique des états d'un colis, pour le suivi par interrogation
   * (lib/delivery/parcel-polling.ts). Entrées sans date lisible écartées. Lève.
   */
  fetchParcelHistory?(
    credentials:      C,
    externalParcelId: string,
    options?:         { signal?: AbortSignal },
  ): Promise<ParcelHistoryEntry[]>

  /**
   * Historique de plusieurs colis en UN appel (lots de `historyBatchSize` au
   * plus), à la place de `fetchParcelHistory` pour le suivi par interrogation.
   * Un colis absent de la réponse n'est pas dans la Map. Lève.
   */
  fetchParcelHistories?(
    credentials:       C,
    externalParcelIds: readonly string[],
    options?:          { signal?: AbortSignal },
  ): Promise<Map<string, ParcelHistoryEntry[]>>
  /** Taille maximale d'un lot de `fetchParcelHistories`. */
  historyBatchSize?: number

  /**
   * Échange (`exchangeReturnOptional`) : colis retour recherché après coup,
   * quand il n'a pas été trouvé à la création ; appelé à chaque rafraîchissement
   * du suivi (lib/delivery/parcel-polling.ts). Même règle qu'à la création.
   * `null` : introuvable ou ambigu. Lève sur une erreur du transporteur.
   */
  findExchangeReturnParcel?(
    credentials:  C,
    mainParcelId: string,
    options?:     { signal?: AbortSignal },
  ): Promise<CreatedParcel | null>

  /**
   * Bureau où le client retirera un colis créé (`stopdeskOnly`), relu chez le
   * transporteur pour la notification du client. `null` : inconnu. Lève.
   */
  fetchPickupDesk?(
    credentials:      C,
    externalParcelId: string,
    options?:         { signal?: AbortSignal },
  ): Promise<PickupDesk | null>

  /** Suivi des colis par webhooks, si le transporteur le permet. */
  webhook?: DeliveryWebhookAdapter<C>
}

/** Masque un secret : seuls ses 4 derniers caractères restent visibles. */
export function maskSecret(secret: string): string {
  const tail = secret.length > 8 ? secret.slice(-4) : ''
  return `••••••••${tail}`
}
