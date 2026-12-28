# Rapport technique : Zimou Express (dashboard + API)

> Exploration en lecture seule le 12/12/2026. Aucun appel API, aucune création ni modification.
> Sources : doc `https://zimou.express/docs/` + pages du dashboard `/panel/*`.

---

## 1. Accès à l'API

| Élément | Constat |
|---|---|
| Doc API | Lien **« Documentation »** dans le menu du dashboard → `https://zimou.express/docs/guides/introduction`. Accessible publiquement. Sections : Introduction, OAuth, Authentication, Registration, Account & Stores, Employees, Packages, Orders, Payments, Delivery Pricing, Products & Inventory, Warehouses, Statistics, Webhooks, Helpers. |
| URL de base | `https://zimou.express/api` (ex. : `https://zimou.express/api/v3/packages`) |
| Versions | Seule la version `v3` est documentée. |
| Authentification | Bearer token. En-tête : `Authorization: Bearer <API_TOKEN>`. Optionnels : `Accept: application/json`, `Content-Type: application/json` (si body), `Accept-Language: fr|en|ar` (fr par défaut). |
| Génération du token | Dashboard → **Profile** → bloc **« API token »**, bouton **« Générer un nouveau token »**. Via l'API, `POST /v3/generate-new-token` crée un token **supplémentaire** (les anciens restent valides). Doc : « API tokens do not expire automatically. » |
| OAuth | Uniquement pour l'identité (« Connect with Zimou Express »). Les endpoints métier exigent le token store. |
| Quotas | 60 requêtes/minute par compte utilisateur (tous ses tokens confondus). Endpoints publics : limite par IP. Dépassement → **429** `{"message": "Too Many Attempts."}`, avec les en-têtes `Retry-After` et `X-RateLimit-*`. |
| Sandbox | **Non documenté.** Aucune URL de test. La doc des webhooks cite des environnements « development, staging, and production » sans fournir d'URL. |
| Codes d'erreur | 200, 201, 401, 403, 404, 422, 429, 500. Une 422 renvoie `{"message": "...", "errors": {"<champ>": ["..."]}}`. Une **403 avec `{"message": ""}`** signale un rôle ou une permission insuffisante. Le bulk create renvoie **207**. |
| Pagination | `data` + `links` + `meta`. Paramètre `page`, et `per_page` « where documented ». 15 par défaut pour packages, payments, orders et warehouses. |
| Horodatage | ISO 8601 UTC en général. Exceptions : historiques colis en `Y-m-d H:i:s` sans fuseau ; webhooks en `+01:00`. |
| Plateforme sous-jacente | Pas d'indice Ecotrack ni Yalidine côté API : domaine propre, noms de champs propres (`tracking_code` au format `ZIM-…`). Zimou agit comme **agrégateur** : types de livraison `Yalidine`, `ZR Express`, `Maystro_ delivery`, et partenaires point relais (Anderson, Colisgo, Colivraison, DHD, Maystro, Noest, World Express, Yalidine, ZR Express). Le champ `delivery_company_tracking_code` / « SP tracking » contient le suivi du partenaire. Backend probablement Laravel (messages de validation et « Too Many Attempts. » typiques). **Incertitude moyenne.** Le lien « Visiter mon ERP » pointe vers `dashboard.aventy.app`. |

---

## 2. Liste complète des endpoints

Tous les chemins sont relatifs à `/api`.

