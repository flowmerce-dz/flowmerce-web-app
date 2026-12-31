# Rapport technique — Ecotrack (compte DEMO) & API publique

> Sources : dashboard `https://mono2.ecotrack.dz` (compte « DEMO », exploré en lecture seule le 2026-12-13) et documentation officielle liée depuis *Configuration API* : `https://documenter.getpostman.com/view/14517169/Tz5je15g` (collection « ECOTRACK API »).
> Aucun appel d'API n'a été effectué pour ce rapport. Aucun token n'a été affiché.
> Complété le 2026-12-31 : adresses des sociétés contrôlées sans token (§2) ; réponses réelles d'Anderson et choix de la commune (§4).

---

## 1. Le compte de test

| Question | Réponse |
|---|---|
| URL du dashboard | `https://mono2.ecotrack.dz/home` (titre des pages : « … \| DEMO - ECOTRACK », version affichée « ECOTRACK v3.13 ») |
| Sandbox officiel ? | **Non documenté.** Rien dans le dashboard ni dans la doc ne parle d'un environnement de test ou sandbox. Le compte s'appelle « DEMO », mais il tourne sur la même URL que celle affichée comme « URL de la plateforme : https://mono2.ecotrack.dz ». **À considérer comme un compte normal.** |
| Créer des colis sans expédition réelle ? | **Partiel.** Un colis créé reste en « Prêt à expédier » tant qu'il n'est pas validé (`POST /api/v1/valid/order` ou action dashboard). La doc dit qu'on peut le supprimer « tant que l'expédition n'est pas validée ». Après validation, il entre dans le circuit réel. |
| Changer le statut soi-même (livré, retourné…) ? | **Non.** Aucun endpoint ni contrôle dans le dashboard ne le permet. La page détail d'un colis (`/history/{tracking}`) est en lecture seule (colonnes ACTION / PAR / LE / DÉTAIL). L'expéditeur peut seulement : ajouter une remarque (`add/maj`), demander un retour (`ask/for/order/return`) et confirmer la réception de retours (`valid/returns`). |
| Colis existants | Compteurs du menu : Prêt à expédier **2**, En ramassage **2**, Vers Station **103**, En Station **10**, soit **117** au total d'après ces compteurs. Vers Wilaya, En preparation, En livraison, Suspendus : aucun compteur. |
| Colis livrés | **0.** Les listes « Non encaissés », « Encaissés non payés » et « Historique paiements reçus » sont vides. La page Statistiques affiche 0 partout. |
| Livrés en stop desk | **0** |
| Exemples de colis livrés | Aucun (0 colis livré) |
| Autres | Colis annulés : 0 ; Colis à supprimer : 0 ; Retours prêts : 0 ; Historique retours reçus : 0 |

Types visibles dans le dashboard :
- **Type d'opération :** `Livraison`, `Échange`, `Pick Up`, `Recouvrement`.
- **Type de préstation :** `À domicile`, `Stop Desk` (`Stop Desk (Bureau)` dans le formulaire), `City Box` (filtre seulement).

---

## 2. Accès à l'API

- **URL de base :** dans la doc, les chemins commencent par `/api/v1/…` et l'hôte est la variable Postman `{{url}}`. Pour ce compte, l'URL de la plateforme est `https://mono2.ecotrack.dz`, donc `https://mono2.ecotrack.dz/api/v1`. Une seule version documentée : **v1**.
- **Authentification :**
  - La doc dit : « Utiliser le token de l'API dans l'en-tête Autorisation autan que jeton Bearer. » → `Authorization: Bearer <API_TOKEN>`.
  - Certains endpoints montrent aussi un paramètre `api_token` (`/api/v1/validate/token`, `/api/v1/get/orders/status`).
  - **Génération du token :** dashboard → menu DEMO → *Configuration API* (`/market`) → carte « API STANDARD » (« Déjà activé ») → bouton « Voir Token ». Il existe aussi un formulaire « Demander un token API » (nom, téléphone, domaine, plateformes).
