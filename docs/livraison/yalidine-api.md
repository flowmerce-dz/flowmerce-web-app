# Rapport technique — API Yalidine (v1)

Source : documentation développeur Yalidine (espace fournisseur), section « Documentation de l'API » (10 pages) et section « Documentation de Webhook » (14 pages). Lue le 11/12/2026.
Tous les identifiants sont remplacés par `<API_ID>` / `<API_TOKEN>` / `<WEBHOOK_SECRET>`.

---

## 1. Généralités

### URL de base et versions
- URL de base : `https://api.yalidine.app/v1/`
- Versions : seule la `v1` apparaît. Rien n'est dit sur d'autres versions ni sur la politique de versionnage.
- Contact : developer@yalidine.com

### Authentification
Toutes les requêtes doivent porter ces deux en-têtes HTTP :
```
X-API-ID: <API_ID>
X-API-TOKEN: <API_TOKEN>
```
- Ces identifiants se génèrent dans le Developer Dashboard (menu Développement).
- La doc interdit de les exposer côté front, par exemple dans du JavaScript client.
- Toutes les requêtes sont journalisées. En cas d'abus, la doc prévoit la perte définitive de l'accès et le bannissement du compte.

Requête de test proposée par la doc :
```bash
curl "https://api.yalidine.app/v1/wilayas/" -H "X-API-ID: <API_ID>" -H "X-API-TOKEN: <API_TOKEN>"
```

### Format des requêtes et des réponses
- Les réponses sont en JSON.
- ⚠️ **Ambiguïté** : l'introduction dit « accepts form-encoded request bodies », alors que tous les exemples POST et PATCH envoient du JSON avec `Content-Type: application/json`. Il vaut mieux utiliser le JSON, comme dans les exemples.
- Masquage des données personnelles : `firstname`, `familyname`, `contact_phone`, `address`, `phone_number` et la partie téléphone de `qr_text` sont masqués dans les réponses GET et PATCH (exemple : `"M*****d"`). Le POST n'est pas concerné. La doc conseille de ne jamais réécrire sa base avec ces valeurs masquées.

### Quotas (rate limits)
| Période | Quota par défaut | En-tête renvoyé | Remise à zéro |
|---|---|---|---|
| Seconde | 5 requêtes | `x-second-quota-left` | 1 s après la première requête |
| Minute | 50 requêtes | `x-minute-quota-left` | 60 s après la première requête |
| Heure | 1000 requêtes | `x-hour-quota-left` | 1 h après la première requête |
| Jour | 10000 requêtes | `x-day-quota-left` | 24 h après la première requête |

- Chaque compteur démarre à la première requête de la période : c'est une fenêtre fixe, pas une fenêtre glissante.
- En cas de dépassement, l'API renvoie HTTP **429** « Too many requests ». Il faut attendre le nombre de secondes indiqué dans l'en-tête `Retry-After`.
- Des dépassements répétés désactivent l'accès à l'API pour une durée qui augmente à chaque dépassement.
- L'utilisation en temps réel est visible dans le Developer Dashboard.

### Environnement de test / sandbox
Non documenté. Aucune URL de sandbox et aucun mode test pour l'API.
Seuls les webhooks ont un bouton de test dans le dashboard (voir §6).

### Format des erreurs
- Seuls le code 429 et l'en-tête `Retry-After` sont documentés explicitement.
- Pour la création de colis, chaque colis a son propre résultat (`success` et `message`). Exemple : `"message": "The do_insurance parameter must be of type boolean"`.
- PATCH : la doc dit seulement « Throws an error if something is invalid ».
- Les autres codes HTTP et la structure générale du corps d'erreur ne sont pas documentés.

### Pagination
- Paramètres de requête : `page` et `page_size`, tous deux optionnels.
- `page_size` : 100 par défaut, entre 1 et 1000.
- Structure de la réponse :

| Champ | Type | Description |
|---|---|---|
| `has_more` | Boolean | Indique s'il reste des éléments après cette page |
| `total_data` | int | Nombre total d'objets correspondant à la requête |
| `data` | array | Les éléments de la page |
| `links` | array | `self`, `before`, `after` |

⚠️ **Ambiguïté** : le tableau de la doc nomme le lien suivant `after`, mais tous les exemples JSON utilisent `"next"`. Il faut gérer les deux.

### Paramètres communs aux endpoints de liste
- `fields` : liste de champs séparés par des virgules. Seuls ces champs sont renvoyés. Selon la doc, `tracking` peut être renvoyé même si on ne le demande pas.
- `order_by` : tri. ⚠️ La doc écrit parfois `orderd_by` (faute de frappe), mais tous les exemples utilisent `order_by`.
- `asc` / `desc` : paramètres sans valeur, par exemple `?order_by=date_last_status&asc`.
- Un même filtre accepte plusieurs valeurs séparées par des virgules, sauf les filtres de date.

