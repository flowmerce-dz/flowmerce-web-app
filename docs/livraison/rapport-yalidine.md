# Rapport : intégration Yalidine (branche `feature/livraison-yalidine`)

Ce rapport couvre les prompts 0 à 6 :

| Prompt | Sujet |
|---|---|
| 0 | Préparation de la branche |
| 1 | Contrat générique des transporteurs |
| 2 | Schéma Prisma |
| 3 | Client, adaptateur et statuts Yalidine |
| 4 | Vérification du colis d'origine |
| 5 | Opérations et étapes manuelles |
| 6 | Suivi sans webhook |

Les affirmations viennent du code, de git ou de commandes exécutées le 11/12/2026 ; les commandes sont citées. Le rapport ne contient aucune clé, aucun token, aucune donnée client.

---

## 1. Résumé

- **Ce qui marche, sur la base de 1126 tests automatisés, sans aucun appel réel à Yalidine :**
  - connexion avec API ID et token ;
  - vérification du colis d'origine ;
  - échange et renvoi en point relais ;
  - remboursement et étape 1 de réparation, faits à la main par le marchand ;
  - suivi des statuts à l'ouverture d'une réclamation et une fois par jour.
- **Ce qui n'est pas vérifié :** tout ce qui dépend du comportement réel de l'API Yalidine. Plusieurs points reposent sur des suppositions (§7) : centre de retrait, colis annexe d'échange, statuts terminaux, fuseau horaire.
- **Ce qui reste à faire :**
  - un test réel (prompt 7) ;
  - deux libellés « ZR » encore visibles pour les réclamations Yalidine ;
  - le webhook Yalidine en mode manuel ;
  - les questions à poser à Yalidine (§11).

---

## 2. Commits

`git log feature/livraison..feature/livraison-yalidine` donne 6 commits. Les chiffres viennent de `git show --shortstat`.

