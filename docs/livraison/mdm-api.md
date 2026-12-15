# MDM Express : API et intégration Flowmerce

- Date : 15/12/2026
- [SPEC] = spécification officielle de l'API (Swagger publié par MDM)
- [COMPTE] = constaté sur un compte réel, en lecture et avec un remboursement à 0 annulé ensuite
- [NON CONFIRMÉ] = hypothèse retenue par Flowmerce, ni documentée ni constatée
- Aucun identifiant réel (clé, boutique, colis, client) dans ce document ni dans le code

## 1. Accès

| Sujet | Valeur | Source |
|---|---|---|
| URL de base | `https://api.mdm.express`, fixe dans le code, jamais saisie | [SPEC] |
| Authentification | En-tête `x-api-key: <clé>` | [SPEC] |
| Boutique | Un compte peut avoir plusieurs boutiques (`STR-…`), dans plusieurs pays (`DZA`, `LBY`…). Le marchand en choisit une à la connexion | [COMPTE] |
| Erreurs | `{ "error": { "code", "message", "payload?" } }` | [SPEC] |
| Clé refusée | HTTP 401 | [SPEC] |
| Permission manquante | HTTP 403, `error.code` = `AUTH.AUTHORIZATION.NOT_ENOUGH_PERMISSIONS`. La clé est valide | [SPEC] |
| Quota | Non documenté. HTTP 429 géré : compte bloqué `Retry-After` secondes (60 s à défaut). Flowmerce s'impose 60 requêtes par minute et par clé, par prudence | [NON CONFIRMÉ] |
| Webhooks | Non utilisés : suivi par interrogation | — |
| Délai | 30 s par requête côté Flowmerce | — |

## 2. Endpoints utilisés

| Usage | Requête | Écrit chez MDM ? |
|---|---|---|
| Connexion | `POST /api/stores/search` (`pagination: { page, perPage }`, réponse `list` et `pagination.hasMore`) | Non |
| Colis d'origine, suivi | `GET /api/v2/shipping/parcels/{trackingId}` | Non |
| Bureaux stop desk | `GET /api/v2/shipping/companies/offices?countryId=DZA&storeId=…&stateId=…` | Non |
| Frais d'un renvoi | `POST /api/v2/shipping/parcels/calculate-fees` (`fees.deliveryTotal`) | Non (calcul seul) |
| Échange | `POST /api/v2/shipping/parcels/{trackingId}/exchange` → `exchangeId`, `deliveryId` | Oui |
| Remboursement | `POST /api/v2/shipping/parcels/{trackingId}/refund` → `refundId` | Oui |
| Renvoi après réparation | `POST /api/v2/shipping/parcels` → `trackingId`, `orderId` | Oui |

`POST /api/v2/shipping/parcels/search` existe [SPEC] mais n'est pas utilisé : aucune recherche par référence n'est faite.

Toute création est lancée par le marchand, dans la fenêtre de confirmation, après une nouvelle lecture du colis d'origine.

## 3. Constaté sur un compte réel [COMPTE]

- Le téléphone du client est renvoyé complet, au format `(+213)XXXXXXXXX`.
- `refund` avec `amountToRefund: 0` est accepté. Il crée un colis `REF-…` de type `refund`, au statut `refund-pending`, avec `parentParcelId` = colis d'origine. Le colis d'origine passe de `delivered` à `refunded-partially`.
- Après `cancel-refund`, le colis d'origine revient à `delivered`, avec une NOUVELLE entrée `delivered` dans l'historique. Le `REF-…` garde `refund-pending` mais devient `archived: true`.
- `flags.canExchange` ne protège pas contre les doublons. Le verrou (réclamation, type) de Flowmerce s'en charge.
- Une boutique `inactive` mais `disabled: false` fonctionne en lecture.

## 4. Non confirmé, isolé dans le code [NON CONFIRMÉ]

| Point | Choix de Flowmerce | Où |
|---|---|---|
| Création d'un échange | Corps limité aux champs de la spec : `productsToSend`, `productsToCollect`, `isShippingFree`, `isFulfilledByUs`, `isStopDesk`, `stopDeskId`, `amountToPayToClient`, `amountToPayFromClient`, `notes`. Prix produit omis | `lib/delivery/mdm/operations.ts`, `buildMdmOperation` |
| Création d'un nouveau colis | `storeId`, `destination { cityId, streetAddress }`, `client`, `products`, `productsPrice: 0`, `isShippingFree: true`, `isStopDesk`, `stopDeskId`, `notes` | `lib/delivery/mdm/operations.ts`, `buildMdmOperation` |
| Téléphone à la création | `0XXXXXXXXX` (la lecture renvoie `(+213)XXXXXXXXX`) | `lib/delivery/mdm/operations.ts`, `mdmCreationPhone` |
| Bureaux acceptés en stop desk | Bureaux `enabled` de la wilaya du client et, si les deux sont connus, dont `company.name` = `company` du colis (sans accents ni casse). Format de l'ID de bureau inconnu | `lib/delivery/mdm/operations.ts`, `officesFor` |
| Statut final d'un produit revenu chez le marchand | `returned` = revenu (colis RETURN). Sur un colis NEW : livraison échouée revenue | `lib/delivery/mdm/states.ts` |
| Dates sans fuseau | Lues en UTC | `lib/delivery/mdm/client.ts`, `parseMdmDate` |
| Quota | 60 requêtes par minute | `lib/delivery/mdm/client.ts`, `MDM_RATE_LIMITS` |
| `stores/search` | Appelé sans filtre, 5 pages de 50 au plus | `lib/delivery/mdm/client.ts`, `findMdmStore` |
| Frais d'un échange | Aucun endpoint documenté : « estimation indisponible » | `previewMdmOperation` |

