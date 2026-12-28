# NOEST Express : rapport technique API et dashboard

- Date de lecture : 15/12/2026
- [DOC] = PDF « Documentation API - NOEST Public API », v2.5, « Dernière mise à jour : Décembre 2026 » ; p. = page du PDF français
- [DASHBOARD] = app.noest-dz.com, compte vendeur
- [DÉDUCTION] = conclusion tirée des sources, non écrite par NOEST
- Aucun appel API, aucune action de création, modification ou suppression

## 0. Résultats du test réel (15/12/2026) : PRIORITAIRES sur le reste du document

Test : 4 colis créés, lus puis supprimés, sans validation. Marquage [TEST].

| Sujet | Résultat [TEST] |
|---|---|
| Token | `GET /api/public/fees` : HTTP 200. Ce endpoint ne teste pas le GUID |
| GUID | Accepté par `create/order` et `delete/order` |
| `montant: 0` | Accepté à la création pour `type_id` 1, 2 et 3 |
| Échange (`type_id: 2`) | Un seul `tracking` renvoyé à la création. Après validation : non testé |
| Pick-up (`type_id: 3`) | Création acceptée |
| `station_code` | `1A` accepté. `01A` refusé : HTTP 200, `{"success":false,"message":"Il faut choisir un code de station valide."}` (pas de code d'erreur dans la réponse) |
| `GET /desks` | Objet indexé par `01A`, `02A`... Utiliser le champ `code` (`1A`), jamais la clé. Champs : `map`, `code`, `name`, `email`, `phones` (objet), `address`, `commune`, `horaires` |
| `GET /get/communes/{id}` | Tableau : `id`, `nom`, `wilaya_id`, `code_postal`, `is_active` |
| `GET /fees` | `{"tarifs":{"return":{"16":{"tarif_id","wilaya_id","tarif":"300","tarif_stopdesk":"300"}}}}` (montants en chaîne) |
| `get/trackings/info` | Objet indexé par tracking. `montant` et `poids` en chaîne (`"0.00"`) |
| Nom, téléphone, adresse | Renvoyés en clair |
| Stop desk en lecture | `stop_desk: 1` et `commune` du bureau, mais AUCUN code de bureau |
| Téléphone du livreur | Le champ réel est `driver_phone`, pas `driver_tel` |
| `activity[]` | Contient `event_key`, `causer_key` et `content` en plus des champs de la doc |
| Fuseau | `activity[].date` (`2026-12-15 15:17:02`) est en heure d'Algérie (UTC+1). `created_at` (`2026-12-15T14:17:02.000000Z`) est en UTC |
| Suppression avant validation | `{"success":true}` |

Non testé : validation, événements de livraison, échange complet, pick-up complet, dépassement de quota, GUID invalide, tracking inconnu.

## 1. Accès à l'API

| Sujet | Constat | Source |
|---|---|---|
| Emplacement | Menu Compte > API : `https://app.noest-dz.com/user/api` (connexion requise) | [DASHBOARD] |
| PDF français | `https://assets.noest-dz.com/docs/api_documentation_v2_5.pdf` | [DASHBOARD] |
| PDF anglais | `https://assets.noest-dz.com/docs/api_documentation_en_v2_5.pdf` | [DASHBOARD] |
| Publique ? | URL du PDF français ouverte directement : `403 Forbidden`. Le PDF s'ouvre depuis le lien de la page API. Règle d'accès : Non documenté | [DASHBOARD] |
| URL de base | `https://app.noest-dz.com` (préfixe des chemins : `/api/public/`) | [DOC] p.1 |
| Version | 2.5 pour la doc. Version dans l'URL : aucune | [DOC] p.35 |
| Format | JSON | [DOC] p.1 |
| Token | En-tête `Authorization: Bearer <API_TOKEN>` | [DOC] p.1 |
| GUID | Paramètre `user_guid` = `<USER_GUID>`, dans le corps JSON des exemples | [DOC] p.1-2 |
| Emplacement des identifiants | Champs « API TOKEN » et « GUID » de la page API | [DASHBOARD] |
| Activation par le support | Token et GUID « fournis par NOEST lors de la création de votre compte ». Ils sont déjà affichés. Activation API séparée : Non documenté | [DOC] p.1, [DASHBOARD] |
| Endpoint de test dédié | Non documenté | [DOC] |
| Quota | « 60 requêtes par minute par défaut » | [DOC] p.33 |
| Code de dépassement | Non documenté | [DOC] |
| Timeout | 30 secondes par requête | [DOC] p.33 |
| Sandbox | Non documenté | [DOC] |
| Pagination | Non documenté | [DOC] |
| Support API | `api@noest-dz.com` | [DOC] p.34 |

**Tester les identifiants** [DÉDUCTION] : `GET /api/public/fees` est en lecture et renvoie la grille « personnalisée du partenaire ». Il teste le token, mais pas le GUID. Aucun endpoint de lecture documenté ne prend `user_guid`.

### Format des erreurs

**Oui, des erreurs métier arrivent en HTTP 200.** Il faut toujours tester `success`, pas seulement le code HTTP.

| Cas | Format | Source |
|---|---|---|
| Validation | HTTP 422 « avec les détails » | [DOC] p.33 |
| Token absent ou invalide | HTTP 401 `{ "error": "Unauthenticated." }` (décrit pour `update/order`) | [DOC] p.13 |
| `update/order` | Toujours HTTP 200 : `{ "success": true\|false, "message": "..." }` | [DOC] p.13 |
| Lot | `success: false` si au moins une commande échoue, avec `passed` et `failed` | [DOC] p.5, 33 |
| `delete/order` | `{ "success": false }`, sans message | [DOC] p.19 |
| `get/trackings/info` | `{ "message": "Trackings non trouvés" }`, sans `success`. Code HTTP : Non documenté | [DOC] p.26 |

**Erreurs métier de création** [DOC] p.7-8

| Code erreur | Message | HTTP |
|---|---|---|
| `account_suspended` | Compte suspendu | 422 |
| `duplicate_order` | Colis déja existant | **200** |
| `inactive_commune` | commune inexistante ou non activée | 422 |
| `zip_code` | zip_code invalide. | **200** |
| `max_amount_exceeded` | montant doit être inferieur à X | 422 |
| `stopdesk_disabled` | Module stopdesk désactivé pour cette wilaya | 422 |
| `station_expedition` | La station d'expedition n'est pas valide | **200** |
| `station_code` | Le code de wilaya est different de code de station | **200** |
| `station_code` | Aucune commune liee a la station choisie. | **200** |
| `station_code` | Il faut choisir un code de station valide. | **200** |
| `disabled_module` | Module de stockage désactivé | 422 |
| `wrong_quantities` | Le nombre des quantités saisi n'est pas identique au nombre des produits | 422 |
| `invalid_product` | Le produit avec la réference X n'existe pas ou désactivé | 422 |
| `out_of_stock` | Stock indisponible | 422 |
| `already_validated` | Commande déjà validée | 422 |

## 2. Endpoints (16)

Source : [DOC] p.1-32. `*` = requis, `(c)` = conditionnel.

| Méthode | Chemin | Rôle | Paramètres |
|---|---|---|---|
| POST | `/api/public/create/order` | Créer une commande | Voir section 3 |
| POST | `/api/public/create/orders` | Créer en masse | `user_guid`*, `orders`* (1 à 100) |
| POST | `/api/public/valid/order` | Valider une commande | `user_guid`*, `tracking`* |
| POST | `/api/public/valid/orders` | Valider en masse | `user_guid`*, `trackings`* (max 100) |
| POST | `/api/public/update/order` | Créer une demande de modification | `tracking`*, `tel`, `adresse`, `wilaya`, `commune`, `montant`, `type`, `stop_desk`, `code_station`, `retour`, `suspension`, `nouvelle_tentative` |
| POST | `/api/public/update/order/before/expedition` | Modifier directement avant expédition | `tracking`*, `reference`, `client`, `tel`, `tel2`, `adresse`, `wilaya`, `commune`, `montant`, `remarque`, `product`, `type`, `poids`, `stop_desk`, `station_code` (c) |
| POST | `/api/public/delete/order` | Supprimer une commande non validée | `user_guid`*, `tracking`* |
| POST | `/api/public/add/maj` | Ajouter une remarque | `tracking`*, `content`* (max 255) |
| POST | `/api/public/ask/new-tentative` | Demander une nouvelle tentative | `tracking`* |
| POST | `/api/public/ask/return` | Demander le retour au partenaire | `tracking`* |
| GET | `/api/public/get/order/label` | Télécharger le bordereau PDF | `tracking`* (query string) |
| POST | `/api/public/get/trackings/info` | Détails et historique de plusieurs commandes | `trackings`* (array) |
| GET | `/api/public/desks` | Liste des bureaux stop desk | Aucun |
| GET | `/api/public/fees` | Grille tarifaire du partenaire | Aucun |
| GET | `/api/public/get/communes/{wilaya_id}` | Communes livrables | `wilaya_id` facultatif (1-58) |
| GET | `/api/public/get/wilayas` | Liste des wilayas | Aucun |

## 3. Colis

### 3.1 Création : champs

Source : [DOC] p.1-2, contraintes complétées p.6-7.

| Champ | Type | Requis | Valeurs et règles |
|---|---|---|---|
| `user_guid` | string | Oui | GUID du partenaire |
| `reference` | string | Non | Min 5 caractères |
| `client` | string | Oui | Max 255 |
| `phone` | string | Oui | 9-10 chiffres |
| `phone_2` | string | Non | 9-10 chiffres |
| `adresse` | string | Oui | Max 255 |
| `wilaya_id` | integer | Conditionnel | 1-58. Requis si `zip_code` absent |
| `commune` | string | Conditionnel | Nom. Requis si `zip_code` et `stop_desk` « ne sont pas fournis » |
| `montant` | numeric | Oui | Montant de la commande |
| `remarque` | string | Non | Max 255 |
| `produit` | string | Oui | Nom ou référence, plusieurs séparés par virgule |
| `type_id` | integer | Oui | 1=Livraison, 2=Échange, 3=Pick-up |
| `poids` | numeric | Non | Min 0, limite selon le partenaire |
| `stop_desk` | integer | Oui | 0=Domicile, 1=Stop desk |
| `station_expedition` | integer | Non | Fonctionnalité à activer sur le compte |
| `station_code` | string | Conditionnel | Requis si `stop_desk=1` |
| `stock` | integer | Non | 0=Non, 1=Oui |
| `quantite` | string | Conditionnel | Quantités séparées par virgule. Requis si `stock=1` |
| `shop_name` | string | Non | Max 255 |
| `zip_code` | string | Non | Remplace `wilaya_id` et `commune` |
| `remboursement` | integer | Non | 0=Non, 1=Oui. `montant` < 0 : remboursement ; > 0 : recouvrement |

`paypart_ref` (max 255, « Référence paiement trop longue ») figure dans les erreurs p.7, mais pas dans les paramètres. Usage : Non documenté.

**Requête unitaire** (structure de la doc, données personnelles remplacées)

```json
{
  "user_guid": "<USER_GUID>",
  "reference": "REF12345",
  "client": "<NOM>",
  "phone": "<TEL>",
  "phone_2": "<TEL2>",
  "adresse": "<ADRESSE>",
  "wilaya_id": 16,
  "commune": "Bab Ezzouar",
  "montant": 3500,
  "produit": "Smartphone Samsung Galaxy",
  "type_id": 1,
  "poids": 0.5,
  "stop_desk": 0,
  "remarque": "Appeler avant livraison"
}
```

**Réponse unitaire** [DOC] p.3

```json
{
  "success": true,
  "tracking": "ECS1234567890",
  "reference": "REF001",
  "regional_hub_name": "W",
  "wilaya_rank": "16B"
}
```

**Lot** [DOC] p.4-5 : `{ "user_guid": "<USER_GUID>", "orders": [ { ...mêmes champs... } ] }`

```json
{
  "success": false,
  "passed": { "0": { "success": true, "tracking": "TRK123456789" } },
  "failed": {
    "1": {
      "reference": "Réference de la commande (si envoyée)",
      "phone": ["Le champ phone est requis."],
      "commune": ["Le champ commune sélectionné est invalide."]
    }
  }
}
```

Les clés de `passed` et `failed` sont les indices du tableau envoyé. Un lot peut réussir partiellement.

### 3.2 Validation

- Le mot « brouillon » n'est pas employé. Une commande créée reste à valider : « Après validation, la commande devient visible pour la logistique » [DOC] p.8
- Endpoints : `valid/order` et `valid/orders`
- Erreurs : `Commande introuvable`, `Commande déjà validée`, `Stock insuffisant` [DOC] p.9
- Réponse en lot : clés = trackings (`"TRK123456789": true`) [DOC] p.10
- Équivalent dashboard : page « Prêt à expédier », bouton « Expedier les colis », puis « En attente de ramassage ». La correspondance exacte n'a pas été testée [DASHBOARD]

### 3.3 Modification et suppression

| Opération | Endpoint | Condition | Effet |
|---|---|---|---|
| Modifier avant expédition | `update/order/before/expedition` | Commande pas encore expédiée | Immédiat |
| Modifier après expédition | `update/order` | En hub, Suspendu, En livraison ou Anomalie | Crée une demande à traiter |
| Supprimer | `delete/order` | Commande non validée | Suppression |

**Modifications autorisées par état** [DOC] p.12

| État | Champs autorisés |
|---|---|
| En hub | `tel`, `montant`, `type`, `stop_desk`, adresse (`commune` + `adresse` ou `code_station`), `retour`, `suspension` |
| Suspendu | `tel`, `montant`, `type`, `stop_desk`, adresse (`commune` + `adresse` ou `code_station`), `retour`, `nouvelle_tentative` |
| En livraison | `type`, `montant`, `stop_desk` |
| Anomalie | `tel`, adresse (`commune` + `adresse` ou `code_station`) |

Règles de `update/order` [DOC] p.11-16 :
- Une seule demande en attente par commande
- Wilaya non modifiable
- `type` limité à 1 ou 2, donc pas de passage en Pick-up
- `retour=1` doit être envoyé seul
- `retour`, `suspension` et `nouvelle_tentative` s'excluent entre eux
- Refus si la commande fait déjà l'objet d'une demande de remboursement
- Refus si elle est livrée, en retour ou pas encore arrivée en hub
- `type` non modifiable pour une commande créée via l'API Ecomanager

### 3.4 Lecture

| Question | Réponse | Source |
|---|---|---|
| Par numéro de suivi | Oui, `POST /api/public/get/trackings/info` | [DOC] p.23 |
| Par référence | Non documenté dans l'API. Le dashboard propose Tracking, Référence, Téléphone | [DOC], [DASHBOARD] |
| Liste filtrable par date ou statut | Non documenté dans l'API. Filtres et export dans le dashboard | [DOC], [DASHBOARD] |
| Colis archivés | Inclus dans la recherche par tracking | [DOC] p.26 |
| Référence enregistrée et renvoyée | Oui, `OrderInfo.reference` | [DOC] p.23 |
| Référence unique | Doublon refusé : `duplicate_order`, « Une commande avec cette référence existe déjà ». Portée (compte ou global) : Non documenté | [DOC] p.7 |
| Nom, téléphone, adresse | Renvoyés en clair dans les exemples : `client`, `phone`, `phone_2`, `adresse`, `recipientName`. Masquage : Non documenté | [DOC] p.23-25 |

**Champs renvoyés par tracking** [DOC] p.23-26
- `OrderInfo` : `tracking`, `reference`, `client`, `phone`, `phone_2`, `adresse`, `wilaya_id`, `commune`, `montant`, `remarque`, `produit`, `driver_name`, `driver_tel`, `type_id`, `stop_desk`, `anomalie`, `pending_modification_request`, `achat_vente`, `poids`, `created_at`
- Racine : `recipientName`, `shippedBy`, `originCity`, `destLocationCity`, `activity`, `deliveryAttempts`
- `activity[]` : `event`, `event_key`, `causer`, `badge-class`, `by`, `name`, `driver`, `fdr`, `date`
- `deliveryAttempts` : tableau vide dans les exemples. Structure : Non documenté
- **Aucun champ « statut actuel »** dans l'exemple : il faut le déduire de `activity` [DÉDUCTION]

### 3.5 Domicile et stop desk

- `stop_desk` : 0 = domicile, 1 = stop desk, avec `station_code` requis [DOC] p.2
- Format du code : wilaya + rang, par exemple `16A`, `5A`, `46A` [DOC] p.12, 17
- Liste : `GET /api/public/desks`. Champs : `code`, `name`, `address`, `map`, `phones`, `email` [DOC] p.29
- Le dashboard affiche 115 bureaux [DASHBOARD] :
  `01A 02A 02B 03A 03B 04A 04B 04C 05A 05B 05C 06A 06B 06C 07A 08A 09A 09B 09C 10A 10B 10C 11A 12A 12B 12C 13A 13B 13C 14A 14B 14C 15A 15B 15C 16A 16B 16C 16D 16E 16F 16G 16H 16I 16J 16K 16L 17A 17B 18A 18B 19A 19B 19C 19D 20A 21A 21B 21C 22A 23A 23B 24A 25A 25B 25C 26A 26B 27A 27B 28A 28B 29A 29B 30A 30B 31A 31B 31C 31D 31E 32A 33A 34A 34B 35A 35B 35C 35D 36A 37A 38A 39A 40A 41A 42A 42B 43A 43B 43C 43D 44A 44B 45A 46A 47A 48A 49A 51A 52A 53A 55A 56A 57A 58A`

### 3.6 Wilayas et communes

- Wilaya : identifiant entier 1-58. Liste : `GET /api/public/get/wilayas` (`code`, `nom`, `is_active`) [DOC] p.32
- Commune : nom en texte. Liste : `GET /api/public/get/communes/{wilaya_id}` (`nom`, `wilaya_id`, `code_postal`, `is_active`) [DOC] p.31
- Les wilayas 50 et 54 sont absentes de la page Tarifs [DASHBOARD]

### 3.7 Montant et frais

| Sujet | Constat | Source |
|---|---|---|
| Champ | `montant` | [DOC] p.2 |
| 0 accepté en type 1 ou 2 | Non documenté (requis et numérique, aucun minimum indiqué) | [DOC] |
| Type 3 | Montant forcé à 0 | [DOC] p.34 |
| Négatif | Décrit uniquement avec `remboursement=1` | [DOC] p.34 |
| Plafond | Dépend du compte. CGU : 150 000 DA. Exemple de message : `150010.00` | [DOC] p.15, [DASHBOARD] |
| Au-delà de 100 000 DA | Frais de livraison doublés (CGU art. 4) | [DASHBOARD] |
| Qui paie la livraison | Non documenté dans l'API. Import Excel : le montant « doit inclure les frais de livraison » | [DASHBOARD] |
| Livraison gratuite | Formulaire : « Livraison gratuite? » Non/Oui. Champ API équivalent : Non documenté | [DASHBOARD] |

### 3.8 Ouverture avant paiement

- Champ API : Non documenté
- Formulaire manuel : aucun champ dédié visible [DASHBOARD]
- CGU art. 9 : NOEST décline toute responsabilité si l'expéditeur autorise l'ouverture ou ne mentionne pas « ne pas ouvrir » sur le système [DASHBOARD]
- Où saisir cette mention : Non documenté

## 4. Retours et échanges

### 4.1 Types de colis

| Valeur | Libellé | Description | Source |
|---|---|---|---|
| 1 | Livraison | Livraison standard avec encaissement | [DOC] p.34 |
| 2 | Échange | Échange de produit avec le client | [DOC] p.34 |
| 3 | Pick-up | Collecte d'un colis chez le client (montant forcé à 0) | [DOC] p.34 |

Le dashboard propose les mêmes : Livraison, Échange, Pick Up.

`remboursement=1` n'est pas un type : c'est un indicateur ajouté à la commande, renvoyé dans `achat_vente`.

### 4.2 Échange

- **Possible par l'API** : `POST /api/public/create/order` avec `type_id: 2`, puis validation [DOC] p.2
- Champs propres à l'échange (produit repris, lien avec la commande d'origine) : Non documenté
- Un ou deux numéros de suivi : Non documenté. La réponse de création n'en montre qu'un
- Conversion d'une livraison en échange : `update/order` avec `type: 2`, si l'état le permet
- Événements : `echange_valide`, `echange_valid_by_hub`
- Suivi du produit repris jusqu'au marchand : Non documenté
- Frais d'échange : Non documenté
- CGU art. 9 : pas de responsabilité de NOEST en cas de manque ou de détérioration lors d'un échange [DASHBOARD]