| Hash | Message | Fichiers | Lignes +/− |
|---|---|---|---|
| `ca5cac0` | refactor(delivery): generic provider adapter contract, ZR as first adapter | 25 | +1077 / −486 |
| `71984b2` | feat(delivery): add Yalidine provider with unavailable status and manual step handling *(commit fait par l'utilisateur)* | 8 | +135 / −19 |
| `1cb840d` | feat(delivery): Yalidine client, adapter and status mapping | 17 | +1784 / −43 |
| `1c01f43` | feat(delivery): Yalidine original shipment verification | 9 | +412 / −23 |
| `2ecd42c` | feat(delivery): Yalidine operations (exchange, resend) and manual steps | 19 | +1265 / −306 |
| `37cbbd7` | feat(delivery): Yalidine status polling (on view + daily) | 12 | +933 / −7 |
| **Total** | `git diff --shortstat feature/livraison..feature/livraison-yalidine` | **56** | **+5317 / −595** |

**État des branches :**
- `feature/livraison` locale est sur `e2abcc8`. Elle a 25 commits d'avance sur `origin/feature/livraison` (`c3a46e7`, qui est son ancêtre) : ce sont les merges du prompt 0, jamais poussés, comme demandé.
- Rien n'a été poussé.

---

## 3. Architecture livraison (état final)

### 3.1 Le contrat `DeliveryProviderAdapter`

Il est défini dans `lib/delivery/types.ts`. Voici le code tel qu'il est aujourd'hui :

```ts
export interface DeliveryProviderAdapter<C, R = unknown> {
  capabilities: DeliveryCapabilities

  /** Validation du formulaire. Les messages d'erreur ne citent jamais la valeur saisie. */
  credentialsSchema: z.ZodType<C>
  /** Vérification auprès du transporteur. Ne lève jamais. */
  verify(credentials: C): Promise<DeliveryVerifyResult>
  /** Champs affichés une fois connecté ; les secrets y sont masqués. */
  display(credentials: C): DeliveryDisplayField[]
  /**
   * Téléphone du client exigé à la soumission d'une réclamation, pour les
   * marchands connectés à ce transporteur (ex. il masque celui du colis).
   */
  requiresCustomerPhone?: boolean

  /** Opérations faites par le marchand, sans appel au transporteur. */
  manualSteps?: DeliveryManualSteps
  /**
   * Les colis créés par Flowmerce partent en point relais (stop desk) : le
   * client va les retirer, aucun livreur ne passe chez lui.
   */
  stopdeskOnly?: boolean
  /**
   * Échange : le colis retour peut rester inconnu (le transporteur ne le
   * renvoie pas toujours). Sans colis retour, l'échange est suivi sur le
   * seul nouveau colis : terminé quand il est livré.
   */
  exchangeReturnOptional?: boolean

  /** Textes affichés au marchand, propres au transporteur. */
  messages: {
    /** Identifiants enregistrés indéchiffrables. */
    credentialsUnreadable: string
  }
  /** Message affichable pour une erreur levée par cet adaptateur. Jamais de secret. */
  errorMessage(err: unknown, phase: 'read' | 'create'): string

  /** Colis d'origine d'une commande (vérification d'une réclamation). Ne lève jamais. */
  findOriginalShipment(
    credentials: C,
    orderId:     string,
    options?:    { signal?: AbortSignal },
  ): Promise<OriginalShipmentLookup>

  /** Données de la fenêtre de confirmation. Relit le colis d'origine ; ne crée rien. Lève. */
  previewOperation(credentials: C, type: DeliveryOperationType, target: OperationTarget): Promise<OperationPreview>
  /**
   * Relit le colis d'origine et construit la demande de création, SANS rien
   * créer : appelée avant la prise du verrou anti double soumission. Lève.
   */
  buildOperation(credentials: C, type: DeliveryOperationType, input: OperationInput): Promise<R>
  /** Crée l'opération chez le transporteur. Lève. */
  createOperation(credentials: C, type: DeliveryOperationType, request: R): Promise<CreatedOperation>
  /** Recherche dans le catalogue du marchand (échange vers un autre produit). Lève. */
  searchCatalog?(credentials: C, keyword: string): Promise<CatalogProduct[]>

  /** Étape d'un colis d'après le nom brut de son état. `null` : aucun événement reçu. */
  parcelPhase(rawStatus: string | null): ParcelPhase
  /** Statut actuel d'un colis, pour le suivi par interrogation (`capabilities.polling`). Lève. */
  fetchParcelStatus?(credentials: C, externalParcelId: string): Promise<ParcelStatus>
  /**
   * Historique des états d'un colis, pour le suivi par interrogation
   * (lib/delivery/parcel-polling.ts). Entrées sans date lisible écartées. Lève.
   */
  fetchParcelHistory?(
    credentials:      C,
    externalParcelId: string,
    options?:         { signal?: AbortSignal },
  ): Promise<ParcelHistoryEntry[]>

  /** Suivi des colis par webhooks, si le transporteur le permet. */
  webhook?: DeliveryWebhookAdapter<C>
}
```

Ce contrat s'appuie sur quatre définitions du même fichier :
- `DeliveryCapabilities` : sept booléens, détaillés en 3.2 ;
- `OPERATION_CAPABILITY` : la capacité qu'exige chaque type d'opération ;
- `DeliveryManualSteps` : `Partial<Record<DeliveryOperationType, DeliveryManualStep>>` ;
- `DeliveryWebhookAdapter` : `{ mode: 'auto', webhookUrl, register, unregister }` ou `{ mode: 'manual', webhookUrl }`.

### 3.2 Capacités : ZR et Yalidine

Sources : `lib/delivery/zr-express/adapter.ts:47-55` et `lib/delivery/yalidine/adapter.ts:41-60`.

| Capacité / champ | ZR Express | Yalidine |
|---|---|---|
| `verifyShipment` | oui | oui |
| `exchange` | oui | oui (point relais uniquement) |
| `refund` | oui | **non** : étape manuelle `REFUND_PAID` |
| `repairPickup` | oui | **non** : étape manuelle `PRODUCT_RECEIVED` |
| `resend` | oui | oui (point relais uniquement) |
| `autoWebhook` | oui (`webhook.mode: 'auto'`) | non (pas de `webhook`) |
| `polling` | `true`, mais pas de `fetchParcelHistory` : ZR n'est donc pas interrogé | oui (`fetchParcelHistory`) |
| `searchCatalog` | oui | non |
| `requiresCustomerPhone` | — | `true` |
| `manualSteps` | — | `{ REFUND: 'REFUND_PAID', REPAIR_PICKUP: 'PRODUCT_RECEIVED' }` |
| `stopdeskOnly` | — | `true` |
| `exchangeReturnOptional` | — | `true` |

### 3.3 Arborescence de `lib/delivery/`

| Fichier | Lignes | Rôle |
|---|---|---|
| `types.ts` | 356 | Contrat des transporteurs, types et constantes pures. Importable côté client. |
| `errors.ts` | 51 | `DeliveryProviderError` (codes `unauthorized`, `rate_limited`, `unreachable`, `timeout`, `unexpected`) et `OperationInputError`. |
| `adapters.ts` | 18 | Registre `DELIVERY_ADAPTERS` : un adaptateur par valeur de l'enum. Seul point d'entrée vers les dossiers transporteurs. |
| `providers.ts` | 51 | Catalogue public des transporteurs (nom, description, `available`). Importable côté client. |
| `config.ts` | 26 | Réglage commun `PUBLIC_WEBHOOK_BASE_URL`. |
| `credentials.ts` | 60 | Identifiants déchiffrés, validés par le `credentialsSchema` de l'adaptateur. |
| `integrations.ts` | 244 | Connexion, lecture et suppression d'une intégration marchand. |
| `claim-verification.ts` | 278 | Vérification d'une réclamation à la soumission, pour tous les transporteurs. |
| `shipment-review.ts` | 31 | Pas d'approbation automatique si le colis n'est pas vérifié sans réserve. |
| `operations.ts` | 612 | Opérations logistiques : éligibilité, idempotence, création, étapes manuelles, confirmation. |
| `logistic-status.ts` | 164 | Statut logistique d'une opération et d'une réclamation (fonctions pures, serveur). |
| `logistics-view.ts` | 200 | Données de la section « Logistique » d'une réclamation. |
| `parcel-polling.ts` | 382 | Suivi sans webhook : à l'ouverture d'une réclamation et chaque jour. Limiteur de débit. |
| `tracking-webhooks.ts` | 177 | Déclaration et suppression des webhooks (`mode: 'auto'`). |
| `svix.ts` | 74 | Vérification des signatures Svix. |
| `zr-express/adapter.ts` | 112 | ZR dans le contrat commun. |
| `zr-express/client.ts` | 728 | Client HTTP ZR. |
| `zr-express/config.ts` | 31 | Réglages ZR (URL de webhook, poids par défaut). |
| `zr-express/dates.ts` | 28 | `parseZrDate`. |
| `zr-express/operation-bodies.ts` | 258 | Corps des requêtes de création ZR (fonctions pures). |
| `zr-express/operations.ts` | 168 | Aperçu, construction et création des opérations ZR, messages d'erreur. |
| `zr-express/shipments.ts` | 62 | Colis d'origine ZR et statut d'un colis. |
| `zr-express/states.ts` | 59 | Table des états ZR vers les étapes Flowmerce. |
| `zr-express/webhook-handler.ts` | 213 | Traitement d'un webhook ZR (Svix). |
| `yalidine/adapter.ts` | 90 | Yalidine dans le contrat commun. |
| `yalidine/client.ts` | 484 | Client HTTP : authentification, 429, pagination, colis, historiques, wilayas, communes, centres, création. |
| `yalidine/dates.ts` | 27 | `parseYalidineDate` (heure d'Alger, supposée). |
| `yalidine/operations.ts` | 235 | Échange et renvoi en point relais, colis annexe, messages d'erreur. |
| `yalidine/shipments.ts` | 106 | Colis d'origine, statut et historique d'un colis. |
| `yalidine/states.ts` | 139 | Les 37 statuts Yalidine, statuts terminaux, statuts de retour. |

### 3.4 Aucun fichier générique n'importe un dossier transporteur

Première commande :

```
$ grep -rnE "from .(\./|@/lib/delivery/)(zr-express|yalidine)/" lib/delivery --include="*.ts" | grep -vE "^lib/delivery/(zr-express|yalidine)/"
lib/delivery/adapters.ts:9:import { yalidineAdapter } from './yalidine/adapter'
lib/delivery/adapters.ts:10:import { zrExpressAdapter } from './zr-express/adapter'
```

Seul le registre `adapters.ts` importe les dossiers transporteurs, et c'est voulu.

Deuxième commande, sur tout le code applicatif :

```
$ grep -rnE "(zr-express|yalidine)/" app components lib --include="*.ts" --include="*.tsx" | grep -vE "^lib/delivery/(zr-express|yalidine)/"
app/api/webhooks/zr/[integrationId]/route.ts:8:// Toute la logique est dans lib/delivery/zr-express/webhook-handler.ts.
app/api/webhooks/zr/[integrationId]/route.ts:19:import { handleZrWebhook, MAX_WEBHOOK_BODY } from '@/lib/delivery/zr-express/webhook-handler'
lib/delivery/adapters.ts:9:import { yalidineAdapter } from './yalidine/adapter'
lib/delivery/adapters.ts:10:import { zrExpressAdapter } from './zr-express/adapter'
lib/delivery/parcel-polling.ts:15:// Mêmes règles que les webhooks ZR (lib/delivery/zr-express/webhook-handler.ts) :
```

Les autres résultats ne remettent pas la règle en cause : la route webhook ZR est propre à ZR, et la ligne de `parcel-polling.ts` est un commentaire.

---

## 4. Base de données

### 4.1 Migration ajoutée par la branche

**`prisma/migrations/20261211212831_yalidine_manual_step/migration.sql`**, venue du commit `71984b2` :
- `CREATE TYPE "DeliveryManualStep" AS ENUM ('REFUND_PAID', 'PRODUCT_RECEIVED')` ;
- `ALTER TYPE "DeliveryProvider" ADD VALUE 'YALIDINE'` ;
- `ALTER TABLE "DeliveryOperation"` : ajout de trois colonnes nullables, `manualConfirmedAt TIMESTAMP(3)`, `manualConfirmedById TEXT` et `manualStep "DeliveryManualStep"` ;
- contrainte `DeliveryOperation_manual_confirmation_check` : `"manualStep" IS NOT NULL OR ("manualConfirmedAt" IS NULL AND "manualConfirmedById" IS NULL)`.

Aucune table n'est créée, donc il n'y a pas de RLS à ajouter. Les opérations existantes ne sont pas modifiées.

La migration RLS `20261211133633_delivery_rls` venait de `feature/livraison-zr`. Sa présence a été vérifiée au prompt 0, mais elle ne fait pas partie des commits de cette branche.

### 4.2 Nouveautés du schéma

- **Enum `DeliveryProvider` :** ajout de la valeur `YALIDINE`.
- **Nouvel enum `DeliveryManualStep` :** `REFUND_PAID`, `PRODUCT_RECEIVED`.
- **`DeliveryOperation` :** colonnes `manualStep`, `manualConfirmedAt`, `manualConfirmedById`, et la contrainte CHECK.
- **Aucune nouvelle table.** Le suivi utilise les tables existantes `DeliveryParcel` et `DeliveryParcelEvent`. La limite de 5 minutes par réclamation utilise la table existante `ReturnRateLimit`.

### 4.3 RLS sur la base de dev

J'ai d'abord vérifié l'endpoint : l'hôte de `DATABASE_URL` est `ep-solitary-cloud-bh0thmdn-pooler…neon.tech`, base `neondb`, c'est bien la base de dev. La requête a été exécutée en transaction lecture seule (`SET default_transaction_read_only = on`) :

```sql
SELECT c.relname AS table, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind='r'
  AND c.relname IN ('DeliveryIntegration','DeliveryOperation','DeliveryParcel','DeliveryParcelEvent',
                    'WebhookEvent','ClaimShipment','ReturnRateLimit')
ORDER BY 1;
```

```
table               | rls_enabled | rls_forced | policies
ClaimShipment       | t           | f          | 0
DeliveryIntegration | t           | f          | 0
DeliveryOperation   | t           | f          | 0
DeliveryParcel      | t           | f          | 0
DeliveryParcelEvent | t           | f          | 0
ReturnRateLimit     | t           | f          | 0
WebhookEvent        | t           | f          | 0
```

La RLS est active partout, sans politique et sans forçage. Ces tables sont donc fermées aux rôles non propriétaires ; l'application, qui passe par Prisma avec le rôle propriétaire, n'est pas concernée.

Autres contrôles, sur la même connexion :
- `_prisma_migrations` : `20261211133633_delivery_rls` et `20261211212831_yalidine_manual_step` sont appliquées ;
- 31 migrations sont appliquées, pour 31 dossiers dans `prisma/migrations` ;
- les enums valent `{ZR_EXPRESS,YALIDINE}` et `{REFUND_PAID,PRODUCT_RECEIVED}` ;
- les trois colonnes `manual*` sont nullables, et la contrainte CHECK est présente.

### 4.4 Base de prod

Je ne peux pas le confirmer par une requête : je ne me suis pas connecté à la prod pour ce rapport. Voici ce qui est établi :
- au prompt 2, la seule commande de migration (`prisma migrate deploy`) a visé l'endpoint de dev `ep-solitary-cloud-bh0thmdn`, sur l'hôte direct, après vérification de l'URL ;
- `.env.local` ne pointe que vers cette base ;
- aucun outil Supabase n'a été utilisé.

Pour le vérifier toi-même, cette requête en lecture seule sur la prod doit renvoyer 0 ligne :

```sql
SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261211212831_yalidine_manual_step';
```

---

## 5. Yalidine : ce qui est implémenté

### 5.1 Connexion

**Fichiers :** `yalidine/adapter.ts`, `yalidine/client.ts` (`verifyYalidineCredentials`), `components/delivery/forms.tsx` (`YalidineFields`), `app/dashboard/delivery/*`.

**Comportement :**
- Identifiants : API ID et API token, chiffrés comme ceux de ZR.
- `verify` appelle `GET /wilayas`.
- L'affichage montre l'API ID en clair et masque le token (4 derniers caractères visibles).

**Erreurs gérées :**
- 401/403 : identifiants refusés ;
- 429 : quota atteint ;
- réseau ou délai dépassé : Yalidine injoignable ;
- réponse inattendue.

Le token n'apparaît ni dans l'URL, ni dans les journaux, ni dans les messages d'erreur. `cleanDetail` le retire des textes d'erreur Yalidine.

### 5.2 Vérification du colis d'origine

**Fichiers :** `yalidine/shipments.ts` (`findYalidineOriginalShipment`), `claim-verification.ts`.

**Recherche :** `GET /parcels?order_id=` (une page). Je garde les colis normaux et j'exclus `is_exchange` et `parcel_sub_type = 'exchange'`.

**Résultat selon le colis trouvé :**
- aucun colis, ou plusieurs (y compris quand `has_more` est vrai) : PARCEL_NOT_FOUND, et la réclamation est créée ;
- statut de retour (9 statuts, dont `Echèc livraison`) : refus PARCEL_RETURNED ;
- statut pas encore livré, ou annulé : refus PARCEL_NOT_DELIVERED ;
- `Livré` : VERIFIED.

**Date de livraison :** celle du dernier « Livré » dans `GET /histories/:tracking`, à défaut `date_last_status`.

**Téléphone et produit :**
- Pas de comparaison de téléphone : il est masqué chez Yalidine (`customerPhones: null`).
- Produit : `product_list` en texte libre. Le SKU de la réclamation est ignoré (`productSkus: false`), le rapprochement se fait par le nom, et `matchedProductSku` reste nul.

**Téléphone obligatoire :** pour un marchand dont l'intégration Yalidine est active, une soumission avec moins de 9 chiffres est refusée en 422 `CUSTOMER_PHONE_REQUIRED` (`claim-verification.ts:46`, `:180`), avec un message clair.

**Erreurs gérées :** Yalidine injoignable, en 5xx, en 429 deux fois, ou plus lent que le budget de 10 s : UNVERIFIED, et la réclamation est créée. Identifiants refusés : UNVERIFIED, et l'intégration passe « à reconnecter ».

### 5.3 Échange (automatique, point relais)

**Fichiers :** `yalidine/operations.ts`, `yalidine/client.ts` (`getCenter`, `createParcel`, `findExchangeParcels`), `operations.ts`.

**Le colis créé :** `POST /parcels` avec un seul colis.

| Champ | Valeur |
|---|---|
| `order_id` | celui d'origine suivi de `-ECH`, à défaut `FLW-<fin de l'id réclamation>-ECH` |
| `is_stopdesk`, `stopdesk_id` | point relais du colis d'origine |
| `to_wilaya_name`, `to_commune_name` | colis d'origine (identifiant traduit via `/wilayas` ou `/communes` si le nom manque) |
| `has_exchange` | `true` |
| `product_to_collect` | `product_list` d'origine |
| `firstname`, `familyname`, `contact_phone` | réclamation, préremplis et modifiables, téléphone normalisé |
| `address` | celle du centre (`GET /centers/:id`) ; à défaut son nom |
| `price` | montant encaissé |
| `freeshipping` | payeur des frais = marchand |
| dimensions, poids, valeur déclarée | colis d'origine (valeur déclarée : prix Flowmerce en priorité) |

**Colis retour :** après la création, `GET /parcels?order_id=<…-ECH>&is_exchange=1`. Le colis est retenu comme colis retour (rôle RETURN) seulement s'il y a exactement un colis `is_exchange` différent du colis principal. Sinon l'opération est suivie sur le colis principal seul.

**Idempotence :** une ligne PENDING est écrite avant l'appel, sous l'unicité (réclamation, type). Un double clic ne crée qu'un seul colis.

**Erreurs gérées :**
- colis d'origine livré à domicile : refus clair, dès la fenêtre de confirmation et à la création ;
- `stopdesk_id` absent, centre sans adresse ni nom, dimensions, produit ou valeur déclarée inconnus ;
- téléphone invalide, nom ou prénom manquant ;
- refus Yalidine : l'opération passe FAILED avec le motif, et une nouvelle tentative est possible ;
- délai dépassé à la création : message qui demande de vérifier dans Yalidine avant de réessayer ;
- recherche du colis annexe en erreur : sans effet, la création reste un succès.

### 5.4 Remboursement (étape manuelle)

**Fichiers :** `operations.ts` (`createManualOperation`, `confirmManualStep`), `logistic-status.ts`, `logistics-view.ts`, `components/claims/ClaimLogistics.tsx`, `app/dashboard/claims/[claimId]/logistics-actions.ts` (`confirmManualStepAction`).

**Comportement :**
1. Le bouton « Rembourser le client » ouvre la fenêtre (montant prérempli avec le prix du produit). L'étape est enregistrée « à faire » : `requestStatus CREATED`, `logisticStatus CREATED`, `manualStep REFUND_PAID`.
2. Le bouton « Remboursement effectué » demande une confirmation en deux temps. Il enregistre `manualConfirmedAt` et `manualConfirmedById`, puis passe l'opération à `COMPLETED` avec `completedAt`.
3. Le badge de la réclamation affiche « Remboursement à effectuer », puis « Remboursement terminé ».

Aucun appel à Yalidine, et les identifiants ne sont pas lus.

**Erreurs gérées :**
- double clic : une seule ligne ;
- double confirmation simultanée : une seule enregistrée, l'autre reçoit « Cette étape est déjà confirmée. » ;
- autre marchand, opération d'une autre réclamation, opération non manuelle : refus.

**Notification :** le client est prévenu à la confirmation (« La boutique a effectué votre remboursement. »), pas à l'enregistrement.

### 5.5 Réparation, étape 1 (étape manuelle)

**Fichiers :** les mêmes qu'en 5.4.

**Comportement :**
- « Démarrer la réparation » enregistre l'étape « à faire » `PRODUCT_RECEIVED`, avec un montant forcé à 0.
- « Produit reçu » confirme l'étape. L'opération `REPAIR_PICKUP` passe à `COMPLETED`, ce qui rend le renvoi disponible.
- Le badge affiche « Produit à recevoir », puis « Produit récupéré, à renvoyer ».

**Erreurs gérées :** les mêmes qu'en 5.4. Aucune notification client, comme pour ZR.

### 5.6 Renvoi après réparation (automatique, point relais)

**Fichiers :** les mêmes qu'en 5.3.

**Comportement :** `POST /parcels` avec `is_stopdesk: true`, l'adresse du centre, `has_exchange: false`, sans `product_to_collect`, et `order_id` d'origine suivi de `-REN`. Pas de recherche de colis annexe.

**Disponibilité :** seulement après la confirmation « Produit reçu ».

**Erreurs gérées :** les mêmes que pour l'échange.

### 5.7 Suivi à l'ouverture d'une réclamation

**Fichiers :** `parcel-polling.ts` (`refreshClaimParcels`, `applyParcelHistory`), `yalidine/shipments.ts` (`fetchYalidineParcelHistory`), `app/dashboard/claims/[claimId]/page.tsx`.

**Colis concernés :** les colis non terminés d'opérations Yalidine créées. Un colis livré, revenu au vendeur ou en échec définitif n'est plus interrogé. Les étapes manuelles et les opérations terminées sont exclues.

**Fréquence et délai :**
- au plus un rafraîchissement par réclamation toutes les 5 minutes : `checkRateLimit('delivery-poll:<claimId>', 1, 5 min)`, `parcel-polling.ts:345` ;
- budget de 4 s (`CLAIM_REFRESH_BUDGET_MS`, `parcel-polling.ts:39`), après quoi la page s'affiche avec les données qu'elle a.

**Application des statuts :**
- tri par date ;
- un même état à la même date n'est enregistré qu'une fois ;
- l'état courant ne recule jamais ;
- le statut est recalculé sous verrou `FOR UPDATE` de l'opération ;
- les événements ont le type `status.polled`.

**Notifications :** un passage à « terminé » ou « échec » envoie la notification avec `after()`.

**Erreurs :** rien ne lève, l'appel dans la page est en plus protégé par `.catch(() => null)`. Yalidine en 5xx, injoignable, en 429 ou lent : résumé en erreur, rien n'est écrit. Identifiants refusés : intégration « à reconnecter ». Base en panne : résumé `error`.

### 5.8 Suivi quotidien

**Fichiers :** `app/api/cron/delivery-polling/route.ts`, `vercel.json` (`0 3 * * *`), `parcel-polling.ts` (`pollAllParcels`).

**Comportement :**
- route protégée par `CRON_SECRET` ;
- tous les colis non terminés, les moins récemment mis à jour d'abord ;
- débit : 5 requêtes par seconde au total, et 50 par minute par compte Yalidine (le compte est l'unité des quotas) ;
- durée maximale de 240 s, la fonction étant coupée à 300 s ;
- 500 opérations au plus par passage ;
- notifications envoyées après la réponse.

**Erreurs gérées :**
- identifiants refusés : l'intégration est marquée, et ce compte s'arrête ;
- 429 : ce compte attend le passage suivant ;
- un marchand en erreur ne bloque pas les autres ;
- exception inattendue : 500 sans détail.

---

## 6. Écarts par rapport aux prompts

### Prompt 0 (préparation)

- **Conflit dans `__tests__/api/return-sessions.test.ts` :** la consigne disait de garder la version de main hors de `lib/delivery/*` et `prisma/*`. J'ai gardé **les deux** blocs `describe`, celui de main (le token n'est jamais journalisé) et celui de ZR (`product_sku`), parce que chacun testait une fonction présente après le merge. C'est un écart à la règle littérale.
- **Merges non poussés :** `feature/livraison` locale a 25 commits d'avance sur `origin/feature/livraison`, conformément à « Ne push rien ».

### Prompt 1 (contrat générique)

- **Contrat plus large que demandé :**
  - `buildOperation` construit la demande avant le verrou, pour garder l'ordre d'idempotence de ZR ;
  - `previewOperation` et `searchCatalog?` couvrent la fenêtre de confirmation et le catalogue ZR ;
  - `errorMessage` et `messages` portent les textes propres à chaque transporteur ;
  - `display` et `credentialsSchema` gèrent l'affichage et la validation des identifiants.
- **Code de résultat `'zr'` gardé :** `CreateOperationResult` garde ce code pour une erreur transporteur, par compatibilité avec les appelants. Il n'a pas été renommé.
- **Journal modifié :** le motif journalisé quand plusieurs colis sont trouvés est passé de `'ambiguous'` à `'multiple'`. C'est le seul changement observable côté ZR, et il ne touche que les journaux.
- **`logistic-status.ts` est devenu serveur uniquement :** il passe par le registre des adaptateurs, et le code client n'importe plus que ses types.
- **La route webhook reste `/api/webhooks/zr`** et importe directement `zr-express/webhook-handler`.

### Prompt 2 (schéma)

- **Commit :** « ne fais pas de commit » a été respecté. Le commit `71984b2` est le tien. Il contient le schéma, la migration et le bouchon masqué que tu as choisi (« Bouchon masqué »).
- **Modélisation :** trois colonnes nullables et une contrainte CHECK sur `DeliveryOperation`, sans table séparée. Il y a donc une étape manuelle par opération au plus.
- **Application de la migration :** sur l'hôte direct de Neon (sans `-pooler`), en passant `DIRECT_URL` en variable d'environnement, sans modifier `.env.local`.

### Prompt 3 (client, adaptateur, statuts)

- **`/centers` :** la liste n'est pas implémentée. Seul `GET /centers/:id` a été ajouté, au prompt 5.
- **Phase `FAILED` ajoutée** pour Annulé, Colis abandonné, Échange échoué et Switch annulé. ZR ne l'utilise pas.
- **`Echèc livraison` est rangé en IN_TRANSIT** (« en cours »), mais il figure dans les statuts de retour (voir prompt 4).
- **Destinataire saisi par le marchand :** c'était ton choix (« Saisie confirmation »). Le prompt 5 l'a remplacé : nom et téléphone de la réclamation, adresse du centre.
- **Texte d'aide du formulaire neutre :** je n'ai pas inventé de chemin de menu Yalidine.
- **Pagination :** 20 pages au plus. `findParcelsByOrderId` ne lit qu'une page, et `has_more` est traité comme « plusieurs colis ».
- **Erreur de création partielle :** elle lève `YalidineError('unexpected', 200, motif)`.

### Prompt 4 (vérification)

- **Exclusion des colis annexes :** sur `is_exchange`, et aussi sur `parcel_sub_type = 'exchange'`.
- **Date de livraison :** quand « Livré » est absent de l'historique, je prends `date_last_status`.
- **Statuts de retour :** 9 statuts, dont `Echèc livraison`. Une tentative de livraison échouée suffit donc à refuser une réclamation.
- **Téléphone obligatoire, côté serveur seulement :**
  - le contrôle se fait dans `verifyClaimShipment`, **après** les limites de tentatives (`return-submission.ts:340-369`) : une soumission sans téléphone consomme une tentative ;
  - le champ téléphone du formulaire hébergé **n'est pas** devenu obligatoire ;
  - le seuil « utilisable » de 9 chiffres est un choix de ma part.
- **Ajout non demandé :** `productSkus` sur le contrat. Sans lui, Yalidine levait le drapeau PRODUCT_NOT_MATCHED, qui bloque l'approbation automatique.

### Prompt 5 (opérations)

- **Colis d'origine livré à domicile :** l'échange et le renvoi sont refusés (« créez-le depuis votre espace Yalidine »). Le prompt ne précisait pas ce cas.
- **Nom et téléphone :** ils viennent de la réclamation, comme demandé, mais **restent modifiables** dans la fenêtre. Un nom d'un seul mot laisserait sinon le nom de famille vide.
- **Adresse :** celle du centre. Si elle manque, j'utilise **le nom du centre** (ajout).
- **Colis annexe :** recherché avec l'`order_id` **du nouveau colis** (`…-ECH`), retenu seulement s'il est unique, et cherché **une seule fois**, à la création.
- **Étapes manuelles en deux temps :** enregistrement « à faire » avec un montant, puis confirmation. Elles sont déclarées par un nouveau champ du contrat, `manualSteps`, et non par `capabilities`, qui reste à `false` pour `refund` et `repairPickup`.
- **Confirmation d'une étape manuelle :**
  - elle n'exige pas que l'intégration soit active ;
  - elle n'est pas annulable dans l'interface.
- **Notifications :**
  - rien n'est envoyé à l'enregistrement d'une étape manuelle ;
  - rien à la confirmation « Produit reçu » ;
  - les textes e-mail et Telegram ont été généralisés (nom du transporteur, point relais, remboursement manuel, en trois langues). Ce n'était pas demandé, mais les textes disaient « ZR Express » pour Yalidine.
- **Règle `exchangeReturnOptional` :** sans colis retour, un échange Yalidine est terminé quand le colis principal est livré.
- **Renommages :** `ZrLogistics` devient `ClaimLogistics`, et `searchZrCatalogAction` devient `searchCatalogAction`.
- **Oublis :** deux libellés « ZR » restent et s'affichent aussi pour Yalidine :
  - `components/claims/ShipmentBadges.tsx:10` : « Vérifiée ZR » ;
  - `app/dashboard/claims/[claimId]/page.tsx:65` : « Logistique ZR », dans le journal des notifications.

### Prompt 6 (suivi)

- **Cron dédié** `/api/cron/delivery-polling` plutôt que `retry-ml`. J'ai vérifié sur la page Vercel « Cron Jobs usage and pricing » : le plan Hobby autorise 100 crons par projet, une fois par jour au plus, à l'heure près.
- **Format `crons` de `vercel.json`**, comme les crons existants. Vercel recommande désormais Schedules, qui remplace Cron Jobs ; je n'ai pas migré.
- **Limite de 5 minutes :** elle passe par la table existante `ReturnRateLimit`, sans nouvelle colonne. Une erreur de base empêche le rafraîchissement.
- **Rafraîchissement synchrone à l'ouverture**, avec un budget de 4 s : la page peut attendre jusqu'à environ 4 s.
- **Débit :** en plus des 5 requêtes par seconde au total demandées, j'ai ajouté **50 par minute par compte**, qui est aussi un quota Yalidine. Avec 240 s et 500 opérations au plus, cela donne environ 200 colis par compte et par passage.
- **Pages d'historique :** les pages suivantes de `/histories` ne sont pas comptées par le limiteur.
- **`Echèc livraison` n'est pas un retour pour le suivi** (`isYalidineReturning`), alors qu'il l'est pour la vérification.
- **Lecteur de rôle :** le suivi tourne quel que soit le lecteur, admin compris, avec les identifiants du marchand.
- **Code mort :** `fetchParcelStatus` existe dans le contrat et chez les deux transporteurs, mais aucun code ne l'appelle. Le suivi utilise l'historique.

---

## 7. Suppositions confrontées à la doc officielle

Le 12/12/2026, chaque supposition a été comparée à la documentation officielle de l'API Yalidine, lue dans l'espace fournisseur le 11/12/2026 et recopiée dans `docs/livraison/yalidine-api.md` (le « § » de la colonne Doc renvoie à ce fichier). Trois verdicts :
- **Confirmée** : la doc le dit ;
- **Contredite** : la doc dit autre chose, et le code a été corrigé ;
- **Non documentée** : la doc ne le dit pas.

| # | Supposition | Verdict | Doc | Correction ou état du code |
|---|---|---|---|---|
| 1 | Liste des 37 statuts, issue de projets open source | **Confirmée** : les 37 valeurs du code sont exactement les 37 officielles, à l'octet près. Seule précision : « Alerte résolue » n'existe que dans `/histories`. | §5 | Source citée dans le code, liste officielle dans l'ordre de la doc (`YALIDINE_OFFICIAL_STATUSES`, `states.ts:12-32`), test qui relit la doc et compare (`yalidine-states.test.ts`). |
| 2 | Statuts terminaux : Livré, Retourné au vendeur, Annulé, Colis abandonné, Echange échoué, Switch annulé | **Non documentée** : la doc fait la même déduction, « non confirmée ». | §5 | Inchangé (`states.ts:84-96`). |
| 3 | Statuts de retour (9), dont `Echèc livraison` | **Confirmée** pour la liste : ce sont les statuts de retour d'un colis refusé. L'ordre exact n'est pas documenté. | §4e | Inchangé (`states.ts:98-113`). |
| 4 | `Echèc livraison` n'est pas un retour pour le suivi (« Yalidine retente ») | **Contredite** : la doc en fait le premier statut du retour. La tentative ratée a son propre statut, `Tentative échouée`. | §4e, §6 | `isYalidineReturning` supprimée. Le suivi utilise `isYalidineReturnStatus`, comme la vérification (`shipments.ts:93`) : un colis Flowmerce en `Echèc livraison` passe l'opération en échec, et `Tentative échouée` reste « en cours ». |
| 5 | Dates à l'heure d'Alger (UTC+1) | **Non documentée** : format `YYYY-MM-DD HH:MM:SS` confirmé, fuseau non précisé. | §5 | Inchangé, commentaire mis à jour (`dates.ts:3-6`). |
| 6 | `GET /parcels/:tracking` renvoie l'objet, ou `{ data: [colis] }` | **Confirmée en partie** : l'exemple de la doc est un objet colis seul. La forme `{ data: […] }` n'y figure pas. | §3.2, §3.8 | Les deux formes restent acceptées, par prudence (`client.ts:337`). |
| 7 | `GET /centers/:id` : même forme ; le champ `address` existe | `address` **confirmé** (ainsi que `center_id` = `stopdesk_id`). Forme de la réponse unitaire **non documentée**. | §7 | Inchangé, commentaire mis à jour (`client.ts:422`). |
| 8 | Yalidine accepte l'adresse du centre dans `address` pour un stop desk | **Non documentée** : `address` (« adresse du destinataire ») est obligatoire sans condition, même en stop desk. Rien ne dit qu'une adresse de centre est acceptée. | §3.1 | Inchangé ; toujours « à confirmer en test réel » (`operations.ts:153-158`). |
| 9 | Colis annexe `is_exchange` créé pour un échange, sous le même `order_id`, filtre `is_exchange=1` accepté | Colis annexe et filtre **confirmés**. Lien avec le colis principal (même `order_id`) **non documenté** : pas de `parent_tracking`. | §3.2, §4a | Commentaire mis à jour (`client.ts:378-384`). La recherche reste au mieux : à la création, puis à chaque rafraîchissement. |
| 10 | Sens de `is_exchange` et de `parcel_sub_type = 'exchange'` | `is_exchange` **confirmé** (le colis est l'annexe d'un échange). Valeur `exchange` de `parcel_sub_type` **non documentée** quant à son sens. | §3.2, §3.7 | Inchangé : les deux marquent un colis annexe (`shipments.ts:42`, `operations.ts:229-234`). |
| 11 | Réponse de `POST /parcels` indexée par `order_id`, avec `success`, `tracking`, `message` ; succès partiel possible | **Confirmée**. | §3.1 | Inchangé (`client.ts:480-494`). |
| 12 | Yalidine refuse un `order_id` déjà utilisé, donc pas de doublon en cas de nouvelle tentative | **Contredite** : l'unicité ne vaut qu'à l'intérieur d'une requête, et plusieurs colis peuvent porter le même `order_id`. | §3.1, §3.2 | Avant de créer, le colis est cherché sous son `order_id` : s'il existe déjà (premier envoi abouti malgré un délai dépassé), il est repris sans POST ; s'il y en a plusieurs, refus (`existingParcel`, `operations.ts:267-291`). Message de délai dépassé corrigé. |
| 13 | Champs exigés à la création | **Confirmée** pour la liste : `YalidineParcelInput` porte exactement les champs obligatoires. **Contredite** pour les types : `price`, `declared_value`, dimensions et poids sont des **entiers**, avec `price` et `declared_value` entre 0 et 150000. | §3.1 | Valeurs arrondies à l'entier. Montant ou valeur déclarée au-delà de 150000 DA : refus avant tout appel. Dimensions et poids : 0 accepté, une valeur absente est toujours refusée (`operations.ts:122-127`, `buildYalidineOperation`). |
| 14 | `price` est le montant encaissé ; `freeshipping` = frais à la charge du marchand | **Confirmée**. | §3.1 | Inchangé (`operations.ts:213`, `:217`). |
| 15 | `Retry-After` en secondes ou en date HTTP ; 1 s sans en-tête ; pas d'attente au-delà de 10 s | Secondes **confirmées**. Forme date, 1 s par défaut et plafond de 10 s : **non documentés** (ce sont des choix de Flowmerce). La doc ajoute que des dépassements répétés suspendent l'accès. | §1 | Inchangé (`client.ts:31-33`, `:102`). |
| 16 | Quotas 5/s, 50/min, 1000/h, 10000/j | **Confirmée**. Précision : fenêtres fixes ouvertes par la première requête. Le limiteur de Flowmerce, à fenêtres glissantes, est au moins aussi strict. | §1 | Commentaire mis à jour (`client.ts:10-13`). |
| 17 | Pagination par `links.next` ou `links.after` | **Confirmée** : la doc elle-même est ambiguë et dit de gérer les deux. | §1 | Inchangé (`client.ts:222`). |
| 18 | Champs masqués en GET : `firstname`, `familyname`, `contact_phone`, `address` | **Confirmée**, avec en plus `phone_number` et le téléphone de `qr_text`, en GET et en PATCH. | §1 | Aucun de ces champs n'est lu (`ParcelSchema`, `client.ts:297`). Commentaire mis à jour (`client.ts:15-18`). |
| 19 | Entrées de `/histories` : `status`, `date_status`, `reason` | **Confirmée** (plus `tracking`, centre, wilaya et commune, non lus). | §5 | Inchangé (`client.ts:360`). |
| 20 | « Livré » est le seul statut de livraison | **Non documentée** : la doc ne donne pas le sens des statuts. « Livré » est le seul libellé de livraison de la liste officielle. | §5 | Inchangé (`states.ts:64`). |
| 21 | Un téléphone utilisable a au moins 9 chiffres | **Confirmée** : `contact_phone` commence par 0, suivi de 9 chiffres (mobile) ou 8 (fixe), soit 9 chiffres au minimum. `normalizeAlgerianPhone` accepte ces deux formats. | §3.1 | Inchangé (`claim-verification.ts:48`, `operations.ts:115`). |
| 22 | `DELETE /parcels/:tracking` (ajout du 12/12) | **Confirmée** : seulement en « En préparation ». Réponse `{ tracking, deleted }` par colis ; enveloppe (objet ou tableau) **non documentée**, l'exemple de la doc étant invalide. | §3.4 | `deleteParcel` relit le statut, ne supprime qu'en « En préparation », et ne tient le colis pour supprimé que si `deleted` vaut true pour ce tracking (`client.ts:543`). |
| 23 | Hobby : le cron part entre 3 h et 3 h 59 UTC | Hors Yalidine : source Vercel, inchangée. | — | `vercel.json:9`. |

---

## 8. Tests et vérifications

### 8.1 Résultats actuels (exécutés le 11/12/2026, sur `37cbbd7`)

| Vérification | Résultat |
|---|---|
| `npm run typecheck` | code de sortie 0 |
| `npm run lint` | 0 erreur, 41 avertissements, tous dans des fichiers non modifiés par la branche (contrôlé fichier par fichier) |
| `vitest run` | 76 fichiers, **1126 tests, 1126 réussis**, 0 échoué, 0 ignoré |
| `npm run build` | code de sortie 0 (la route `/api/cron/delivery-polling` est générée) |

Aucune vérification n'échoue.

### 8.2 Nouveaux fichiers de test

| Fichier | Tests | Couverture |
|---|---|---|
| `__tests__/lib/delivery/adapter-contract.test.ts` | 6 | Chaque valeur de l'enum a un adaptateur ; capacités et opérations proposées ; aucun import transporteur dans le code générique |
| `__tests__/lib/delivery/fake-yalidine.ts` | — | Faux serveur Yalidine : en-têtes, 401, champs masqués, pagination, création, centres, colis annexe, pannes, appel qui ne répond jamais |
| `__tests__/lib/delivery/yalidine-client.test.ts` | 22 | En-têtes, 429 et `Retry-After`, délais, pagination `next`/`after`, liens hors API refusés, token absent des erreurs |
| `__tests__/lib/delivery/yalidine-states.test.ts` | 24 | Les 37 statuts, accents, casse, NFC/NFD, inconnu, terminaux, retours |
| `__tests__/lib/delivery/yalidine-adapter.test.ts` | 9 | Contrat, identifiants, `findOriginalShipment`, vérification de bout en bout |
| `__tests__/lib/delivery/yalidine-claim-verification.test.ts` | 35 | Tous les cas de vérification et le téléphone obligatoire |
| `__tests__/api/returns-yalidine.test.ts` | 4 | `POST /api/v1/returns` : 201 VERIFIED, 422 sans téléphone, 422 colis retourné, 201 UNVERIFIED |
| `__tests__/lib/delivery/yalidine-operations.test.ts` | 45 | Échange et renvoi en point relais, centre, colis annexe, étapes manuelles, idempotence, isolation, vue, statuts, historique |
| `__tests__/lib/services/logistics-notification-texts.test.ts` | 7 | Textes ZR inchangés, point relais Yalidine, remboursement manuel, Telegram en trois langues |
| `__tests__/lib/delivery/parcel-polling.test.ts` | 20 | Ordre, doublons, état plus ancien, livré, échec, limite de 5 minutes, pannes, budget, limiteur, passage quotidien |
| `__tests__/api/cron-delivery-polling.test.ts` | 3 | 401 sans secret, bilan, notifications après réponse, 500 |

`fake-db.ts` a été étendu, avec des ajouts seulement : `findMany`, `createMany`, le filtre `in` et les colonnes `manual*`.

### 8.3 Ce qui n'est pas testé

- **Aucun appel réel à l'API Yalidine.** Tous les tests remplacent `fetch` par le faux serveur, qui reproduit le contrat **supposé** (§7). Il en découle que ces points ne sont pas vérifiés :
  - la création d'un vrai colis ;
  - le contenu réel de `/centers/:id` ;
  - le colis annexe d'échange ;
  - les vrais statuts et les vraies dates ;
  - le comportement réel sur 429.
- **Pas de test de l'interface** : rendu de `ClaimLogistics`, boutons, fenêtre.
- **Pas de test de la page** `/dashboard/claims/[claimId]`. L'appel à `refreshClaimParcels` est protégé, mais n'est pas testé au niveau de la page.
- **Les server actions** `confirmManualStepAction`, `createLogisticsAction` et `searchCatalogAction` ne sont pas testées directement ; le service sous-jacent l'est.
- **Envoi effectif des notifications :** les textes sont testés, pas l'envoi.
- **Exécution du cron sur Vercel**, et durée réelle face aux quotas.
- **Migration** : appliquée sur dev, sans test automatisé.

---

## 9. Impact sur ZR

**Ce qui a changé :**
- La logique propre à ZR a été déplacée dans `lib/delivery/zr-express/` : nouveaux fichiers `config.ts`, `dates.ts`, `operations.ts`, `shipments.ts`.
- `ZrExpressError` et `OperationBodyError` héritent maintenant des erreurs génériques.
- ZR passe par le contrat commun (`zr-express/adapter.ts`).
- Les fonctions génériques (`operations.ts`, `claim-verification.ts`, `logistic-status.ts`, `tracking-webhooks.ts`, `credentials.ts`, `logistics-view.ts`) passent par `DELIVERY_ADAPTERS`.
- Effets visibles :
  - le motif journalisé pour plusieurs colis est passé de `ambiguous` à `multiple` ;
  - la section de la réclamation s'appelle « Logistique ZR Express » au lieu de « Logistique ZR » ;
  - les textes de l'interface sont paramétrés par le nom du transporteur ;
  - les textes de notification restent identiques par défaut, et un test le vérifie.

**Tests ZR :** seules des lignes d'import ont changé, aucune assertion.

```
$ git diff feature/livraison..HEAD -- __tests__/lib/delivery/claim-verification.test.ts __tests__/lib/delivery/operations.test.ts
claim-verification.test.ts : - parseZrDate (import depuis claim-verification)  + import { parseZrDate } from '@/lib/delivery/zr-express/dates'
operations.test.ts         : - zrErrorMessage (import depuis operations)       + import { zrErrorMessage } from '@/lib/delivery/zr-express/operations'
```

Les autres tests ZR ne sont pas modifiés par la branche : `zr-express-client`, `zr-express-parcels`, `zr-webhook`, `operation-bodies`, `logistic-status`, `tracking-webhooks`, `integrations`, `webhooks-zr`, `returns-zr`, `fake-zr.ts`. Tous passent dans les 1126 tests.

---

## 10. Risques et dette technique

**TODO dans le code :** aucun. `grep -rnE "TODO|FIXME|XXX|HACK"` sur les fichiers de la branche ne trouve que les noms de constantes `MANUAL_STEP_TODO_LABELS` (`logistic-status.ts:120`) et `MANUAL_TODO` (`ClaimLogistics.tsx:54`).

**Points fragiles :**
1. **Tout le contrat Yalidine est supposé** (§7). Une différence de forme de réponse (centre, création, historique) fera échouer les opérations, avec un message « réponse inattendue ».
2. **Colis retour d'échange rarement retrouvé :** s'il n'est pas trouvé à la création, il ne le sera jamais. L'échange est alors terminé dès la livraison du nouveau produit, sans attendre le retour de l'ancien chez le marchand.
3. **`Echèc livraison` traité différemment** par la vérification (refus) et par le suivi (en cours) : c'est voulu, mais incohérent en apparence.
4. **Rafraîchissement synchrone de 4 s** sur la page d'une réclamation quand Yalidine est lent.
5. **Débit plafonné :** environ 200 colis par compte et par jour ; au-delà, le retard s'accumule. Les pages d'historique hors limiteur peuvent dépasser un peu le quota.
6. **Limite de 5 minutes stockée dans `ReturnRateLimit`**, la table des limites de soumission : clés `delivery-poll:*` mêlées aux autres, sans purge dédiée.
7. **Étape manuelle confirmée par erreur :** aucune annulation dans l'interface. Il faut corriger en base.
8. **`fetchParcelStatus` jamais appelé** : du code mort chez les deux transporteurs.
9. **Code de résultat `'zr'`** dans `CreateOperationResult`, pour toutes les erreurs transporteur.
10. **Libellés « ZR » encore visibles** pour Yalidine : `components/claims/ShipmentBadges.tsx:10` et `app/dashboard/claims/[claimId]/page.tsx:65`.
11. **Route webhook propre à ZR** (`/api/webhooks/zr`) : il n'existe pas de route générique pour un webhook manuel Yalidine.
12. **Cron au format `crons`**, ancien format de Vercel, que Schedules remplace.

**Code proche, dupliqué :**
- `SingleParcelSchema` et `SingleCenterSchema` (`client.ts:331`, `client.ts:413`) suivent la même logique « objet ou `data[0]` ».
- La mise à jour du colis et le recalcul du statut dans `parcel-polling.ts` (`applyParcelHistory`) reprennent la logique de `zr-express/webhook-handler.ts:154-196`, sans fonction commune.
- La garde `CRON_SECRET` est recopiée dans chaque route de cron.

---

## 11. Reste à faire

### Prompt 7 : test réel

La doc ne prévoit pas de sandbox (§1) : le test se fait sur un vrai compte.
1. connexion ;
2. vérification sur un vrai `order_id` ;
3. `GET /centers/:id` : forme de la réponse ;
4. création d'un échange : l'adresse du centre est-elle acceptée dans `address` ? Un colis annexe apparaît-il, et sous quel `order_id` ?
5. suppression du colis créé avec `deleteParcel`, tant qu'il est « En préparation » : enveloppe réelle de la réponse `{ tracking, deleted }`.

Il faut confirmer les lignes « non documentée » du §7 : 5, 6, 7, 8, 9, 10 et 22.

### Webhook Yalidine

La doc décrit les webhooks (§6). Ils ne se déclarent que depuis le dashboard, sans API : c'est le mode `manual` du contrat. À faire :
- route de réception générique (HTTPS) ;
- réponse au challenge : `GET` avec `subscribe` et `crc_token`, renvoyer `crc_token` en 2xx en moins de 10 s. Yalidine le refait de temps en temps, et le webhook est désactivé si cela échoue ;
- signature `X-YALIDINE-SIGNATURE` = HMAC-SHA256 du corps brut avec le secret du webhook (hexadécimal supposé ; l'encodage n'est pas précisé) ;
- dédoublonnage sur `event_id`, tri sur `occurred_at` (aucun ordre garanti), plusieurs événements par requête ;
- `parcel_status_updated` ne porte que `tracking`, `status` et `reason` ;
- réponse 2xx en moins de 10 s, traitement ensuite. Après 7 échecs (environ 40 h), le webhook est désactivé ;
- `webhook: { mode: 'manual', webhookUrl }` dans l'adaptateur, puis affichage de l'URL et saisie du secret sur la carte Yalidine. Aujourd'hui `tracking: 'unsupported'`.

Le suivi par interrogation resterait en secours.

### Questions à envoyer à Yalidine (developer@yalidine.com)

1. Comment obtenir le tracking du colis annexe d'un échange et le relier au colis principal ? Porte-t-il le même `order_id` ?
2. Quels statuts sont terminaux ? Que signifient les statuts (en particulier `Echèc livraison` par rapport à `Tentative échouée`) ?
3. Dans quel fuseau horaire sont `date_status` et `date_last_status` ?
4. En stop desk, l'adresse du centre convient-elle dans `address` ?
5. Forme exacte des réponses de `GET /centers/:id`, `GET /parcels/:tracking` et `DELETE /parcels/:tracking` ?
6. Que signifient les valeurs `exchange`, `rcc`, `rccback`, `sm` et `accuse` de `parcel_sub_type` ?
7. Peut-on créer par l'API un enlèvement seul, avec ou sans remise d'argent (remboursement, réparation) ?
8. Encodage de la signature des webhooks (hexadécimal ?).

### Autres points

- Pouvoir annuler une étape manuelle confirmée par erreur.
- Supprimer ou utiliser `fetchParcelStatus`.
- Renommer le code de résultat `'zr'`.
- Migrer `vercel.json` vers Schedules.
- Compter les pages d'historique dans le limiteur.
- Un échange déjà terminé (nouveau colis livré, sans colis retour connu) n'est plus interrogé : son colis retour n'est plus cherché.
- `shipments.ts:42` compare `parcel_sub_type` à `'exchange'` en tenant compte de la casse ; `operations.ts` l'ignore. À aligner.
- Pousser les branches et ouvrir la PR, quand tu le décides.

Fait le 12/12 : libellés « ZR » corrigés, téléphone obligatoire dans le formulaire hébergé et contrôlé avant les limites de tentatives, colis retour recherché à chaque rafraîchissement, `deleteParcel`, logique de `Echèc livraison` relue (ligne 4 du §7).

---

## 12. Comment tester manuellement (en local)

> ⚠️ **Avant de commencer :**
> - La base de dev est une copie de la prod sur Neon.
> - Les étapes ci-dessous appellent la **vraie API Yalidine** avec ton compte.
>   - Lectures sans effet : `GET /wilayas`, `/parcels`, `/histories`, `/centers`.
>   - **Seul « Confirmer » sur un échange ou un renvoi crée un vrai colis** (`POST /parcels`). Arrête-toi avant si tu ne veux pas créer de colis : c'est le test du prompt 7.
> - Les envois au client sont coupés en local par défaut (`CUSTOMER_NOTIFICATIONS_ENABLED` absente, hors production). Pour être sûr, mets `CUSTOMER_NOTIFICATIONS_ENABLED="false"` dans `.env.local`.

1. **Démarrer :** `git checkout feature/livraison-yalidine`, `npm install`, `npx prisma generate`, puis `npm run dev`. Connecte-toi avec un compte **marchand** (pas admin).
2. **Connecter Yalidine :** ouvre `/dashboard/delivery`.
   - Carte « Yalidine » : saisis l'API ID et l'API token, puis connecte.
   - Attendu : « connecté », l'API ID visible, le token masqué (`••••••••xxxx`).
   - Avec un faux token : « API ID ou API token refusé par Yalidine ».
3. **Créer une réclamation de test :** il faut un **vrai colis Yalidine de ton compte, livré en point relais** pour tester l'échange et le renvoi. Note son `order_id`.
   - Soumets une réclamation pour cet `order_id` par le formulaire hébergé du marchand (lien de retour), ou par `POST /api/v1/returns` avec une clé API du marchand.
   - **Sans téléphone :** refus « Le numéro de téléphone est obligatoire… ».
   - **Avec un téléphone :** la réclamation est créée. Dans son détail, le badge doit afficher « Vérifiée ZR ». Ce libellé est un oubli connu (§6) ; le colis Yalidine est bien vérifié.
   - **Avec un `order_id` inconnu :** « Colis introuvable », et aucune action logistique ne sera proposée.
4. **Approuver :** dans le détail de la réclamation, prends la décision voulue (Échange, Remboursement ou Réparation).
   - La section « Logistique Yalidine » apparaît avec le bouton correspondant : « Créer l'échange », « Rembourser le client » ou « Démarrer la réparation ».
5. **Remboursement (manuel, aucun appel à Yalidine) :**
   1. Clique « Rembourser le client ». Le montant est prérempli ; confirme.
   2. Attendu : l'opération affiche « À faire par vous », et le badge « Remboursement à effectuer ».
   3. Clique « Remboursement effectué », puis « Oui, confirmer ».
   4. Attendu : « Remboursement effectué », la ligne « Confirmée le … », et le badge « Remboursement terminé ».
   5. Rouvre la page : plus aucun bouton.
6. **Réparation :**
   1. « Démarrer la réparation », puis confirme : l'étape est à faire, le badge affiche « Produit à recevoir ».
   2. « Produit reçu », puis « Oui, confirmer » : le bouton « Renvoyer au client » apparaît.
   3. Ouvre la fenêtre. Attendu : nom et téléphone de la réclamation, pas de champ adresse, et la mention « Colis en point relais ».
   4. **Ne confirme pas** si tu ne veux pas créer de colis.
7. **Échange :** ouvre « Créer l'échange ».
   - Colis d'origine en point relais : produit présélectionné, nom et téléphone préremplis, mention du point relais.
   - Colis livré à domicile : message « Chez Yalidine, Flowmerce ne crée ce colis qu'en point relais… ».
   - Confirmer crée un vrai colis (prompt 7).
8. **Suivi à l'ouverture :** une fois une opération Yalidine créée, rouvre la réclamation.
   - L'historique du colis se remplit depuis `/histories`.
   - Une réouverture dans les 5 minutes ne rappelle pas Yalidine.
   - Avec Yalidine injoignable (réseau coupé), la page s'affiche quand même après environ 4 s au plus.
9. **Suivi quotidien (à la main) :**
   ```
   curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/delivery-polling
   ```
   Attendu : un JSON `{ polled, newEvents, errors, transitions }`. Sans en-tête : 401.
10. **Admin :** connecté en admin, la section « Logistique » est en lecture seule, sans boutons ni confirmation.