La spec ne donne pas la liste des statuts. Ceux du §6 viennent de la liste fournie par MDM.

## 5. Règles Flowmerce

### Connexion

Clé API (secrète, chiffrée) et ID de boutique (`STR-…`). La boutique est cherchée dans `stores/search`. Messages distincts pour : clé refusée, permission manquante, boutique introuvable, boutique hors d'Algérie, boutique désactivée (`disabled: true`), quota, MDM injoignable. Le statut `active` n'est pas exigé.

### Colis d'origine

- Sans n° de suivi : réclamation « non vérifiée » (`tracking_missing`), aucun appel.
- Le colis doit être de type `delivery` et appartenir à la boutique connectée. Sinon : introuvable (un `REF-…` n'est jamais un colis d'origine).
- Livré = statut courant `delivered`, `delivered-partially`, `refunded` ou `refunded-partially`.
- Date de livraison = PREMIÈRE entrée `delivered` / `delivered-partially` (une annulation de remboursement ne relance pas le délai).
- Produits : ID MDM (`PRD-…`) et nom. L'ID MDM n'est pas le SKU de la boutique : rapprochement par le nom.
- Aucun n° de commande de la boutique chez MDM : jamais de `reference_mismatch`. Le portail `/r/[slug]` prend le n° de suivi comme n° de commande.

### Opérations

| Réclamation | Opération | Colis | Étape finale |
|---|---|---|---|
| Échange | `exchange` à l'identique (même produit, même quantité envoyés et repris), montants 0, `isShippingFree: true`, `isFulfilledByUs` repris du colis d'origine | NEW = `deliveryId`, RETURN = `exchangeId` | « Produit reçu » (marchand) |
| Remboursement | `refund`, `amountToRefund: 0`, produit réclamé, quantité 1 | RETURN = `refundId` | « Remboursement effectué » (marchand, l'argent n'est jamais rendu par MDM) |
| Réparation, étape 1 | Aucun appel. Le client envoie lui-même le produit à la boutique, transporteur de son choix, frais à sa charge. Il est prévenu par e-mail et Telegram | — | « Produit reçu » (marchand) |
| Réparation, étape 2 | Nouveau colis vers le client et l'adresse du colis d'origine, `productsPrice: 0`, `isShippingFree: true` | NEW = `trackingId` | Livraison |

- `canExchange` / `canRefund` relus juste avant l'aperçu et la création.
- Produit : celui rapproché à la vérification ou le seul du colis. Sinon le marchand le choisit. Jamais tout le colis.
- Stop desk présélectionné (échange, renvoi) s'il existe un bureau proposé. Le serveur revérifie le bureau choisi. Aucun bureau : domicile.
- Référence `FLW-<réclamation>-<ECH|RMB|REN>`, écrite dans `notes`, sans donnée personnelle.
- Issue inconnue (délai dépassé, 5xx, réponse sans identifiant) : opération « incertaine », jamais recréée automatiquement. Le marchand vérifie dans son espace MDM (MDM ne permet ni de retrouver l'opération par référence, ni d'annuler un échange ou un colis).

## 6. Statuts

Phase selon le rôle du colis : NEW (vers le client), RETURN (récupération chez le client).

| Statut | NEW | RETURN |
|---|---|---|
| `out-of-stock`, `preparing`, `packaged`, `ready-for-dispatch` | Créé | Créé |
| `received-by-mdm`, `dispatched`, `received`, `in-transit`, `ready-for-delivery`, `out-for-delivery`, `postponed`, `delivery-attempt-failed` | En route | En route |
| `delivery-failed`, `returning`, `return-ready`, `return-received`, `return-grouped` | En route, en retour (échec de livraison) | En route |
| `delivered`, `delivered-partially`, `refunded`, `refunded-partially` | Livré | En route |
| `returned` | Revenu chez le marchand (échec de livraison) | Revenu chez le marchand [NON CONFIRMÉ] |
| `refund-pending`, `exchange-pending` | Créé | Créé |
| `refund-collected`, `exchange-collected` | Récupéré | Récupéré |
| `exchange-failed`, `lost` | Échec | Échec |
| Colis `archived: true` avant un statut final | Échec (annulé) | Échec (annulé) |
| Statut inconnu | Historisé, phase inchangée | Historisé, phase inchangée |

Statuts finaux, où un archivage n'est PAS une annulation : `delivered`, `delivered-partially`, `refunded`, `refunded-partially`, `returned`, `lost`, `exchange-failed`.

Remboursement / réparation dont tous les colis retour sont en échec : opération en échec (« Récupération échouée »), au lieu de rester « en cours ». Cette règle est commune à tous les transporteurs (`lib/delivery/logistic-status.ts`).

## 7. Hors périmètre

Colis `classic`, remboursement de l'argent par MDM, échange vers un autre produit, webhooks, saisie par le client du n° de suivi de son envoi en réparation.