- **Vérification du token :** `GET /api/v1/validate/token?api_token=<API_TOKEN>` → `VALID_TOKEN` / `INVALID_TOKEN` / `TOKEN_NOT_ALLOWED`.
- **Quotas :**
  - Limites : 15 000 req/jour, 1 500 req/heure et 50 req/minute, « par utilisateur ou adresse IP ».
  - En-têtes : `X-RateLimit-Limit-Day`, `X-RateLimit-Remaining-Day`, `X-RateLimit-Reset-Day`, `X-RateLimit-Limit-Hour`, `X-RateLimit-Remaining-Hour`, `X-RateLimit-Reset-Hour`. L'exemple montre aussi `X-RateLimit-Limit` et `X-RateLimit-Limit-Remaining`.
  - Dépassement : **HTTP 429**, corps `{"message": "Too Many Attempts."}`, en-tête `Retry-After`.
- **Format des erreurs** (deux formes) :
  - Validation **422** : `{"message": "The given data was invalid.", "errors": {"<champ>": ["…"]}}`.
  - Erreur métier en **HTTP 200** : `{"success": false, "error": <code>, "message": "…"}`. Codes vus :
    - `10001` « Commande non modifiable »
    - `10002` « Pas de livraison pour la wilaya sélectionnée »
    - `10003` « Le retour ne peut pas etre demandé pour cette commande »
  - ⚠️ Il faut tester `success` même quand la réponse est un HTTP 200.
- **Pagination :**
  - `GET /get/orders` : paramètre `page`, 40 commandes par page selon la doc. La réponse suit le format Laravel (`current_page`, `data`, `last_page`, `next_page_url`, `per_page`, `total`…).
  - `GET /get/products/list` : objet `pagination` (`current_page`, `last_page`, `per_page`, `total`, `from`, `to`).
- **Même API pour tous les transporteurs Ecotrack (Anderson, DHD, World Express…) ?** **Non documenté.** La doc ne cite aucun transporteur. Seul indice : l'hôte est une variable `{{url}}`. En pratique, les hôtes contrôlés le 31/12/2026 répondent de la même façon (ci-dessous).

### Adresses des sociétés (contrôle du 31/12/2026)

`node scripts/check-ecotrack-hosts.ts` : un `GET /api/v1/validate/token` par hôte, sans token. Une vraie API répond `401` JSON « Unauthenticated. ». Une société inventée (`<n'importe quoi>.ecotrack.dz`) répond `404` `{"message": ""}` : cette réponse veut dire « aucune société à cette adresse ».

| Société | Adresse dans Flowmerce | Réponse | Conclusion |
|---|---|---|---|
| Anderson Delivery | `anderson-ecommerce.ecotrack.dz` | `401` | **Corrigée le 31/12/2026.** Vérifiée avec un vrai compte (`VALID_TOKEN`). L'ancienne, `anderson.ecotrack.dz`, répond `404` sur toute l'API. |
| DHD | `platform.dhd-dz.com` | `401` | **Corrigée le 31/12/2026.** L'ancienne, `dhd.ecotrack.dz`, redirige (`301`) vers celle-ci ; Flowmerce ne suit pas les redirections. À confirmer avec un vrai compte. |
| WorldExpress | `world-express.ecotrack.dz` | `401` | **Remplacée le 31/12/2026, non confirmée avec un vrai compte.** L'ancienne, `worldexpress.ecotrack.dz`, répond `404` `{"message": ""}`. |
| Les 17 autres et la démo | voir `lib/delivery/ecotrack/companies.ts` | `401` | API Ecotrack présente. Un `401` ne prouve pas que l'hôte appartient bien à la société nommée. |

**`404` à la vérification du token** : le marchand lit « L'API <société> est introuvable à l'adresse connue de Flowmerce. Contactez le support Flowmerce. »

### Sociétés retirées de la liste (31/12/2026)