---

## 2. Liste complète des endpoints

| Méthode | Chemin | Rôle | Paramètres principaux |
|---|---|---|---|
| GET | `/v1/parcels` | Lister les colis | `tracking`, `order_id`, `import_id`, `to_wilaya_id`, `to_commune_name`, `is_stopdesk`, `is_exchange`, `has_exchange`, `freeshipping`, `date_creation`, `date_last_status`, `payment_status`, `last_status`, `fields`, `page`, `page_size`, `order_by`, `asc`/`desc` |
| GET | `/v1/parcels/:tracking` | Lire un colis | — |
| POST | `/v1/parcels` | Créer un ou plusieurs colis | tableau d'objets colis (voir §3) |
| PATCH | `/v1/parcels/:tracking` | Modifier un colis (seulement au statut « en préparation ») | champs à modifier |
| DELETE | `/v1/parcels/:tracking` | Supprimer un colis (seulement au statut « en préparation ») | — |
| DELETE | `/v1/parcels/?tracking=a,b` | Supprimer plusieurs colis | `tracking` |
| GET | `/v1/histories` | Historique des statuts | `tracking`, `status`, `date_status`, `reason`, `fields`, `page`, `page_size`, `order_by` |
| GET | `/v1/histories/:tracking` | Historique d'un colis | — |
| GET | `/v1/centers` | Centres / stop desks | `center_id`, `commune_id`, `commune_name`, `wilaya_id`, `wilaya_name`, `fields`, `page`, `page_size`, `order_by` |
| GET | `/v1/centers/:center_id` | Un centre | — |
| GET | `/v1/communes` | Communes | `id`, `wilaya_id`, `has_stop_desk`, `is_deliverable`, `fields`, `page`, `page_size`, `order_by` |
| GET | `/v1/communes/:id` | Une commune | — |
| GET | `/v1/wilayas` | Wilayas | `id`, `name`, `fields`, `page`, `page_size`, `order_by` |
| GET | `/v1/wilayas/:id` | Une wilaya | — |
| GET | `/v1/fees/?from_wilaya_id=X&to_wilaya_id=Y` | Frais de livraison | `from_wilaya_id` et `to_wilaya_id` (tous deux obligatoires) |

Il n'existe aucun endpoint API pour les webhooks : on les gère uniquement depuis le dashboard.

---

## 3. Colis (parcels)

### 3.1 Création — `POST /v1/parcels`
- Le corps est un **tableau de colis** (« an array of an array of one or many parcels »). La création unitaire et la création en lot passent par le même endpoint : un tableau à un seul élément crée un seul colis.
- La doc ne donne pas de taille maximale de lot.

| Champ | Obligatoire | Type | Valeurs / description |
|---|---|---|---|
| `order_id` | oui | string | Unique **dans une même requête**. Sert à faire le lien commande → tracking dans la réponse. Rien n'est dit sur l'unicité d'une requête à l'autre. |
| `opening_decision` | non | string | `accept` (ouverture du colis autorisée) ou `reject` (ouverture refusée) |
| `from_wilaya_name` | oui | string | Nom de la wilaya de l'expéditeur, tel que renvoyé par `/wilayas` |
| `firstname` | oui | string | Prénom du destinataire |
| `familyname` | oui | string | Nom du destinataire |
| `contact_phone` | oui | string | Commence par 0, puis 9 chiffres pour un mobile (`0550123456`) ou 8 chiffres pour un fixe (`023456789`). Plusieurs numéros possibles, séparés par des virgules. |
| `address` | oui | string | Adresse du destinataire |
| `to_commune_name` | oui | string | Nom de la commune, tel que renvoyé par `/communes` |
| `to_wilaya_name` | oui | string | Nom de la wilaya, tel que renvoyé par `/wilayas` |
| `product_list` | oui | string | Description du contenu |
| `price` | oui | integer | Montant à encaisser auprès du destinataire, de 0 à 150000 inclus |
| `do_insurance` | oui | boolean | Si `true` : frais de 1,5 % de `declared_value`, remboursement à 100 % |
| `declared_value` | oui | integer | Valeur estimée du contenu, de 0 à 150000 |
| `length` | oui | integer | Longueur en cm, ≥ 0 |
| `width` | oui | integer | Largeur en cm, ≥ 0 |
| `height` | oui | integer | Hauteur en cm, ≥ 0 |
| `weight` | oui | integer | Poids, ≥ 0. L'unité n'est pas précisée ici ; la page Fees raisonne en kg. |
| `freeshipping` | oui | boolean | `true` = livraison payée par l'expéditeur, `false` = payée par le destinataire |
| `is_stopdesk` | oui | boolean | `true` = livraison en stop desk, `false` = livraison à domicile |
| `stopdesk_id` | conditionnel | string | Obligatoire si `is_stopdesk` vaut true. C'est l'ID du centre (endpoint `/centers`). |
| `has_exchange` | oui | boolean | Demande d'échange |
| `product_to_collect` | conditionnel | string | Obligatoire si `has_exchange` vaut true : désignation de ce qui doit être récupéré |