### 4.3 Pickup chez le client

- **Possible par l'API** : `type_id: 3` à la création, puis validation [DOC] p.2, 34
- Passage en type 3 après coup : seulement avec `update/order/before/expedition`
- Événements : `pickedup`, `valid_return_pickup`, `pickup_picked_recu`, `colis_pickup_transmit_to_partner`
- Frais, délai et nombre de tentatives : Non documenté

### 4.4 Remboursement au client

- **Possible par l'API, sous condition** : `remboursement: 1` et `montant` < 0 [DOC] p.34
- « Cette fonctionnalité doit être activée pour votre compte »
- État d'activation sur ce compte : non affiché dans Paramètres ni sur la page API [DASHBOARD]
- `type_id` à utiliser : Non documenté. Le type 3 semble incompatible, car son montant est forcé à 0 [DÉDUCTION]
- Financement de la somme, plafond, frais et preuve de remise : Non documenté
- Événement « remboursement effectué » : absent de la liste des événements
- Une commande avec demande de remboursement ne peut plus recevoir de demande de modification [DOC] p.16

### 4.5 Retour d'un colis non livré

Déroulement selon les CGU [DASHBOARD] :
1. Trois tentatives de livraison
2. Colis gardé 24 heures au hub en suspens
3. Sans action du marchand : « retour payant »
4. Restitution au marchand sous 30 jours maximum
5. Récupération par le marchand sous 10 jours, puis 20 DA par colis et par jour
6. Plus aucune réclamation après 365 jours