À cette date, aucune des deux ne peut être connectée : la vérification du token répond `404`.

| Société (clé) | Pourquoi | Pour la remettre |
|---|---|---|
| Mono Hub (`mono_hub`) | `mono.ecotrack.dz` répond `404` `{"message": ""}` : aucune société à cette adresse. Nouvelle adresse inconnue. | 1. Obtenir l'adresse de la plateforme auprès de Mono Hub. 2. La contrôler sans token : `401` JSON attendu. 3. Connecter un vrai compte (`VALID_TOKEN`). |
| Conexlog (`conexlog`) | `app.conexlog-dz.com` est une API Ecotrack (`get/orders` et `get/wilayas` répondent `401`), mais sans `validate/token` : `404` « The route api/v1/validate/token could not be found. » | 1. Demander à Conexlog si `validate/token` peut être activé, ou adapter la vérification du token à un autre endpoint (ex. `get/wilayas`). 2. Connecter un vrai compte. 3. Vérifier aussi les autres endpoints utilisés : il en manque peut-être d'autres. |

Remettre une société : une ligne dans `lib/delivery/ecotrack/companies.ts`, avec **la même clé** qu'avant.

---

## 3. Liste complète des endpoints (21)

| Méthode | Chemin | Rôle | Paramètres principaux |
|---|---|---|---|
| GET | `/api/v1/validate/token` | Vérifier le token | `api_token` |
| GET | `/api/v1/` | Démonstration du rate limit (429) | — |
| POST | `/api/v1/create/order` | Ajouter une commande (1 par requête) | voir §4 |
| POST | `/api/v1/create/orders` | Ajouter plusieurs commandes (max 100) | body JSON `{"orders": {…}}` |
| POST | `/api/v1/update/order` | Modifier une commande (avant validation) | `tracking` + champs |
| DELETE | `/api/v1/delete/order` | Supprimer (avant validation) | `tracking` |
| POST | `/api/v1/valid/order` | Valider et expédier | `tracking`, `ask_collection` (1 = demander un ramassage, 0 = non) |
| POST | `/api/v1/valid/returns` | Confirmer la réception de retours | body JSON `{"trackings": [...]}` |
| GET | `/api/v1/get/order/label` | Étiquette PDF | `tracking` |
| POST | `/api/v1/add/maj` | Ajouter une info de suivi / remarque | `tracking`, `content` (max 255) |
| GET | `/api/v1/get/maj` | Liste des mises à jour d'un colis | `tracking` |
| POST | `/api/v1/ask/for/order/return` | Demander le retour d'un colis | `tracking` |
| GET | `/api/v1/get/tracking/info` | Historique d'une commande | `tracking` |
| GET | `/api/v1/get/trackings/info` | Historique de plusieurs commandes (max 100) | `trackings[]` |
| GET | `/api/v1/get/orders` | Commandes en process + statut | `page`, `start_date`, `end_date` (Y-m-d), `tracking` |
| GET | `/api/v1/get/orders/status` | Filtrer par statut (max 100 trackings) | `api_token`, `trackings`, `status` |
| GET | `/api/v1/get/wilayas` | Wilayas actives | — |
| GET | `/api/v1/get/desks` | Bureaux / stations | — |
| GET | `/api/v1/get/communes` | Communes livrables | `wilaya_id` (optionnel) |
| GET | `/api/v1/get/fees` | Tarifs du compte | — |
| GET | `/api/v1/get/products/list` | Produits en stock | — |

---

## 4. Colis

### Création — `POST /api/v1/create/order`

« Il n'est possible d'ajouter qu'une seule commande par requête. » Types autorisés : Livraison, Pick UP, Échange, Recouvrement.