| Méthode | Chemin | Rôle | Paramètres principaux |
|---|---|---|---|
| GET | `/v3/user` | Utilisateur courant | — |
| POST | `/v3/generate-new-token` | Token supplémentaire | — |
| POST | `/v3/stores` | Inscription d'une boutique (public) | — |
| GET | `/v3/marketplace/stores` | Boutiques acceptées (marketplace) | — |
| GET / POST | `/v3/my-stores` | Lister / créer une sous-boutique | `store.*`, gérant |
| GET | `/v3/my/delivery-types` | Types de livraison actifs | `store_id` |
| GET | `/v3/store-delivery-types` | Grille tarifaire domicile | `filter[wilaya_id]`, `filter[commune_id]`, `filter[delivery_type_id]`, `filter[delivery_type_name]` |
| GET | `/v3/store-stopdesks` | Points relais + prix | `filter[wilaya_id]`, `filter[commune_id]`, `filter[commune_name]` |
| GET / POST | `/v3/employees` | Lister / créer des employés | — |
| PUT / DELETE | `/v3/employees/{employee}` | Modifier / supprimer un employé | — |
| GET | `/v3/packages/status` | Statut rapide par tracking | `packages[]` |
| GET | `/v3/packages` | Liste filtrée | `filter[...]`, `include`, `page` |
| POST | `/v3/packages` | Créer un colis | voir §3 |
| GET | `/v3/packages/{package}` | Détail par ID interne | — |
| PUT | `/v3/packages/{package}` | Modifier (uniquement `EN PREPARATION`) | champs partiels |
| POST | `/v3/packages/bulk` | Création en lot (tableau JSON brut) | — |
| DELETE | `/v3/packages/bulk` | Suppression en lot | `tracking_codes` |
| POST | `/v3/packages/print` | Étiquettes HTML | `packages`, `type` (A4/A6/A6-group) |
| POST | `/v3/packages/labels` | Étiquettes PDF | idem |
| POST | `/v3/calculate-price-package` | Simulation des frais | voir §3 |
| GET | `/v3/statuses-package` | Suivi public, sans auth | `package` (tracking) |
| GET | `/v3/packages/{package_id}/histories` | Historique | — |
| POST | `/v3/packages/{package}/price-change` | Demande de changement de COD | `new_price` |
| GET | `/v3/packages-price-change` | Demandes de changement de prix | — |
| GET | `/v3/packages/stats/by-status` | Comptage par statut | — |
| GET | `/v3/packages/stats/by-situation` | Comptage par situation | — |
| GET | `/v3/packages-stats` | Entonnoir de livraison | `from_date`, `to_date`, `store_id` |
| GET | `/v3/package-export` | Export Excel | `filter[id]`, `filter[importation_id]` |
| GET / POST | `/v3/orders` | Commandes pré-expédition | — |
| GET | `/v3/orders/{order}` | Détail d'une commande | — |
| PUT | `/v3/orders/{order}/status` | Changer le statut d'une commande | — |
| GET / POST | `/v3/orders/{order}/comments` | Commentaires | — |
| GET | `/v3/orders/stats/by-status` | Statistiques des commandes | — |
| POST | `/v3/orders/{order}/to-package` | Convertir en colis | — |
| GET | `/v3/payments` | Paiements COD | — |
| GET | `/v3/payments/{payment}` | Détail d'un paiement | — |
| PUT | `/v3/payments/{payment}/confirmation` | Confirmer un paiement | — |
| GET | `/v3/payments-export` | Export des paiements | — |
| GET | `/v3/payments/stats/by-package-status` | Statistiques des paiements | — |
| GET | `/v3/comparators` | Comparateur de transporteurs | `commune_id`, `hub_id` |
| GET | `/v3/categories` | Catégories | — |
| GET / POST | `/v3/products` | Produits warehouse | — |
| GET / PUT / DELETE | `/v3/products/{product}` | Produit | — |
| POST | `/v3/products-quantities` | Quantités en stock | — |
| GET | `/v3/dropships` | Catalogue dropship | — |
| GET | `/v3/products-dropship` | Mes produits dropship | — |
| GET | `/v3/products-dropship/{productsDropship}` | Détail d'un produit dropship | — |
| POST | `/v3/products-dropship-quantities` | Quantités dropship | — |
| POST | `/v3/products-warehouse/deliveries` | Réassort du stock | — |
| GET | `/v3/delivery-stores` | Livraisons de stock | — |
| GET / PUT | `/v3/delivery-stores/{deliveryStore}` | Détail / modification | — |
| GET | `/v3/delivery-stores/{deliveryStore}/print` | Impression | — |
| GET | `/v3/warehouses` | Entrepôts | — |
| GET | `/v3/warehouses/{warehouse}` | Détail d'un entrepôt | — |
| GET | `/v3/warehouses/{warehouse}/products` | Produits d'un entrepôt | — |
| GET | `/v3/statistics` | Agrégats du dashboard | — |
| GET | `/v3/helpers/wilayas` | Wilayas | — |
| GET | `/v3/helpers/communes` | Communes | `filter[wilaya_id]`, `filter[is_deliverable]`, `filter[zone_id]`, `filter[id]`, `filter[zip_code]` |
| GET | `/v3/helpers/offices` | Points relais (**déprécié**, remplacé par `/v3/store-stopdesks`) | — |
| GET | `/v3/helpers/partners` | Transporteurs partenaires | — |
| GET | `/v3/helpers/suppliers` | Prestataires de confirmation | — |
| GET | `/v3/helpers/package-statuses` | Statuts | — |
| GET | `/v3/helpers/package-situations` | Situations | — |
| GET | `/v3/helpers/reasons` | Motifs d'échec ou de retour | — |
| GET | `/v3/helpers/activity-domains` | Secteurs d'activité (public) | — |
| GET | `/v3/helpers/moneyboxes` | Caisses (public) | `filter[hub_id]` |
| GET | `/v3/helpers/hubs` | Hubs (public) | — |
| GET | `/v3/helpers/return-offices` | Bureaux de retour (public) | `filter[moneybox_id]` |
| GET | `/v3/helpers/payment-days` | Jours de paiement (public) | — |

