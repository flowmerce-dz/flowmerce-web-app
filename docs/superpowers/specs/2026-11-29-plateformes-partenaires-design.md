# Connexion des plateformes e-commerce partenaires — conception

Date : 2026-11-29 · Branche : `feat/plateformes-partenaires` (depuis
`feat/fraud-score-product-issues`, elle-même issue de `main` + WhatsApp + score
de fraude ajusté) · Taille : projet

Les éléments marqués **[choix]** sont des décisions de l'implémenteur, non
demandées explicitement : à relire.

## 1. Intention

Permettre à une plateforme e-commerce externe (Flowmerce Sites d'abord, kio.dz
ensuite, puis d'autres) de connecter ses vendeurs à Flowmerce sans qu'ils
ressaisissent d'identifiants : un bouton « Consulter les retours sur
Flowmerce » chez le partenaire, une autorisation explicite du vendeur sur
Flowmerce, puis un accès direct au tableau de bord par ticket à usage unique.

Mécanisme générique, inspiré d'OAuth 2.0 « authorization code + PKCE » : une
seule API pour tous les partenaires, aucune intégration spécifique.

## 2. Objectifs, non-objectifs, anti-objectifs

**Objectifs**
- Préparation serveur-à-serveur d'une demande, autorisation explicite, échange
  de code contre la clé API du vendeur, entrée par ticket, statut, révocation.
- Création de compte (cas A) et liaison d'un compte existant (cas B) sans
  jamais rattacher un compte sur la seule base de l'e-mail.
- Administration des partenaires, page vendeur « Applications », définition
  facultative d'un mot de passe, documentation publique.
- Sécurité effective et testée (§9).

**Non-objectifs (hors périmètre)** — inchangés : calcul du score de fraude,
format des téléphones, signalement des refus, détection des problèmes produit,
API de retours et leur contrat, règles métier des retours, paiement.
`FREE_UNTIL` est seulement exposé, aucun mécanisme de facturation.

**Anti-objectifs** — ce qui ferait échouer le chantier même « fonctionnel » :
- un compte existant rattaché sans preuve (connexion ou code e-mail) ;
- un secret, une clé, un code ou un ticket lisible en base ou dans les logs ;
- une redirection vers une adresse non enregistrée ;
- un vendeur en attente qui accède à des fonctions métier ;
- une régression de la connexion classique, des clés manuelles ou des API de
  retours.

## 3. Contraintes

- Ne rien commiter ni pousser sans autorisation ; aucune modification locale
  écrasée.
- Réutiliser : NextAuth v5 (JWT), `checkVendorAccess`, `validateApiKey`,
  `hashApiKey`/`generateApiKey` (`lib/utils.ts`, SHA-256 + CSPRNG),
  `checkRateLimit` (`lib/rate-limit.ts`, table `ReturnRateLimit`), transport
  `nodemailer` Gmail (comme `lib/services/notification.ts` sur cette branche —
  pas de `lib/mailer`), `lib/logger`, `lib/env`, composants
  `components/dashboard/ui`.
- Pas de refactorisation générale.
- Migration strictement additive (aucune suppression de colonne ou de donnée).
- Cette branche n'a pas de CSP (celle de `develop` n'est pas dans la lignée) ni
  de règle `Cache-Control` sur `/api` : les en-têtes nécessaires sont ajoutés
  explicitement aux nouvelles routes.

## 4. Approches retenues (choisies par l'utilisateur)

1. **Session par ticket — 1A :** deuxième fournisseur NextAuth Credentials
   `partner-ticket` à côté du fournisseur mot de passe. Il consomme le ticket
   dans `authorize()`. Écarté : fabriquer le JWT et le cookie à la main (1B),
   qui duplique la gestion de cookie de NextAuth.