- Frais : 300 DA à domicile et 300 DA en stop desk, dans toutes les wilayas listées [DASHBOARD]
- Par l'API : `GET /api/public/fees`, clé `return` [DOC] p.30
- Demande de retour : `POST /api/public/ask/return`, ou `update/order` avec `retour: 1` (en hub ou suspendu)
- États acceptés par `ask/return` et différence avec `retour: 1` : Non documenté
- Pages dashboard : Retours chez hub central, Retours chez station de réception, Retours préparés, Historique retours reçus
- Événements, ordre exact Non documenté : `return_asked_by_customer`, `return_asked_by_hub`, `return_dispatched_to_warehouse`, `retour_dispatched_to_partenaires`, `return_dispatched_to_partenaire`, `colis_retour_transmit_to_partner`, `livraison_echoue_recu`, `return_validated_by_partener`

### 4.6 Présent dans le dashboard, absent de l'API

- Recherche par référence ou téléphone
- Listes de colis par état, avec filtres
- Export par état (Expédiés, Livrés, Retours), dates, wilaya, type et prestation
- Paiements prêts, historique des paiements, détail des frais par colis
- Listes et historique des retours
- Historique des demandes de modification, avec motif d'annulation
- Page Retards et statistiques par wilaya
- Option « Livraison gratuite? »

