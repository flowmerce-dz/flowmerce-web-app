# Maystro Delivery : API et intégration Flowmerce

- Date : 02/01/2027
- [DOC] = documentation officielle de l'API (`api-docs-495082732434.europe-west1.run.app/docs`)
- [CONSTATÉ] = lu sur le serveur de développement de Maystro avec un compte de démonstration vide, le 02/01/2027, en lecture seule
- [NON CONFIRMÉ] = hypothèse retenue par Flowmerce, ni documentée ni constatée
- Aucune commande, aucun échange et aucun remboursement n'a encore été créé, ni en réel ni en démonstration
- Aucun identifiant réel (clé, commande, client) dans ce document ni dans le code

## 1. Accès

| Sujet | Valeur | Source |
|---|---|---|
| URL de base | `https://orders-management.maystro-delivery.com/`, fixe dans le code, jamais saisie | [DOC] |
| Serveur de développement | `https://orders-management-dev.maystro-delivery.com/`, avec `MAYSTRO_TEST_API="true"`. Ignoré en production | [CONSTATÉ] |
| Authentification | En-tête `X-API-KEY`, clé `ak_<n° de boutique>_…` | [DOC] |
| Durée de la clé | 90 jours, puis HTTP 401. Le marchand doit en créer une autre et reconnecter Maystro | [DOC] |
| Ancien jeton | `Authorization: Token …`, obsolète, refusé avec `X-API-KEY`. Flowmerce ne l'accepte pas | [DOC] [CONSTATÉ] |
| Permissions | Choisies à la création de la clé. Une permission absente donne HTTP 403 | [DOC] |
| Quota | 300 requêtes par minute et par compte. HTTP 429, délai dans `detail` | [DOC] |
| Chemins | La barre oblique finale est obligatoire | [DOC] |
| Webhooks | Documentés, mais non signés. Non utilisés, voir §5 | [DOC] |
| Délai | 30 s par requête côté Flowmerce | — |

## 2. Endpoints utilisés

| Usage | Requête | Permission | Écrit chez Maystro ? |
|---|---|---|---|
| Commande d'origine, recherche par référence | `GET /api/orders/?display_id_or_external_id=` | `order_list` | Non |
| Relecture d'une commande | `GET /api/orders/{id}/` | `order_get` | Non |
| Suivi | `GET /api/orders/history-order/{id}/` | `order_history_get` | Non |
| Catalogue | `GET /api/stock/products/` | `product_list` | Non |
| Commune principale d'une wilaya | `GET /api/base/wilayas/` | `wilaya_list` | Non |
| Communes | `GET /api/base/communes/?wilaya=` | `commune_list` | Non |
| Stop desk d'une commune | `GET /api/base/pickup-points/` | `pickup_point_list` | Non |
| Tarifs et modes | `GET /api/base/delivery-options/?commune=` | `delivery_options_get` | Non |
| Renvoi après réparation | `POST /api/orders/` | `order_create` | Oui |
| Échange | `POST /api/create-exchange/` | `exchange_create` | Oui |
| Remboursement | `POST /api/refunds/` | `refund_create` | Oui |

La connexion vérifie les huit permissions de lecture et nomme celles qui manquent. Les trois permissions de création ne se vérifient pas sans créer : leur absence est annoncée à la première création.

Toute création est lancée par le marchand, dans la fenêtre de confirmation, après une nouvelle lecture de la commande d'origine.

## 3. Pièges de l'API

- `id` (UUID) sert dans toutes les requêtes. `display_id` est le n° de suivi lu par le client. [DOC]
- Une commande livrée ne peut être échangée ou remboursée qu'une seule fois. [DOC]
- `external_id` est facultatif, et rien n'empêche deux commandes de le partager. [DOC]
- Une création peut répondre HTTP 201 avec `success: false` (refus), ou 201 avec `code: 60` et sans n° de suivi (résultat inconnu). [DOC]
- Les erreurs 400 ont plusieurs formes : objet, tableau, textes simples, `non_field_errors`. [DOC]
- Le stop desk n'a pas d'identifiant à la création : c'est la commune qui le désigne. [DOC]
- Le statut 50 veut dire « annulée » pour une livraison, mais « produit récupéré chez le client » pour un remboursement. [DOC]
- Un compte de démonstration n'a aucun tarif de livraison : toute création y serait refusée (code 70). [CONSTATÉ] pour les tarifs, [DOC] pour le refus

## 4. Non confirmé, isolé dans le code [NON CONFIRMÉ]

