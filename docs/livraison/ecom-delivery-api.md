# E-com Delivery : API et intégration Flowmerce

- Date : 01/01/2027
- [DOC] = documentation officielle de l'API publique, version 2.156
- [NON CONFIRMÉ] = hypothèse retenue par Flowmerce, ni documentée ni constatée
- Aucun appel réel n'a encore été fait : tout vient de la documentation
- Aucun identifiant réel (KEY, Token, colis, client) dans ce document ni dans le code

## 1. Accès

| Sujet | Valeur | Source |
|---|---|---|
| URL de base | `https://ecom-dz.com/api_v2/`, fixe dans le code, jamais saisie | [DOC] |
| Authentification | En-têtes `X-API-Key` (KEY, fixe pour un compte) et `X-API-Token` (Token, régénérable) | [DOC] |
| Où les trouver | Espace E-com Delivery, Développement › Identifiants API | [DOC] |
| Erreurs | `{ "error": { "code", "message", "details?" } }`. Seul `code` est testé, jamais le texte | [DOC] |
| Identifiants refusés | HTTP 401, `identifiants_api_manquants` ou `api_non_autorise` | [DOC] |
| Compte bloqué | HTTP 403, `fournisseur_bloque` : plus aucune création, le reste fonctionne. La connexion reste active | [DOC] |
| Compte sans tarif | HTTP 400, `fournisseur_non_tarife` | [DOC] |
| Quotas | 50 requêtes par minute, 2 000 par heure, 20 000 par jour et par compte. HTTP 429, `quota_depasse` | [DOC] |
| Webhooks | UN SEUL par compte (`PUT /webhook`). Non utilisé, voir §5 | [DOC] |
| Environnement de test | Aucun : chaque création est un vrai colis | [DOC] |
| Délai | 30 s par requête côté Flowmerce | — |

## 2. Endpoints utilisés

| Usage | Requête | Écrit chez E-com Delivery ? |
|---|---|---|
| Connexion, réglages du compte | `GET /test` → `nom_fournisseur`, `stock`, `colis_0da` | Non |
| Tarifs | `GET /tarifs` → `wilayas[]: { wilaya, domicile, stopdesk }` | Non |
| Bureaux stop desk | `GET /stopdesks?id_wilaya=` | Non |
| Communes livrables | `GET /communes?id_wilaya=` (`livrable`) | Non |
| Colis d'origine | `GET /colis/{tracking}` | Non |
| Recherche par référence | `POST /colis/statuts` avec `id_externes` | Non |
| Suivi | `POST /colis/historique`, 40 colis au plus | Non |
| Échange, renvoi après réparation | `POST /colis`, un seul colis dans le tableau | Oui |

Toute création est lancée par le marchand, dans la fenêtre de confirmation, après une nouvelle lecture du colis d'origine.

## 3. Pièges de l'API [DOC]

- `POST /colis` répond HTTP 201 même si le colis est refusé. Seul `resultats[0].ok` compte.
- Un champ inconnu fait refuser toute la demande (422).
- `id_externe` : 20 caractères au plus, et rien n'empêche deux colis de la partager.
- En stop desk, la `commune` renvoyée est celle du bureau, pas celle du client.
- L'adresse du client n'est jamais renvoyée.
- Un colis supprimé reste lisible, à l'état « Supprimée ».
- `colis_0da: false` : `total` doit atteindre le tarif de la wilaya pour le mode choisi, même pour un échange. Un tarif à 0 veut dire aucun minimum. Refus : `total_insuffisant`, avec `details.total_minimum`.
- `/ramassage` est un passage chez le MARCHAND, pas un enlèvement chez le client.

## 4. Non confirmé, isolé dans le code [NON CONFIRMÉ]