## 5. Suivi et statuts

### 5.1 Liste complète des événements (39)

Source : [DOC] p.26-28. La doc parle d'« événements », pas de statuts. **Caractère terminal : Non documenté pour les 39.**

| Code (`event_key`) | Libellé | Signification | Terminal |
|---|---|---|---|
| `upload` | Uploadé sur le système | Commande créée | Non documenté |
| `customer_validation` | Validé | Commande validée par le partenaire | Non documenté |
| `validation_collect_colis` | Colis Ramassé | Colis collecté chez le partenaire | Non documenté |
| `validation_reception_admin` | Reception validé | Réception validée par l'admin | Non documenté |
| `validation_reception` | Enlevé par le livreur | Colis pris en charge par le livreur | Non documenté |
| `fdr_activated` | En livraison | Feuille de route activée | Non documenté |
| `sent_to_redispatch` | Envoyé en redispatch | En cours de réaffectation | Non documenté |
| `nouvel_tentative_asked_by_customer` | Nouvelle tentative demandée par le vendeur | Nouvelle tentative demandée | Non documenté |
| `return_asked_by_customer` | Retour demandé par le partenaire | Demande de retour | Non documenté |
| `return_asked_by_hub` | Retour En transit | Retour en cours | Non documenté |
| `retour_dispatched_to_partenaires` | Retour transmis au partenaire | Retour expédié au partenaire | Non documenté |
| `return_dispatched_to_partenaire` | Retour transmis au partenaire | Retour expédié au partenaire | Non documenté |
| `colis_retour_transmit_to_partner` | Colis retour transmis au partenaire | Retour transmis | Non documenté |
| `colis_pickup_transmit_to_partner` | Pick-UP transmis au partenaire | Pick-up transmis | Non documenté |
| `annulation_dispatch_retour` | Transmission du retour au partenaire annulée | Annulation de transmission | Non documenté |
| `cancel_return_dispatched_to_partenaire` | Annulation retour transmis | Annulation | Non documenté |
| `livraison_echoue_recu` | Retour reçu par le partenaire | Retour réceptionné | Non documenté |
| `return_validated_by_partener` | Retour validé par le partenaire | Retour confirmé | Non documenté |
| `return_redispatched_to_livraison` | Retour remis en livraison | Nouvelle tentative | Non documenté |
| `return_dispatched_to_warehouse` | Retour transmis vers entrepôt | Envoyé à l'entrepôt | Non documenté |
| `pickedup` | Pick-Up collecté | Pick-up effectué | Non documenté |
| `valid_return_pickup` | Pick-Up validé | Pick-up confirmé | Non documenté |
| `pickup_picked_recu` | Pick-Up reçu par le partenaire | Pick-up réceptionné | Non documenté |
| `colis_suspendu` | Suspendu | Commande suspendue | Non documenté |
| `livre` | Livré | Commande livrée | Non documenté |
| `livred` | Livré | Commande livrée | Non documenté |
| `verssement_admin_cust` | Montant transmis au partenaire | Paiement transmis | Non documenté |
| `verssement_admin_cust_canceled` | Versement annulé | Annulation de versement | Non documenté |
| `verssement_hub_cust_canceled` | Versement annulé | Annulation de versement | Non documenté |
| `validation_reception_cash_by_partener` | Montant reçu par le partenaire | Paiement reçu | Non documenté |
| `echange_valide` | Échange validé | Échange confirmé | Non documenté |
| `echange_valid_by_hub` | Échange validé par hub | Échange confirmé | Non documenté |
| `ask_to_delete_by_admin` | Demande de suppression | Suppression demandée par admin | Non documenté |
| `ask_to_delete_by_hub` | Demande de suppression | Suppression demandée par hub | Non documenté |
| `edited_informations` | Informations modifiées | Modification des infos | Non documenté |
| `edit_price` | Prix modifié | Montant modifié | Non documenté |
| `edit_wilaya` | Changement de wilaya | Wilaya modifiée | Non documenté |
| `extra_fee` | Surfacturation du colis | Frais supplémentaires | Non documenté |
| `mise_a_jour` | Tentative de livraison | Tentative effectuée | Non documenté |