⚠️ **Ambiguïté** :
- `stopdesk_id` est typé `string` à la création, mais `integer` dans le PATCH et dans les réponses GET.
- La doc écrit `Price`, `Length`, `Width`, `Height` et `Weight` avec une majuscule dans ses tableaux, mais les exemples utilisent la minuscule (`price`, `length`…). Il vaut mieux suivre les exemples.

Exemple de corps de requête (tiré de la doc) :
```json
[
  {
    "order_id": "MyFirstOrder",
    "from_wilaya_name": "Batna",
    "firstname": "Brahim",
    "familyname": "Mohamed",
    "contact_phone": "0123456789,",
    "address": "Cité Kaidi",
    "to_commune_name": "Bordj El Kiffan",
    "to_wilaya_name": "Alger",
    "product_list": "Presse à café",
    "price": 3000,
    "do_insurance": true,
    "declared_value": 3500,
    "height": 10, "width": 20, "length": 30, "weight": 6,
    "freeshipping": true,
    "is_stopdesk": true,
    "stopdesk_id": 163001,
    "has_exchange": 0,
    "product_to_collect": null
  }
]
```

La réponse est un objet indexé par `order_id`. Le traitement est partiel : les colis valides sont créés même si d'autres échouent.
```json
{
  "MyFirstOrder": {
    "success": true, "order_id": "MyFirstOrder", "tracking": "yal-12345A",
    "import_id": 234, "label": "https://yalidine.app/app/bordereau.php?tracking=...&token=...",
    "labels": "https://yalidine.app/app/bordereau.php?import_id=...&token=...", "message": ""
  },
  "MySecondOrder": {
    "success": false, "order_id": "MySecondOrder", "tracking": null, "import_id": null,
    "label": null, "labels": null, "message": "The do_insurance parameter must be of type boolean"
  }
}
```

### 3.2 Lecture
- Par tracking : `GET /v1/parcels/yal-123456`, ou plusieurs à la fois avec `GET /v1/parcels/?tracking=yal-1,yal-2,yal-3`.
- **Par `order_id` : oui**, c'est un filtre documenté (`GET /v1/parcels/?order_id=...`). Comme l'unicité n'est garantie qu'à l'intérieur d'une requête, plusieurs colis peuvent porter le même `order_id`.
- Filtres disponibles : `tracking`, `order_id`, `import_id`, `to_wilaya_id`, `to_commune_name`, `is_stopdesk`, `is_exchange` (le colis est l'annexe d'un échange), `has_exchange`, `freeshipping`, `date_creation` (`YYYY-MM-DD` ou `date1,date2`), `date_last_status` (même format), `payment_status`, `last_status`.
- Tri par défaut : `date_creation` décroissant. Valeurs acceptées par `order_by` : `date_creation`, `date_last_status`, `tracking`, `order_id`, `import_id`, `to_wilaya_id`, `to_commune_id`, `last_status`.

### 3.3 Modification — `PATCH /v1/parcels/:tracking`
- Possible **seulement si le dernier statut est « en préparation »**. La doc l'écrit en minuscules ; dans la liste des statuts, la valeur est `En préparation`.
- Seuls les champs envoyés sont modifiés.
- Champs modifiables : `order_id`, `opening_decision`, `firstname`, `familyname`, `contact_phone`, `address`, `from_wilaya_name`, `to_commune_name`, `to_wilaya_name`, `product_list`, `price`, `do_insurance`, `declared_value`, `length`, `width`, `height`, `weight`, `freeshipping`, `is_stopdesk`, `stopdesk_id`, `has_exchange`, `product_to_collect`.
- Règles :
  - Si on envoie `to_wilaya_name`, alors `to_commune_name` devient obligatoire.
  - Si `has_exchange` vaut true, alors `product_to_collect` devient obligatoire.
- ⚠️ **Ambiguïté** : la doc dit que `to_commune_name` est « required when you provide the parameter to_wilaya_commune ». Ce paramètre `to_wilaya_commune` n'existe nulle part ailleurs ; il s'agit probablement de `to_wilaya_name`.
- La réponse renvoie l'objet colis, avec les données personnelles masquées.