La doc mentionne un import Excel en lot (« bulk importing via Excel »), mais **aucun endpoint d'import n'est documenté**.

---

## 3. Colis

### Création : `POST /v3/packages` (unitaire) ou `POST /v3/packages/bulk` (tableau JSON)

**Champs obligatoires**

| Champ | Type | Valeurs / remarque |
|---|---|---|
| `type` | string | `ecommerce`, `warehouse`, `dropship`, `marketplace` |
| `name` | string | Texte libre. Pour warehouse/dropship : `code:quantity`, séparés par des virgules |
| `client_first_name` | string | — |
| `client_last_name` | string | — |
| `client_phone` | string | Numéro algérien valide |
| `address` | string | — |
| `order_id` | string | Ta référence interne |
| `price` | numeric | COD en DZD |
| `free_delivery` | boolean | 1 = livraison incluse dans le prix, 0 = ajoutée au prix |
| `delivery_type` | string | ex. `express`, `Point relais` |
| `wilaya` | string | Nom ou ID (correspondance exacte, insensible à la casse) |
| `commune` | string | Nom ou ID ; doit appartenir à la wilaya |
| `can_be_opened` | boolean | — |

**Champs optionnels** : `client_phone2`, `warehouse_id` (requis si warehouse/dropship), `quantity_items`, `office_id` (requis si `Point relais`), `hub_id`, `observation`, `returned_product` (« For exchange: product being returned. »), `weight` (grammes), `detail.is_assured`, `detail.declared_value`, `detail.has_followed_tag`, `detail.suivi_type` (`standard`/`plus`/`vip`), `volumetric.length|width|height` (cm), `marketplace_commission` (requis pour un compte marketplace), `check`, `store_id`.

**Réponse 201** : `{"error": 0, "order_id": "...", "message": "Package created successfully", "data": { id, uuid, tracking_code, status_id: 1, status_name: "EN PREPARATION", print_url, bordereau, detail{...}, histories: [] ... } }`.
Le bulk renvoie **207** sous la forme `{"created": [...], "failed": {"<index>": {"order_id", "errors"}}}`.

### Lecture
- **Par numéro de suivi** : `GET /v3/packages/status?packages[]=ZIM-…` (renvoie `id`, `name`, `tracking_code`, `order_id`, `status_id`, `status`, `print_url`). Aussi `filter[tracking_code]`, `filter[tracking_codes]`, et l'endpoint public `/v3/statuses-package`. Portail de retour sans compte : `filter[tracking_code]` (accepté par l'API réelle, n° inconnu → liste vide, vérifié en déc. 2026 ; correspondance exacte et casse non vérifiées, revérifiées par Flowmerce).
- **Par ID interne** : `GET /v3/packages/{package}`.
- **Par `order_id`** : **aucun filtre `filter[order_id]` documenté.** Seul `filter[query]` est décrit (« Generic search across multiple fields. »), sans liste des champs couverts. À tester. `order_id` apparaît en revanche dans les réponses et dans le webhook.
- **Autres filtres** : `tracking_code_exchange`, `client_*`, `id`, `commune_id`, `delivery_type_id`, `type`, `store_payment_status`, `status_id`, `delivered_by`, `created_from/to`, `updated_from/to`, `delivered_from/to`, `wilaya_id`, `situation_id`, `product_name`, `client_name`, `dropship_product_name`.