### 5.2 Livré et encaissé

- **Livré au client** : `livre` ou `livred`, tous deux « Livré ». Différence : Non documenté. Il faut accepter les deux
- **Payé au marchand**, distinct : `verssement_admin_cust` (transmis), puis `validation_reception_cash_by_partener` (reçu)
- Un versement peut être annulé : `verssement_admin_cust_canceled`, `verssement_hub_cust_canceled`

### 5.3 Historique et dates

- Endpoint : `POST /api/public/get/trackings/info`, tableau `activity` [DOC] p.23-25
- `activity[].date` : `2024-01-15 12:45:04`, sans fuseau. Fuseau : Non documenté
- `OrderInfo.created_at` : `2024-01-15T12:45:04.000000Z`, suffixe UTC
- Dans l'exemple, les deux champs donnent la même heure. Le fuseau réel reste ambigu
- Date de livraison : pas de champ dédié. À prendre dans la `date` de l'événement `livre` ou `livred` [DÉDUCTION]
- Le dashboard a une colonne « LIVRÉ LE » [DASHBOARD]
- Plusieurs colis par requête : oui. Maximum : Non documenté. La limite de 100 ne vise que la création et la validation

### 5.4 États visibles dans le dashboard [DASHBOARD]

- Prêt à expédier
- En traitement : En ramassage, En transit
- En expédition : Vers Hub, En Hub
- En livraison
- Suspendus
- Livrés
- Finance : Non recouverts, Paiements prêts, Historique des paiements
- Retours : chez hub central, chez station de réception, préparés, historique reçus
- Anomalies : Livraison, Stop Desk
- Colis a supprimer