| Champ | Type | Obligatoire | Valeurs / notes |
|---|---|---|---|
| `reference` | string ≤255 | non | Référence de la commande |
| `nom_client` | string ≤255 | **oui** | |
| `telephone` | numeric 9–10 chiffres | **oui** | |
| `telephone_2` | numeric 9–10 chiffres | non | |
| `adresse` | string ≤255 | **oui** | |
| `code_postal` | numeric | non | |
| `commune` | string ≤255 | **oui** | **nom** de la commune |
| `code_wilaya` | integer 1–58 | **oui** | |
| `montant` | numeric | **oui** | « Le montant à récolter , incluant les frais de livraison » |
| `remarque` | string ≤255 | non | |
| `produit` | string ≤255 | non | Avec stock : références séparées par des virgules (ex. `prod001,prod052`) |
| `stock` | integer | non | `0` : non, `1` : oui |
| `quantite` | — | si `stock` = 1 | quantités séparées par des virgules |
| `produit_a_recuperer` | ≤255 | non | « Produit à récuperer dans le cas d'un échange » |
| `boutique` | string ≤255 | non | |
| `type` | integer 1–4 | **oui** | `1` = Livraison, `2` = Echange, `3` = PICKUP, `4` = Recouvrement |
| `stop_desk` | integer 0–1 | non | `0` = a domicile, `1` = STOP DESK |
| `weight` | — | non | Poids |
| `fragile` | — | non | `0`, `1` |
| `gps_link` | — | non | Lien de localisation |

**Réponses :**
- Succès : `{"success": true, "tracking": "ECQFLD2103047673"}`
- Wilaya non desservie : `{"success": false, "error": 10002, "message": "Pas de livraison pour la wilaya sélectionnée"}`
- Paramètres manquants : 422 avec `errors`

**Création multiple — `POST /api/v1/create/orders` :**
- Body JSON `{"orders": {"0": {…}, "1": {…}}}`, mêmes champs, 100 commandes maximum.
- Réponse indexée par `reference` : `{"results": {"<reference>": {"success": true, "tracking": "…"} | {<erreurs>}}}`.

### Lecture

- **Par numéro de suivi : oui.**
  - `get/orders?tracking=`
  - `get/tracking/info?tracking=`
  - `get/trackings/info` (lot de 100 maximum)
  - `get/orders/status`
  - `get/maj`
- **Par référence de commande : Non documenté.** Aucun filtre `reference`. Le champ `reference` n'apparaît que dans les réponses de `get/orders`.
- **Filtres de `get/orders` :** `page`, `start_date`, `end_date` (date de création), `tracking`.
  - Par défaut : commandes « en process » des 90 derniers jours.
  - Citation : « les commandes archivés sont exclut ».
- **Champs renvoyés par `get/orders` :** `tracking`, `reference`, `client`, `phone`, `phone_2`, `adresse`, `commune`, `wilaya_id`, `montant`, `tarif_prestation`, `tarif_retour`, `type_id`, `created_at`, `payment_id`, `return_id`, `status`, `products`.
- **Champs renvoyés par `get/orders/status` :** `status`, `order_id`, `driver_phone`, `desk_phone`, `desk_commune`, `desk_map_link`, `desk_address`, `estimated_fee`, `activity[]` (`reason`, `details`, `station`, `driver`, `date`, `time`, `postponed_to`).

### Réponses réelles d'Anderson (31/12/2026) et choix de la commune

| Endpoint | Écart avec la doc |
|---|---|
| `get/orders` | Pas de champ `commune`. En plus : `commune_id` (ex. `1030`), `stop_desk` (`0`/`1`), `order_products`. |
| `get/communes?wilaya_id=31` | 26 communes `nom`, `wilaya_id`, `code_postal`, `has_stop_desk`, `is_active`. **Aucun identifiant** : `commune_id` ne peut pas être traduit en nom. |
| `get/orders/status?trackings=…` | `422`. La doc l'appelle toujours avec `status` : ce paramètre est peut-être obligatoire (non vérifié). |

Forme de `get/communes` dans la doc : une liste avec `wilaya_id`, un objet indexé (`{"0": {…}}`) sans. Flowmerce lit les deux.

