# Audit technique du module Livraison (commit `2e15e40`)

## 1. Résumé exécutif

**Verdict : READY WITH CONDITIONS.** Le module est bien conçu, mais trois défauts sérieux interdisent la fusion dans `main` tant qu'ils ne sont pas corrigés : un suivi quotidien qui s'arrête sans bruit, un colis rattaché à la mauvaise réclamation, et des créations facturées en double possibles après un timeout. Les tests réels peuvent commencer tout de suite, sur un compte de test contrôlé et une base isolée.

**Branche.** La branche active est `feature/livraison`, pas `audit/livraison`. Les deux pointent sur le même commit `2e15e40` (`audit/livraison` est ouverte dans le worktree `../flowmerce-audit-livraison`). Je n'ai changé ni de branche ni de worktree, et je n'ai fait aucun appel aux transporteurs ni à une base de données.

**Ce qui est solide :**
- **Contrat commun propre** : 7 adaptateurs derrière un seul contrat (`lib/delivery/types.ts`).
- **Anti-doublon bien pensé** :
  - verrou par contrainte unique (réclamation, type) posé avant tout appel au transporteur ;
  - état `UNKNOWN` quand l'issue d'une création est inconnue ;
  - référence déterministe pour retrouver l'opération chez le transporteur ;
  - réconciliation avant toute relance.
- **Secrets** : chiffrés en AES-256-GCM, liés au marchand par des données associées (AAD).
- **Isolation entre marchands** : correcte sur tous les chemins lus.
- **Webhook ZR** : signature Svix vérifiée en temps constant, rejeu bloqué par l'unicité de `svix-id`.
- **Tests** : 1830 passés, `tsc` et ESLint sans erreur.

**Maturité.** Bonne pour une pré-production, mais aucune intégration réelle n'est prouvée. Tous les tests reposent sur de faux transporteurs écrits d'après la documentation et sur une fausse base de données. Plusieurs comportements sont marqués « NON CONFIRMÉ » dans le code lui-même (voir F20).

**Risques majeurs :**
1. **F1** : le suivi quotidien s'arrête sans erreur dès qu'il existe 500 opérations terminées.
2. **F2** (Yalidine, Guepex, Zimou) : la deuxième réclamation d'une même commande reçoit le colis de la première. Rien n'est créé chez le transporteur, et le client est quand même notifié.
3. **F3** (Ecotrack, et Zimou via F4) : la recherche anti-doublon est tronquée. Après un timeout, l'opération est relancée et créée une seconde fois, donc facturée deux fois.

Fusionner dans `main` équivaut à une mise en production : `vercel-build` exécute `prisma migrate deploy` (`scripts/vercel-migrate.mjs`). Les priorités P0 et P1 de la section 10 sont donc à traiter **avant** la fusion.

---

## 2. Cartographie architecturale

```
UI dashboard ── server actions ─────────────────────────────────────────────┐
 app/dashboard/delivery/actions.ts            (connexion, webhook)           │
 app/dashboard/claims/[claimId]/logistics-actions.ts (opérations)            │
   session → vendorId (jamais reçu du navigateur)                            ▼
lib/delivery/integrations.ts ─ credentials.ts ─ crypto/encryption.ts (AES-GCM, AAD delivery:<vendor>:<provider>)
lib/delivery/operations.ts  ── context(): claim du vendeur + APPROVED + colis VERIFIED + capacité + intégration active
   buildOperation → acquireSlot (INSERT PENDING, unique claimId+type) → [relance : findExistingOperation]
   → createOperation → persistCreated ($transaction : CREATED + colis) → [validateParcel NOEST]
   erreur → createOutcome : FAILED (certain) | UNKNOWN (incertain) → reconcileOperation
lib/delivery/adapters.ts ── zr-express | yalidine (+guepex) | zimou | ecotrack | noest | mdm
                            (client.ts HTTP, operations.ts, shipments.ts, states.ts)
Suivi des statuts :
  ZR     : POST /api/webhooks/zr/[integrationId] → zr-express/webhook-handler.ts
           (URL → intégration → signature Svix → svix-id unique → FOR UPDATE → computeLogisticStatus)
  autres : parcel-polling.ts  ← ouverture d'une réclamation (claim-refresh.ts, 1 fois / 5 min, budget 4 s)
                              ← cron 03:00 UTC (app/api/cron/delivery-polling, 300 s, après reconcileUncertainOperations)
           applyParcelHistory (dédoublonnage état+date, état jamais en recul, FOR UPDATE, withManualStep)
  → logistic-status.ts → services/logistics-notification.ts (envoi une seule fois, via *NotifiedAt)
Portail public sans compte : app/r/[slug] → services/public-return.ts → carrier-search.ts → findShipmentByTracking
```