### 5.5 Motifs de tentative [DASHBOARD]

Filtre « Type de tentative ». Codes API correspondants : Non documenté.
- Client demande livraison à domicile
- Client absent
- Client contacté
- Client demande changement d'adresse
- Client demande de reporter la livraison
- Client demande stop-desk
- Client injoignable
- Client ne répond pas
- Client pas sérieux
- Exception (Mauvais temps)
- Exception (Région non-desservie)
- Exception (Route barrée)
- Fausse adresse
- Faux numéro
- Refusé (Commande erronées)
- Refusé (Défaut de paiement)
- Refusé (Double commande)
- Refusé (sans motif)
- Ajouter une mise à jour
- Ajouter une remarque

## 6. Webhooks

- Existence : **Non documenté**. Aucune mention dans la doc, aucun réglage sur les pages API, Paramètres, Notifications ou Profil
- Événements, URL, signature, payload, relances : Non documenté
- Seule alternative visible : notifications de l'application mobile [DASHBOARD]
- Conséquence : le suivi doit se faire par interrogation régulière de `get/trackings/info`, dans la limite de 60 requêtes par minute [DÉDUCTION]

## 7. Mon compte

Section retirée (données du compte).

## 8. Synthèse

### 8.1 Faisabilité

| Besoin | Statut | Endpoint | Réserve |
|---|---|---|---|
| Vérifier une livraison | Possible par l'API | `POST /api/public/get/trackings/info` | Tracking obligatoire, pas de recherche par référence |
| Échange | Possible par l'API | `POST /api/public/create/order`, `type_id: 2` | Suivi du produit repris non documenté |
| Remboursement | Possible par l'API si activé | `POST /api/public/create/order`, `remboursement: 1`, `montant` < 0 | Activation à demander, `type_id` et preuve non documentés |
| Pickup réparation | Possible par l'API | `POST /api/public/create/order`, `type_id: 3` | Frais non documentés |
| Renvoi après réparation | Pas de fonction dédiée. Nouvelle livraison `type_id: 1` [DÉDUCTION] | `POST /api/public/create/order` | Montant 0 non confirmé, nouvelle `reference` nécessaire |
| Suivi | Possible par l'API | `POST /api/public/get/trackings/info` | Pas de webhook documenté, interrogation régulière |

