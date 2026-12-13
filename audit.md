Rédigé pour : l'équipe technique Flowmerce qui va corriger la branche avant de la fusionner.

L'audit est terminé et le rapport est enregistré dans [docs/securite/audit-livraison-2026-12.md](docs/securite/audit-livraison-2026-12.md). Aucun fichier de code n'a été modifié et rien n'a été commité. Aucun transporteur n'a été appelé et aucune base n'a été contactée. Le seul ajout est le dossier `docs/securite/`, qui n'est pas suivi par git.

**À faire en premier (C1) :** une URL Neon avec le mot de passe du rôle propriétaire est toujours dans l'historique git, y compris sur `origin/main`. Elle a été ajoutée par le commit `a41934e` dans `.claude/settings.local.json`. Ce mot de passe est différent de celui de votre `.env.local`, mais je n'ai pas pu vérifier si cette base existe encore. Changez-le ou supprimez la base avant toute autre correction.

Voici le rapport complet :

---

# Audit de sécurité — branche `feature/livraison`

- **Date** : 2026-12-13
- **Branche** : `feature/livraison` (HEAD `5a1a747`, à jour avec `origin`)
- **Périmètre** : `git diff main...feature/livraison` (158 fichiers, +23 172 / −78), en priorité `lib/delivery/**`, `lib/crypto/**`, les routes `app/api/**` modifiées, les server actions de `app/dashboard/delivery` et `app/dashboard/claims/[claimId]`, les 10 migrations `prisma/migrations/202612*`.
- **Méthode** : lecture du code, commandes en lecture seule (`git diff`, `git log -p`, `grep`, `npm audit`). Aucun appel à une API de transporteur, aucune connexion à une base de données, aucun fichier de code modifié.
- **Hors périmètre / non vérifiable** : voir la section « Points non vérifiables » en fin de rapport.

---

## Constats

### C1 — CRITIQUE — Identifiant de base de données Neon en clair dans l'historique git

- **Où** : `.claude/settings.local.json`, introduit par le commit `a41934e` (2026-04-24, message « kzrjgrz »). Le fichier a été retiré du suivi le 2026-12-10 (`1d183d4`) et ajouté au `.gitignore`, mais le commit reste dans l'historique de `main` et de 8 branches distantes (`origin/main`, `origin/feat/*`…).
- **Type** : URL `postgresql://` complète, rôle `neondb_owner` (propriétaire), mot de passe de 16 caractères (valeur non reproduite ici), hôte Neon `*-pooler.c-5.us-east-1.aws.neon.tech`.
- **Contrôle effectué** : l'hôte et le mot de passe sont **différents** de ceux de `.env.local` (comparaison locale, sans affichage). Je n'ai pas pu vérifier si cette base existe encore ni si le mot de passe a été changé (connexion interdite).
- **Scénario d'attaque** : toute personne ayant (ou ayant eu) accès en lecture au dépôt — collaborateur, fork, CI tierce, fuite du dépôt, ou le public si le dépôt l'a été un jour — exécute `git log -p -- .claude/settings.local.json`, récupère l'URL et se connecte en propriétaire : lecture de toutes les données (clients, téléphones, e-mails, réclamations, identifiants chiffrés), modification ou suppression.
- **Correctif proposé** :
  1. Considérer le secret comme compromis : changer immédiatement le mot de passe du rôle `neondb_owner` sur ce projet Neon (ou supprimer le projet / la branche s'il n'est plus utilisé), et consulter les journaux de connexion Neon depuis avril 2026.
  2. Purger l'historique (`git filter-repo --path .claude/settings.local.json --invert-paths`), puis force-push coordonné de toutes les branches et invalidation des clones/forks.
  3. Activer le *secret scanning* et la *push protection* GitHub sur le dépôt.

### C2 — HAUTE — Nouvelle tentative de création sans contrôle « déjà créé » chez ZR Express et Ecotrack : colis ou remboursement en double