**Duplications et divergences repérées :**
- La logique d'application d'un événement existe deux fois (webhook ZR et polling), et les deux copies ont divergé : le webhook n'applique pas `withManualStep`.
- `isUniqueViolation` est copié trois fois.
- La normalisation des téléphones existe en trois variantes (Yalidine, Ecotrack, MDM).
- La stratégie anti-doublon diffère selon le transporteur (voir F2 à F5).

---

## 3. Tableau comparatif des transporteurs

| Transporteur | Authentification | Vérification | Opérations | Suivi | Webhooks | Tests | Confiance |
|---|---|---|---|---|---|---|---|
| ZR Express | `X-Api-Key` + `X-Tenant` | `/parcels/search` sur `externalId` | Échange, remboursement, récupération, renvoi | Webhook seul (pas de polling, F19) | Auto (Svix) | Bons (faux serveur) | Moyenne : anti-doublon correct (`complete`), mais `externalId` sur les colis créés non confirmé |
| Yalidine | `X-API-ID` / `X-API-TOKEN` | `order_id`, n° de suivi | Échange, renvoi (point relais seulement) ; remboursement et récupération en étapes manuelles | Polling `/histories` | Non | Nombreux | Faible à moyenne : F2, F11, adresse du centre non confirmée |
| Guepex | Idem Yalidine (autre URL) | Idem | Idem | Idem | Non | Contrat | Idem Yalidine, aucune donnée propre à Guepex |
| Zimou | Bearer | Recherche générique | Renvoi ; échange désactivé par défaut | Polling | Non | Nombreux | Faible : F2, F4 |
| Ecotrack | Bearer, plus `api_token` dans l'URL | Référence ou n° de suivi | Échange, « PICKUP » (sens non confirmé), renvoi | Polling par lots de 100 | Non | Les plus nombreux | Faible : F3, hôtes non confirmés (C4) |
| NOEST | Bearer + `user_guid` | n° de suivi | Échange, pick-up, renvoi, validation séparée | Polling par lots | Non | Bons | Moyenne : aucune recherche d'opération, impasse sur `UNKNOWN` (F5) |
| MDM | `x-api-key` | Colis par identifiant | Échange, remboursement, renvoi (création NON CONFIRMÉE) | Polling | Non | Bons | Faible : formats de création non confirmés, F5 |

**Annulation d'un colis :** absente pour tous les transporteurs. `deleteParcel` existe dans le client Yalidine mais n'est appelé nulle part.

---

## 4. Problèmes identifiés

**F1 — HIGH — Le suivi quotidien s'arrête après 500 opérations terminées**
- **Où** : `lib/delivery/parcel-polling.ts:181-195`, `:199`, `:65`.
- **Constat** : la requête prend les 500 opérations `CREATED` les plus anciennes sans exclure celles qui sont terminées. Le filtre `COMPLETED` n'est appliqué qu'ensuite, en JavaScript.
- **Scénario** : les opérations terminées ne sont plus jamais mises à jour, donc elles restent en tête du tri `updatedAt asc`. Dès qu'il en existe 500, tous fournisseurs polling confondus, le cron ne relit plus aucune opération active. Seule l'ouverture manuelle d'une réclamation rafraîchit encore son suivi.
- **Impact** : statuts figés et notifications client manquantes pour Yalidine, Guepex, Zimou, Ecotrack, NOEST et MDM. Aucune erreur n'est remontée.
- **Correction** : filtrer en SQL (`logisticStatus notIn [COMPLETED, FAILED]` et une marque « colis terminal » stockée), ajouter un index, et un test avec plus de 500 opérations terminées.

**F2 — HIGH — Yalidine, Guepex, Zimou : une réclamation reçoit le colis d'une autre**
- **Où** : `yalidine/operations.ts:212-214` et `:301-304`, `zimou/operations.ts:181` et `:210-216`, `operations.ts:737-763`.
- **Constat** :
  - la référence `order_id` vaut `<n° de commande d'origine>-ECH` ou `-REN` : elle dépend de la commande, pas de la réclamation ;
  - la fonction de création réutilise un colis existant sous cette référence **dès le premier essai** ;
  - le contrôle `trackedElsewhere` n'existe que sur le chemin de relance (`:729`) et de réconciliation (`:931`).