### 8.2 Contradictions

**Dans la doc**
1. `user_guid` : « Tous les endpoints » l'exigent (p.1), mais il n'est listé que pour créer, valider et supprimer
2. Après validation, la commande « ne peut plus être modifiée ou supprimée » (p.8), mais deux endpoints modifient des commandes non expédiées ou en cours
3. Le workflow (p.33) conseille `update/order` « si non validée », alors que cet endpoint refuse une commande pas encore en hub (p.12)
4. Noms de champs variables : `phone`/`tel`, `phone_2`/`tel2`, `wilaya_id`/`wilaya`, `type_id`/`type`, `produit`/`product`, `station_code`/`code_station`
5. Téléphone : 9-10 chiffres à la création, 10 à la modification
6. `type` : 1-2 dans `update/order`, 1-3 avant expédition
7. `event_key` absent du premier exemple de suivi, présent dans le second
8. Erreurs de validation : 422 en règle générale (p.33), mais 200 pour `update/order` (p.13)
9. Exemple de création : référence envoyée `REF12345`, renvoyée `REF001`
10. `paypart_ref` présent dans les erreurs, absent des paramètres
11. `code_station` décrit comme chaîne `5A`, `station_expedition` comme integer

**Entre doc et dashboard**
1. Codes bureaux : clé `01A` mais `code` `1A` dans la doc ; `01A` affiché dans le dashboard
2. Wilayas 1-58 dans la doc ; 50 et 54 absentes des tarifs
3. Téléphone : l'import Excel accepte les formats `00213…` et `+213…`, l'API demande 9-10 chiffres
4. Plafond : 150 000 DA dans les CGU, `150010.00` dans l'exemple de la doc
5. Montant : l'import Excel précise que les frais sont inclus, l'API ne le dit pas