2. **Retour vers le partenaire — 2A :** la Server Action d'autorisation renvoie
   l'URL de retour validée ; le navigateur y va par `window.location.assign`.
   Fonctionne avec ou sans CSP `form-action 'self'` (présente sur `develop`).
   Écarté : CSP dynamique par partenaire (2B).
3. **Identité — B :** si le vendeur est déjà connecté, il choisit explicitement
   « Lier à mon compte connecté (e-mail) » ; si l'e-mail déclaré correspond à
   un compte existant, connexion (mot de passe) ou code e-mail obligatoire ;
   jamais de rattachement automatique. Écarté : liaison stricte par e-mail
   déclaré (A), qui crée des doublons quand l'e-mail diffère chez le partenaire.

## 5. Modèle de données

Migration unique `prisma/migrations/2026112912000_partner_platforms` (nom
exact laissé au constructeur, horodatage postérieur à
`20261113150000_claim_decision_history`).

### Nouveaux enums
- `PartnerAppStatus` : `PENDING`, `APPROVED`, `SUSPENDED`.
- `PartnerLinkStatus` : `ACTIVE`, `REVOKED`.
- `PartnerAuditAction` : `PARTNER_CREATED`, `PARTNER_UPDATED`,
  `PARTNER_APPROVED`, `PARTNER_SUSPENDED`, `PARTNER_SECRET_ROTATED`,
  `CONNECT_REQUEST_CREATED`, `EMAIL_CODE_SENT`, `EMAIL_CODE_FAILED`,
  `EMAIL_CODE_VERIFIED`, `ACCOUNT_CREATED`, `AUTHORIZED`, `DENIED`,
  `CODE_EXCHANGED`, `CODE_REUSE_DETECTED`, `LOGIN_TICKET_CREATED`,
  `LOGIN_TICKET_USED`, `LOGIN_TICKET_REJECTED`, `LINK_REVOKED`.
- `PartnerActorType` : `PARTNER`, `VENDOR`, `ADMIN`, `SYSTEM`.

### `PartnerApp`
`id` (cuid), `name`, `logoUrl?` (URL https **[choix]** : pas d'upload),
`website?`, `contactEmail`, `clientId` (unique, `fmc_` + 16 octets base64url),
`secretHash` (SHA-256 hex du secret `fms_` + 32 octets base64url),
`redirectUris String[]`, `status PartnerAppStatus @default(PENDING)`,
`createdAt`, `updatedAt`. Relations : demandes, liens, clés, utilisateurs créés,
audit. Index `status`.

### `PartnerConnectRequest`
`id`, `partnerAppId`, `tokenHash` (unique), `email`, `name`, `phone`,
`shopName`, `externalVendorId`, `redirectUri`, `state`, `codeChallenge`
(méthode `S256` uniquement), `expiresAt` (+10 min), `usedAt?`,
**[choix]** vérification e-mail : `emailCodeHash?`, `emailCodeExpiresAt?`,
`emailCodeAttempts Int @default(0)`, `emailVerifiedUserId?`,
`createdAt`. Index `partnerAppId`, `expiresAt`.

### `PartnerAuthCode`
`id`, `codeHash` (unique), `connectRequestId` (unique — un code par demande),
`linkId`, `issuedApiKeyId?` (clé émise à l'échange, pour la désactiver en cas
de réutilisation du code), `expiresAt` (+60 s), `usedAt?`, `createdAt`.

### `PartnerLoginTicket`
`id`, `ticketHash` (unique), `apiKeyId`, `linkId`, `expiresAt` (+60 s),
`usedAt?`, `createdAt`. Index `apiKeyId`.

### `PartnerLink`
`id`, `partnerAppId`, `vendorId`, `externalVendorId`, `status
PartnerLinkStatus`, `apiKeyId String? @unique` (la clé active de la liaison —
**une seule clé active par liaison** garantie par cette colonne unique ; les
clés remplacées sont désactivées), `linkedAt`, `revokedAt?`, `lastAuthorizedAt`,
`lastUsedAt?`, `createdAt`, `updatedAt`.
Contraintes : `@@unique([partnerAppId, vendorId])`,
`@@unique([partnerAppId, externalVendorId])`. Index `vendorId`.

### `PartnerAuditEvent`
`id`, `action`, `actorType`, `actorId?`, `partnerAppId?`, `vendorId?`,
`linkId?`, `ip?`, `metadata Json?` (jamais de secret), `createdAt`.
Index `(partnerAppId, createdAt)`, `(vendorId, createdAt)`.

### Modifications
- `ApiKey` : `partnerAppId String?` (relation `PartnerApp`, `onDelete:
  Restrict`), relation inverse `partnerLink PartnerLink?`. Clé manuelle :
  `partnerAppId` nul, comportement inchangé.
- `User` : `password String?` ; `createdViaPartnerAppId String?` (relation
  `createdVia PartnerApp?`).
- `Vendor` : `address String?` **[choix]** — le partenaire ne transmet pas
  d'adresse ; l'inscription classique continue d'exiger une adresse côté
  formulaire et validation zod. Les lectures de `address` sont vérifiées.
- Toutes les colonnes nouvelles sont nullables ou ont un défaut : aucune
  donnée existante modifiée. `DROP NOT NULL` sur `User.password` et
  `Vendor.address` ne touche aucune valeur.

### Réglage
`FREE_UNTIL` : variable d'environnement facultative (`lib/env.ts`, date ISO
`YYYY-MM-DD`, vide = absente) **[choix]** plutôt qu'une table de réglages.