### Masquage des données client
**Non masquées** d'après les exemples de la doc : `client_first_name`, `client_last_name`, `client_phone` et `address` apparaissent en clair. Non vérifié en réel, puisque je n'ai fait aucun appel.

### Modification, annulation, suppression
- `PUT /v3/packages/{package}` : « You can only update a package while it is still EN PREPARATION. »
- `DELETE /v3/packages/bulk` : uniquement si le colis est « still in a pre-dispatch status and has no unpaid delivery fees », sinon il est renvoyé dans `not_deleted`.
- Prix : `POST /v3/packages/{package}/price-change` crée une demande en attente (`status: 0`) soumise à validation.
- Annulation : **pas d'endpoint dédié** (ni pour un colis e-commerce, ni pour les statuts `… DEMANDE ANNULATION` warehouse/dropship/fret).

### Paiement à la livraison et frais
`POST /v3/calculate-price-package` renvoie `delivery_price`, `total_price` (montant encaissé chez le client), `price_to_pay` (montant reversé au vendeur), `suivi_price`, `insurance_value` et `extra_weight_price`.
Exemple de la doc : `price` 5000, `free_delivery` false, suivi vip → `delivery_price` 220, `total_price` 5220, `price_to_pay` 4800.
Qui paie la livraison : `free_delivery = 0` → le client (ajoutée au prix) ; `free_delivery = 1` → le vendeur (incluse dans le prix).
Frais COD et retour : `cod_from`, `cod_percentage` et `return_price` dans `/v3/store-delivery-types` et `/v3/store-stopdesks`.

### Domicile vs stop desk
- Domicile : `delivery_type` + `wilaya` + `commune`.
- Stop desk : `delivery_type: "Point relais"` (ID 3) + `office_id` obligatoire.
- IDs des points relais : `GET /v3/store-stopdesks` (champ `office_id`).
- Le champ de réponse `office_id` est `null` pour un envoi à domicile.

**Types de livraison** (dashboard) : 2 `Express`, 3 `Point relais`, 4 `Economy Express`, 5 `Yalidine`, 6 `ZR Express`, 7 `Maystro_ delivery`, 10 `Economique Express`, 11 `Flexible`, 12 `Express - VIP`.

---

## 4. Échange, retour, enlèvement

| Cas | API | Dashboard | Détail |
|---|---|---|---|
| **a) Échange** (livrer le nouveau, récupérer l'ancien) | **Partiel** | **Oui** | API : on crée un colis normal avec `returned_product`. **La doc ne dit pas** si ce champ suffit à marquer le colis comme échange : il n'existe aucun champ `is_exchange` dans l'API. En lecture : `tracking_code_exchange`, `filter[tracking_code_exchange]`, `histories[].exchange_status_name`. Dashboard : case **« Echange? »** (`is_exchange`) dans Ajouter un colis, et menu **Colis → Échanges**. L'étiquette A4 ajoute automatiquement une 2e page d'échange. Statuts : `ECHANGE A RETIRER` (36), `ECHANGE COLLECTÉ` (39). |
| **b) Enlèvement seul** (récupérer sans livrer) | **Non documenté** | **Non trouvé** | Aucun champ ni endpoint. « List Pickups » et le statut `PICKUP` (23) concernent le **ramassage des colis chez le vendeur** (colonnes Code Pickup, Nom Collector, Nombre Colis…), pas chez le client. |
| **c) Remboursement du client par le livreur** | **Non documenté** | **Lecture seule** | Menu **Listes Remboursements** (`/panel/refunds`) : colonnes Code tracking, Package Tracking, SP tracking, Caisse, Raison, Status, Montant du remboursement, Date Débité. Seul bouton : Exporter, aucun bouton de création. Statuts : `En Remboursement` (121), `Remboursé` (119). **Aucun endpoint API.** Le déclencheur d'un remboursement est **non documenté**. |
| **d) Renvoi après réparation** | **Pas de flux dédié** | **Pas de flux dédié** | Ça se fait en créant un nouveau colis classique (`price` = 0 ou frais seuls). Rien de spécifique documenté. |
| **e) Retour d'un colis refusé** | **Oui, en lecture** | **Oui** | Statuts : `REFUSÉ` (22) → `RETOUR VERS CENTRE` (16) → `RETOURNEE AU CENTRE` (17) → `RETOUR VERS VENDEUR (SAC)` (19) → `RETOURNEE AU VENDEUR (SAC)` (20). Également `RETOUR A RETIRER` (18), `Retour (Station)` (116). Motif via `reason` / `reason_id` (`/v3/helpers/reasons`). Frais : `return_price`. Bureau de retour : `return_office_id` (`/v3/helpers/return-offices`). Dashboard : **Confirmation sac retour** (`/panel/bag-returns/confirme`, bouton « Confirmer ») et **Retours** (`/panel/lifetime/returns` : Retourné le, Retard, Délai retour). **La confirmation de réception du sac n'existe pas dans l'API.** |

