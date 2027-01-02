# Tests avec les vraies API, à faire maintenant (sans colis livré)

Module Livraison, branche `feature/livraison`.

## Ce qu'on peut tester sans colis livré, et ce qu'on ne peut pas

Flowmerce ne propose une opération (échange, remboursement, réparation) que pour une réclamation dont le colis d'origine a été retrouvé **et livré**. Sans colis livré, aucune création n'est possible par le parcours normal.

Sans colis, on peut quand même tester :
- la **connexion** de chaque compte, avec les bons et les mauvais identifiants ;
- la **vérification d'une réclamation** contre l'API réelle, avec un n° qui n'existe pas ;
- les **lectures directes** (`curl`) dont dépend la protection contre les doublons ;
- le **webhook ZR Express** : activation, puis événement de test ;
- l'**isolation entre marchands** ;
- les **créations sur Ecotrack DEMO** (section 5), si Ecotrack te donne un accès démo : c'est le seul moyen de tester une création sans colis livré ni facturation.

Le reste attend un colis livré : liste en section 7.

---

## 1. Préparation (environ 15 minutes, aucun colis)

1. **Base de test vide.** N'utilise pas `.env.local` tel quel : il pointe sur une copie de la prod. Crée une base séparée (par exemple une branche Neon), mets son URL dans `DATABASE_URL`, puis :
   ```bash
   npx prisma migrate deploy
   ```
   Vérifie que l'hôte affiché par Prisma est bien celui de la base de test.
2. **Variables** dans ton fichier d'environnement de test :

   | Variable | Valeur |
   |---|---|
   | `INTEGRATION_ENCRYPTION_KEY` | 32 octets en base64, nouvelle clé |
   | `CUSTOMER_NOTIFICATIONS_ENABLED` | `false` |
   | `CRON_SECRET` | une valeur au hasard |
   | `PUBLIC_WEBHOOK_BASE_URL` | URL HTTPS d'un tunnel vers `localhost:3000` (ZR seulement) |