## 6. Parcours

```
Partenaire (serveur)            Navigateur du vendeur            Flowmerce
 POST /api/partners/connect-requests ───────────────────────────► crée demande
 ◄──────────────── { request_token, authorize_url }
                 redirige ─────► GET /connect/authorize?request=…
                                 (choix + Autoriser)  ──────────► Server Action
                                 ◄──── URL validée ────────────── crée compte/lien, code 60 s
                 ◄──── redirect_uri?code=…&state=…
 POST /api/partners/token  (code + code_verifier + state + redirect_uri) ─► clé API
 POST /api/partners/login-tickets (clé)  ─────────────────────────────────► { url }
                 redirige ─────► GET /connect/entree?ticket=…  ─► session NextAuth
                                                                  → /dashboard
```

Après l'autorisation, le navigateur retourne chez le partenaire (il doit
recevoir le code). La documentation demande au partenaire d'enchaîner, après
l'échange, un ticket d'entrée : le vendeur arrive alors sur `/dashboard`, qui
affiche l'écran d'attente existant tant qu'il n'est pas validé **[choix]**
(interprétation de « redirigé vers l'écran d'attente » compatible avec le
retour obligatoire chez le partenaire).

## 7. API partenaires

Conventions : Route Handlers Next.js, validation zod, erreurs
`{ error, code }` en JSON, `Cache-Control: no-store` sur chaque réponse.
Authentification partenaire : `Authorization: Basic base64(client_id:
client_secret)` **[choix]** (standard `client_secret_basic`). Authentification
vendeur : clé API en `Authorization: Bearer` ou `x-api-key`, comme les API de
retours. Corps en `snake_case` (style OAuth) **[choix]**.

Contrôle partenaire commun : client connu, secret comparé en temps constant
(`timingSafeEqual` sur les condensats), statut `APPROVED` — sinon 401
`invalid_client` (inconnu / secret faux / non signé) ou 403
`partner_not_approved` (en attente ou suspendu).

### A. `POST /api/partners/connect-requests`
Corps : `email`, `name`, `phone`, `shop_name`, `external_vendor_id`,
`redirect_uri`, `state` (8–256 car.), `code_challenge` (43 car. base64url),
`code_challenge_method` = `S256`.
Vérifie : `redirect_uri` égale **exactement** à une adresse enregistrée.
Réponse 201 : `{ request_token, authorize_url, expires_in: 600 }`.
Jeton `fmr_` + 32 octets, stocké haché.
Erreurs : 400 `invalid_request`, 400 `invalid_redirect_uri`, 401, 403, 429.