---

## 5. Statuts et historique

**Liste complète** (filtre `status_id[]` du dashboard, valeurs exactes) :

| ID | Statut | ID | Statut |
|---|---|---|---|
| 1 | EN PREPARATION | 28 | WAREHOUSE PRET |
| 2 | PRÊT À EXPÉDIER | 29 | WAREHOUSE RETOURNÉE |
| 3 | EXPEDIE | 30 | WAREHOUSE DEMANDE ANNULATION |
| 4 | VERS WILAYA ( SAC ) | 31 | WAREHOUSE ANNULÉE |
| 5 | CENTRE ( HUB ) | 32 | WAREHOUSE RETOURNÉE ENDOMAGÉ |
| 6 | TRANSFERT (SAC) | 33 | PAS ENCORE RAMASSÉ |
| 7 | SORTIE EN LIVRAISON | 34 | DROPSHIP EN PREPARATION |
| 8 | LIVRÉ | 35 | DROPSHIP PRET |
| 9 | ÉCHEC DE LIVRAISON | 36 | ECHANGE A RETIRER |
| 10 | ALERT | 37 | DROPSHIPS RETOURNEÉ |
| 11 | REPORTER (Date) | 38 | DROPSHIPS RETOURNEÉ ENDOMMAGÉ |
| 12 | EN ATTENTE | 39 | ECHANGE COLLECTÉ |
| 13 | TENTATIVE ÉCHOUÉE 1 | 40 | AU CENTRE |
| 14 | TENTATIVE ÉCHOUÉE 2 | 41 | DROPSHIPS DEMANDE ANNULATION |
| 15 | TENTATIVE ÉCHOUÉE 3 | 42 | DROPSHIPS ANNULÉE |
| 16 | RETOUR VERS CENTRE | 43 | FRET EN PREPARATION |
| 17 | RETOURNEE AU CENTRE | 44 | FRET PRET |
| 18 | RETOUR A RETIRER | 45 | FRET DEMANDE ANNULATION |
| 19 | RETOUR VERS VENDEUR (SAC) | 46 | FRET ANNULÉE |
| 20 | RETOURNEE AU VENDEUR (SAC) | 83 | Bloqué |
| 21 | SOCIETE PARTENAIRE | 112 | En localisation |
| 22 | REFUSÉ | 113 | Prêt pour livreur |
| 23 | PICKUP | 114 | En Transit |
| 24 | En Dispatche | 115 | En Hub |
| 25 | Dispatché | 116 | Retour (Station) |
| 26 | WAREHOUSE EN PREPARATION | 119 | Remboursé |
| 27 | WAREHOUSE HORS STOCK | 120 | Paiement En Cours |
|  |  | 121 | En Remboursement |

⚠️ **Incohérence** : l'exemple de `/v3/helpers/package-statuses` dans la doc donne `9 = "RETOURNÉ"`, alors que le dashboard affiche `9 = ÉCHEC DE LIVRAISON`. Il faut lire la liste via l'API plutôt que la coder en dur.

**Situations** (`situation_id`) : exemples documentés `En Préparation` (5), `livraison` (8), `Retour` (9). La liste complète passe par `/v3/helpers/package-situations`.

**Historique** : `GET /v3/packages/{package_id}/histories` (également inclus dans `histories[]` de la liste). Champs : `id`, `device_name`, `package_id`, `reported_date`, `reason_comment`, `status_name`, `status_id`, `exchange_status_name`, `reason_name`, `money_appartenances_hub_name`, `created_at` (`Y-m-d H:i:s`).