### 3.4 Suppression
- Possible **seulement si le dernier statut est « en préparation »**.
- `DELETE /v1/parcels/yal-123456`, ou plusieurs à la fois avec `DELETE /v1/parcels/?tracking=yal-1,yal-2`.
- La réponse indique `{"tracking": "...", "deleted": true|false}` pour chaque colis. `false` peut signifier : suppression impossible, tracking mal orthographié, colis inexistant ou déjà supprimé.
- ⚠️ Le JSON d'exemple de la doc est invalide (`{ { ... } }`). La vraie structure, objet ou tableau, est donc non documentée.

### 3.5 Paiement à la livraison (COD), prix déclaré et frais
| Champ (réponse GET) | Description |
|---|---|
| `price` | Montant à encaisser auprès du destinataire, de 0 à 150000 |
| `has_recouvrement` | Indique si le colis a un paiement à la livraison |
| `declared_value` | Valeur déclarée du contenu |
| `do_insurance` | Assurance souscrite ou non |
| `delivery_fee` | Frais de livraison |
| `freeshipping` | Frais pris en charge par l'expéditeur |
| `taxe_percentage` | Pourcentage des frais COD. Formule de la doc : `COD fees = (tax_percentage * price) / 100` |
| `taxe_from` | Seuil de `price` à partir duquel `taxe_percentage` s'applique (si `price` ≥ `taxe_from`) |
| `taxe_retour` | Frais de retour du colis |
| `payment_status` | `not-ready`, `ready`, `receivable`, `payed` (le sens de chaque valeur n'est pas documenté) |
| `payment_id` | ID du bordereau de paiement auquel le colis est rattaché |

⚠️ **Incohérence** : sur la page Parcels, les frais COD se calculent sur `price`. Sur la page Fees, `cod_percentage` et `insurance_percentage` se calculent sur « the higher value between the declared value and the price ».

### 3.6 Domicile vs stop desk
- `is_stopdesk` : `false` pour une livraison à domicile, `true` pour un stop desk, avec `stopdesk_id` obligatoire dans ce cas.
- `stopdesk_id` correspond au `center_id` de l'endpoint `/centers`.
- Le terme « point relais » n'apparaît pas dans la doc.
- ⚠️ Chez Guepex, `is_stopdesk` est **absent** de la réponse réelle, alors que `stopdesk_id` y figure (voir §8). Un champ absent ne veut pas dire « livré à domicile » : seul `is_stopdesk = false` (ou 0) le dit.

### 3.7 Autres champs de la réponse GET
- `parcel_type` : `classic`, `ecommerce`, `multiseller`.
- `parcel_sub_type` : `accuse`, `exchange`, `rcc`, `rccback`, `sm`. **La signification de chaque valeur n'est pas documentée.**
- `has_receipt` : présence d'un accusé de réception.
- `return_center_code` : code du centre de retour (RC) du vendeur.
- `current_center_id/_name`, `current_wilaya_id/_name`, `current_commune_id/_name` : où se trouve le colis actuellement.
- `label`, `labels`, `pin`, `qr_text`.
- `import_id` : identifiant de l'opération de création en lot.

### 3.8 Exemple complet de réponse (doc)
```json
{
  "tracking": "yal-123456",
  "order_id": "#eadoeead",
  "firstname": "M*****d",
  "familyname": "E* A****",
  "contact_phone": "0********9",
  "address": "C*** K****",
  "is_stopdesk": 1,
  "stopdesk_id": 163001,
  "stopdesk_name": "Centre de Bordj El Kiffan",
  "from_wilaya_id": 5,
  "from_wilaya_name": "Batna",
  "to_commune_id": 1630,
  "to_commune_name": "Bordj El Kiffan",
  "to_wilaya_id": 16,
  "to_wilaya_name": "Alger",
  "product_list": "Machine à café",
  "price": 2400,
  "do_insurance": true,
  "declared_value": 5000,
  "delivery_fee": 500,
  "freeshipping": 0,
  "import_id": 233,
  "date_creation": "2020-03-25 18:44:22",
  "date_expedition": null,
  "date_last_status": "2020-03-25 18:44:22",
  "last_status": "Centre",
  "taxe_percentage": 1.5,
  "taxe_from": 10000,
  "taxe_retour": 300,
  "parcel_type": "ecommerce",
  "parcel_sub_type": null,
  "has_receipt": null,
  "length": null, "width": null, "height": null, "weight": null,
  "has_recouvrement": 1,
  "return_center_code": "RC01",
  "current_center_id": 190201,
  "current_center_name": "Centre de Aïn Arnat",
  "current_wilaya_id": 19,
  "current_wilaya_name": "Sétif",
  "current_commune_id": 1902,
  "current_commune_name": "Aïn Arnat",
  "payment_status": "not-ready",
  "payment_id": null,
  "has_exchange": 0,
  "product_to_collect": null,
  "label": "https://yalidine.app/app/bordereau.php?tracking=...",
  "pin": "1572",
  "qr_text": "16,yal-123456,1630,Store Name,6548,16,0********9"
}
```

---

## 4. Échange, retour, enlèvement

### a) Échange (livrer un nouveau produit et récupérer l'ancien)
**Possible.**
- À la création : `"has_exchange": true` avec `"product_to_collect": "<désignation de l'article à récupérer>"`.
- Après la création : le même couple de champs via PATCH, tant que le colis est `En préparation`.
- Ce que la doc en dit :
  - `product_to_collect` désigne « what to return in the annexed exchange parcel » : un **colis annexe** est donc créé pour le retour.
  - Le filtre `is_exchange` renvoie les colis annexes d'un échange ; `has_exchange` renvoie les colis porteurs d'une demande d'échange.
  - Statut d'échec dédié : `Echange échoué`. Sous-type `parcel_sub_type` : `exchange`.
- **Non documenté** :
  - le fait que la récupération se fasse lors de la même tournée que la livraison ;
  - le tracking du colis annexe et la façon de le relier au colis d'origine (aucun champ du type `parent_tracking`) ;
  - le traitement du paiement : `price` est-il encaissé normalement ?

### b) Enlèvement seul (récupérer un produit sans rien livrer)
**Non documenté.** Aucun champ ni endpoint ne permet de créer un enlèvement chez le client sans livraison. Le menu « Ramassage » du dashboard n'apparaît pas dans la doc API.

### c) Enlèvement avec remise d'argent au client (remboursement)
**Non documenté.** `price` est un montant **à encaisser** auprès du destinataire, entre 0 et 150000 : aucune valeur négative n'est prévue, et aucun champ de décaissement vers le client n'existe.

### d) Renvoi d'un produit au client après réparation
Aucun mécanisme dédié. On crée simplement un **nouveau colis standard** (`POST /v1/parcels`, `has_exchange: false`), avec `price: 0` et `freeshipping: true` si rien n'est à facturer. Rien ne permet de le relier au colis d'origine, à part un `order_id` choisi par l'expéditeur.

### e) Retour d'un colis refusé à l'expéditeur
- Le retour apparaît sous forme de **statuts du même colis** (même `tracking`), dans `last_status` et dans `/histories` : `Echèc livraison` → `Retour vers centre` → `Retourné au centre` → `Retour transfert` / `Retour groupé` → `Retour vers vendeur` → `Retourné au vendeur`. Autres variantes : `Retour à retirer` et `Retour non retiré`. L'ordre exact des statuts n'est pas documenté.
- Le motif de l'échec se trouve dans le champ `reason` de `/histories` (exemples : `Annulé par le client`, `Client incapable de payer`, `Produit erroné`).
- Frais : `taxe_retour` sur le colis, `retour_fee` dans `/fees`.
- Le champ `return_center_code` donne le centre de retour du vendeur.

---

## 5. Statuts et historique

### Liste complète des statuts (valeurs exactes, officielles)
`Pas encore expédié`, `A vérifier`, `En préparation`, `Pas encore ramassé`, `Prêt à expédier`, `En passation`, `Ramassé`, `Bloqué`, `Débloqué`, `Transfert`, `Annulé`, `Alerte résolue` ¹, `Expédié`, `Centre`, `En localisation`, `Vers Wilaya`, `En transit`, `Reçu à Wilaya`, `En attente du client`, `Prêt pour livreur`, `Sorti en livraison`, `En attente`, `En alerte`, `Switch annulé`, `Tentative échouée`, `Livré`, `Echèc livraison`, `Retour vers centre`, `Retourné au centre`, `Retour transfert`, `Retour groupé`, `Retour à retirer`, `Retour non retiré`, `Colis abandonné`, `Retour vers vendeur`, `Retourné au vendeur`, `Echange échoué`.

¹ `Alerte résolue` n'apparaît que dans la liste de `/histories`, pas dans celle de `last_status` de `/parcels`.

Recopiez les valeurs telles quelles : accents, majuscules, `A vérifier` sans accent sur le A, `Echèc` avec un accent grave.
**La signification de chaque statut n'est pas documentée** : la doc donne seulement les valeurs.

### Endpoint d'historique
`GET /v1/histories` et `GET /v1/histories/:tracking`

| Champ | Type | Description |
|---|---|---|
| `date_status` | string | Date du statut, au format `YYYY-MM-DD HH:MM:SS` |
| `tracking` | string | Identifiant du colis |
| `status` | string | Statut (liste ci-dessus) |
| `reason` | string | Motif de l'échec ou du blocage |
| `center_id` / `center_name` | int / string | Centre où le statut a été enregistré |
| `wilaya_id` / `wilaya_name` | int / string | Wilaya |
| `commune_id` / `commune_name` | int / string | Commune |

- Filtres : `tracking`, `status`, `date_status` (une date ou `date1,date2`), `reason`, `fields`, `page`, `page_size`.
- `order_by` accepte : `date_status` (valeur par défaut, en ordre décroissant), `tracking`, `status`, `reason`.
- Valeurs de `reason` en cas d'échec de livraison : `Téléphone injoignable`, `Client ne répond pas`, `Faux numéro`, `Client absent (reporté)`, `Client absent (échoué)`, `Annulé par le client`, `Commande double`, `Le client n'a pas commandé`, `Produit erroné`, `Produit manquant`, `Produit cassé ou défectueux`, `Client incapable de payer`, `Wilaya erronée`, `Commune erronée`, `Client no-show`, `Adresse non livrable`.
- Valeurs de `reason` en cas de blocage : `Document manquant`, `Produit interdit`, `Produit dangereux`, `Fausse déclaration`.

```json
{
  "date_status": "2022-12-17 01:48:09",
  "tracking": "yal-337AAS",
  "status": "Sorti en livraison",
  "reason": "",
  "center_id": 120201,
  "center_name": "Centre de Bir el Ater",
  "wilaya_id": 12,
  "wilaya_name": "Tébessa",
  "commune_id": 1202,
  "commune_name": "Bir el Ater"
}
```

### Statuts terminaux
**Non documenté.** La doc ne dit pas quels statuts sont terminaux.
Déduction **non confirmée**, d'après les libellés seulement : `Livré`, `Retourné au vendeur`, `Annulé`, `Colis abandonné`, `Echange échoué`, `Switch annulé`. À faire valider par Yalidine avant de s'en servir dans une logique métier.

---

## 6. Webhooks

**Les webhooks existent.**

### Déclaration
- Uniquement depuis le **dashboard** (Développement → Gérer les Webhooks). La doc ne prévoit aucun endpoint API pour les gérer.
- Formulaire de création : Webhook Name ; URL of reception (**HTTPS obligatoire**) ; Email (pour les alertes) ; Event types (choix multiple).
- Un webhook nouvellement créé est **désactivé** : il faut le tester, puis l'activer.

### Événements
`parcel_created`, `parcel_edited`, `parcel_deleted`, `parcel_status_updated`, `parcel_payment_updated`

### Format du payload
- Requête `POST` en JSON.
- **Un seul `type` par requête**, avec un tableau `events` qui regroupe plusieurs événements de ce type.
- Chaque événement contient `event_id` (unique, sert à dédoublonner), `occurred_at` et `data`.

```json
{
  "type": "parcel_status_updated",
  "events": [
    {
      "event_id": "GQodJcUg2yhb1HDOz4TStBjL0NfrMKmq",
      "occurred_at": "2022-04-28 00:01:26",
      "data": { "tracking": "yal-111AAA", "status": "Sorti en livraison", "reason": null }
    },
    {
      "event_id": "9ev2Et8PrSkmBWLYDnVGXjzONihoZQ4l",
      "occurred_at": "2022-04-28 12:01:26",
      "data": { "tracking": "yal-222BBB", "status": "Tentative échouée", "reason": "Client ne répond pas" }
    }
  ]
}
```

Contenu de `data` selon le type :
| Type | Champs de `data` |
|---|---|
| `parcel_created` | `order_id`, `tracking`, `label`, `import_id` |
| `parcel_edited` | `tracking`, `label` |
| `parcel_deleted` | `tracking` |
| `parcel_status_updated` | `tracking`, `status`, `reason` |
| `parcel_payment_updated` | `tracking`, `status` (`ready`, `receivable`…), `payment_id` |

⚠️ `parcel_status_updated` ne contient **ni** `order_id`, **ni** le centre, **ni** la wilaya. Il faut appeler `/histories/:tracking` pour obtenir ces informations.

### Validation de l'URL (challenge CRC)
- Yalidine envoie une requête `GET` à l'endpoint avec les paramètres `subscribe` et `crc_token`. L'endpoint doit **répondre avec la valeur de `crc_token`** et un code 2xx, en moins de 10 secondes.
- Cette validation a lieu à la création, à chaque modification, et **de temps en temps** ensuite. Si elle échoue, le webhook est désactivé.
- Ce code doit donc rester en permanence dans l'endpoint :
```php
if (isset($_GET["subscribe"], $_GET["crc_token"])) { echo $_GET["crc_token"]; exit(); }
```

### Signature
- Chaque envoi porte l'en-tête `X-YALIDINE-SIGNATURE`. En PHP, on le lit via `$_SERVER["HTTP_X_YALIDINE_SIGNATURE"]` ; la doc l'écrit aussi `X_YALIDINE_SIGNATURE`.
- Calcul : `hash_hmac("sha256", <payload brut>, <WEBHOOK_SECRET>)`, à comparer avec l'en-tête.
- Le `secret_key` se trouve dans le dashboard, où l'on peut aussi le régénérer.
- La vérification n'est pas obligatoire, mais la doc la recommande fortement.
- La doc ne précise pas l'encodage du hash. `hash_hmac` de PHP renvoie de l'hexadécimal en minuscules.

### Politique de réessai
- L'endpoint doit répondre par un code 2xx en **moins de 10 secondes**.
- En cas d'échec, 7 tentatives au total : immédiatement, +5 min, +15 min, +1 h, +3 h, +12 h, +1 jour (environ 40 heures au total).
- Un email est envoyé après chaque échec. Après la 7ᵉ tentative, le webhook est **désactivé automatiquement**.
- Si on désactive le webhook, les événements en file continuent de suivre la politique de réessai. Si on le réactive avant qu'ils soient purgés, ils sont livrés.

### Bonnes pratiques indiquées par la doc
- Stocker le payload dans une file et répondre 2xx immédiatement ; traiter les événements plus tard.
- Prévoir des doublons : dédoublonner sur `event_id`.
- **Aucun ordre de livraison n'est garanti** : trier sur `occurred_at`.
- De nouveaux champs peuvent apparaître sans préavis.
- Les logs sont conservés 48 h et sont supprimés avec le webhook. Les envois de test n'y figurent pas.
- Test : bouton « Send a test » dans le dashboard, pour chaque type d'événement souscrit.

### Polling
La doc présente les webhooks comme l'alternative au polling, pour économiser les quotas. **Elle ne donne aucune fréquence de polling recommandée.**

---

## 7. Référentiels

| Endpoint | Champs | Identifiants |
|---|---|---|
| `/v1/wilayas` | `id`, `name`, `zone`, `is_deliverable` | `id` numérique (ex. 16 = Alger) |
| `/v1/communes` | `id`, `name`, `wilaya_id`, `wilaya_name`, `has_stop_desk`, `is_deliverable`, `delivery_time_parcel` (jours), `delivery_time_payment` (jours) | `id` numérique (ex. 1630) |
| `/v1/centers` | `center_id`, `name`, `address`, `gps` (« longitude, latitude »), `commune_id`, `commune_name`, `wilaya_id`, `wilaya_name` | `center_id` numérique (ex. 163001), utilisé comme `stopdesk_id` |
| `/v1/fees` | voir ci-dessous | — |

⚠️ **Point important** :
- La **création** et la **modification** de colis utilisent des **noms** (`from_wilaya_name`, `to_wilaya_name`, `to_commune_name`), à prendre tels que renvoyés par les référentiels.
- Les **filtres** et les **réponses** utilisent des **IDs** (`to_wilaya_id`, `to_commune_id`).
- Prévoir une table de correspondance locale.

⚠️ La doc décrit le champ `gps` comme « longitude, latitude », mais la valeur d'exemple `27.87…,-0.29…` (Adrar) est dans l'ordre latitude, longitude.

### Frais — `GET /v1/fees/?from_wilaya_id=X&to_wilaya_id=Y`
Les deux paramètres sont obligatoires.

| Champ | Description |
|---|---|
| `from_wilaya_name` / `to_wilaya_name` | Wilayas de départ et d'arrivée |
| `zone` | Zone du trajet |
| `retour_fee` | Frais de retour pour cette zone |
| `cod_percentage` | Pourcentage des frais COD, calculé sur max(`declared_value`, `price`) |
| `insurance_percentage` | Pourcentage d'assurance, calculé sur max(`declared_value`, `price`) |
| `oversize_fee` | Frais par kg au-delà de 5 kg |
| `per_commune.{id}` | `commune_id`, `commune_name`, `express_home`, `express_desk`, `economic_home`, `economic_desk` (les deux derniers seulement si le compte y a droit, sinon `null`). Les montants incluent la taxe de la commune, mais pas le surpoids. |

Calcul du surpoids d'après la doc :
- Poids volumétrique = `width × height × length × 0.0002`.
- Poids facturable = max(poids volumétrique, poids réel en kg).
- Si le poids facturable dépasse 5 kg : surpoids = (poids facturable − 5) × `oversize_fee`, à ajouter aux frais de livraison.

---

## 8. Guepex
**Non documenté.** Guepex n'est mentionné dans aucune des 24 pages lues : pas d'URL de base, pas d'en-têtes, pas de variante d'API.

### Champs absents (constat réel du 31/12/2026)
`GET https://api.guepex.app/v1/parcels/:tracking`, colis retiré en stop desk :

| Champ | Réponse de Guepex |
|---|---|
| `stopdesk_id` | présent : `310105` (nombre) |
| `stopdesk_name` | présent : `"Agence Maraval [Guepex]"` |
| `is_stopdesk` | **absent** |
| `is_exchange` | **absent** |

- `is_stopdesk` figure pourtant dans l'exemple de réponse de la doc Yalidine (§3.8).
- `is_exchange` n'y figure **pas** : la doc ne le cite que comme **filtre** de `GET /parcels` (§3.2). Il est donc peut-être absent aussi chez Yalidine : à vérifier.
- `parcel_sub_type` (`exchange`) serait alors le seul champ de la réponse qui distingue un colis annexe d'échange. Sa valeur réelle sur un colis annexe reste à relever.

### Ce que fait Flowmerce (Yalidine et Guepex)
- **Échange et renvoi : toujours en stop desk**, même si le colis d'origine a été livré à domicile. Le marchand choisit le bureau.
- **Liste** : `GET /centers?wilaya_id=<to_wilaya_id du colis d'origine>`, toutes les pages. Un centre d'une autre wilaya est écarté.
- **Présélection** : le `stopdesk_id` du colis d'origine s'il est dans la liste, sauf si `is_stopdesk` vaut explicitement `false`.
- **Création** : la liste est relue et le bureau revérifié. `stopdesk_id`, `to_wilaya_name`, `to_commune_name` et `address` viennent du bureau choisi. Aucun bureau, ou liste indisponible : rien n'est créé.
- **Frais estimés** : `GET /fees/`, tarif `express_desk` de la commune du bureau, plus le surpoids au-delà de 5 kg. Indicatifs : la doc ne dit pas si un échange coûte plus cher. Tarif illisible : « estimation indisponible », sans bloquer. Ils ne préremplissent jamais `price` : avec `freeshipping: false`, le transporteur les facture déjà au destinataire.
- **Livraison gratuite (`freeshipping: true`)** : refusée par Guepex si le solde du compte ne couvre pas les frais (« Vous ne pouvez pas utiliser la livraison gratuite… », vu le 31/12/2026).
- **Message au client** (e-mail, Telegram) : le bureau est relu sur le colis créé (`GET /parcels/:tracking`, puis `GET /centers?center_id=`). Illisible : le message invite à le demander à la boutique.
- **Dimensions ou poids absents ou à 0** sur le colis d'origine : `YALIDINE_DEFAULT_PARCEL_DIMENSIONS_CM` (30x20x10 par défaut) et `YALIDINE_DEFAULT_PARCEL_WEIGHT_KG` (1 par défaut).

---

## 9. Synthèse pour une intégration retours e-commerce

| Besoin | Possible | Comment (endpoint + champs) | Limites |
|---|---|---|---|
| Vérifier le colis d'origine d'une commande | Oui | `GET /v1/parcels/?order_id=<id>`, ou `GET /v1/parcels/:tracking` ; historique via `GET /v1/histories/:tracking` | Données personnelles masquées en GET. `order_id` non garanti unique d'une requête à l'autre. |
| Suivre un colis en temps réel | Oui | Webhook `parcel_status_updated` ; en secours, polling de `/histories` | Payload limité à `tracking`, `status`, `reason`. Pas d'ordre garanti. Validation CRC permanente. 10000 requêtes/jour en polling. |
| Créer un échange | Oui | `POST /v1/parcels` avec `has_exchange: true` et `product_to_collect` | Lien colis annexe ↔ colis d'origine non documenté. |
| Créer un remboursement avec enlèvement | Non | — | `price` va de 0 à 150000 (encaissement uniquement). |
| Créer un enlèvement pour réparation | Non (pas documenté) | — | Aucun enlèvement seul via l'API. |
| Renvoyer un produit réparé | Oui | Nouveau `POST /v1/parcels` (`price: 0`, `freeshipping: true`) | Aucun lien natif avec le colis d'origine. |
| Connaître les frais | Oui | `GET /v1/fees/` ; sur un colis : `delivery_fee`, `taxe_percentage`, `taxe_from`, `taxe_retour` | Formules COD incohérentes entre Parcels et Fees. |

### Questions à poser à Yalidine (developer@yalidine.com)
1. Comment obtenir le tracking du colis annexe d'un échange et le relier au colis d'origine ? Quels sont les champs et les statuts de ce colis annexe ?
2. Peut-on créer, via l'API, un enlèvement seul chez le client, avec ou sans remise d'argent ?
3. Que signifient les valeurs `rcc`, `rccback`, `sm` et `accuse` de `parcel_sub_type` ?
4. Quels statuts sont terminaux ?
5. Existe-t-il une sandbox ?
6. L'API est-elle la même pour Guepex ?
