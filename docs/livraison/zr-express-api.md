# Rapport technique — API ZR Express (v1)

> Source : le client Flowmerce `lib/delivery/zr-express/` (client, adaptateur, corps d'opérations, webhooks), état du 13/12/2026.
> Ce document décrit ce que Flowmerce **appelle et reçoit** ; il n'a pas été relu contre la documentation officielle de ZR Express. Les réponses lues « défensivement » dans le code (forme non vérifiée) sont signalées comme telles.
> Tous les identifiants sont remplacés par `<SECRET_KEY>` / `<TENANT_ID>` / `<WEBHOOK_SECRET>`.

---

## 1. Accès à l'API

| Élément | Valeur |
|---|---|
| URL de base | `https://api.zrexpress.app/api/v1` |
| Authentification | en-tête `X-Api-Key: <SECRET_KEY>` sur toutes les requêtes (pas de Bearer) |
| Tenant | en-tête `X-Tenant: <TENANT_ID>` sur les endpoints métier, **pas** sur `/users/profile` |
| Format | JSON (`Content-Type: application/json` quand il y a un corps) |
| Limite | 300 requêtes / 60 s (en-têtes `ratelimit-*`), `429` au-delà |
| Délai côté Flowmerce | 10 s par requête, redirections refusées, aucun cache |
| Où le marchand trouve ses identifiants | dashboard ZR : *API Rest > Jetons API*, générer un jeton à durée de validité maximale, copier la `secretKey` et le `tenantId` |

**Erreurs.** `401` / `403` : clé refusée. `429` : limite atteinte. `5xx` : transporteur injoignable. Sur `400`, `409` et `422`, le corps suit le format *ProblemDetails* (`title`, `detail`, `errors`) : Flowmerce en tire un motif lisible, nettoyé de la clé et tronqué à 400 caractères, affiché au marchand mais jamais journalisé. `errors` est lu sous deux formes : `{ champ: ["message"] }`, ou un tableau de chaînes ou d'objets (`code` / `propertyName` / `field` / `name`, puis `description` / `message` / `errorMessage` / `detail`). D'un objet sans aucun de ces champs, seuls les noms de ses clés sont affichés.

---

## 2. Liste des endpoints utilisés (11)

| Méthode | Chemin | Usage chez Flowmerce |
|---|---|---|
| `GET` | `/users/profile` | vérifier la clé et le tenant à la connexion |
| `POST` | `/parcels/search` | retrouver l'envoi d'une commande par `externalId` ; portail de retour sans compte : par `trackingNumber` (filtre `eq`, insensible à la casse, vérifié sur l'API réelle en déc. 2026) |
| `GET` | `/parcels/{id}` | détail d'un colis (vérification d'une réclamation, opérations) |
| `POST` | `/parcels/exchange` | créer un échange |
| `POST` | `/parcels/refund` | créer un retour pour remboursement |
| `POST` | `/parcels` | créer un colis (renvoi après réparation) |
| `POST` | `/products/search` | chercher un produit du catalogue (échange contre un autre produit) |
| `GET` | `/delivery-pricing/rates/{territoryId}` | estimer le tarif vers un territoire |
| `POST` | `/webhooks/endpoints` | déclarer l'endpoint de suivi automatique |
| `GET` | `/webhooks/endpoints/{id}/secret` | lire le secret de signature `whsec_…` |
| `DELETE` | `/webhooks/endpoints/{id}` | supprimer l'endpoint (un `404` vaut succès) |

---

## 3. Colis

### Vérification des identifiants

`GET /users/profile` avec la seule `X-Api-Key`. La réponse porte `memberships[]` (`tenantId`, `tenantName`, `isActive`). La connexion est acceptée si le `tenantId` saisi figure, **actif**, parmi les appartenances (comparaison sans casse ni espaces). `tenantName` devient le nom du compte affiché au marchand.

### Recherche par numéro de commande

```json
POST /parcels/search
{
  "advancedFilter": { "field": "externalId", "operator": "eq", "value": "<n° de commande>" },
  "pageSize": 10,
  "pageNumber": 1
}
```

Réponse : `items[]` et `totalCount`. Flowmerce ne retient que l'**envoi normal** (`type = "standard"` et `isReturn = false`) dont l'`externalId` est exactement celui demandé. Plusieurs envois, ou plus d'une page de résultats : la recherche est déclarée ambiguë et aucun colis n'est retenu.

### Champs lus sur un colis

| Champ | Usage |
|---|---|
| `id`, `trackingNumber`, `externalId` | identification |
| `type`, `isReturn` | distinguer l'envoi normal d'un retour ou d'un échange |
| `deliveredAt`, `returnedAt`, `markedAsReturnAt` | dates clés |
| `state.name` | état brut (voir §5) |
| `customer.phone.number1..3` | contrôle du téléphone du client |
| `orderedProducts[]` (`productId`, `productName`, `productSku`, `quantity`) | produits commandés |

Pour une opération logistique, la lecture est plus large : client, adresse de livraison, `hubId`, `deliveryType`, produits et dimensions. Ces données ne font que transiter vers ZR.

---

## 4. Échange, retour, renvoi

Les trois corps sont construits à partir du colis d'origine et des choix du marchand. Règle : **aucun champ inventé**, sauf le poids et les dimensions (valeurs par défaut ci-dessous) ; un champ facultatif sans valeur n'est pas envoyé (une valeur fictive provoque un `400`), un champ obligatoire manquant arrête la construction avant tout appel.

| Opération | Endpoint | Repris du colis d'origine | Réponse |
|---|---|---|---|
| Échange | `POST /parcels/exchange` | `customer`, `deliveryAddress`, `hubId`, `deliveryType`, `externalId`, `originalParcelId` | `newParcelId`, `returnParcelId`, leurs n° de suivi, `deliveryPrice`, `returnPrice` |
| Retour (remboursement) | `POST /parcels/refund` | idem | lue défensivement : l'objet ou `parcel` / `data` / `result` ; identifiant `returnParcelId`, `id`, `parcelId` ou `newParcelId` |
| Renvoi après réparation | `POST /parcels` | idem, sans `originalParcelId` | `id`, `trackingNumber`, `deliveryPrice`, `returnPrice` |

**Montant d'un retour** (`amount`) : rendu au client et déduit du solde ZR du marchand.

- **Il doit être supérieur à 0** : `400` « Amount must be greater to zero » sinon (vu sur un compte réel). Flowmerce arrête un remboursement à 0 avant l'appel, avec un message clair.
- **Solde insuffisant** : `409` « InsufficientFunds » (vu sur un compte réel). Le marchand lit « Votre solde ZR Express est insuffisant… » ; il peut réessayer après avoir rechargé.
- **Récupération d'un produit à réparer** : impossible par cet endpoint, puisqu'aucun argent n'est rendu. C'est une étape manuelle : le marchand fait revenir le produit, clique sur « Produit reçu », puis le renvoi est créé chez ZR.

Jamais envoyés : `stateId`, `hubStockId`. Description posée sur chaque opération : `Flowmerce – réclamation <10 derniers caractères de l'id>`. Poids par défaut quand le colis n'en porte pas : `ZR_DEFAULT_PARCEL_WEIGHT_KG` (1 kg).

`productName` est obligatoire sur chaque produit d'un échange (`400` « ProductName is required » sinon, vu sur un compte réel) : sans nom chez ZR, la construction s'arrête avec un message clair.

Dimensions du produit (échange et renvoi), première source qui porte les trois valeurs, toutes supérieures à 0 :

- produit choisi au catalogue : catalogue ZR, puis colis d'origine, puis défaut ;
- produit réclamé : colis d'origine, puis défaut.

Défaut : `ZR_DEFAULT_PARCEL_DIMENSIONS_CM`, au format `longueurxlargeurxhauteur` en cm (`30x20x10` si la variable est absente ou invalide).

---

## 5. Statuts

Workflow unique. Traduction des états bruts (`state.name`, casse ignorée) en étapes Flowmerce ; un état absent de la table devient « inconnu », son nom brut est affiché tel quel.

| Étape Flowmerce | États ZR |
|---|---|
| Créée | `commande_recue`, `en_traitement`, `appel_confirmation`, `commande_confirmee`, `en_preparation`, `pret_a_expedier`, `en_attente_dechange` |
| En cours | `confirme_au_bureau`, `confirme_chez_partenaire`, `dispatch`, `vers_wilaya`, `en_livraison`, `sortie_en_livraison`, `retour_sous_traitant` |
| Livrée | `livre`, `encaisse`, `recouvert` |
| Récupérée chez le client | `colis_recupere` |
| En attente au bureau | `attente_recuperation_fournisseur` |
| Revenue chez le marchand | `recupere_par_fournisseur`, `reinjecte_dans_stock`, `remboursement_reinjecte` |

---

## 6. Webhooks

- **Existent : oui**, via **Svix**, et se déclarent **par l'API** : Flowmerce les crée lui-même à la connexion du marchand (suivi automatique).
- **Déclaration** :

  ```json
  POST /webhooks/endpoints
  {
    "url": "<PUBLIC_WEBHOOK_BASE_URL>/api/webhooks/zr/<integrationId>",
    "description": "…",
    "eventTypes": ["parcel.state.updated", "parcel.isReturn.updated"],
    "headers": { "X-Flowmerce-Integration": "<integrationId>" }
  }
  ```

  Identifiant de l'endpoint lu défensivement (`id`, `endpointId` ou `uid`, à la racine ou sous `data`). Le secret est ensuite lu par `GET /webhooks/endpoints/{id}/secret` (seul un `whsec_…` est accepté), puis chiffré en base (AES-256-GCM).
- **Signature** (Svix) : contenu signé `${svix-id}.${svix-timestamp}.${corps brut}`, HMAC-SHA256 avec le secret décodé, en-tête `svix-signature` = liste de `v1,<signature>` (plusieurs pendant une rotation). Horodatage toléré à ±5 minutes. Comparaison en temps constant, sur le corps **brut**.
- **Événements traités** : `parcel.state.updated` et `parcel.isReturn.updated`. Tout autre événement est accusé `200` et ignoré.

  ```json
  {
    "eventType": "parcel.state.updated",
    "occurredAt": "…",
    "data": { "id": "<parcelId>", "isReturn": false, "lastStateUpdateAt": "…", "state": { "name": "livre" } }
  }
  ```

- **Réception chez Flowmerce** (`app/api/webhooks/zr/[integrationId]`) :
  - l'id dans l'URL choisit le secret, il ne prouve rien ; `X-Flowmerce-Integration` présent et différent → `401` ;
  - signature invalide → `401` ; corps > 256 Kio → `413` ; erreur de notre côté → `500` (Svix réessaie) ;
  - colis inconnu ou d'un autre marchand → `200` sans écriture (ZR envoie les événements de **tous** les colis du marchand) ;
  - colis connu : `svix-id` enregistré sous contrainte d'unicité (rejeu → `200` sans effet), événement historisé, état mis à jour s'il est plus récent, statut logistique recalculé, notifications envoyées après la réponse ;
  - le corps n'est jamais journalisé (données client).
- **Suppression** : `DELETE /webhooks/endpoints/{id}` à la déconnexion ou au changement de clé.

---

## 7. Référentiels

| Référentiel | Endpoint | Remarque |
|---|---|---|
| Tarifs | `GET /delivery-pricing/rates/{territoryId}` | réponse lue défensivement : nombre, objet par type de livraison, ou liste (`rates`, `items`, `data`) ; type `home` ou `pickup-point` |
| Catalogue produits | `POST /products/search` | items à la racine ou sous `items`, `data`, `results`, `products` ; un item sans identifiant est écarté |

---

## 8. Synthèse

- **Seul transporteur intégré avec des webhooks déclarés par l'API** : le suivi est automatique dès la connexion, sans polling.
- Échange, retour et renvoi sont créés directement chez ZR à partir du colis d'origine ; la récupération d'un produit à réparer est une étape manuelle.
- Points à vérifier contre la doc officielle ZR : la forme des réponses de `/parcels/refund`, `/products/search`, `/delivery-pricing/rates/{territoryId}` et `/webhooks/endpoints` (lues défensivement aujourd'hui).