| Point | Choix de Flowmerce | Où |
|---|---|---|
| États logistiques | Liste complète non documentée. Un libellé inconnu est gardé dans l'historique, sans changer l'étape | `lib/delivery/ecom-delivery/states.ts` |
| « En Préparation » d'un colis créé déjà confirmé | Gardé dans l'historique, ne remplace pas « En Traitement » | `lib/delivery/ecom-delivery/shipments.ts`, `ecomHistoryEntries` |
| « Récupérer » | Sens inconnu : gardé sans changer l'étape | `lib/delivery/ecom-delivery/states.ts` |
| « Retour de Dispatche », « Retour Navette » | Mouvements internes : « en route », jamais un échec | `lib/delivery/ecom-delivery/states.ts` |
| Compte avec stock | La lecture du catalogue n'est pas décrite : Flowmerce refuse de créer et le dit | `lib/delivery/ecom-delivery/operations.ts` |

## 5. Règles Flowmerce

### Connexion

KEY et Token (chiffrés), plus une case « Je confirme moi-même dans E-com Delivery », décochée par défaut. Cochée : les colis restent « En Préparation », encore modifiables et supprimables. Décochée : ils sont créés déjà confirmés (`confirmee: 1`).

### Colis d'origine

- Avec un n° de suivi : colis lu directement. Une `id_externe` remplie et différente du n° de commande donne une réclamation « non vérifiée », jamais un refus.
- Sans n° de suivi : recherche du n° de commande dans `id_externe`. Aucun résultat donne « non vérifiée », pas « introuvable », car `id_externe` est facultative.
- Livré = « Livrée », « Encaisser » ou « Recouvert ». Date de livraison = dernière étape « Livrée ».
- Livré puis annulé, ou colis « BIZ » : « non vérifiée », à traiter à la main.

### Opérations

| Réclamation | Opération | Colis | Étape finale |
|---|---|---|---|
| Échange | `POST /colis`, `echange: 1` | NEW | « Produit reçu » (marchand) |
| Remboursement | Aucun appel : le marchand rembourse lui-même | — | « Remboursement effectué » (marchand) |
| Réparation, étape 1 | Aucun appel : le marchand fait revenir le produit | — | « Produit reçu » (marchand) |
| Réparation, étape 2 | `POST /colis`, `echange: 0` | NEW | Livraison |

- Mode du colis d'origine prérempli, modifiable. Bureau et commune revérifiés par le serveur dans les listes d'E-com Delivery.
- Adresse saisie par le marchand, à domicile seulement. Commune demandée seulement à domicile, quand le colis d'origine était en stop desk.
- `total` = tout ce que le client paie. E-com Delivery n'ajoute rien.
- Référence `id_externe` : `FLW-` + 12 caractères tirés de la réclamation + `-ECH` ou `-REN`. La référence lisible est dans `note_fournisseur`.
- Après un échec, l'opération est cherchée sous cette référence avant d'être recréée. Les colis « BIZ » et supprimés sont ignorés.

### Suivi

Interrogation par lots de 40. Pas de webhook : un compte n'en a qu'un, et l'enregistrer effacerait celui que le marchand utilise peut-être déjà pour sa boutique.

## 6. Statuts

E-com Delivery décrit un colis par deux champs, `situation` (commercial) et `etat_logistique` (physique). L'historique mélange les deux. Flowmerce lit la situation, puis l'état logistique si la situation ne dit rien. « Supprimée » l'emporte toujours.

| Libellés | Étape |
|---|---|
| En Préparation, En Traitement, Attend Confirmation, Commande Confirmée, Commande Reporté, Commande A Relancé | Créé |
| Au Bureau, Dispatcher, Sortir en livraison, En Livraison, Ne Réponde pas #1 à #3, En attente du client, Reporté (et commune ou wilaya erronée), Retour de Dispatche, Retour Navette | En route |
| Livrée, Encaisser, Recouvert | Livré |
| Annuler, Annuler x3 | Échec, en retour |
| Commande Annuler, Supprimée | Échec |
| EnCours, appels et messages, Récupérer, BIZ, libellé inconnu | Historisé, étape inchangée |

## 7. Hors périmètre

Webhook, comptes avec stock, modification et suppression d'un colis, impression des étiquettes, enlèvement chez le client.