- **Où** :
  - `lib/delivery/operations.ts:104-107` (`isRetryable` : `FAILED` toujours reprenable, `PENDING` reprenable après 5 min) ;
  - `lib/delivery/operations.ts:519-527` (toute erreur de l'appel de création, y compris `timeout`, passe la ligne en `FAILED`) ;
  - `lib/delivery/operations.ts:559-568` (colis créé chez le transporteur mais écriture en base échouée : la ligne reste `PENDING`, reprenable après `PENDING_STALE_MS`) ;
  - `lib/delivery/zr-express/operations.ts:153-169` (`createZrOperation` : POST direct) ;
  - `lib/delivery/ecotrack/operations.ts:247-248` (`createEcotrackOperation` : `create/order` direct).
- **Constat** : le verrou `(claimId, type)` et la mise à jour conditionnelle protègent bien contre le double clic et les requêtes simultanées. En revanche, Yalidine/Guepex (`yalidine/operations.ts:284-307`, `existingParcel`) et Zimou (`zimou/operations.ts:195-220`, `existingPackage`) cherchent d'abord un colis existant sous le même `order_id` avant de recréer ; **ZR et Ecotrack ne le font pas**. Aucun en-tête d'idempotence n'est envoyé (`grep idempot` : aucun résultat dans les clients).
- **Scénario** : le marchand lance un remboursement ZR. ZR traite la requête mais répond après 10 s (`TIMEOUT_MS`), ou la connexion tombe après l'envoi (`unreachable`), ou ZR renvoie un 5xx après avoir créé l'opération. La ligne passe en `FAILED`, l'action réapparaît (`availableActions`). Le marchand (ou un collègue sur le même compte) relance : second `POST /parcels/refund` → **le montant est déduit deux fois du solde ZR** (commentaire `zr-express/operations.ts:14-15`) ; pour un échange ou un renvoi : deux colis facturés. Le message affiché sur `timeout` avertit (« vérifiez dans votre espace avant de réessayer »), mais pas celui de `unreachable` / 5xx (« Réessayez »), et rien n'empêche techniquement la relance. Même effet si l'écriture en base échoue après création (`PENDING` puis relance au bout de 5 min).
- **Correctif proposé** :
  - Appliquer le même schéma que Yalidine/Zimou : avant `create`, rechercher une opération existante par référence déterministe (Ecotrack : `reference` `…-ECH/-REN/-PCK` via `findOrdersByReference` sur la fenêtre de dates ; ZR : `externalId`/description contenant `claimId` + type via `/parcels/search`).
  - Distinguer « échec certain » (4xx de validation) de « issue inconnue » (`timeout`, `unreachable`, 5xx, échec d'écriture après création) : pour ces dernières, nouvel état (ex. `UNKNOWN`) qui exige une réconciliation (recherche chez le transporteur) au lieu d'une relance libre.
  - En cas d'échec d'écriture après création, persister les identifiants de colis dans une table de reprise plutôt que de seulement les journaliser.

### C3 — MOYENNE — Ecotrack : `tracking_number` de la boutique non rapproché du n° de commande, et conservé même non vérifié

- **Où** :
  - `lib/delivery/ecotrack/shipments.ts:110-131` (`byTracking` : lecture `get/tracking/info` sans contrôle de la `reference` de la commande) ;
  - `lib/delivery/ecotrack/shipments.ts:207` (sur erreur, le n° de suivi fourni est renvoyé comme colis identifié) ;
  - `lib/delivery/claim-verification.ts:238-259` (cas `error` : `externalParcelId` gardé, statut `UNVERIFIED`) ;
  - `lib/delivery/operations.ts:136` (`availableActions` n'exige qu'un `externalParcelId`, pas un statut `VERIFIED`).
- **Constat** : le champ n'est accepté que de la boutique (clé API `flk_`, `return-submission.ts:276`, champ `source: 'merchant'`) — un client final ne peut pas le renseigner (conforme). Mais, quand il est fourni, Ecotrack utilise **uniquement** ce n° (ZR, Yalidine et Zimou l'ignorent et cherchent par n° de commande), sans vérifier que le colis appartient à la commande `orderId` de la réclamation.
- **Scénario** : une intégration boutique boguée ou une clé API boutique compromise envoie, pour la commande A (non livrée), le n° de suivi du colis livré de la commande B : le blocage « colis pas encore livré » est contourné, le délai de la politique de retour est calculé sur la date de livraison de B, et les opérations logistiques (échange, enlèvement) visent le colis de B. Si `get/tracking/info` n'est pas limité aux colis du compte du token (non documenté, non vérifiable sans appel réel), un n° de suivi d'une **autre boutique** de la même société Ecotrack serait accepté (statut et date de livraison d'un tiers). Enfin, sur `429` ou `timeout`, n'importe quelle chaîne conforme à `[A-Za-z0-9._-]{1,64}` devient le colis de la réclamation sans aucune vérification.
- **Correctif proposé** : dans `byTracking`, lire aussi la commande (`getOrderByTracking`, déjà utilisé par `originalOrder`) et exiger `reference === orderId` (sinon `not_found`) ; en cas d'erreur, ne pas conserver un n° de suivi non confirmé ; n'ouvrir les opérations logistiques que pour un colis `VERIFIED` (ou revérifier l'appartenance commande ↔ colis dans `context()`).

### C4 — MOYENNE — Hôtes Ecotrack non confirmés : les tokens des marchands peuvent partir vers un tiers

- **Où** : `lib/delivery/ecotrack/companies.ts:9-12` (« liste de départ issue d'une source NON officielle »), `:35` (`app.conexlog-dz.com`, hors `ecotrack.dz`), `:37-38` (DHD : hôte contesté).
- **Constat** : l'hôte vient bien du code et jamais d'une saisie (conforme pour la SSRF), mais la liste elle-même n'est pas validée. Le token Bearer du marchand et, à la création d'une opération, les données du client (nom, téléphone, adresse repris du colis d'origine) sont envoyés à cet hôte.
- **Scénario** : un hôte de la liste n'appartient pas à la société affichée (erreur de source, domaine expiré et racheté). Le marchand qui choisit cette société envoie à la vérification (`validate/token`) son token à un tiers, qui peut ensuite l'utiliser sur la vraie plateforme ; les données clients suivent à chaque opération.
- **Correctif proposé** : avant la mise en production, confirmer chaque hôte par écrit auprès de la société (en plus de `scripts/check-ecotrack-hosts.ts`), retirer les entrées non confirmées, et ajouter un test qui interdit tout hôte hors liste validée (ex. suffixe `.ecotrack.dz` sauf exceptions documentées).

### C5 — BASSE — `CRON_SECRET` comparé sans temps constant

- **Où** : `app/api/cron/delivery-polling/route.ts:23` (nouveau), `app/api/cron/retry-ml/route.ts:33` (existant). `app/api/cron/telegram-daily-summary/route.ts:19` utilise déjà `safeEqual`.
- **Scénario** : un attaquant mesure finement le temps de réponse de `GET /api/cron/delivery-polling` pour deviner le secret octet par octet. Exploitation très difficile à travers le réseau et le CDN, mais le correctif est trivial. Impact en cas de réussite : déclenchement à volonté du suivi quotidien (consommation des quotas transporteurs des marchands, jusqu'à 300 s de calcul par appel).
- **Correctif proposé** : réutiliser `safeEqual` (`lib/telegram/crypto`) dans les deux routes. `CRON_SECRET` est déjà obligatoire (≥ 32 caractères, `lib/env.ts:49`).

### C6 — BASSE — Token Ecotrack transmis dans l'URL

- **Où** : `lib/delivery/ecotrack/client.ts:299` (`validate/token?api_token=`), `:549` (`get/orders/status?api_token=`).
- **Constat** : prévu par la documentation Ecotrack, et le token part en HTTPS vers l'hôte de la société. Il n'apparaît dans aucun journal Flowmerce.
- **Scénario** : le token se retrouve dans les journaux d'accès du serveur Ecotrack, d'éventuels proxys ou outils d'observabilité intermédiaires ; toute personne y ayant accès peut agir sur le compte du marchand.
- **Correctif proposé** : tester si ces deux endpoints acceptent le seul en-tête `Authorization: Bearer` et retirer le paramètre si c'est le cas ; sinon, documenter le risque.

### C7 — BASSE — Webhook ZR : limite de taille contournable sans `Content-Length`, et lecture en base avant signature sans limite de débit

- **Où** : `app/api/webhooks/zr/[integrationId]/route.ts:30-34`, `lib/delivery/zr-express/webhook-handler.ts:97-100`.
- **Constat** : si `Content-Length` est absent (transfert *chunked*), le corps est lu entièrement (`req.text()`) avant le contrôle ; `rawBody.length` compte des caractères UTF-16, pas des octets. Une requête quelconque provoque une lecture `DeliveryIntegration` (nécessaire pour trouver le secret) ; aucune limite de débit sur la route.
- **Scénario** : un attaquant envoie en boucle des requêtes non signées (jusqu'à 4,5 Mo, plafond Vercel) avec des identifiants d'intégration valides (ils figurent dans l'URL, non secrets) : mémoire, temps de fonction et requêtes en base consommés, sans effet sur les données (rejet 401).
- **Correctif proposé** : lire le flux avec un compteur d'octets et couper à `MAX_WEBHOOK_BODY` ; règle de limite de débit (Vercel Firewall) sur `/api/webhooks/*`.

### C8 — BASSE — L'ouverture d'une réclamation déclenche des appels au transporteur et des notifications client, y compris par un admin

- **Où** : `app/dashboard/claims/[claimId]/page.tsx:186-190` (`refreshClaimParcels` puis `notifyOperationCompleted` / `notifyOperationFailed` dans `after`).
- **Constat** : la section Logistique est bien en lecture seule pour un ADMIN (`getClaimLogisticsView(claim.id, null)`, actions refusées par `currentVendor()`). Mais un simple affichage (GET) par un ADMIN interroge le transporteur avec les identifiants du marchand et peut envoyer une notification au client final si un nouvel état est appliqué. Limité à une fois toutes les 5 minutes par réclamation (`checkRateLimit` en base). À noter : il n'existe pas de rôle « admin en lecture seule » dans le schéma (`enum Role { ADMIN, VENDOR }`).
- **Scénario** : un admin parcourt des réclamations pour du support ; chaque ouverture consomme le quota API du marchand et peut déclencher des messages au client à un moment non maîtrisé par le marchand.
- **Correctif proposé** : ne pas appeler `refreshClaimParcels` quand `isAdmin` (ou déplacer ce rafraîchissement dans une tâche de fond), et garantir l'idempotence des notifications de transition.

### C9 — BASSE — `DeliveryParcel.externalParcelId` unique sur toute la table, sans transporteur ni société

- **Où** : `prisma/migrations/20261206221908_delivery_operations/migration.sql:104`, `prisma/schema.prisma:742`.
- **Constat** : toutes les sociétés Ecotrack partagent la valeur d'enum `ECOTRACK`, et leurs n° de suivi ne sont pas garantis uniques d'un hôte à l'autre (non vérifiable). Les recherches par `externalParcelId` (webhook ZR) vérifient bien le marchand (`webhook-handler.ts:143`) : pas de fuite entre marchands constatée.
- **Scénario** : deux marchands de deux sociétés Ecotrack différentes obtiennent le même n° de suivi : l'écriture du second échoue (P2002) après création chez le transporteur, la ligne reste `PENDING`, et la relance au bout de 5 minutes recrée un colis (voir C2).
- **Correctif proposé** : unicité sur `(operationId, externalParcelId)` ou `(provider, carrierKey, externalParcelId)`.

### C10 — BASSE — Pas de limite de débit sur la connexion d'un transporteur

- **Où** : `app/dashboard/delivery/actions.ts:43-63` → `lib/delivery/integrations.ts:133` (`adapter.verify`).
- **Scénario** : un marchand authentifié (ou une session volée) soumet en boucle des tokens au formulaire : Flowmerce sert d'oracle de validité de tokens chez les transporteurs, depuis ses propres IP, et consomme leurs quotas (risque de blocage d'IP Flowmerce par un transporteur).
- **Correctif proposé** : `checkRateLimit(\`delivery-connect:${vendorId}\`, 5, 15 min)` avant `verify`.

### C11 — BASSE — Dépendances : 4 vulnérabilités « high » (`npm audit`)

| Paquet | Direct | Avis | Correctif proposé par npm |
|---|---|---|---|
| `zod` < 4.6.6 | oui | GHSA-mrhx-c7xc-m3w5 — épuisement mémoire sur des collections contraintes surdimensionnées | `zod@4.6.7` (version majeure) |
| `prisma` ≥ 6.13.0-dev.1 | oui | via `@prisma/config` → `effect` | `prisma@6.12.0` (rétrogradation majeure) |
| `@prisma/config` | non | via `effect` | idem |
| `effect` ≤ 3.22.0 | non | GHSA-7589-6fvf-x4pw — ReDoS dans `Schema.TemplateLiteral` | idem |

- **Contexte** : `zod` valide à l'exécution les réponses des transporteurs (jusqu'à 2 Mo lus pour Ecotrack, `ecotrack/client.ts:217`) et les corps de webhook (256 Ko). La chaîne `prisma/effect` concerne l'outillage (CLI, configuration), a priori pas le client Prisma à l'exécution.
- **Correctif proposé** : planifier la migration `zod` v4 ; suivre la sortie d'un correctif `prisma` plutôt que rétrograder. 0 vulnérabilité critique.

### C12 — BASSE — `.gitignore` ne couvre pas toutes les variantes `.env*`

- **Où** : `.gitignore:29-30` (`.env*.local`, `.env`), `:46` (`.claude/settings.local.json`).
- **Constat** : `.env.production`, `.env.development`, `.env.test`, `.env.staging` ne sont pas ignorés. Seul `.env.example` est suivi aujourd'hui (`git ls-files`).
- **Correctif proposé** : `.env*` puis `!.env.example`.

### C13 — BASSE (préexistant, hors diff) — Pas de Content-Security-Policy

- **Où** : `next.config.ts` (`headers()`), `proxy.ts` (matcher `/dashboard`, `/admin` uniquement).
- **Constat** : présents : `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS 2 ans. Absent : CSP.
- **Scénario** : une injection HTML/JS (par exemple via une donnée transporteur ou client mal échappée dans un futur composant) s'exécuterait sans aucune barrière dans le tableau de bord marchand, qui détient les actions coûteuses (C2).
- **Correctif proposé** : CSP avec nonce posée dans `proxy.ts`, d'abord en `Content-Security-Policy-Report-Only`.

---

## Réponses point par point

### 1. Identifiants des transporteurs

| Contrôle | Verdict | Preuve |
|---|---|---|
| Chiffrement au repos | Conforme | `lib/crypto/encryption.ts` : AES-256-GCM, IV aléatoire de 12 octets par chiffrement (`randomBytes`, l. 77), tag 16 octets, AAD `delivery:<vendorId>:<provider>` (`integrations.ts:23`), format versionné `v1:` |
| Clé de chiffrement | Conforme | `INTEGRATION_ENCRYPTION_KEY`, validée 32 octets base64 (`lib/env.ts`), aucune valeur par défaut, refus explicite si absente (`encryption.ts:54-68`), vérifiée avant tout appel au transporteur (`integrations.ts:125-131`) |
| Secret de webhook | Conforme | chiffré avec un contexte distinct `delivery-webhook:…` (`tracking-webhooks.ts:29-30, 147`) |
| Tokens dans les journaux | Conforme | tous les `log.*` de `lib/delivery` ne portent que `vendorId`, `provider`, codes et `err.name` ; aucun corps ni identifiant |
| Tokens dans les messages d'erreur | Conforme | `cleanDetail` / `ecotrackRefusalDetail` / `readRefusalDetail` retirent le token et tronquent ; erreurs réseau jamais relayées |
| Tokens dans les réponses / props client | Conforme | `listDeliveryIntegrations` ne renvoie que des champs masqués ; les composants client n'importent que des **types** de `lib/delivery` ; les actions renvoient `{ ok, error }` |
| Tokens dans les URL | **Problème** (C6) | Ecotrack `api_token` en paramètre sur 2 endpoints |
| Affichage masqué | Conforme | `maskSecret` : `••••••••` + 4 derniers caractères si > 8 (`types.ts:442-445`) ; API ID Yalidine et Tenant ID ZR affichés en clair (identifiants, pas des secrets) |

### 2. Isolation entre marchands (IDOR)

| Point d'entrée | Contrôle |
|---|---|
| `connectDeliveryAction`, `disconnectDeliveryAction`, `enableTrackingAction` (`app/dashboard/delivery/actions.ts`) | `vendorId` lu en base depuis la session ; seul le transporteur vient du navigateur, validé contre l'enum ; toutes les requêtes filtrent sur `vendorId` |
| `prepareLogisticsAction`, `searchCatalogAction`, `createLogisticsAction` (`logistics-actions.ts`) | session + `ADMIN` refusé (l. 73) ; `loadClaim` exige `claim.vendorId === vendorId` (`operations.ts:165-169`) ; intégration lue par `(vendorId, provider)` |
| `confirmManualStepAction` | idem + `op.claimId === claim.id` (`operations.ts:627`) ; mise à jour conditionnelle unique (l. 634-638) |
| Page `/dashboard/claims/[claimId]` | `notFound()` si `claim.vendorId !== vendorId` (non-admin) ; vue logistique sans action pour l'admin |
| `POST /api/webhooks/zr/[integrationId]` | intégration désignée par l'URL puis signature Svix ; colis ignoré s'il appartient à un autre marchand (`webhook-handler.ts:143`) |
| `GET /api/cron/delivery-polling` | `CRON_SECRET` (voir C5) |
| `POST /api/fraud/report-refusal`, `PATCH /api/claims/validation-mode` (modifiées) | requêtes filtrées sur le `vendorId` de la clé / session (contrôle inchangé par la branche) |
| `POST /api/v1/returns`, `/api/return/[token]`, `/api/return-sessions`, `/api/v1/return-form`, `/api/return/[token]/vendor-info` | `vendorId` issu de la clé API ou de la session de retour, jamais du corps |

- **Admin en lecture seule** : pas de rôle dédié ; un ADMIN ne peut déclencher aucune opération logistique (conforme), mais son affichage déclenche des appels transporteur et des notifications (C8).
- **`tracking_number`** : un client final ne peut pas le renseigner (conforme) ; une boutique peut désigner un autre colis que celui de la commande chez Ecotrack (C3). ZR, Yalidine, Guepex et Zimou ignorent ce champ et cherchent par n° de commande exact.

### 3. SSRF et adresses externes — Conforme (hors C4)

- Hôtes codés en dur : ZR `https://api.zrexpress.app`, Yalidine `https://api.yalidine.app/v1/`, Guepex `https://api.guepex.app/v1/`, Zimou `https://zimou.express/api/v3/`, Ecotrack `https://<hôte de companies.ts>/api/v1/`.
- L'URL Yalidine/Guepex est injectée par l'adaptateur ; le schéma zod des identifiants n'accepte que `apiId` et `apiToken` (les clés inconnues sont retirées) (`yalidine/adapter.ts:41-44, 64-66`).
- Ecotrack : société choisie dans la liste (`refine(isSelectableEcotrackCompany)`), hôte résolu côté serveur (`ecotrackAuthOf`).
- Pagination : Yalidine suit `links.next` seulement s'il reste sur la même origine et sous `/v1/` (`resolveYalidineUrl`) ; Zimou et Ecotrack paginent par numéro de page ; Ecotrack et Zimou refusent toute URL hors de la base.
- Paramètres de chemin encodés (`encodeURIComponent`), `redirect: 'error'` sur tous les `fetch`, délai de 10 s.
- `PUBLIC_WEBHOOK_BASE_URL` vient de l'environnement, validée (`lib/delivery/config.ts`).

### 4. Points d'entrée publics

- **Webhook ZR** : conforme pour l'essentiel — HMAC-SHA256 Svix, `timingSafeEqual` (`svix.ts:71`), tolérance ±5 min, `svix-id` unique inscrit dans la transaction (rejeu → 200 sans effet), corps limité à 256 Ko, corps jamais journalisé, intégration active ZR exigée. Réserves : C7.
- **Crons** : `CRON_SECRET` vérifié sur les 3 routes, obligatoire (≥ 32 car.) ; comparaison non constante sur 2 routes (C5).
- **Routes de retour** : longueurs et HTML contrôlés pour `product_sku` et `tracking_number` ; champs « boutique » interdits au client final ; appels transporteur **après** la limite de débit en base (`checkRateLimit`, `return-submission.ts`) ; le contrôle du téléphone fait avant la limite n'est qu'une lecture en base ; messages d'erreur génériques (« Votre colis n'a pas encore été livré », pas de détail transporteur).

### 5. Opérations qui coûtent de l'argent

- **Double clic / requêtes simultanées** : conforme — index unique `DeliveryOperation(claimId, type)` + création `PENDING` avant l'appel + reprise par `updateMany` conditionnée à `(requestStatus, updatedAt)` (`operations.ts:423-449`).
- **Nouvelle tentative après délai dépassé** : **problème** pour ZR et Ecotrack (C2) ; conforme pour Yalidine/Guepex et Zimou (recherche de l'existant).
- **Validation automatique Ecotrack** : conforme — `valid/order` n'est appelé qu'à l'intérieur de `createEcotrackOperation` (seul appel, `ecotrack/operations.ts:252`), donc uniquement sur action du marchand propriétaire ; le réglage `selfValidate` est stocké chiffré avec les identifiants. Par défaut (case décochée), la validation et la demande d'enlèvement sont automatiques : choix produit à garder en tête.
- **Étapes manuelles** : conforme — seul le marchand propriétaire (non-ADMIN) via `confirmManualStepAction`, une seule fois (mise à jour conditionnée à `manualConfirmedAt: null`), utilisateur et date enregistrés.

### 6. Base de données

- **RLS** : conforme — les 6 tables créées par la branche (`DeliveryIntegration`, `ClaimShipment`, `DeliveryOperation`, `DeliveryParcel`, `DeliveryParcelEvent`, `WebhookEvent`) ont `ENABLE ROW LEVEL SECURITY` (`20261211133633_delivery_rls`). Les autres migrations n'ajoutent que des colonnes ou valeurs d'enum à des tables existantes. Vérifié dans les fichiers uniquement, pas dans la base.
- **SQL brut** : conforme — 3 occurrences de `$queryRaw` en gabarit balisé (paramètres liés), sur `operationId` interne (`webhook-handler.ts:159`, `parcel-polling.ts:242, 294`) ; aucun `$queryRawUnsafe` / `$executeRawUnsafe` / `Prisma.raw` dans `lib/` ni `app/`.
- Remarque : C9 (unicité globale de `externalParcelId`).

### 7. Secrets et dépendances

- **Historique git** (`git log -p --all`, recherche par motifs ; valeurs non reproduites) :

| Commit | Fichier | Type | Verdict |
|---|---|---|---|
| `a41934e` | `.claude/settings.local.json` | URL Postgres Neon avec mot de passe (rôle propriétaire) | **Secret réel — C1** |
| `fddb61e` | `Dockerfile` | URL Postgres `placeholder@localhost` + variables de build | factice |
| `b5f53f6`, `ba688d9` | `.env.example` | URL Postgres d'exemple (`<ref>`, `user:…@host`) | factice |
| `2983b17` | `__tests__/scripts/partners-db-check-lib.test.ts` | URL Postgres `u:…@127.0.0.1` | factice (tests) |
| divers | `lib/env.ts`, `__tests__/**`, `AUDIT_FLOWMERCE.md`, `MANUEL_UTILISATION.md` | affectations `SECRET/TOKEN`, exemple `flk_` | valeurs de test / documentation |

- Arbre actuel : aucun secret réel trouvé ; `INTEGRATION_ENCRYPTION_KEY` de `.env.example` est un gabarit (`"..."`) ; la valeur `sk_live_…` de `__tests__/lib/crypto/encryption.test.ts` est une chaîne de test.
- **`.gitignore`** : couvre `.env`, `.env*.local`, `.claude/settings.local.json` ; pas `.env.production` & co. (C12).
- **`npm audit`** : 4 high, 0 critical (C11).

### 8. Divers

- **En-têtes** : voir C13 (pas de CSP) ; autres en-têtes présents. `vercel.json` : ajout du cron quotidien uniquement.
- **Données personnelles des clients** :
  - *Stockées* : inchangé pour `Claim` (nom, e-mail, téléphone). Nouvelles tables : `ClaimShipment` (n° de colis, de suivi, de commande, SKU et nom du produit, date de livraison), `DeliveryParcel` / `DeliveryParcelEvent` (n° et états) — **ni téléphone ni adresse**. `ReturnSession.productSku` ajouté.
  - *Lues chez les transporteurs* : téléphones ZR / Ecotrack / Zimou utilisés seulement pour la comparaison, non conservés ; champs masqués de Yalidine écartés par zod.
  - *Envoyées* : aux transporteurs à la création d'une opération (nom, téléphone, adresse saisis ou repris du colis d'origine) ; notifications logistiques au client par e-mail / WhatsApp / Telegram (`lib/services/logistics-notification.ts`), soumises à l'interrupteur `CUSTOMER_NOTIFICATIONS_ENABLED` ; payload ML enrichi de `shipment` (identifiants de colis, statuts, date de livraison).
  - *Journalisées* : aucune donnée client dans les nouveaux journaux `delivery.*` / `logistics.*`. L'adresse d'un client final n'est plus journalisée en cas d'échec d'e-mail (`lib/email.ts:92`) ; reste `err: String(err)`, dont le texte SMTP peut citer l'adresse refusée (risque faible).

---

## Récapitulatif (trié par sévérité)

| # | Sévérité | Titre | Fichier:ligne |
|---|---|---|---|
| C1 | Critique | URL Neon (rôle propriétaire) avec mot de passe dans l'historique git | `.claude/settings.local.json` @ `a41934e` |
| C2 | Haute | Relance sans contrôle « déjà créé » chez ZR / Ecotrack : doublon de colis ou de remboursement | `lib/delivery/operations.ts:104-107, 519-527, 559-568` ; `zr-express/operations.ts:153` ; `ecotrack/operations.ts:247` |
| C3 | Moyenne | `tracking_number` Ecotrack non rapproché de la commande, conservé même non vérifié | `ecotrack/shipments.ts:110-131, 207` ; `claim-verification.ts:238-259` ; `operations.ts:136` |
| C4 | Moyenne | Hôtes Ecotrack non confirmés recevant tokens et données clients | `ecotrack/companies.ts:9-12, 35, 37-38` |
| C5 | Basse | `CRON_SECRET` comparé sans temps constant | `app/api/cron/delivery-polling/route.ts:23` ; `app/api/cron/retry-ml/route.ts:33` |
| C6 | Basse | Token Ecotrack en paramètre d'URL | `ecotrack/client.ts:299, 549` |
| C7 | Basse | Webhook ZR : taille contournable sans `Content-Length`, pas de limite de débit | `app/api/webhooks/zr/[integrationId]/route.ts:30-34` |
| C8 | Basse | Affichage d'une réclamation (y compris admin) → appels transporteur et notifications | `app/dashboard/claims/[claimId]/page.tsx:186-190` |
| C9 | Basse | `externalParcelId` unique sur toute la table | `migrations/20261206221908_delivery_operations/migration.sql:104` ; `schema.prisma:742` |
| C10 | Basse | Pas de limite de débit sur la connexion d'un transporteur | `app/dashboard/delivery/actions.ts:43-63` |
| C11 | Basse | `npm audit` : 4 high (zod, prisma/effect) | `package.json` |
| C12 | Basse | `.gitignore` incomplet pour `.env.*` | `.gitignore:29-30` |
| C13 | Basse | Pas de CSP (préexistant) | `next.config.ts` |

## Ce qui est conforme

- Chiffrement AES-256-GCM des identifiants et des secrets de webhook : IV unique, AAD lié au marchand et au transporteur, clé validée, aucune valeur par défaut.
- Aucun token dans les journaux, les messages d'erreur, les réponses des actions ni les props envoyées au client ; affichage masqué.
- Isolation entre marchands sur toutes les server actions, la page de réclamation, le webhook et les routes publiques ; `vendorId` toujours issu de la session ou de la clé.
- ADMIN exclu de toute opération logistique et de la confirmation des étapes manuelles.
- `tracking_number` et `product_sku` inaccessibles au client final.
- Hôtes des 5 API fixés dans le code ; pagination confinée au même hôte ; `redirect: 'error'` ; délais de 10 s.
- Webhook ZR : signature Svix en temps constant, fenêtre de 5 min, anti-rejeu par `svix-id` unique, corps limité et non journalisé.
- Anti double clic et anti requêtes simultanées (unicité `(claimId, type)` + verrou optimiste) ; recherche de l'existant chez Yalidine, Guepex et Zimou.
- Validation automatique Ecotrack et étapes manuelles réservées au marchand propriétaire.
- RLS activée sur les 6 nouvelles tables ; SQL brut paramétré uniquement.
- Appels transporteur sur les routes publiques placés après la limite de débit en base.
- En-têtes `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS.
- Aucune donnée client dans les nouveaux journaux ; aucun téléphone ni adresse dans les nouvelles tables.

## Points non vérifiables

- Si la base Neon de C1 existe encore et si son mot de passe a été changé (connexion interdite) ; si le dépôt GitHub est ou a été public.
- Si `get/tracking/info` d'Ecotrack est limité aux colis du compte du token (C3) et si les hôtes de `companies.ts` appartiennent bien aux sociétés (C4) : nécessite des appels réels.
- Si ZR et Ecotrack acceptent une clé d'idempotence (non documenté dans `docs/livraison/`).
- L'état réel de la RLS et des politiques dans la base (seuls les fichiers de migration ont été lus).
- La présence et la force de `CRON_SECRET`, `INTEGRATION_ENCRYPTION_KEY` et `PUBLIC_WEBHOOK_BASE_URL` dans les environnements Vercel.