**Statuts terminaux** : **non définis explicitement.** `/v3/packages-stats` considère `LIVRÉ` et `RETOURNEE AU VENDEUR (SAC)` comme issues finales (« neither delivered nor returned yet » = en cours). Les statuts `… ANNULÉE` sont terminaux par leur nom, mais la doc ne le dit pas.

---

## 6. Webhooks

- **Existent : oui.** Configuration **uniquement dans le dashboard** (Profile : champs « Webhook URL » et « Type d'authentification du webhook » = `Aucune` | `OAuth`, bouton « Tester le webhook »). Aucun endpoint API pour les déclarer. Le menu **Webhooks** (`/panel/webhooks`) n'est qu'un **historique** (Boutique, Event, Model, Requete, Statut, Reponse, Date).
- **Contraintes** : HTTPS avec certificat valide, IP publique, pas de redirection suivie.
- **Envoi** : POST JSON, timeout 20 s (10 s pour la connexion).
- **Réessais** : si le serveur est injoignable ou répond 5xx, 3 réessais (~30 s, 5 min, 15 min, soit 4 tentatives au total). Un 2xx vaut succès. Le réessai porte le statut **le plus récent**.
- **Sécurité** : (1) token secret en query string dans l'URL (`?token=<WEBHOOK_SECRET>`), à vérifier côté serveur ; ou (2) OAuth2 client_credentials (Zimou récupère un `access_token` et l'envoie en `Authorization: Bearer`, avec 1 réessai sur 401). **Pas de signature HMAC.**
- **Événements** :
  - `package.status.changed`
    ```json
    {"event":"package.status.changed","date":"2026-08-20T17:07:41+01:00",
     "package":{"tracking_code":"ZIM-…","order_id":"…","status":"LIVRÉ","status_id":8,"reason":null,"reason_id":null}}
    ```
  - `order.status.changed` (production uniquement) : `order.id`, `order.tracking_code`, `order.package_tracking_code`, `order.status` (0 New, 1 Confirmed, 2 Canceled, 3 Retrying), `order.status_name`.
  - `product.quantity.changed` (stock warehouse) : `product.code`, `reference`, `quantity`, `warehouse_id`, `warehouse_name`, `operation`.
- **Pas d'événement dédié** échange, remboursement ou ramassage. Le payload ne contient pas `exchange_status_name`.
- **Recommandation de la doc** : réconcilier périodiquement via `GET /v3/packages/status`, car des événements peuvent être perdus au-delà de la fenêtre de réessai.

---

## 7. Référentiels

| Référentiel | Endpoint | Identifiants |
|---|---|---|
| Wilayas | `GET /v3/helpers/wilayas` | IDs numériques (58) |
| Communes | `GET /v3/helpers/communes` | IDs numériques + `zip_code` ; à la création, nom **ou** ID accepté, ID recommandé |
| Points relais | `GET /v3/store-stopdesks` (`/v3/helpers/offices` déprécié) | `office_id` numérique |
| Tarifs domicile | `GET /v3/store-delivery-types` | par `delivery_id` / `commune_id` |
| Comparateur | `GET /v3/comparators?commune_id=` | — |
| Simulation | `POST /v3/calculate-price-package` | IDs (`delivery_type_id`, `commune_id`, `office_id`) |
| Statuts / situations / motifs | `/v3/helpers/package-statuses`, `/package-situations`, `/reasons` | IDs |
| Hubs, bureaux de retour, caisses | `/v3/helpers/hubs`, `/return-offices`, `/moneyboxes` | IDs |

⚠️ `filter[id]` sur les helpers fait une correspondance **partielle**, pas exacte.

---

## 8. Fonctions du dashboard

- **Tableau de bord** : indicateurs (colis ajoutés, déposés, dispatchés, livrés, retournés).
- **Tutoriels** : vide (« Aucun tutoriel »).
- **Utilisateurs** : Mes employés, Permissions Employées.
- **Boutiques** : Mes boutiques (sous-boutiques), Changements de nom.
- **Marketplace** : Marketplaces externes (Logo, Nom, URL externe, Active?).
- **Commandes** : Ajouter, importer, Mes commandes, Mes importations (commandes pré-expédition).
- **Colis** :
  - Ajouter un colis (avec case **Echange?**)
  - Colis (liste et filtres, dont `Échange ?`, `Source ? Api/Formulaire`, `Imprimées ?`)
  - **Échanges** (liste filtrée sur les statuts retour/échange)
  - Importer des colis, Mes importations
  - **Changement prix**
  - **Changement type de suivi**
