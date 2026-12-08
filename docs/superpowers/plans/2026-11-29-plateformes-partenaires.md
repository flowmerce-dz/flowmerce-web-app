# Plateformes partenaires — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permettre à toute plateforme e-commerce validée de connecter ses vendeurs à Flowmerce (autorisation explicite, code + PKCE, clé API, entrée par ticket), avec administration, page vendeur et documentation.

**Architecture:** Services purs et testables sous `lib/partners/`, routes Route Handlers sous `app/api/partners/`, pages `/connect/*` (Server Components + Server Actions), un second fournisseur NextAuth `partner-ticket` pour la session. Consommations à usage unique par `updateMany` conditionnel.

**Tech Stack:** Next.js 16 (App Router, Server Actions), NextAuth v5 (JWT), Prisma 7 / PostgreSQL, zod, bcryptjs, nodemailer, vitest.

**Spec:** `docs/superpowers/specs/2026-11-29-plateformes-partenaires-design.md`

## Global Constraints

- **Aucun commit ni push** (demande de l'utilisateur) : les étapes « Commit » de ce plan sont remplacées par « laisser non commité ». Ne jamais écraser une modification locale.
- Branche `feat/plateformes-partenaires`. Hors périmètre, ne pas modifier : score de fraude, format des téléphones, signalement des refus, détection des problèmes produit, contrat des API de retours, règles métier des retours, paiement. Pas de refactorisation générale.
- Migration strictement additive ; `prisma migrate dev` **interdit** sur la base locale (elle porte les migrations de `develop`). Vérification sur base temporaire (Task 16).
- Hachage : `hashApiKey` (`lib/utils.ts`, SHA-256 hex) pour tout secret/jeton/code/ticket. Aléa : `node:crypto`. Préfixes : `fmc_` (client_id, 16 o), `fms_` (secret, 32 o), `fmr_` (jeton de demande, 32 o), `fma_` (code, 32 o), `fmt_` (ticket, 32 o), base64url.
- Durées : demande 600 s ; code et ticket 60 s ; code e-mail 600 s, 5 essais, 3 envois / 15 min.
- Limites (`checkRateLimit(key, max, windowMs)`) : connect-requests 60/min/partenaire ; token 30/min/partenaire ; login-tickets 30/min/clé ; status 120/min/clé ; revoke 10/min/clé ; actions d'autorisation 20/10 min/demande ; envoi de code 3/15 min/demande.
- Erreurs JSON `{ error: string, code: string }` + `Cache-Control: no-store` sur toute réponse partenaire.
- Ne jamais journaliser secret, clé, code, ticket, jeton (identifiants seulement).
- Comptes `ADMIN` : jamais liés, créés ni ouverts par ticket.
- UI : composants `components/dashboard/ui`, `AuthShell`/`AUTH_*` pour `/connect/*`, textes en français. Avant chaque tâche UI : skill `ui-consistency:finding-patterns` puis `implementing` / `verifying`.

## Review Focus

- Deux onglets ouvrent la même page d'autorisation et cliquent « Autoriser » en même temps → une seule autorisation, l'autre reçoit une erreur (Task 5).
- `redirect_uri` enregistrée `https://a.dz/cb` et demandée `https://a.dz/cb/` ou `https://A.dz/cb` → refusée (égalité exacte) (Task 2).
- Ticket ouvert alors que le navigateur a déjà une session d'un autre compte → la session est remplacée par celle du ticket, jamais fusionnée (Task 7).
- Vendeur suspendu (`REJECTED` + `[SUSPENDU]`) qui entre par ticket → écran existant de compte bloqué, pas de fonctions métier (Task 7).
- `FREE_UNTIL` mal formé dans l'environnement → l'application démarre et `status` renvoie `free_until: null` avec un avertissement journalisé (Task 1).

---

### Task 1: Schéma Prisma, migration et réglage `FREE_UNTIL`

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261129120000_partner_platforms/migration.sql`
- Modify: `lib/env.ts`, `.env.example`
- Test: `__tests__/prisma/partner-migration.test.ts`, `__tests__/lib/env.test.ts`

**Interfaces:**
- Produces: modèles et enums de la spec §5 exactement (`PartnerApp`, `PartnerConnectRequest`, `PartnerAuthCode` avec `issuedApiKeyId?`, `PartnerLoginTicket`, `PartnerLink` avec `apiKeyId String? @unique`, `PartnerAuditEvent`, enums `PartnerAppStatus`, `PartnerLinkStatus`, `PartnerAuditAction`, `PartnerActorType`) ; `ApiKey.partnerAppId?`, `User.password?`, `User.createdViaPartnerAppId?` (relation `createdVia`), `Vendor.address?` ; `env.FREE_UNTIL?: string` ; `getFreeUntil(): string | null` dans `lib/partners/free-until.ts`.

- [ ] **Step 1: Tests**
  - `partner-migration.test.ts` (lit le fichier SQL) : ne contient ni `DROP TABLE`, ni `DROP COLUMN`, ni `DELETE`, ni `TRUNCATE` ; contient `ALTER TABLE "User" ALTER COLUMN "password" DROP NOT NULL` et `ALTER TABLE "Vendor" ALTER COLUMN "address" DROP NOT NULL` ; crée les 6 tables `Partner*` ; index uniques `PartnerLink_partnerAppId_vendorId_key`, `PartnerLink_partnerAppId_externalVendorId_key`, `PartnerLink_apiKeyId_key`, `PartnerApp_clientId_key`.
  - `env.test.ts` : `FREE_UNTIL=''` → `undefined` ; `FREE_UNTIL='2027-06-30'` conservé.
  - `__tests__/lib/partners/free-until.test.ts` : `getFreeUntil()` → `'2027-06-30'` ; valeur `'demain'` → `null` + `log.warn('partners.free_until_invalid')`.
- [ ] **Step 2: Lancer → FAIL (fichiers absents)** `npx vitest run __tests__/prisma __tests__/lib/env.test.ts __tests__/lib/partners/free-until.test.ts`
- [ ] **Step 3: Implémenter.** Schéma selon la spec §5. Migration : générer le SQL avec `npx prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script` (aucune base requise, shadow si demandé : base temporaire de Task 16) puis relire. `FREE_UNTIL` : `optionalNonEmpty` (déjà dans `lib/env.ts`) en chaîne ; validation du format dans `getFreeUntil` (`/^\d{4}-\d{2}-\d{2}$/` + date valide), pas au démarrage.
- [ ] **Step 4: `npx prisma validate && npx prisma generate` puis les tests → PASS ; `npx tsc --noEmit` : corriger chaque lecture de `user.password` / `vendor.address` devenue nullable sans changer le comportement.**
- [ ] **Step 5: Laisser non commité.**

### Task 2: Primitives de sécurité

**Files:**
- Create: `lib/partners/crypto.ts`, `lib/partners/redirect.ts`, `lib/partners/http.ts`, `lib/partners/audit.ts`
- Test: `__tests__/lib/partners/crypto.test.ts`, `__tests__/lib/partners/redirect.test.ts`, `__tests__/lib/partners/audit.test.ts`

**Interfaces:**
- Produces:
  - `generateToken(prefix: 'fmc'|'fms'|'fmr'|'fma'|'fmt'): string` ; `hashToken(raw: string): string` (= `hashApiKey`) ; `safeEqual(a: string, b: string): boolean` (temps constant, longueurs différentes → false) ; `pkceChallengeS256(verifier: string): string` ; `isValidCodeVerifier(v: string): boolean` (43–128, `[A-Za-z0-9-._~]`) ; `generateEmailCode(): string` (6 chiffres, `randomInt`).
  - `normalizeRedirectUriForRegistration(uri: string, env: 'production'|'development'|'test'): { ok: true; uri: string } | { ok: false; reason: string }` ; `isRegisteredRedirectUri(uri: string, registered: readonly string[]): boolean` (égalité exacte de chaînes).
  - `partnerError(status: number, code: string, error: string, headers?: HeadersInit): NextResponse` ; `partnerJson(body: unknown, status?: number): NextResponse` (ajoutent `Cache-Control: no-store`) ; `parseBasicAuth(header: string | null): { clientId: string; clientSecret: string } | null` ; `readApiKey(req: Request): string | null` (Bearer puis `x-api-key`, comme `return-credentials`) ; `clientIp(req: Request): string | null`.
  - `recordAudit(e: { action: PartnerAuditAction; actorType: PartnerActorType; actorId?: string; partnerAppId?: string; vendorId?: string; linkId?: string; ip?: string | null; metadata?: Record<string, unknown> }): Promise<void>` — ne lève jamais ; refuse (supprime) toute clé de `metadata` dont le nom contient `secret|token|code|ticket|key|password`.

- [ ] **Step 1: Tests**
  - préfixes et longueur ; deux appels → valeurs différentes ; `hashToken` = `hashApiKey`.
  - `pkceChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk') === 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'` (vecteur RFC 7636).
  - `safeEqual('a','a')` vrai ; `('a','b')`, `('a','aa')` faux.
  - redirect : `https://a.dz/cb` ok partout ; `http://a.dz/cb` refusé en production et développement ; `http://localhost:3000/cb` et `http://127.0.0.1/cb` ok en développement, refusés en production ; `javascript:…`, `https://a.dz/cb#x`, URL avec identifiants (`https://u:p@a.dz`) refusés ; `isRegisteredRedirectUri('https://a.dz/cb/', ['https://a.dz/cb'])` faux ; casse d'hôte différente faux.
  - `parseBasicAuth` : en-tête absent, schéma `Bearer`, base64 invalide, sans `:` → `null`.
  - `recordAudit` : `prisma.partnerAuditEvent.create` reçoit les champs ; `metadata: { secret: 'x', accessKey: 'y', clientId: 'fmc_1', foo: 1 }` → `{ clientId: 'fmc_1', foo: 1 }` (motif cherché sans tenir compte de la casse) ; une erreur Prisma n'est pas propagée et produit `log.error('partners.audit_error')`.
- [ ] **Step 2: Lancer → FAIL** `npx vitest run __tests__/lib/partners`
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: Lancer → PASS.**
- [ ] **Step 5: Laisser non commité.**

### Task 3: Authentification des partenaires et des clés partenaires

**Files:**
- Create: `lib/partners/auth.ts`
- Test: `__tests__/lib/partners/auth.test.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `authenticatePartner(req: Request): Promise<{ ok: true; partner: PartnerApp } | { ok: false; response: NextResponse }>` — 401 `invalid_client` (en-tête absent/mal formé, client inconnu, secret faux : même message), 403 `partner_not_approved` (PENDING ou SUSPENDED).
  - `validatePartnerKey(req: Request): Promise<{ ok: true; apiKey: ApiKey; link: PartnerLink; partner: PartnerApp; vendor: Vendor & { user: User } } | { ok: false; response: NextResponse }>` — 401 `invalid_key` (absente, inconnue, inactive, sans `partnerAppId`, lien non actif ou `link.apiKeyId !== apiKey.id`), 403 `partner_not_approved`, 403 `admin_account` (utilisateur ADMIN). Vendeur non validé **accepté**.

- [ ] **Step 1: Tests** (Prisma simulé) : chacun des cas ci-dessus ; secret correct → ok ; le secret brut n'apparaît dans aucun appel `log.*`.
- [ ] **Step 2: FAIL** `npx vitest run __tests__/lib/partners/auth.test.ts`
- [ ] **Step 3: Implémenter** (recherche par `clientId`, comparaison `safeEqual(hashToken(secret), partner.secretHash)`).
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Laisser non commité.**

### Task 4: Préparer une demande — `POST /api/partners/connect-requests`

**Files:**
- Create: `lib/partners/connect-requests.ts`, `app/api/partners/connect-requests/route.ts`
- Test: `__tests__/api/partners/connect-requests.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3.
- Produces: `CONNECT_REQUEST_TTL_MS = 600_000` ; `createConnectRequest(partner: PartnerApp, input: ConnectRequestInput, ip: string | null): Promise<{ requestToken: string; authorizeUrl: string; expiresIn: 600 }>` ; `findUsableConnectRequest(rawToken: string): Promise<(PartnerConnectRequest & { partnerApp: PartnerApp }) | null>` (inconnue / expirée / utilisée / partenaire non APPROVED → null).
- `authorize_url = ${env.NEXT_PUBLIC_BASE_URL}/connect/authorize?request=${requestToken}`.

- [ ] **Step 1: Tests** : 201 et corps `{ request_token: /^fmr_/, authorize_url, expires_in: 600 }` ; en base `tokenHash` = hash, jamais le brut ; non signé 401 ; secret faux 401 ; partenaire PENDING 403 ; SUSPENDED 403 ; `redirect_uri` non enregistrée 400 `invalid_redirect_uri` ; `code_challenge_method: 'plain'` 400 ; `state` de 7 car. 400 ; e-mail invalide 400 ; limite dépassée 429 ; audit `CONNECT_REQUEST_CREATED` ; `findUsableConnectRequest` null si expirée, utilisée, partenaire suspendu.
- [ ] **Step 2: FAIL.** `npx vitest run __tests__/api/partners/connect-requests.test.ts`
- [ ] **Step 3: Implémenter** (zod `snake_case`, e-mail normalisé `trim().toLowerCase()`, téléphone stocké tel quel).
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Laisser non commité.**

### Task 5: Service d'autorisation (identité, code e-mail, création, liaison, code)

**Files:**
- Create: `lib/partners/authorization.ts`, `lib/partners/email-code.ts`, `lib/partners/mail.ts`
- Test: `__tests__/lib/partners/authorization.test.ts`, `__tests__/lib/partners/email-code.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4.
- Produces:
  - `type AuthorizeView = { kind: 'invalid' } | { kind: 'link-session'; request; sessionEmail: string } | { kind: 'session-not-linkable'; request; reason: 'admin'|'no-vendor' } | { kind: 'login-required'; request } | { kind: 'email-code'; request; codeSent: boolean; verified: boolean } | { kind: 'create-account'; request }` ; `getAuthorizeView(rawToken: string, session: Session | null): Promise<AuthorizeView>` — lecture seule.
  - `sendEmailCode(rawToken: string, ip: string|null): Promise<{ ok: true } | { ok: false; code: 'invalid_request'|'rate_limited'|'not_applicable' }>` ; `verifyEmailCode(rawToken: string, code: string): Promise<{ ok: true } | { ok: false; code: 'invalid_request'|'invalid_code'|'expired_code'|'too_many_attempts' }>` (incrément atomique des essais, `emailVerifiedUserId` posé si correct).
  - `authorizeConnectRequest(rawToken: string, session: Session | null, ip: string|null): Promise<{ ok: true; redirectTo: string } | { ok: false; code: 'invalid_request'|'identity_required'|'admin_account'|'external_vendor_already_linked'|'rate_limited' }>` ; `denyConnectRequest(rawToken: string, ip): Promise<{ ok: true; redirectTo: string } | { ok: false; code: 'invalid_request' }>`.
  - `sendPartnerEmail(to: string, subject: string, text: string, html: string): Promise<void>` (`lib/partners/mail.ts`, transport nodemailer Gmail comme `lib/services/notification.ts`).
- Règles (spec §7.B) : identité retenue = session vendeur (non ADMIN) si présente ; sinon compte de l'e-mail déclaré : mot de passe → `identity_required` ; sans mot de passe → `emailVerifiedUserId` requis ; aucun compte → création `User { password: null, role: VENDOR, createdViaPartnerAppId }` + `Vendor { status: PENDING, companyName, phone, address: null, vendorCategories: [] }`. Transaction : `partnerConnectRequest.updateMany({ where: { id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } })` → `count !== 1` ⇒ `invalid_request` ; lien (réactivation `(partner, vendor)`, conflit `(partner, external)` actif ⇒ `external_vendor_already_linked`, révoqué ⇒ supprimé) ; code `fma_` 60 s. `redirectTo` = `redirectUri` + `?code=…&state=…` via `URL.searchParams` (préserve une requête existante). Refus : `?error=access_denied&state=…`. Audits `ACCOUNT_CREATED`, `AUTHORIZED`, `DENIED`, `EMAIL_CODE_*`.

- [ ] **Step 1: Tests**
  - vue : demande invalide → `invalid` ; session vendeur → `link-session` ; session ADMIN → `session-not-linkable/admin` ; e-mail d'un compte avec mot de passe → `login-required` ; sans mot de passe → `email-code` ; inconnu → `create-account` ; **aucune écriture** lors de la vue.
  - création : compte et boutique créés `PENDING`, `password` nul, `createdViaPartnerAppId` posé ; `redirectTo` contient `code=fma_…` et le `state` exact.
  - **refus de liaison automatique** : e-mail d'un compte existant, sans session ni code vérifié → `identity_required`, aucun lien créé.
  - liaison après connexion (session du compte avec mot de passe) → lien créé pour ce vendeur.
  - code e-mail : envoi → hash stocké, e-mail envoyé avec le code brut, jamais journalisé ; mauvais code → `invalid_code` et essais +1 ; 6ᵉ essai → `too_many_attempts` même avec le bon code ; expiré → `expired_code` ; correct → autorisation possible.
  - demande déjà consommée (`updateMany` count 0) → `invalid_request` ; deux autorisations concurrentes simulées → une seule réussit.
  - `external_vendor_already_linked` ; lien révoqué réactivé ; refus → `error=access_denied`.
- [ ] **Step 2: FAIL.** `npx vitest run __tests__/lib/partners/authorization.test.ts __tests__/lib/partners/email-code.test.ts`
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Laisser non commité.**

### Task 6: Échange du code — `POST /api/partners/token`

**Files:**
- Create: `lib/partners/token-exchange.ts`, `app/api/partners/token/route.ts`
- Test: `__tests__/api/partners/token.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 5 (`PartnerAuthCode`, lien).
- Produces: `exchangeAuthCode(partner: PartnerApp, input: { code; code_verifier; redirect_uri; state }, ip): Promise<{ ok: true; accessKey: string; vendor: { id: string; status: VendorStatus }; linkId: string } | { ok: false; code: 'invalid_grant' }>`.
- Ordre : code par hash ; `partnerAppId` du code = partenaire authentifié ; déjà utilisé ⇒ désactiver `issuedApiKeyId`, audit `CODE_REUSE_DETECTED`, `invalid_grant` ; consommation `updateMany` conditionnelle (`count === 1`) ; expiré ⇒ `invalid_grant` ; `safeEqual(pkceChallengeS256(verifier), request.codeChallenge)` ; `redirect_uri` et `state` identiques à la demande ; lien actif ; transaction : nouvelle clé (`generateApiKey`, `hashApiKey`, `apiKeyPrefix`, `partnerAppId`, nom `Plateforme <nom>`), ancienne clé du lien `isActive: false`, `link.apiKeyId`, `code.issuedApiKeyId`. Réponse `{ access_key, vendor: { id, status }, link_id }`.

- [ ] **Step 1: Tests** : succès (`access_key` commence par `flk_`, préfixe existant de `generateApiKey` ; stockée hachée, liée au partenaire et au lien) ; code expiré ; code réutilisé → 400 et la clé émise désactivée ; PKCE faux ; `state` faux ; `redirect_uri` différente ; code d'un autre partenaire ; partenaire suspendu 403 ; non signé 401 ; ancienne clé désactivée au 2ᵉ échange ; 429.
- [ ] **Step 2: FAIL.** `npx vitest run __tests__/api/partners/token.test.ts`
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Laisser non commité.**

### Task 7: Tickets et session partenaire

**Files:**
- Create: `lib/partners/login-tickets.ts`, `app/api/partners/login-tickets/route.ts`, `app/connect/entree/route.ts`, `app/connect/erreur/page.tsx`
- Modify: `lib/auth.ts` (fournisseur `partner-ticket`, callbacks), `types/next-auth.d.ts`
- Test: `__tests__/api/partners/login-tickets.test.ts`, `__tests__/lib/partners/login-tickets.test.ts`, `__tests__/lib/auth-partner-provider.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3.
- Produces:
  - `createLoginTicket(ctx: { apiKey; link }, ip): Promise<{ url: string; expiresIn: 60 }>` ; `consumeLoginTicket(rawTicket: string): Promise<{ ok: true; user: { id; email; name; role; vendorId; vendorStatus }; partnerAppId: string; linkId: string } | { ok: false; reason: 'invalid'|'expired'|'used'|'revoked' }>`.
  - Session/JWT : `authMethod: 'password' | 'partner'`, `partnerAppId: string | null`, `partnerLinkId: string | null` (fournisseur mot de passe → `'password'`, nuls).
- `consumeLoginTicket` : `updateMany({ where: { ticketHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } })` puis relecture ; clé active, lien actif avec `apiKeyId` = clé, partenaire APPROVED, utilisateur non ADMIN ; audit `LOGIN_TICKET_USED` / `LOGIN_TICKET_REJECTED`.
- `GET /connect/entree` : `await signIn('partner-ticket', { ticket, redirectTo: '/dashboard' })` ; erreur `CredentialsSignin` → redirection `/connect/erreur`. En-têtes `no-store` + `no-referrer` (Task 10).

- [ ] **Step 1: Tests** : route 201 `{ url: /\/connect\/entree\?ticket=fmt_/, expires_in: 60 }` ; clé manuelle refusée 401 ; clé révoquée 401 ; partenaire suspendu 403 ; vendeur PENDING accepté ; ticket haché en base. `consumeLoginTicket` : succès ; expiré ; déjà utilisé ; 10 consommations simultanées (simulation : seule la 1ʳᵉ obtient `count: 1`) → exactement un succès ; lien révoqué entre création et usage → `revoked` ; ADMIN → refus. Provider : `authorize({ ticket })` renvoie l'utilisateur, callback `jwt` pose `authMethod: 'partner'`, `partnerAppId`, `partnerLinkId` ; fournisseur mot de passe inchangé (`authMethod: 'password'`) et refuse un compte sans mot de passe.
- [ ] **Step 2: FAIL.**
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Laisser non commité.**

### Task 8: Statut et révocation

**Files:**
- Create: `lib/partners/links.ts`, `app/api/partners/status/route.ts`, `app/api/partners/revoke/route.ts`
- Test: `__tests__/api/partners/status-revoke.test.ts`

**Interfaces:**
- Consumes: Tasks 1 (`getFreeUntil`), 3.
- Produces: `revokeLink(linkId: string, actor: { type: PartnerActorType; id?: string }, ip): Promise<void>` (lien `REVOKED` + `revokedAt`, clé `isActive: false`, audit `LINK_REVOKED`) ; `listVendorLinks(vendorId: string)` (pour Task 14).
- `status` → `{ partner: { status }, vendor: { id, status }, link: { status, linked_at }, free_until }`.

- [ ] **Step 1: Tests** : statut complet ; `free_until` null sans réglage ; révocation → 200 `{ revoked: true }`, puis la même clé : `status` 401, `login-tickets` 401, et `validateApiKey` (Task 9) 401 ; vendeur A ne peut pas révoquer le lien de B (la clé détermine le lien, aucun identifiant en entrée) ; 429.
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter.** · **Step 4: PASS.** · **Step 5: Laisser non commité.**

### Task 9: Clés des partenaires suspendus sur les API existantes

**Files:**
- Modify: `lib/api-key-auth.ts` (inclure `partnerApp`, refuser si non `APPROVED`), `lib/services/return-credentials.ts` (même refus dans `resolveFromSession`)
- Test: `__tests__/lib/api-key-auth.test.ts` (créer s'il n'existe pas), `__tests__/lib/services/return-credentials-partner.test.ts`

- [ ] **Step 1: Tests** : clé manuelle approuvée → ok (inchangé) ; clé partenaire, partenaire APPROVED → ok ; SUSPENDED → 403 `{ error }` ; session de retour dont la clé appartient à un partenaire suspendu → 403 ; message et statut existants inchangés pour les autres cas.
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter.** · **Step 4: PASS + `npx vitest run __tests__/api` (régression des API de retours).** · **Step 5: Laisser non commité.**

### Task 10: Permissions, connexion classique, déconnexion, en-têtes

**Files:**
- Create: `lib/partners/session.ts`, `app/connect/session-terminee/page.tsx`
- Modify: `app/dashboard/layout.tsx`, `lib/vendorGuard.ts`, `app/api/api-keys/route.ts`, `app/api/api-keys/[keyId]/route.ts`, `app/dashboard/api-keys/page.tsx`, `app/dashboard/page.tsx` (ligne `apiKeys: { where: { isActive: true } }` → `partnerAppId: null` en plus), `app/auth/login/actions.ts`, `app/auth/login/page.tsx`, `components/layout/SignOutButton.tsx`, `next.config.ts`
- Test: `__tests__/lib/partners/session.test.ts`, `__tests__/api/api-keys-password.test.ts`, `__tests__/api/login-callback.test.ts`, `__tests__/config/headers.test.ts`

**Interfaces:**
- Produces: `assertPartnerSessionActive(session: Session): Promise<void>` (redirige `/connect/session-terminee` si lien non actif ou partenaire non APPROVED ; sans effet pour `authMethod: 'password'`) ; `partnerSignOutUrl(session: Session): Promise<string>` (`website` https du partenaire, `http://localhost…` hors production, sinon `'/'`) ; `safeConnectCallback(raw: string | null): string | null` (accepte seulement `/connect/authorize?request=…`) ; `SignOutButton({ afterSignOutUrl?: string })`.

- [ ] **Step 1: Tests** : session partenaire avec lien révoqué → redirection ; partenaire suspendu → redirection ; session mot de passe → rien ; `checkVendorAccess` d'un ADMIN avec profil vendeur → accès complet inchangé. `POST /api/api-keys` utilisateur sans mot de passe → 403 `password_required` ; `DELETE` idem ; avec mot de passe → 201 (inchangé) ; liste et limite de 5 ignorent les clés partenaires ; `DELETE` d'une clé partenaire → 409. `safeConnectCallback` : `/connect/authorize?request=fmr_x` ok ; `https://evil.dz`, `//evil.dz`, `/dashboard`, `/connect/authorize/../x` → null. `loginAction` renvoie `redirectTo` = callback sûr si fourni, sinon rôle (inchangé). En-têtes (`next.config.ts` `headers()`) : règle `/connect/:path*` et `/api/partners/:path*` en **dernier** avec `Cache-Control: no-store` et `Referrer-Policy: no-referrer`.
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter** (`session-terminee` : page client, `signOut({ callbackUrl: '/auth/login' })` au montage). · **Step 4: PASS + suite complète.** · **Step 5: Laisser non commité.**

### Task 11: Page d'autorisation `/connect/authorize`

**Files:**
- Create: `app/connect/authorize/page.tsx`, `app/connect/authorize/actions.ts`, `app/connect/authorize/AuthorizeForm.tsx`, `app/connect/layout.tsx` (s'il faut `AuthShell`)
- Test: `__tests__/app/connect-authorize-actions.test.ts`

**Interfaces:**
- Consumes: Task 5 (`getAuthorizeView`, `authorizeConnectRequest`, `denyConnectRequest`, `sendEmailCode`, `verifyEmailCode`).
- Produces: Server Actions `authorizeAction(token)`, `denyAction(token)`, `sendCodeAction(token)`, `verifyCodeAction(token, code)` renvoyant `{ redirectTo } | { error: string }` (messages français, aucun détail exploitable). Le client fait `window.location.assign(redirectTo)`.
- Affichage par état (spec §7.B) : logo, nom du partenaire, boutique, e-mail, téléphone, liste « Informations partagées » (nom, e-mail, téléphone, nom de boutique, identifiant vendeur chez la plateforme ; statut de validation et liens de retour), avertissement de remplacement de clé si un lien actif existe déjà (décision A).

- [ ] **Step 0:** `ui-consistency:finding-patterns` sur `app/auth/login` et `app/auth/register`.
- [ ] **Step 1: Tests (actions)** : chaque action délègue au service avec le jeton et la session courante ; erreur service → `{ error }` en français ; aucune action ne redirige côté serveur.
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter.** · **Step 4: PASS + `ui-consistency:verifying`.** · **Step 5: Laisser non commité.**

### Task 12: Définir un mot de passe

**Files:**
- Create: `app/dashboard/mot-de-passe/page.tsx`, `app/dashboard/mot-de-passe/actions.ts`
- Modify: `app/dashboard/page.tsx` (bandeau `Notice` « Définir un mot de passe » si vendeur APPROVED et `password` nul)
- Test: `__tests__/app/set-password.test.ts`

**Interfaces:** `setPasswordAction(formData: FormData): Promise<{ ok: true } | { error: string }>` — vendeur validé (`checkVendorAccess`), `password` encore nul (lu en base), 8 car. min., confirmation identique, `bcrypt.hash(…, 12)`, `updateMany({ where: { id, password: null } })` (pas d'écrasement concurrent).

- [ ] **Step 0:** `ui-consistency:finding-patterns`.
- [ ] **Step 1: Tests** : succès puis connexion classique possible (bcrypt compare) ; compte ayant déjà un mot de passe → erreur, rien modifié ; trop court ; confirmation différente ; vendeur en attente → redirigé (garde existante).
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter.** · **Step 4: PASS + verifying.** · **Step 5: Laisser non commité.**

### Task 13: Administration `/admin/partenaires`

**Files:**
- Create: `lib/partners/admin.ts`, `app/admin/partenaires/page.tsx`, `app/admin/partenaires/[id]/page.tsx`, `app/admin/partenaires/actions.ts`, composants client de formulaire et d'affichage unique du secret
- Modify: `app/admin/vendors/page.tsx` (badge « Créé via <nom> » via `user.createdVia`), navigation admin (`app/admin/layout.tsx` ou `app/admin/page.tsx`, selon l'existant)
- Test: `__tests__/lib/partners/admin.test.ts`

**Interfaces:** `createPartnerApp(input: { name; logoUrl?; website?; contactEmail; redirectUris: string[] }, adminId): Promise<{ partner: PartnerApp; clientId: string; clientSecret: string }>` (statut PENDING) ; `updatePartnerApp(id, input, adminId)` ; `setPartnerStatus(id, 'APPROVED'|'SUSPENDED', adminId)` ; `rotatePartnerSecret(id, adminId): Promise<{ clientSecret: string }>`. Actions : `requireAdmin()` (session `role === 'ADMIN'` relue en base) avant chaque appel. Adresses validées par `normalizeRedirectUriForRegistration` (env réel). Audits `PARTNER_*`.

- [ ] **Step 0:** `ui-consistency:finding-patterns` sur `app/admin/vendors`.
- [ ] **Step 1: Tests** : création → secret brut renvoyé une fois, seul le hash stocké ; adresse `http://` en production refusée ; régénération → ancien secret refusé par `authenticatePartner`, nouveau accepté ; suspension → `authenticatePartner` 403 et `validatePartnerKey` 403 ; action appelée par un VENDOR → refus.
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter.** · **Step 4: PASS + verifying.** · **Step 5: Laisser non commité.**

### Task 14: Page vendeur `/dashboard/applications`

**Files:**
- Create: `app/dashboard/applications/page.tsx`, `app/dashboard/applications/actions.ts`
- Modify: `components/layout/DashboardNav.tsx` (lien « Applications »)
- Test: `__tests__/app/applications-actions.test.ts`

**Interfaces:** `disconnectAction(linkId: string)` → vérifie que le lien appartient au vendeur de la session puis `revokeLink(linkId, { type: 'VENDOR', id: userId })`.

- [ ] **Step 0:** `ui-consistency:finding-patterns` sur `app/dashboard/api-keys`.
- [ ] **Step 1: Tests** : déconnexion de son lien → révoqué ; lien d'un autre vendeur → refus, rien modifié.
- [ ] **Step 2: FAIL.** · **Step 3: Implémenter** (`checkVendorAccess()` en tête de page). · **Step 4: PASS + verifying.** · **Step 5: Laisser non commité.**

### Task 15: Documentation `/docs/developpeurs/partenaires`

**Files:**
- Create: `app/docs/developpeurs/partenaires/page.tsx`, `components/docs/PartnerDocs.tsx`
- Modify: lien depuis `app/docs/developpeurs/page.tsx` ou `components/docs/DocsTabs.tsx`
- Test: `__tests__/docs/partner-docs.test.ts`

- [ ] **Step 1: Test** : le texte de `PartnerDocs` mentionne chaque route réellement exportée (`/api/partners/connect-requests`, `/token`, `/login-tickets`, `/status`, `/revoke`, `/connect/authorize`, `/connect/entree`) et chaque code d'erreur des Tasks 3–8 ; ne mentionne aucune route absente du dossier `app/api/partners` (comparaison avec le système de fichiers).
- [ ] **Step 2: FAIL.** · **Step 3: Rédiger** (sections spec §11, exemples `curl`, génération PKCE en Node, recommandation « vendeur déjà lié → ticket direct » et avertissement de remplacement de clé). · **Step 4: PASS.** · **Step 5: Laisser non commité.**

### Task 16: Intégration sur base réelle temporaire

**Files:**
- Create: `__tests__/integration/partners.db.test.ts`, `vitest.integration.config.ts`, `scripts/partners-db-check.sh` (création/suppression de la base temporaire)
- Test: lui-même

- [ ] **Step 1:** Base `flowmerce_partners_check` sur le serveur de `DATABASE_URL` (`createdb` / `CREATE DATABASE` via `psql` ; si refusé : signaler et s'arrêter). Appliquer `prisma migrate deploy` **jusqu'à** `20261113150000_claim_decision_history`, insérer un `User` + `Vendor` + `ApiKey` + `Claim`, puis appliquer la nouvelle migration.
- [ ] **Step 2: Tests** (ignorés sans `PARTNERS_TEST_DATABASE_URL`) : données insérées intactes après migration (mêmes valeurs, `password` et `address` non nuls conservés) ; 10 `consumeLoginTicket` parallèles → 1 succès ; 10 `exchangeAuthCode` parallèles → 1 succès ; 2 `authorizeConnectRequest` parallèles → 1 succès ; contrainte unique `PartnerLink(partnerAppId, vendorId)` effective.
- [ ] **Step 3: Lancer** `PARTNERS_TEST_DATABASE_URL=… npx vitest run -c vitest.integration.config.ts` → PASS ; supprimer la base temporaire.
- [ ] **Step 4: Laisser non commité.**

### Task 17: Vérification finale

- [ ] `npx vitest run` → tout passe (compter et rapporter).
- [ ] `npx tsc --noEmit` → seules les 4 erreurs préexistantes (`health.test.ts`, `logger.test.ts`) et celles de `.next/` générées ; aucune dans les fichiers du chantier.
- [ ] Lint : `npx eslint .` (le script `next lint` n'existe plus en Next 16 : le signaler) → aucune nouvelle erreur dans les fichiers du chantier.
- [ ] `npm run build` → succès, ou rapport exact de l'échec et de sa cause.
- [ ] Rapport final §13 de la demande, avec ce qui n'a pas pu être vérifié.