Règles de Flowmerce, pour les 4 opérations :

1. `commune` renvoyée par `get/orders` : reprise telle quelle, rien n'est demandé.
2. Sinon, le marchand choisit la commune dans la fenêtre de confirmation, parmi les communes actives de la wilaya du colis. Choix obligatoire, sans présélection. En stop desk : seulement `has_stop_desk` = 1.
3. Avant la création, le serveur relit `get/communes`, revérifie le choix et envoie le `nom` exact de la liste.
4. La commune n'est jamais déduite de `commune_id` ni de l'adresse.
5. Liste indisponible ou vide : message au marchand, rien n'est créé.
6. Mode du colis d'origine : `stop_desk` de `get/orders` ; `get/orders/status` seulement s'il est absent.

### Données client masquées ?

**Non.** Les exemples de la doc renvoient en clair le nom, le téléphone et l'adresse (`get/orders`), ainsi que `recipientName` (`get/tracking/info`).

### Modification, annulation, suppression

| Action | Endpoint | Condition | Erreur |
|---|---|---|---|
| Modification | `update/order` | « après sa création et avant sa validation » | `10001` « Commande non modifiable » |
| Suppression | `delete/order` | « tant que l'expédition n'est pas validée » | `10001` |

- **Champs de `update/order` (noms différents de la création !) :** `tracking`, `reference`, `client`, `tel`, `tel2`, `adresse`, `code_postal`, `commune`, `wilaya`, `montant`, `remarque`, `product`, `boutique`, `type`, `stop_desk`, `fragile`, `gps_link`.
- **Annulation après expédition : Non documenté.** Seule `ask/for/order/return` existe, et la doc précise : « cette demande peut être ignorée par la société de livraison ». Un statut `annule` existe.

### Paiement à la livraison et frais

- `montant` = somme encaissée auprès du destinataire, frais de livraison **inclus**. Le client final paie donc la livraison via le COD, sauf si le vendeur ne l'ajoute pas au montant.
- Les frais sont déduits au reversement. Le dashboard affiche « Total des encaissements » − « Frais de service » = « Net à recouvrir ».
- Colonnes de frais dans le dashboard : Frais livraison, Frais poids, Frais en extra, Frais SMS, Frais Stockage, Commission recouvrement.
- **Dans l'API :**
  - `tarif_prestation` et `tarif_retour` par commande (`get/orders`) ;
  - `estimated_fee` (`get/orders/status`) ;
  - grille via `get/fees`.

### Domicile vs stop desk

- Champ `stop_desk` (`0`/`1`).
- `get/communes` renvoie `has_stop_desk` par commune.
- **Aucun identifiant de bureau n'est documenté à la création.** Pas de champ desk_id : le bureau semble déduit de `commune` / `code_wilaya`, mais ce n'est pas écrit explicitement.
- `get/desks` renvoie :
  - `my_desk` avec `hub_id` ;
  - `other_desks` sans ID (`name`, `code_wilaya`, `wilaya`, `commune`, `adresse`, `map`).

---

## 5. Échange, retour, enlèvement

| Cas | Possible ? | Comment |
|---|---|---|
| **a) Échange** (livrer un nouveau produit, récupérer l'ancien) | **Oui** (API + dashboard) | `type` = `2` (Echange) + `produit_a_recuperer`. Dashboard : Type d'opération « Échange ». Tarif dédié dans `get/fees` (clé `echnage`, faute de frappe dans la doc). Le suivi du produit récupéré jusqu'au vendeur n'est pas documenté. |
| **b) Enlèvement seul chez le client** | **Probablement oui** | `type` = `3` (PICKUP), « Pick Up » dans le dashboard, tarif `pickup`. La doc ne définit pas ce type et ne précise pas le sens du flux ni le `montant` attendu. |
| **c) Remboursement du client par le livreur** | **Non documenté** | Aucun champ « remboursement » ni montant négatif. Le type `4` (Recouvrement) existe, mais la doc ne le définit pas. Rien n'indique qu'il s'agit d'un paiement *au* client. |
| **d) Renvoi après réparation** | **Pas de mécanisme dédié** | Il faudrait créer une nouvelle commande `type` = `1` (ou `2`). Aucun lien avec la commande d'origine n'est documenté. |
| **e) Retour d'un colis refusé vers le vendeur** | **Oui (géré par le transporteur)** | Statuts `retour_*` et activités `return_asked` → `return_in_transit` → `Return_received`. L'expéditeur peut le demander (`POST /api/v1/ask/for/order/return`, seulement si le colis est « en livraison ») et confirmer la réception (`POST /api/v1/valid/returns`). Frais : clé `retours` dans `get/fees`. Dashboard : Retours › Chez livreur, Retours en traitement, Retours prêts, Historique retours reçus. |