- **Scénario** : `schema.prisma:295` autorise plusieurs réclamations par commande (une par ligne). La réclamation B demande un échange : Flowmerce trouve le colis `…-ECH` de la réclamation A et le rattache à B. Rien n'est créé chez le transporteur, et le marchand comme le client sont notifiés que l'échange est créé.
- **Impact** : opération fantôme, client lésé, deux opérations qui suivent le même colis.
- **Correction** : une référence propre à la réclamation (`FLW-<claimId>-ECH`, comme ZR, NOEST et MDM), et `trackedElsewhere` sur tous les chemins de création.

**F3 — HIGH — Ecotrack : recherche anti-doublon tronquée, donc doublon facturé**
- **Où** : `ecotrack/shipments.ts:57`, `:141-155` ; `ecotrack/operations.ts:281-299` ; `operations.ts:943-951` et `:719-735`.
- **Constat** : la recherche parcourt au plus 10 pages de 40 commandes, puis renvoie « aucune » sans signaler que la liste était incomplète.
- **Scénario** :
  1. Un marchand a plus de 400 commandes dans la fenêtre de recherche (de J-3 à J+7).
  2. Une création expire (timeout) alors qu'elle a abouti chez Ecotrack.
  3. La réconciliation ne la retrouve pas et passe l'opération en `FAILED` après 10 minutes.
  4. Le marchand relance, la recherche échoue encore, et une seconde commande est créée.
- **Réserve** : le risque réel dépend de l'ordre de tri de `get/orders`, non documenté.
- **Sous-problème** : la référence dépend aussi de la commande, et le suffixe `-PCK` est partagé entre remboursement et récupération (`ecotrack/operations.ts:223-230`). Deux opérations sur la même commande lèvent une erreur « plusieurs commandes » ; la réconciliation reste alors en attente pour toujours.
- **Correction** : un indicateur de complétude, comme le `complete` de ZR (incomplet = ambigu, jamais `null`), et une référence propre à la réclamation.

**F4 — MEDIUM — Zimou ignore `hasMore`**
- **Où** : `zimou/operations.ts:199-205`, `zimou/shipments.ts:52`, `:57-64`.
- **Constat** : la recherche générique s'arrête à 3 pages. Si la référence exacte se trouve au-delà, le résultat est « aucun », ce qui mène au même doublon que F3.

**F5 — MEDIUM — NOEST et MDM : une issue inconnue est une impasse définitive**
- **Où** : `operations.ts:913-915`, `:136-138` ; `noest/adapter.ts:85` et `:122` ; `mdm/adapter.ts:103` et `:140`.
- **Constat** : une opération `UNKNOWN` n'est jamais résolue, et aucun écran ne permet de saisir le n° de suivi ou de déclarer l'opération non créée.
- **Impact** : le type d'opération reste bloqué pour cette réclamation, et un colis qui existe peut-être chez le transporteur n'est jamais suivi.
- **Piste** : le code affirme que NOEST refuse une référence déjà utilisée (`noest/operations.ts:28-29`). Si c'est confirmé, une relance deviendrait sans risque.

**F6 — MEDIUM — Les statuts terminaux peuvent reculer**
- **Où** : `zr-express/webhook-handler.ts:193-199`, `parcel-polling.ts:357-364`.
- **Constat** : une opération `COMPLETED` ou `FAILED` est recalculée à chaque événement, et `completedAt` est remis à `null`. Le webhook n'applique pas non plus `withManualStep` (`:194`) ; c'est sans effet aujourd'hui car ZR n'a pas d'étape manuelle, mais c'est un piège latent.
- **Impact** : un client peut recevoir « échec » après « terminé ».

**F7 — MEDIUM — Le cron peut dépasser son budget avant le polling**
- **Où** : `app/api/cron/delivery-polling/route.ts:28` et `:38-41`, `operations.ts:985-1011`.
- **Constat** : la réconciliation passe en premier et sans limite de temps. Chez Ecotrack, une seule recherche peut enchaîner 10 pages de 10 s chacune. Avec 50 opérations incertaines, la fonction peut être coupée à 300 s avant le polling.
- **Aggravant** : le cron ne tourne qu'une fois par jour.