3. `npm run dev`, puis crée un marchand de test.
4. **Identifiants dans le terminal sans les écrire en clair** (rien dans l'historique du shell) :
   ```bash
   read -s ZR_KEY && export ZR_KEY        # répéter pour chaque variable utilisée plus bas
   ```

---

## 2. Aujourd'hui en premier : questions écrites aux transporteurs

Les réponses prennent du temps, donc envoie-les avant de commencer. Ce sont des hypothèses du code que seul le transporteur peut confirmer.

| Transporteur | Question | Pourquoi |
|---|---|---|
| Chaque société Ecotrack utilisée | Quel est l'hôte exact de votre API Ecotrack ? | Ne jamais envoyer un vrai token à un mauvais hôte. La liste du code vient d'une source non officielle. |
| Ecotrack | Que fait `create/order` avec `type: 3` (PICKUP) : un enlèvement chez le client vers le marchand ? | Remboursement et récupération reposent dessus. |
| Ecotrack | Dans quel ordre `get/orders` renvoie-t-il les commandes ? | La recherche anti-doublon ne lit que 10 pages. |
| Ecotrack | Longueur maximale du champ `reference` ? | Le code envoie environ 33 caractères. |
| ZR Express | Le champ `externalId` est-il conservé sur les colis créés par `/parcels/exchange` et `/parcels/refund`, y compris le colis retour ? | Toute la protection contre les doublons ZR en dépend. |
| Yalidine et Guepex | Longueur maximale de `order_id` ? `GET /parcels?order_id=` filtre-t-il de façon exacte ? | Référence d'environ 33 caractères et recherche anti-doublon. |
| Yalidine et Guepex | État final d'un colis retour d'échange revenu chez le marchand : « Retourné au vendeur » ou « Livré » ? | Sinon l'échange reste « en cours » pour toujours. |
| NOEST | `create/order` refuse-t-il une `reference` déjà utilisée ? | Si oui, une relance après un délai dépassé devient sûre. |
| Zimou | Sur quels champs porte `GET /packages?filter[query]=` ? `order_id` en fait-il partie ? Longueur maximale de `order_id` ? | Recherche anti-doublon. |
| E-com Delivery | Un client peut-il rendre un colis par un enlèvement à domicile demandé par l'API ? | L'API documentée n'en a pas : remboursement et récupération à réparer restent manuels. |
| E-com Delivery | Liste complète des états logistiques ? Un colis créé avec `confirmee: 1` passe-t-il par « En Préparation » dans son historique ? | Un état inconnu est gardé sans changer l'étape. |
| Maystro | Quels champs renvoient `GET /api/orders/` et `GET /api/orders/{id}/` ? `display_id_or_external_id` cherche-t-il la valeur exacte ? Les échanges et les remboursements y figurent-ils ? | Vérification de la commande d'origine et recherche anti-doublon : ces réponses ne sont pas documentées. |
| Maystro | Dans un échange, `product_price` est-il tout ce que le client paie, ou la livraison s'y ajoute-t-elle ? Qui paie la livraison d'un remboursement ? | Le texte et l'exemple de la documentation ne disent pas la même chose. |
| Maystro | Que veut dire le statut 53 ? Comment reconnaître un remboursement annulé d'un produit récupéré (statut 50 dans les deux cas) ? | Flowmerce ne conclut rien sans passage du livreur. |
| MDM Express | Formats exacts des requêtes d'échange, de remboursement et de création de colis, et format du téléphone (le code envoie `0XXXXXXXXX`). | Ces formats sont marqués « non confirmé » dans le code, et MDM ne permet aucune annulation. |

---

## 3. Tests dans l'application (aucun colis)

À faire pour **chaque** transporteur dont tu as un compte. Dashboard → **Intégration livraison**.

### 3.1 Connexion

| # | Étapes | Attendu |
|---|---|---|
| C1 | Saisir les bons identifiants. | Intégration active ; identifiants affichés masqués (4 derniers caractères). |
| C2 | Saisir un identifiant faux. | Refus clair ; rien d'enregistré. |
| C3 | Déconnecter, puis reconnecter. | Fonctionne ; aucune erreur. |
| C4 | Plus de 5 tentatives en 15 minutes. | Refus temporaire (limite anti-abus). |

Cas propres à chaque transporteur, à ajouter à C2 :
- **ZR Express** : bonne clé mais mauvais tenant. Attendu : refus (« tenant » ne correspond pas).
- **Ecotrack** : token d'une société saisi sur une autre société. Attendu : refus.
- **MDM** : bonne clé mais mauvais ID de boutique. Attendu : refus.
- **E-com Delivery** : bonne KEY mais ancien Token (régénéré depuis). Attendu : refus.
- **Maystro** : ancien jeton de boutique à la place de la clé. Attendu : refus dès la saisie (la clé commence par `ak_`).
- **Maystro** : clé sans la permission d'historique. Attendu : refus qui nomme `order_history_get`.
- **NOEST** : bon token mais mauvais `user_guid`. Attendu : **accepté**. C'est une limite connue : aucune lecture NOEST ne vérifie le GUID, l'erreur n'apparaîtra qu'à la première création. À noter.

### 3.2 Vérification d'une réclamation sans colis

| # | Étapes | Attendu |
|---|---|---|
| V1 | Sur le portail `/r/<slug>` du marchand de test, déposer une réclamation avec un n° de commande et un n° de suivi **qui n'existent pas**. | Réclamation créée, colis « introuvable » (`PARCEL_NOT_FOUND`). **Pas** « non vérifié » (`UNVERIFIED`) : cela voudrait dire une erreur d'API ou une clé refusée. |
| V2 | Pendant V1, regarder les journaux du serveur. | Aucun token ni téléphone en clair. |
| V3 | Facultatif, si tu as un colis **en cours** (pas livré) : déposer une réclamation avec son n° de suivi. | Dépôt refusé : « colis pas encore livré » ; rien n'est créé. |

Vérification en base :
```sql
select "provider", "verificationStatus", "externalParcelId", "verifiedAt"
from "ClaimShipment" order by "createdAt" desc limit 5;
```

### 3.3 Webhook ZR Express

| # | Étapes | Attendu |
|---|---|---|
| W1 | Tunnel actif, `PUBLIC_WEBHOOK_BASE_URL` renseigné, bouton « Activer le suivi ». | Endpoint visible dans le dashboard ZR ; statut du webhook `ACTIVE` dans Flowmerce. |
| W2 | Si le dashboard ZR (ou le portail Svix) permet d'envoyer un **événement de test** : l'envoyer. | Réponse **200** : la signature est acceptée avec le vrai secret. Le colis étant inconnu, rien n'est écrit. Une réponse 401 avec un journal `delivery.webhook_rejected` signale un problème de signature ou d'intégration. |
| W3 | Renvoyer le même événement. | 200 de nouveau, sans effet. |
| W4 | Désactiver, puis réactiver le suivi. | L'ancien endpoint est supprimé chez ZR et un nouveau est créé. |

### 3.4 Isolation entre marchands

| # | Étapes | Attendu |
|---|---|---|
| I1 | Créer un 2e marchand de test. Avec son compte, ouvrir l'URL d'une réclamation V1 du 1er marchand. | Page introuvable (404). |
| I2 | Le 2e marchand connecte le même transporteur avec d'autres identifiants. | Chaque marchand ne voit que sa propre intégration. |

### 3.5 Identifiants révoqués

| # | Étapes | Attendu |
|---|---|---|
| R1 | Révoquer la clé chez le transporteur, puis refaire V1. | Colis « non vérifié » ; intégration marquée « à reconnecter ». |

---

## 4. Lectures directes avec `curl` (aucun colis, aucun effet)

Ces appels reprennent exactement ce que fait le code. Tous sont en lecture seule.

### ZR Express
```bash
# Connexion : ton tenant doit figurer dans "memberships"
curl -s https://api.zrexpress.app/api/v1/users/profile -H "X-Api-Key: $ZR_KEY"

# Recherche anti-doublon par externalId, sur une valeur qui n'existe pas
curl -s -X POST https://api.zrexpress.app/api/v1/parcels/search \
  -H "X-Api-Key: $ZR_KEY" -H "X-Tenant: $ZR_TENANT" -H "Content-Type: application/json" \
  -d '{"advancedFilter":{"field":"externalId","operator":"eq","value":"FLW-TEST-INEXISTANT"},"pageSize":10,"pageNumber":1}'
```
**Attendu :** `totalCount: 0`. Si le compte contient des colis et que la réponse en renvoie, le filtre est ignoré : c'est **bloquant**, à remonter.

### Yalidine (Guepex : remplacer l'hôte par `https://api.guepex.app/v1/`)
```bash
curl -s "https://api.yalidine.app/v1/wilayas" -H "X-API-ID: $YAL_ID" -H "X-API-TOKEN: $YAL_TOKEN"
curl -s "https://api.yalidine.app/v1/parcels?order_id=FLW-TEST-INEXISTANT" -H "X-API-ID: $YAL_ID" -H "X-API-TOKEN: $YAL_TOKEN"
```
**Attendu :** la liste des wilayas, puis une liste de colis **vide**. Si le compte a des colis et qu'ils apparaissent, le filtre `order_id` est ignoré : **bloquant**. Si tu as un colis (même pas livré), relance avec son vrai `order_id` : il doit être le seul renvoyé.

### Zimou
```bash
curl -s https://zimou.express/api/v3/user -H "Authorization: Bearer $ZIMOU_TOKEN" -H "Accept: application/json"
curl -sg "https://zimou.express/api/v3/packages?filter[query]=FLW-TEST-INEXISTANT" \
  -H "Authorization: Bearer $ZIMOU_TOKEN" -H "Accept: application/json"
```
**Attendu :** ton compte, puis aucun colis. Si tu as un colis (même pas livré), relance avec son `order_id` : noter s'il est retrouvé, et à quelle position.

### Ecotrack (DEMO, ou une société dont l'hôte est confirmé par écrit)
```bash
ECO_HOST=mono2.ecotrack.dz   # DEMO
curl -s "https://$ECO_HOST/api/v1/validate/token?api_token=$ECO_TOKEN" -H "Authorization: Bearer $ECO_TOKEN"
curl -s "https://$ECO_HOST/api/v1/get/orders?page=1&start_date=2026-09-01&end_date=2026-12-31" -H "Authorization: Bearer $ECO_TOKEN"
curl -s "https://$ECO_HOST/api/v1/get/orders?page=2&start_date=2026-09-01&end_date=2026-12-31" -H "Authorization: Bearer $ECO_TOKEN"
```
**Attendu :** `VALID_TOKEN`, puis des pages de 40 commandes. Note l'**ordre** des dates de création (croissant, décroissant, sans ordre), et la présence de `next_page_url` ou `last_page`.

### NOEST
```bash
curl -s https://app.noest-dz.com/api/public/fees  -H "Authorization: Bearer $NOEST_TOKEN" -H "Accept: application/json"
curl -s https://app.noest-dz.com/api/public/desks -H "Authorization: Bearer $NOEST_TOKEN" -H "Accept: application/json"
```
**Attendu :** un objet `tarifs`, puis des bureaux identifiés par des codes au format `01A`.

### MDM Express
```bash
curl -s -X POST https://api.mdm.express/api/stores/search \
  -H "x-api-key: $MDM_KEY" -H "Content-Type: application/json" -H "Accept: application/json" \
  -d '{"pagination":{"page":1,"perPage":50}}'
```
**Attendu :** un champ `list` qui contient ta boutique, dont le `trackingId` est ton ID de boutique.

### E-com Delivery
```bash
curl -s https://ecom-dz.com/api_v2/test   -H "X-API-Key: $ECOM_KEY" -H "X-API-Token: $ECOM_TOKEN"
curl -s https://ecom-dz.com/api_v2/tarifs -H "X-API-Key: $ECOM_KEY" -H "X-API-Token: $ECOM_TOKEN"
curl -s "https://ecom-dz.com/api_v2/stopdesks?id_wilaya=16" -H "X-API-Key: $ECOM_KEY" -H "X-API-Token: $ECOM_TOKEN"
```
**Attendu :** le nom du compte avec `stock` et `colis_0da`, puis les tarifs par wilaya, puis des bureaux identifiés par `code_stopdesk` (`16B`). Note `stock` (`true` : aucune création automatique) et `colis_0da` (`false` : montant minimum à encaisser).

### Maystro Delivery
```bash
MAY=https://orders-management.maystro-delivery.com   # compte de démonstration : orders-management-dev
curl -s "$MAY/api/orders/?page_size=1"                     -H "X-API-KEY: $MAYSTRO_KEY"
curl -s "$MAY/api/orders/?display_id_or_external_id=TEST-INTROUVABLE-001" -H "X-API-KEY: $MAYSTRO_KEY"
curl -s "$MAY/api/base/delivery-options/?commune=554"      -H "X-API-KEY: $MAYSTRO_KEY"
```
**Attendu :** une liste `{ count, next, previous, results }` dont tu notes les champs, puis une liste **vide** (sinon le filtre est ignoré), puis les tarifs `home` et `stopdesk` d'Alger Centre. Une liste de tarifs vide veut dire que Maystro n'a pas encore réglé les prix de la boutique : aucune création possible.

Après ces lectures, efface les variables : `unset ZR_KEY ZR_TENANT YAL_ID YAL_TOKEN ZIMOU_TOKEN ECO_TOKEN NOEST_TOKEN MDM_KEY ECOM_KEY ECOM_TOKEN MAYSTRO_KEY`.

---

## 5. Créations sans colis livré : Ecotrack DEMO uniquement

Ce parcours demande un accès à l'instance de démonstration d'Ecotrack (`mono2.ecotrack.dz`), qui n'apparaît dans Flowmerce que hors production. Elle ne devrait rien facturer, mais vérifie-le auprès d'Ecotrack.

L'astuce consiste à marquer à la main, **dans la base de test seulement**, le colis comme vérifié.

1. Dans le dashboard Ecotrack DEMO, créer une commande quelconque et noter son **n° de suivi**.
2. Connecter « Ecotrack DEMO » dans Flowmerce (C1).
3. Déposer une réclamation avec un n° qui n'existe pas (V1), en choisissant la résolution voulue (échange, remboursement ou réparation).
4. Rattacher la commande DEMO à la réclamation :
   ```sql
   update "ClaimShipment"
   set "verificationStatus" = 'VERIFIED',
       "externalParcelId"   = '<n° de suivi DEMO>',
       "trackingNumber"     = '<n° de suivi DEMO>',
       "deliveredAt"        = now()
   where "claimId" = '<claimId>';
   -- Si l'opération voulue n'est pas proposée, fixer la décision :
   update "Claim" set "aiDecision" = 'Exchange' where id = '<claimId>';   -- ou 'Refund', 'Repair'
   ```
5. Approuver la réclamation dans le dashboard, puis ouvrir l'opération logistique.

| # | Test | Attendu |
|---|---|---|
| D1 | Brouillon d'échange | Mode de livraison prérempli, frais estimés affichés. |
| D2 | **Créer l'échange** | Commande créée sur DEMO avec la référence `FLW-<CLAIMID>-ECH` **en entier**, puis validée. En base : `requestStatus = 'CREATED'`, un `DeliveryParcel`. |
| D3 | **Double clic** sur « Créer » (nouvelle réclamation) | Une seule commande sur DEMO, une seule opération en base. |
| D4 | Validation manuelle (option « je valide moi-même ») | Commande « À valider » sur DEMO, pas de validation automatique. |
| D5 | Remboursement (`aiDecision = 'Refund'`) | Commande de type 3, référence `…-RMB`, puis étape « Remboursement effectué » à confirmer. |
| D6 | Réparation (`aiDecision = 'Repair'`) | Type 3, référence `…-PCK`. |
| D7 | **Anti-doublon** : sur l'opération D2, faire `update "DeliveryOperation" set "requestStatus" = 'UNKNOWN' where id = '<id>';` puis rouvrir la réclamation | La commande existante est retrouvée et rattachée (`CREATED`), aucune nouvelle commande sur DEMO. |
| D8 | Suivi : `curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/delivery-polling` | Réponse sans erreur ; états de la commande DEMO lus. |

Contrôle en base après chaque test :
```sql
select id, type, "requestStatus", "logisticStatus", "externalReference", "errorMessage"
from "DeliveryOperation" where "claimId" = '<claimId>';
```

---

## 6. Récapitulatif de la session

Pour chaque transporteur dont tu as un compte :

- [ ] Questions écrites envoyées (section 2)
- [ ] C1 à C4 + cas propre au transporteur
- [ ] V1, V2 (V3 si colis en cours)
- [ ] Lectures `curl` (section 4)
- [ ] ZR : W1 à W4
- [ ] I1, I2, R1 (une seule fois, sur un transporteur)
- [ ] Ecotrack DEMO : D1 à D8 (si accès démo)

---

## 7. Plus tard : ce qui exige un colis livré

À reprendre dès que tu as **un colis réel livré** par transporteur.

| Transporteur | Colis nécessaire | Tests à faire |
|---|---|---|
| ZR Express | 1 colis livré | Échange réel, puis recherche par `externalId` qui retrouve les 2 colis. Événements webhook réels. Remboursement de **100 DA** : un seul débit. Réparation (étape manuelle « Produit reçu », puis renvoi). |
| Yalidine / Guepex | 1 colis livré **en point relais** | Échange : `order_id` accepté en entier, colis retour retrouvé. État final du colis retour. Renvoi après réparation. Refus clair pour un colis livré à domicile. |
| Ecotrack (vraie société) | 1 colis livré, hôte confirmé | Mêmes tests que D1 à D8, sur la vraie société. |
| NOEST | 1 colis livré | Échange (création puis validation). Même `reference` envoyée deux fois : refusée ? Validation en double. Remboursement. |
| Zimou | 1 colis livré | Renvoi ; échange avec `ZIMOU_EXCHANGE_ENABLED=true` ; recherche du colis créé. |
| E-com Delivery | 1 colis livré | Option « Je confirme moi-même » cochée d'abord : un échange reste « En Préparation », donc supprimable. Vérifier `id_externe`, le mode, la commune et le montant dans l'espace E-com Delivery, puis supprimer le colis. Ensuite un vrai échange confirmé : colis « BIZ » du retour, états reçus. |
| Maystro | 2 commandes livrées (une par opération : Maystro n'en accepte qu'une par commande) | D'abord sur un compte de démonstration avec des tarifs, `MAYSTRO_TEST_API="true"`. Échange : montant payé par le client, `external_id`, présence dans `GET /api/orders/`. Remboursement : montant pris sur le solde, suite des statuts 15, 31, 50, 51, 52. Puis un renvoi. |
| MDM Express | 1 colis livré, formats confirmés par écrit | Échange, remboursement, renvoi : **un seul essai chacun, jamais de relance** (aucune annulation possible). |

Règles qui restent valables ensuite :
- une création à la fois ;
- ne jamais relancer une opération « Statut incertain » sans avoir regardé chez le transporteur ;
- annuler les colis de test quand c'est possible.

---

## 8. Fiche de résultat

```
Test        : (ex. V1 Yalidine)
Date/heure  :
Transporteur / compte :
Résultat    : OK / KO / partiel
Constaté    : (réponse, écran, valeurs en base)
À remonter  :
```