| Point | Choix de Flowmerce | Où |
|---|---|---|
| Forme des réponses de la liste et du détail des commandes | Mêmes champs que la réponse d'un échange. Un champ absent donne « non vérifiée », jamais un refus | `lib/delivery/maystro/client.ts` |
| Filtre `display_id_or_external_id` | Chaque ligne reçue est comparée de nouveau. Liste trop longue, ou ligne sans n° de suivi ni référence : recherche « incomplète », jamais « aucune commande » | `lib/delivery/maystro/client.ts`, `searchMaystroOrders` |
| Échanges et remboursements présents dans `/api/orders/` | Supposé oui. Sinon, la recherche anti-doublon ne les trouverait pas, mais Maystro refuse de traiter deux fois la même commande | `lib/delivery/maystro/operations.ts`, `findExistingMaystroOperation` |
| `product_price` d'un échange | Le texte dit « ce que le client paie », l'exemple y ajoute la livraison. Flowmerce suit le texte | `lib/delivery/maystro/operations.ts` |
| Qui paie la livraison d'un remboursement | Non précisé par la documentation. Seul le montant rendu est annoncé comme pris sur le solde | `lib/delivery/maystro/operations.ts` |
| Remboursement annulé après le départ du livreur | Se lit comme « Produit récupéré ». Il n'est terminé qu'au retour chez le marchand (52) | `lib/delivery/maystro/states.ts` |
| Statut 53, « Non reçue » | Gardé dans l'historique, sans changer l'étape | `lib/delivery/maystro/states.ts` |

## 5. Règles Flowmerce

### Connexion

Un seul champ, la clé API (chiffrée). Le nom du compte affiché est « Boutique n° … », lu dans la clé : l'API ne donne pas le nom de la boutique.

### Commande d'origine

- Avec un n° de suivi : commande qui porte exactement ce `display_id`, avec ou sans le préfixe `MD-`. Un `external_id` rempli et différent du n° de commande donne une réclamation « non vérifiée », jamais un refus.
- Sans n° de suivi : recherche du n° de commande dans `external_id`, avec et sans `#`. Aucun résultat donne « non vérifiée », pas « introuvable ».
- Livrée = statut 41. Date de livraison = dernier passage à 41.
- Livrée puis revenue, statut 53 ou statut inconnu : « non vérifiée », à traiter à la main.
- Un remboursement Maystro n'est jamais une commande d'origine.

### Opérations

| Réclamation | Opération | Colis | Étape finale |
|---|---|---|---|
| Échange | `POST /api/create-exchange/` : nouveau produit remis, ancien repris | NEW | « Produit reçu » (marchand) |
| Remboursement | `POST /api/refunds/` : produit récupéré, argent rendu au client | RETURN | Retour chez le marchand (52) |
| Réparation, étape 1 | Aucun appel : le marchand fait revenir le produit | — | « Produit reçu » (marchand) |
| Réparation, étape 2 | `POST /api/orders/` | NEW | Livraison |

- Refusés avant tout appel de création : commande non livrée, déjà échangée ou remboursée, wilaya inconnue, boutique Premium (Maystro garde le stock).
- Destinataire repris de la commande d'origine. Demandé au marchand seulement si le nom, le téléphone ou l'adresse manque (cas d'un stop desk).
- Mode de la commande d'origine prérempli, modifiable. Stop desk et commune revérifiés par le serveur dans les listes de Maystro.
- Montant sous le tarif de livraison : annoncé dans la fenêtre, pas bloqué. Maystro prend la différence sur le solde, ou refuse (code 10).
- Montant rendu d'un remboursement : supérieur à 0, pris sur le solde Maystro du marchand.
- Référence `external_id` : `FLW-` + réclamation + `-ECH`, `-RMB` ou `-REN`.
- Après un échec, l'opération est cherchée sous cette référence avant d'être recréée. Résultat inconnu (délai dépassé, panne, code 60) : jamais recréée automatiquement.

### Suivi

Interrogation du parcours de chaque commande. Pas de webhook : les envois de Maystro ne sont pas signés, donc rien ne prouve qu'ils viennent de Maystro.

## 6. Statuts

Un statut est un nombre. Flowmerce l'enregistre sous le nom affiché dans l'espace Maystro du marchand.

| Statuts | Étape |
|---|---|
| 4 Créée, 5 Ramassage demandé, 11 En attente, 12 Hors stock | Créé |
| 6 En traitement, 8 En attente de transit, 9 En transit, 15 Prête pour livraison, 22 Attribuée, 31 Expédiée, 32 En alerte, 42 Reportée | En route |
| 33 Prête pour le ramassage | À retirer au stop desk |
| 41 Livrée | Livré |
| 50 Annulée | Échec |
| 10 En transit pour retour, 51 Prête pour retour | En route vers le marchand |
| 52 Retournée | Revenu chez le marchand |
| 53 Non reçue, numéro inconnu | Historisé, étape inchangée |

Remboursement seulement :

| Parcours | Étape |
|---|---|
| 15 Prête pour livraison | Créé |
| 50 après un passage du livreur (31, 32, 33 ou 42) | Récupéré chez le client |
| 50 sans passage du livreur | À vérifier dans Maystro, rien n'est conclu |
| 52 Retournée | Revenu chez le marchand, remboursement terminé |

Échange : après « Livrée », les statuts 10, 50, 51 et 52 concernent l'ancien produit. Ils sont gardés dans l'historique sans changer l'étape.

## 7. Hors périmètre

Webhooks, boutiques Premium, annulation et modification d'une commande, demande de ramassage, impression des étiquettes, suivi séparé de l'ancien produit d'un échange (`/api/exchanges/`), enlèvement d'un produit à réparer.