**F8 — MEDIUM — Changer de compte transporteur crée un risque de doublon**
- **Où** : `integrations.ts:181-203`.
- **Constat** : `DeliveryOperation` ne garde pas le compte qui a créé l'opération.
- **Scénario** : une opération `UNKNOWN` existe sur le compte A ; le marchand se reconnecte avec le compte B. La recherche se fait dans B, l'opération est déclarée introuvable puis `FAILED`, et la relance la recrée dans B.
- **Correction** : enregistrer un identifiant ou une empreinte du compte sur l'opération, et refuser la réconciliation si le compte a changé.

**F9 — MEDIUM (sécurité) — Portail public : le n° de suivi seul suffit chez Yalidine et Guepex**
- **Où** : `lib/services/public-return.ts:215-221`, `:249-259`, `:334-361`.
- **Constat** : ces transporteurs masquent le téléphone, donc il n'y a pas de contrôle. Les noms des produits sont renvoyés et une session de retour est ouverte (marquée « téléphone non vérifié »). Des limites par IP et par n° de suivi atténuent l'énumération.
- **Impact** : fuite des produits commandés pour quiconque connaît un n° de suivi, et réclamations frauduleuses.

**F10 — MEDIUM — Montant de remboursement ZR non borné par la valeur du colis**
- **Où** : `zr-express/operation-bodies.ts:236-247`, `operations.ts:98` et `:647-650`.
- **Constat** : le plafond est de 10 millions de DA. Le montant est déduit du solde ZR du marchand, donc une faute de frappe coûte cher.

**F11 — MEDIUM (hypothèse à confirmer en réel) — Statuts sans prise en compte du sens du colis**
- **Où** : `yalidine/states.ts:125-128`, `zimou/states.ts:164`, `zr-express/states.ts:49` ; règles dans `logistic-status.ts:78`, `:85`, `:90`.
- **Constat** : le colis retour doit atteindre l'étape « revenu chez le marchand » (`BACK_TO_VENDOR`). S'il finit plutôt sur « Livré », l'échange reste « en cours » pour toujours, et le colis, considéré comme terminé, n'est plus interrogé.

**F12 — MEDIUM — Concurrence jamais testée contre un vrai PostgreSQL**
- **Où** : `__tests__/lib/delivery/fake-db.ts:207-208`.
- **Constat** : dans la fausse base, `$queryRaw` renvoie `[]` et `$transaction` n'offre aucune isolation. Les verrous `FOR UPDATE`, les mises à jour conditionnées par `updatedAt` et le blocage du double clic sont seulement émulés.

**F13 — MEDIUM (base de données) — La suppression efface la trace des opérations payantes**
- **Où** : `schema.prisma:792`.
- **Constat** : suppression en cascade de la réclamation vers ses opérations, et du marchand vers ses réclamations. Supprimer une réclamation efface la preuve des opérations facturées.

**F14 — LOW — Contrainte d'unicité `ClaimShipment` globale**
- **Où** : `schema.prisma:692`, `claim-ingestion.ts:332`.
- **Constat** : la contrainte n'est pas limitée au marchand. Une violation est présentée comme « réclamation en double », sans identifiant de la réclamation existante.

**F15 — LOW — Limiteurs de débit en mémoire et action sans limite**
- **Où** : `noest/client.ts:70`, `mdm/client.ts:79`, `app/dashboard/delivery/actions.ts:81-95`.
- **Constat** : les limiteurs NOEST, MDM et Ecotrack vivent dans chaque instance serverless, donc ne sont pas partagés. « Activer le suivi » n'a aucune limite : chaque clic supprime puis redéclare l'endpoint chez ZR.

**F16 — LOW — Token Ecotrack dans l'URL**
- **Où** : `ecotrack/client.ts:305`, `:554-555`.
- **Constat** : constat C6 de l'audit précédent, toujours ouvert.

**F17 — LOW — Webhook ZR : taille et accès non authentifiés**
- **Où** : `app/api/webhooks/zr/[integrationId]/route.ts:30-34`, `webhook-handler.ts:97-109`.
- **Constat** : la taille est contrôlée en caractères et non en octets. Toute requête non authentifiée déclenche une lecture en base et un déchiffrement, sans limite de débit. Constat C7, toujours ouvert.