---

## 6. Statuts et historique

**A. Valeurs de `status` (`get/orders`, `get/orders/status`)**, recopiées de la doc :

`prete_a_expedier`, `en_ramassage`, `en_preparation_stock`, `vers_hub`, `en_hub`, `vers_wilaya`, `en_preparation`, `en_livraison`, `suspendu`, `livre_non_encaisse`, `encaisse_non_paye`, `paiements_prets`, `paye_et_archive`, `retour_chez_livreur`, `retour_transit_entrepot`, `retour_en_traitement`, `retour_recu`, `retour_archive`, `annule`, `all` (filtre)

⚠️ Incohérence dans la doc : l'exemple de réponse de `get/orders` affiche `"status": "payé_et_archivé"` (avec accents), alors que la liste indique `paye_et_archive`.

**B. Libellés de `status` (`get/trackings/info`)** :

'Prêt à expédier', 'Prêt à préparer', 'En ramassage', 'Stock en préparation', 'Vers hub', 'En hub', 'Vers wilaya', 'En préparation', 'En livraison', 'Suspendus', 'Retours chez livreur', 'Retours en traitement', 'Retours prêts', 'Retours reçu', 'Retours à dispatcher vers stock', 'Retours en transit stock', 'Retours en stock', 'Livre non encaissé', 'Livre encaissé non payé', 'Paiement prêt', 'Paiement archivé', 'Retours archivé'

**C. Valeurs d'`activity`** (historique `get/tracking/info` et `get/trackings/info`) :

| Valeur | Signification (doc) |
|---|---|
| `order_information_received_by_carrier` | Commande enregistrée et validée par le vendeur |
| `picked` | Commande récupérée par le prestataire de livraison |
| `accepted_by_carrier` | Commande réceptionnée par le centre de tri (Hub ou Station) |
| `dispatched_to_driver` | Commande dispatchée au livreur |
| `attempt_delivery` | Tentative de livraison |
| `return_asked` | Retour initié par le centre de tri (Hub ou Station) |
| `return_in_transit` | Retour en transit |
| `Return_received` | Retour réceptionné par le vendeur |
| `livred` | Commande livrée |
| `encaissed` | Commande encaissée |
| `payed` | Paiement effectué |
| `notification_on_order` | Absent de la liste, mais présent dans l'exemple de réponse (non défini) |

- **Format de `get/tracking/info` :** `recipientName`, `shippedBy`, `originCity`, `destLocationCity`, `activity[]` (`date`, `time`, `status`, `scanLocation` optionnel).
- **Format de `get/maj` :** tableau de `remarque`, `station`, `livreur`, `created_at`, `tracking`.
- **Statuts terminaux : Non documenté.** Seul indice indirect : les commandes archivées sont exclues de `get/orders`.

---

## 7. Webhooks