### B. `GET /connect/authorize?request=…` (page)
Charge la demande par condensat : inexistante, expirée, déjà utilisée ou
partenaire non validé → page d'erreur, aucune redirection. Affiche : logo et
nom du partenaire, nom de boutique, e-mail, téléphone, liste des données
partagées, boutons « Autoriser » / « Refuser ». L'ouverture n'écrit rien.

**Comptes administrateurs exclus partout [choix]** : un compte `ADMIN` (avec
ou sans profil vendeur) ne peut être ni lié, ni créé, ni ouvert par ticket.
Refus dans l'autorisation, dans `validatePartnerKey` et dans le fournisseur
`partner-ticket` — sinon un partenaire pourrait ouvrir une session
administrateur.

Un compte **avec** mot de passe prouve son identité uniquement par la
connexion ; le code e-mail est réservé aux comptes **sans** mot de passe
(conforme à la demande, cas B).

États (approche B) :
1. **Session vendeur active** : « Lier à mon compte connecté (e-mail) » ou
   « Utiliser un autre compte » (déconnexion puis retour sur la page). Compte
   sans profil vendeur ou administrateur : liaison refusée avec explication.
2. **Pas de session, e-mail déclaré = compte existant avec mot de passe** :
   « Se connecter pour autoriser » → `/auth/login?callbackUrl=/connect/authorize?request=…`.
   La page de connexion accepte `callbackUrl` **uniquement** s'il commence par
   `/connect/authorize?` **[choix]** ; sinon comportement actuel.
3. **Pas de session, compte existant sans mot de passe** : « Recevoir un code
   par e-mail » → code à 6 chiffres (`crypto.randomInt`), haché, 10 min,
   5 essais, 3 envois max par demande / 15 min ; une fois vérifié,
   `emailVerifiedUserId` est posé sur la demande et « Autoriser » lie ce
   compte.
4. **Pas de session, aucun compte** : « Autoriser » crée `User` (`password`
   nul, `createdVia`) + `Vendor` (`PENDING`, `companyName = shop_name`,
   `phone`, `address` nul, catégories vides), via la même création imbriquée
   que l'inscription.