- **Livraison** : Prêt à expédier ; **List Pickups** (ramassages chez le vendeur par un collecteur).
- **Retours** : **Confirmation sac retour** (confirmer la réception des sacs retour).
- **Produits** : Stock, Livraison stock 0, Récupération des produits, Stock dropship, Achat en gros, Commandes et Produits Market, Fiche Produits.
- **Remboursements** : **Listes Remboursements**, lecture et export uniquement.
- **Support** : Mes Tickets (créer un ticket sur un tracking), **Traitement Reclamation**.
- **Suivi Colis** (délais) : Colis (Reçu le, Retard, Délai livraison), Paiement (Livré le, Retard), **Retours** (Retourné le, Retard, Délai retour).
- **Paiements Boutique** : Mes paiements, Factures, Demandes de paiement (payout).
- **Statistics** : Mes statistiques.
- **Paramètres** : **Webhooks** (historique), **Mapping wilaya / commune** (renommer les wilayas et communes pour l'import).
- **Profile** : infos et boutique, OTP, valeurs par défaut (`Peut être ouvert colis`, `Livraison gratuite`, type de suivi par défaut domicile et par partenaire point relais, auto-approbation du changement de suivi), jour de paiement, **API token**, **Webhook URL** et authentification.
- **Barre du haut** : Bureaux (points relais publics), Domicile (prix publics), Comparateur, Conditions Envoi (PDF, non analysé).

⚠️ Dans le formulaire « Ajouter un colis », le champ `client_last_name` porte le libellé « Prénom client » et `client_first_name` porte « Nom client ». Les libellés semblent inversés par rapport aux noms des champs, ce qui crée un risque de mauvais mapping.

---

## 9. Mes colis (lecture seule)

- **Total : 0** (liste Colis sans filtre : « Total: 0 / 0 » ; tableau de bord : 0 colis ajouté).
- **Livrés : 0**, dont point relais : 0.
- Aucun colis à lister.
- Message du dashboard : « Votre boutique est temporairement activée. »

---

## 10. Synthèse

| Besoin | Possible | Comment | Limites |
|---|---|---|---|
| Vérifier le colis d'origine d'une commande | **Partiel** | `order_id` renvoyé par `GET /v3/packages`, `/v3/packages/status` et le webhook ; recherche via `filter[query]` | Pas de `filter[order_id]` documenté ; il faut stocker `tracking_code` ↔ `order_id` de ton côté. |
| Suivre un colis | **Oui** | `GET /v3/packages/status?packages[]=` + `GET /v3/packages/{id}/histories` + webhook `package.status.changed` | 60 req/min ; possible perte de webhooks, donc réconciliation par polling nécessaire. |
| Créer un échange | **Partiel** | `POST /v3/packages` + `returned_product` ; suivi via `tracking_code_exchange` et les statuts 36/39 | L'API ne documente pas de champ `is_exchange` (présent seulement dans le dashboard) ni les frais d'échange. À valider avec le support Zimou. |
| Créer un remboursement avec enlèvement | **Non** | — | Aucun endpoint. Le dashboard affiche les remboursements en lecture seule (statuts 119/121) ; mode de création inconnu. |
| Créer un enlèvement pour réparation | **Non** | — | Pas d'enlèvement chez le client sans livraison. « Pickup » = ramassage chez le vendeur. |
| Renvoyer un produit réparé | **Oui (contournement)** | Nouveau `POST /v3/packages` classique | Aucun lien natif avec le colis d'origine, sauf via ton `order_id` ou `observation`. |
| Connaître les frais | **Oui** | `POST /v3/calculate-price-package`, `GET /v3/store-delivery-types`, `GET /v3/store-stopdesks`, `GET /v3/comparators` | Frais d'échange et de remboursement non documentés. `return_price` existe mais vaut souvent `0.00` dans les exemples. |