- **Webhooks : Non documenté.** Aucune occurrence de « webhook » ni de « callback » dans la doc, aucun réglage dans le dashboard. La page Configuration API propose seulement « API STANDARD » et « API INTERFACE E-COMMERCE » (« Disponible », synchronisation « en temps réel » annoncée, sans détail technique).
- Signature et réessais : sans objet.
- **Méthode de suivi recommandée :** non formulée par la doc. La seule option documentée est le **polling** :
  - `get/trackings/info` ou `get/orders/status` par lots de 100 trackings ;
  - `get/orders` paginé.
  - Budget : 50 req/min, 1 500 req/h, 15 000 req/jour.

---

## 8. Référentiels

| Référentiel | Endpoint | Clés |
|---|---|---|
| Wilayas | `GET /api/v1/get/wilayas` | `wilaya_id`, `wilaya_name` (wilayas actives uniquement) |
| Communes | `GET /api/v1/get/communes` (`wilaya_id` optionnel) | `nom`, `wilaya_id`, `code_postal`, `has_stop_desk`, `is_active` |
| Stop desks / bureaux | `GET /api/v1/get/desks` | `my_desk` : `hub_id`, `hub_name`, `location` {…}, `working_hours` ; `other_desks` : `name`, `phone`, `phone2`, `code_wilaya`, `wilaya`, `commune`, `adresse`, `map` |
| Tarifs | `GET /api/v1/get/fees` | Clés `livraison`, `pickup`, `echnage`, `recouvrement`, `retours`. Chaque élément contient `wilaya_id`, `tarif`, `tarif_stopdesk`. |
| Produits (stock) | `GET /api/v1/get/products/list` | `reference`, `barcode`, `title`, `is_active`, `image`, `stock_disponible`, `stock_reserve`, `stock_phisique` |

À la création, la wilaya est passée par **code** (`code_wilaya` 1–58) et la commune par **nom** (`commune`).

**Nouvelles wilayas (59 à 69) :** la doc n'en parle pas (relue le 31/12/2026). `create/order`, `update/order` et `get/communes` y sont limités à « entre 1 et 58 », et aucun exemple ne dépasse 58. Flowmerce refuse donc une wilaya supérieure à 58.

---

## 9. Synthèse

| Besoin | Possible | Comment | Limites |
|---|---|---|---|
| Vérifier le colis d'origine d'une commande | Partiel | `get/orders?tracking=…`, `get/tracking/info` | Aucune recherche par `reference` ; il faut stocker le `tracking` de ton côté. Commandes archivées exclues de `get/orders`. Flowmerce parcourt au plus 10 pages ; s'il en reste sans correspondance, la réclamation est « non vérifiée » (`UNVERIFIED`), jamais « introuvable ». |
| Suivre un colis | Oui | `get/tracking/info`, `get/trackings/info` (100 max), `get/orders/status`, `get/maj` | Polling uniquement, pas de webhook. Rate limit 50/min. |
| Créer un échange | Oui | `create/order` avec `type=2` + `produit_a_recuperer` | Suivi du produit récupéré non documenté. |
| Créer un remboursement avec enlèvement | Non documenté | — | Aucun champ de remboursement. `type=4` (Recouvrement) n'est pas défini. À confirmer avec Ecotrack. |
| Créer un enlèvement pour réparation | Partiel | `create/order` avec `type=3` (PICKUP) | Sémantique de PICKUP non définie (sens du flux, `montant`). |
| Renvoyer un produit réparé | Oui (sans lien) | Nouvelle commande `type=1` | Aucun lien avec la commande d'origine. Passer par `reference` côté vendeur. |
| Connaître les frais | Oui | `get/fees` (grille), `tarif_prestation` / `tarif_retour` (`get/orders`), `estimated_fee` (`get/orders/status`) | Frais poids, SMS, stockage et extra visibles au dashboard, non détaillés dans l'API. |
| TESTER de bout en bout sans vrai colis | **Non** | Possible seulement : créer, modifier, lire, supprimer *avant* `valid/order` | Pas de sandbox documenté. Impossible de forcer un statut. Aucun colis livré dans ce compte. Tester livraison, retour ou encaissement exige un vrai flux transporteur ou un environnement de test fourni par Ecotrack. |