Server Action `authorize` (protection d'origine des Server Actions = CSRF) :
re-vérifie la demande (non expirée, non utilisée, partenaire validé), la
preuve d'identité de l'état courant, puis dans une transaction : consomme la
demande (`updateMany` conditionnel, `count === 1`), crée/active le lien,
crée le code (`fma_` + 32 octets, 60 s), audit. Renvoie
`redirect_uri?code=…&state=…`. `deny` : consomme la demande, renvoie
`redirect_uri?error=access_denied&state=…`.

**Vendeur déjà lié (décision utilisateur : A)** : en temps normal, le
partenaire garde la clé et demande directement un ticket (§7.D) quand le
vendeur reclique, sans repasser par l'autorisation — la documentation le
prescrit. Une nouvelle demande pour une liaison active reste acceptée (clé
perdue) : l'échange qui suit remplace la clé, l'ancienne est désactivée, et
les sessions de retour créées avec elle cessent de fonctionner
(`return-credentials.ts` refuse une clé inactive). La page d'autorisation et
la documentation l'annoncent explicitement.

Lien : `(partner, vendor)` existant → réactivé ; `(partner,
external_vendor_id)` déjà actif sur un autre vendeur → refus
`external_vendor_already_linked` ; s'il est révoqué, il est supprimé avant
création (l'historique reste dans l'audit) **[choix]**.

### C. `POST /api/partners/token`
Corps : `code`, `code_verifier` (43–128 car.), `redirect_uri`, `state`.
Vérifie : partenaire, code connu et appartenant à ce partenaire, non expiré,
non utilisé (consommation conditionnelle atomique), PKCE S256
(`base64url(sha256(verifier)) === challenge`, comparaison temps constant),
`redirect_uri` et `state` identiques à la demande **[choix : `state` aussi
contrôlé ici]**, lien actif.
Effet (transaction) : nouvelle clé API (`generateApiKey`, `partnerAppId`,
nom « Plateforme <nom> »), ancienne clé du lien désactivée, `link.apiKeyId`
mis à jour.
Réponse 200 : `{ access_key, vendor: { id, status }, link_id }`.
Code déjà utilisé → 400 `invalid_grant` **et** désactivation de la clé émise
avec ce code (RFC 6749 §4.1.2) **[choix]**, audit `CODE_REUSE_DETECTED`.
Erreurs : 400 `invalid_grant` (inconnu / expiré / réutilisé / PKCE /
redirect / state), 401, 403, 429.

### Contrôle de clé partenaire (D, F, G)
`validatePartnerKey` **[choix]** : réponses propres `{ error, code }` (pas
celles de `validateApiKey`, qui n'ont pas de `code`) ; clé active,
`partnerAppId` non nul, lien
actif dont `apiKeyId` = cette clé, partenaire `APPROVED`, utilisateur non
administrateur. Accepte un vendeur
non validé (contrairement à `validateApiKey`) : un vendeur créé via
plateforme doit pouvoir ouvrir son écran d'attente. Une clé manuelle est
refusée sur ces routes (401 `invalid_key`).

### D. `POST /api/partners/login-tickets`
Réponse 201 : `{ url, expires_in: 60 }`, `url =
<NEXT_PUBLIC_BASE_URL>/connect/entree?ticket=fmt_…`. Ticket haché, 60 s.

### E. `GET /connect/entree?ticket=…` (Route Handler)
Appelle `signIn('partner-ticket', { ticket, redirectTo: '/dashboard' })`.
`authorize()` du fournisseur : consommation atomique du ticket
(`updateMany` où `usedAt` nul et non expiré, `count === 1`), re-vérification
clé + lien + partenaire, renvoie l'utilisateur. Session JWT enrichie :
`authMethod: 'partner'`, `partnerAppId`, `partnerLinkId`. Redirection
`/dashboard` (écran d'attente existant si non validé). Échec → page
`/connect/erreur` sans détail exploitable. En-têtes `Cache-Control:
no-store`, `Referrer-Policy: no-referrer`.

### F. `GET /api/partners/status`
`{ partner: { status }, vendor: { id, status }, link: { status, linked_at },
free_until: "YYYY-MM-DD" | null }`.

### G. `POST /api/partners/revoke`
Lien `REVOKED` (+ `revokedAt`), clé désactivée, audit. Réponse
`{ revoked: true }`. Idempotent impossible ensuite : la clé ne passe plus
aucun contrôle.

## 8. Sessions et permissions

- `lib/auth.ts` : ajout du fournisseur `partner-ticket` ; callbacks `jwt` /
  `session` propagent `authMethod`, `partnerAppId`, `partnerLinkId`
  (`types/next-auth.d.ts`). Le fournisseur mot de passe est inchangé : un
  `password` nul refuse déjà la connexion (`!user.password`).
- **Contrôle de session partenaire [choix]** : fonction
  `assertPartnerSessionActive(session)` appelée dans `app/dashboard/layout.tsx`
  (couvre aussi `/dashboard`, `/dashboard/api-keys`, `/dashboard/return-policy`,
  qui n'appellent pas `checkVendorAccess`) et dans `checkVendorAccess` : si la
  session vient d'un partenaire, le lien doit être actif et le partenaire
  validé, sinon redirection vers `/connect/session-terminee`, page client qui
  appelle `signOut()` (un Server Component ne peut pas modifier les cookies).
  Le reste du contrôle (attente, suspension) est inchangé : un seul mécanisme
  de validation.
- **Clés API sans mot de passe** : `POST /api/api-keys` et
  `DELETE /api/api-keys/[keyId]` refusent (403 `password_required`) si
  `user.password` est nul (lu en base, pas dans la session). La page
  `/dashboard/api-keys` affiche une notice et masque la création.
- **Clés partenaires séparées des clés manuelles [choix]** : `GET` et `POST
  /api/api-keys` (liste, limite de 5, doublon de nom) et la requête de
  `/dashboard` ne comptent que `partnerAppId: null`. `DELETE` refuse une clé
  partenaire (409) : elle se gère dans « Applications ».
- **Mot de passe** : page `/dashboard/mot-de-passe` (vendeur validé, sans mot
  de passe) + Server Action (bcrypt 12, comme l'inscription, min 8). Bandeau
  « Définir un mot de passe » sur `/dashboard` quand le vendeur est validé et
  n'a pas de mot de passe. Facultatif.
- **En attente** : inchangé — `/dashboard` affiche l'écran d'attente et
  l'envoi de documents (`/api/vendors/documents*`) ; les autres pages sont
  protégées par `checkVendorAccess`.
- **Connexion** : `loginAction` (`app/auth/login/actions.ts`) et
  `page.tsx` acceptent `callbackUrl` seulement s'il commence par
  `/connect/authorize?` ; sinon la destination reste choisie par le rôle.
- **Sans mot de passe, accès de secours [choix]** : aucune réinitialisation de
  mot de passe n'existe dans l'application. Un vendeur sans mot de passe dont
  la liaison est révoquée retrouve l'accès en relançant la connexion depuis
  une plateforme (code e-mail, cas B). S'il n'a plus aucune plateforme active,
  il est bloqué : risque accepté pour ce chantier (§14).
- **Déconnexion** : la mise en page du tableau de bord calcule côté serveur
  l'URL de sortie : `website` du partenaire de la session s'il est en
  `https` (ou `http://localhost` en développement), sinon `/`.
  `SignOutButton` reçoit cette URL en prop **facultative** (le bouton est
  partagé avec `app/admin/layout.tsx`), appelle
  `signOut({ redirect: false })` puis `location.assign(url)`. Aucune URL
  venant de l'utilisateur.

## 9. Sécurité — mécanisme par exigence

| Exigence | Mécanisme |
|---|---|
| Hachage | SHA-256 (`hashApiKey`) pour secret, jeton, code, ticket, code e-mail ; jamais la valeur brute en base |
| Aléa sûr | `crypto.randomBytes` / `randomInt` |
| Comparaison sûre | `timingSafeEqual` (secret, PKCE) ; recherches par condensat unique |
| PKCE | S256 obligatoire, vérifié à l'échange |
| `state` | obligatoire, renvoyé à l'identique, revérifié à l'échange |
| Adresses de retour | égalité exacte ; `https` obligatoire, `http://localhost`/`127.0.0.1` seulement hors production ; validées à l'enregistrement et à chaque demande |
| Rejeu / simultané | consommation `updateMany` conditionnelle (`usedAt` nul, non expiré), succès si `count === 1` ; testé sur base réelle |
| Limites | `checkRateLimit` : connect-requests 60/min/partenaire, token 30/min, login-tickets 30/min/clé, status 120/min, revoke 10/min, actions d'autorisation 20/10 min/demande, envoi de code 3/15 min/demande ; 429 |
| Logs | identifiants seulement ; aucun secret, clé, code, ticket, jeton |
| Audit | `PartnerAuditEvent` pour chaque action du §5 |
| Permissions | contrôle à chaque requête (partenaire, clé, lien, vendeur) ; aucune donnée d'un autre vendeur |
| CSRF / cookies | Server Actions (contrôle d'origine Next.js) ; cookies de session NextAuth inchangés (httpOnly, SameSite=Lax, Secure en production) |
| Tickets en URL | `Cache-Control: no-store` et `Referrer-Policy: no-referrer` sur `/connect/*` et `/api/partners/*` (règle ajoutée en dernier dans `next.config.ts`) |
| Partenaire suspendu | `validateApiKey` ajoute un refus si `partnerApp.status !== 'APPROVED'` ; même refus dans `lib/services/return-credentials.ts` (sessions de retour déjà ouvertes, qui vérifient la clé directement) ; contrôle partenaire et sessions partenaire également. Contrat des API de retours inchangé (seul un refus 401/403 s'ajoute) |

## 10. Interfaces

- **`/admin/partenaires`** : liste (nom, statut, liaisons, date), création
  (nom, logo, site, e-mail, adresses de retour), fiche
  `/admin/partenaires/[id]` : modification, valider, suspendre, régénérer le
  secret, liste des liaisons. Le secret (et le `client_id`) s'affichent une
  seule fois après création/régénération avec invitation à le sauvegarder.
  Server Actions protégées par rôle `ADMIN`.
- **`/admin/vendors`** : badge « Créé via <partenaire> ». Validation
  inchangée.
- **`/dashboard/applications`** : plateformes liées (logo, nom, statut du
  lien, date, dernière utilisation), « Déconnecter » (même service que
  `revoke`). Lien ajouté à `DashboardNav`.
- **`/connect/authorize`, `/connect/erreur`, `/connect/session-terminee`**.
- Design system existant (`components/dashboard/ui`, `AuthShell` pour les
  pages `/connect`).

## 11. Documentation

`/docs/developpeurs/partenaires` : inscription, identifiants, authentification
Basic, demande, PKCE (exemple Node), redirection, retour, échange, stockage de
la clé, ticket, ouverture, statut, révocation, erreurs (tableau des codes),
exemples `curl` et JSON. Rien d'autre que ce qui est implémenté.

## 12. Tests et vérifications

- **Unitaires** (vitest, Prisma simulé comme le reste du dépôt) : crypto,
  PKCE, validation des adresses, contrôle partenaire, services
  (demande, autorisation par état, code e-mail, échange, ticket, révocation),
  routes, permissions des clés, `validateApiKey` (partenaire suspendu, clé
  manuelle inchangée), page de connexion (`callbackUrl`).
- **Intégration base réelle** (fichier dédié, exécuté seulement si
  `PARTNERS_TEST_DATABASE_URL` est défini) : base PostgreSQL temporaire sur le
  serveur local, toutes les migrations appliquées ; tickets et codes
  consommés en parallèle (exactement un succès) ; non-destruction : données
  insérées avant la nouvelle migration, intactes après.
- `tsc --noEmit`, lint, `next build`. Tout ce qui ne peut pas tourner est
  signalé comme tel.

## 13. Laissé au constructeur

Noms exacts des fichiers de service (sous `lib/partners/`), découpage des
composants, libellés précis, nom horodaté de la migration, structure exacte
des tests.

## 14. Risques connus

- L'e-mail transmis par un partenaire validé n'est pas vérifié à la création
  (cas A, conforme à la demande) : un partenaire peut créer un compte au nom
  d'une adresse qu'il ne contrôle pas ; la personne réelle verrait l'adresse
  déjà prise à l'inscription classique.
- Le ticket transite dans une URL : exposé dans l'historique du navigateur,
  limité par usage unique, 60 s et `no-referrer`.
- La session JWT reste valide jusqu'à expiration si la liaison est révoquée :
  coupée à la première page du tableau de bord (mise en page), mais pas sur
  les routes d'API appelées avec la session qui ne refont pas ce contrôle.
- Un vendeur sans mot de passe et sans plateforme active n'a aucun moyen de
  revenir dans son compte (pas de réinitialisation de mot de passe dans
  l'application).