**F18 — LOW — Croissance des tables**
- **Où** : `schema.prisma:843`.
- **Constat** : `WebhookEvent` n'a ni durée de conservation ni clé étrangère. Il manque un index `(requestStatus, updatedAt)` pour les requêtes du cron.

**F19 — LOW — ZR déclaré « polling » sans l'être**
- **Où** : `zr-express/adapter.ts:55`, `parcel-polling.ts:152-157`.
- **Constat** : ZR annonce `polling: true` mais n'a pas d'historique de colis, donc il est exclu du polling. Si son webhook est indisponible, ses opérations ne sont jamais mises à jour.

**F20 — INFO — Comportements non confirmés et code mort**
- `fetchParcelStatus` (`types.ts:546`) n'est appelé nulle part.
- Marqués « NON CONFIRMÉ » ou « à confirmer » dans le code :
  - sens de `PICKUP` chez Ecotrack ;
  - création d'échange et de colis chez MDM, et format du téléphone ;
  - adresse du centre utilisée par Yalidine ;
  - filtre `is_exchange` de Yalidine (non documenté) ;
  - champ `returned_product` de Zimou.

---

## 5. Audit sécurité

**Ce qui est conforme (lu, pas prouvé inviolable) :**
- **`vendorId` toujours lu depuis la session** : jamais reçu du navigateur (`logistics-actions.ts:73-79`, `delivery/actions.ts:23-32`).
- **Propriété revérifiée** : par `loadClaim` (`operations.ts:209-213`) et en exigeant que l'opération appartienne à la réclamation (`:1040`, `:1086`).
- **Requêtes de colis bornées au marchand** : webhook et polling.
- **Secrets** : AES-256-GCM, IV aléatoire, AAD par marchand et transporteur (`encryption.ts`). Clé absente = erreur, jamais de valeur par défaut.
- **Journaux** : uniquement des codes d'erreur. Les diagnostics masquent les secrets et les suites de chiffres.
- **Cron** : `CRON_SECRET` comparé en temps constant (C5 corrigé).
- **SSRF** : hôtes codés en dur, liens de pagination limités à la même origine (Yalidine, NOEST, MDM).
- **RLS** : activée sans politique sur les 6 tables livraison (`20261211133633_delivery_rls`).
- **Webhook** : intégration identifiée par l'URL, signature vérifiée, rejeu refusé.

**Vulnérabilités :**