### 8.3 Questions au support (`api@noest-dz.com`)

1. Le remboursement (`remboursement=1`) est-il activé sur notre compte ? Sinon, comment l'activer ?
2. Quel `type_id` utiliser avec un remboursement ? Qui avance la somme, avec quels frais et quel plafond ?
3. Quel événement confirme que le client a reçu son remboursement ?
4. Un échange (`type_id=2`) génère-t-il un ou deux numéros de suivi ? Comment suivre le produit repris ?
5. Quels sont les tarifs d'un échange et d'un Pick-up ?
6. `montant: 0` est-il accepté pour les types 1 et 2 ?
7. Le `montant` envoyé par l'API doit-il inclure les frais de livraison ?
8. Quelle est la différence entre `livre` et `livred` ? Quels événements sont définitifs ?
9. Quel est le fuseau horaire de `activity[].date` ?
10. Combien de trackings maximum dans `get/trackings/info` ? Que se passe-t-il si une partie est inconnue ?
11. Des webhooks existent-ils ou sont-ils prévus ?
12. Peut-on retrouver un colis par `reference`, ou lister les colis par date ou statut ?
13. Existe-t-il une sandbox ou un compte de test ?
14. Quel code HTTP est renvoyé au-delà de 60 requêtes par minute ? La limite est-elle par token ou par IP ?
15. L'unicité de `reference` est-elle par compte ? Une référence supprimée est-elle réutilisable ?
16. Comment indiquer « ne pas ouvrir » par l'API ?
17. Quelle différence entre `ask/return` et `update/order` avec `retour=1` ? Quels états sont acceptés ?
18. Faut-il envoyer `1A` ou `01A` dans `station_code` ?
19. `user_guid` est-il requis sur les endpoints où il n'est pas listé ?
20. Comment régénérer le token en cas de fuite ?

### 8.4 Limites de cette lecture

- PDF anglais : pages de création, erreurs, validation, modification avant expédition, suppression et notes finales vues au moins en partie. Le reste n'a pas été comparé
- Formulaire de création lu sans saisie : des champs conditionnels peuvent rester cachés
- Aucune recherche lancée dans l'archive des colis
- Comportement réel de l'API non testé