| Sévérité | Constat |
|---|---|
| CRITICAL (préexistant, hors module) | Une URL PostgreSQL complète reste dans l'historique git (`.claude/settings.local.json`, commits `2196611` et `37c013c`, présents dans `origin/main`). C'est le constat C1 de l'audit précédent. Je n'ai pas vérifié si elle est encore valide. |
| MEDIUM | F9 (portail Yalidine et Guepex), C4 (hôtes Ecotrack issus d'une source non officielle : `ecotrack/companies.ts:9-12`) |
| LOW | F15, F16, F17 |
| INFO | Pas de rotation de clé prévue au-delà du préfixe `v1` |

---

## 6. Audit base de données

- **Contraintes clés** :
  - `DeliveryOperation (claimId, type)` : le verrou anti-doublon (`schema.prisma:797`) ;
  - `DeliveryParcel (operationId, externalParcelId)` ;
  - `WebhookEvent.svixId` unique.
- **Migrations** : les 14 migrations livraison sont additives. Je n'en ai lancé aucune. Points à surveiller :
  - `20261215180000_public_return_portal` remplit `Vendor.publicSlug` via un bloc PL/pgSQL, rend `ReturnSession.vendorId` facultatif et ajoute une contrainte CHECK ;
  - les `ALTER TYPE … ADD VALUE` ne sont pas utilisés dans la même transaction (OK).
- **Risques** : perte de traces par cascade (F13), croissance des tables (F18), opérations sans compte d'origine (F8), `logisticStatus` stocké en texte libre au lieu d'un enum.
- **Fuite entre marchands** : aucune trouvée par Prisma. Seule la contrainte globale F14 est théoriquement concernée.

---

## 7. Résultats des tests automatisés

| Commande | Résultat |
|---|---|
| `npx tsc --noEmit --incremental false` | OK, code 0 |
| `npx eslint .` | 0 erreur, 45 warnings `no-console`, tous dans `scripts/` |
| `npx vitest run` | **108 fichiers, 1830 tests passés** (10,5 s) |

**Garde-fous utilisés pour les tests :**
- `DATABASE_URL` pointant vers `127.0.0.1:1`, qui ne mène nulle part ;
- proxy sortant inexistant (`NODE_USE_ENV_PROXY=1`), qui fait échouer tout appel réseau réel ;
- aucune variable sensible exportée dans le shell, et `.env.local` n'est pas chargé par Vitest.

**Build non lancé** : `npm run build` écrit `.next/` et régénère le client Prisma, ce que la consigne de lecture seule exclut.

**Valeur réelle de ces tests :**
- **Bien couverts** :
  - verrou, relance et état `UNKNOWN` (ZR surtout, `operations.test.ts`) ;
  - signature et rejeu du webhook ;
  - absence de secrets dans les journaux ;
  - isolation entre marchands.
- **Absents** :
  - F1 (plus de 500 opérations terminées) ;
  - F2 (deux réclamations sur une même commande) ;
  - F3 et F4 (pagination incomplète) ;
  - recul d'un statut terminal ;
  - changement de compte ;
  - concurrence sur un vrai PostgreSQL (F12).
- **Limite des mocks** : les faux transporteurs encodent les hypothèses de la documentation. Ils ne peuvent pas révéler un écart avec l'API réelle.

---

## 8. Compatibilité avec main

- **Écart** : `main` a 11 commits absents de la branche ; la branche en a 39 absents de `main`. Depuis la base commune : 236 fichiers, +35 784 / −452 lignes.
- **Conflits probables** : 16 fichiers modifiés des deux côtés, dont `prisma/schema.prisma`, `lib/env.ts`, `lib/services/claim-ingestion.ts`, `lib/services/notification.ts`, `next.config.ts`, `lib/telegram/*`, `lib/whatsapp/client.ts`, `app/return/[token]/page.tsx`, `.env.example`, `lib/fraud-score.ts` et 4 tests.
- **Migrations** : `main` ajoute `20261205140000_customer_history` et `20261216120000_fraud_threshold_level_swap`. Cette dernière est postérieure aux 14 migrations de la branche. `migrate deploy` les appliquera quand même, mais leur indépendance est à vérifier.
- **Hors périmètre livraison, embarqué dans la branche** :
  - le portail de retour sans compte (`/r/[slug]`, `ReturnSession`) ;
  - la refonte de la barre latérale et des layouts ;
  - les routes `contact`, `waitlist`, `create-profile`, `retry-ml` ;
  - `.hallmark/log.json`, un journal d'outil qui ne devrait probablement pas être commité.
- **Recommandation** : refusionner `main` dans la branche, relancer les tests, et envisager une PR séparée pour le portail. Je n'ai rien fusionné.

---

## 9. Tests réels à effectuer (non lancés)

**Préconditions communes :**
- une base de données isolée. Pas la copie Neon de prod visée par `.env.local` ;
- un marchand de test et un compte de test par transporteur ;
- les créations faites une par une, avec annulation prévue côté transporteur.

| Transporteur | Test | Endpoint | Données fictives | Attendu | Risque | Vérification |
|---|---|---|---|---|---|---|
| ZR | Connexion et webhook | `verifyCredentials`, création d'endpoint | Clé de test | Webhook `ACTIVE`, en-tête `X-Flowmerce-Integration` posé | Endpoint créé (réversible) | Dashboard ZR, `DeliveryIntegration` |
| ZR | **Clé anti-doublon** | `/parcels/refund` (montant 0), puis `/parcels/search` sur `externalId` | Réclamation test | La recherche retrouve exactement les colis créés, échange compris (aller et retour) | 1 opération facturée | Réponse de la recherche vs dashboard |
| ZR | Webhook et rejeu | Événement réel puis rejeu Svix | — | `processed`, puis `duplicate` | Aucun | Journal `delivery.webhook_*` |
| ZR | Remboursement | `/parcels/refund` | 100 DA | Déduction unique du solde | Débit réel | Solde ZR |
| Yalidine / Guepex | Recherche par commande | `GET /parcels?order_id=` | Commande connue | Filtre exact, sens de `has_more` compris | Aucun | Comparaison avec le dashboard |
| Yalidine / Guepex | Échange en point relais | `POST /parcels`, `GET /centers/:id` | Colis livré en stop desk | Adresse du centre acceptée, colis retour trouvable via `is_exchange` | Facturé | Dashboard, colis RETURN rattaché |
| Yalidine / Guepex | Statut final du colis retour | `GET /histories` | Colis retour | « Retourné au vendeur » ou « Livré » ? (tranche F11) | Aucun | Historique |
| Yalidine / Zimou | Reproduire F2 | (aucun appel de création) | 2 réclamations, même commande | Avant correctif : B rattachée au colis de A | Aucun côté transporteur | Base de test |
| Zimou | Recherche | Recherche de packages | `…-REN` | Position de la correspondance exacte, pagination (F4) | Aucun | Réponse |
| Zimou | Renvoi | `POST /v3/packages` (prix 0) | Colis test | Colis créé | Frais de livraison | Dashboard |
| Ecotrack | Confirmer l'hôte (C4) **avant tout envoi de token** | — | — | Confirmation écrite de la société | Fuite du token | Échange écrit |
| Ecotrack | Ordre de tri | `get/orders` (plage de dates) | Plus de 40 commandes | Ordre documenté, nécessaire pour F3 | Aucun | Réponses |
| Ecotrack | Création sans validation | `create/order` type 1 avec validation manuelle, puis `valid/order` | Colis test | Commande « à valider », puis validée | Facturé après validation | Dashboard |
| Ecotrack | Sens de PICKUP | `create/order` type 3 | — | Sens à confirmer par écrit d'abord | Facturé | Société |
| NOEST | Référence en double | `create/order` deux fois avec la même référence | `FLW-test-PCK` | Second appel refusé (rend F5 corrigeable) | 1 commande | Réponse et dashboard |
| NOEST | Validation idempotente | `valid/order` deux fois | Tracking test | « Déjà validée » traité comme un succès | Aucun | Réponse |
| NOEST | Bureaux | `GET /desks` | Wilaya | Format `station_code` (`1A`) | Aucun | Réponse |
| MDM | Lectures | Colis, bureaux, `calculate-fees` | — | Aucun effet de bord | Aucun | Dashboard |
| MDM | Créations | `…/exchange`, `…/refund`, `/parcels` | Un essai chacun | Formats acceptés, téléphone correct ; **jamais de relance** | Facturé, pas d'annulation possible | Dashboard MDM |

---

## 10. Plan de correction priorisé

- **P0 — bloquant avant production (donc avant fusion)** :
  - F1, F2, F3 ;
  - rotation de la base exposée dans l'historique (C1) et purge de cet historique ;
  - confirmation écrite des hôtes Ecotrack (C4) ;
  - confirmation réelle des clés anti-doublon : `externalId` ZR, filtre `order_id` Yalidine, tri Ecotrack.
- **P1 — indispensable avant fusion** :
  - F4, F5 (écran de résolution des issues inconnues), F6, F7, F8, F10 ;
  - tests d'intégration sur un vrai PostgreSQL (F12) ;
  - refusion de `main` et résolution des conflits.
- **P2 — important, non bloquant** : F9, F11 (après le test réel), F13, F15, F17, F18, F19, sortie du portail dans une PR séparée.
- **P3 — amélioration** : F14, F16, F20 (supprimer `fetchParcelStatus` ou l'utiliser), rotation des clés, métriques du cron.

---

## 11. Verdict final : **READY WITH CONDITIONS**

- **Pourquoi pas NOT READY** :
  - le socle de sécurité et l'isolation entre marchands sont corrects ;
  - le verrou (réclamation, type) et l'état `UNKNOWN` empêchent les doubles clics et les relances libres ;
  - tous les tests, le typage et le lint passent.
- **Pourquoi pas READY** : trois défauts HIGH prouvés à la lecture (F1, F2, F3) touchent directement la fiabilité opérationnelle et le risque de double facturation. De plus, aucune hypothèse d'API n'a été validée en réel.
- **Conditions** :
  1. Tests réels autorisés tout de suite, sur une base isolée et un compte de test, lectures d'abord, puis une création à la fois.
  2. **Aucune fusion dans `main`** (déploiement et migrations prod automatiques) avant P0 et P1.

---

Effets de bord de l'audit : aucun fichier du dépôt modifié, aucun commit. Vitest a écrit son cache dans `node_modules/.vite` (ignoré par git), et `tsc` a tourné sans fichier incrémental.
