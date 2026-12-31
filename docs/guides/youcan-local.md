# Environnement local de l'intégration YouCan

Pour développer l'intégration Flowmerce × YouCan, Flowmerce tourne en local avec **sa propre base PostgreSQL**, dans Docker, sur `127.0.0.1:5434`. Cet environnement ne touche ni à la base de développement partagée (Neon), ni à la production (Supabase).

| Élément | Valeur |
|---|---|
| Application Flowmerce | http://localhost:3001 |
| Base PostgreSQL | conteneur `flowmerce-youcan-pg`, `127.0.0.1:5434`, base `flowmerce_youcan` |
| Volume des données | `flowmerce-youcan-pg-data` |
| Fichier d'environnement | `.env.youcan.local` (ignoré par git) |
| Compte vendeur | `vendeur.local@flowmerce.test`, statut APPROVED |
| Port 3000 | réservé à l'app YouCan (Nuxt) : ne pas l'utiliser |

---

## 1. Pourquoi un lanceur

Le fichier `.env.local` de ce dossier pointe vers **Neon** et contient de vrais jetons (Telegram, WhatsApp, SMTP). Or `prisma.config.ts` charge `.env.local` puis `.env`, et `next dev` charge aussi `.env.local`, `.env.development.local`, `.env.development` et `.env`. Lancer `npx prisma …` ou `npm run dev` directement viserait donc Neon.

Toutes les commandes de cet environnement passent par le lanceur :

```
node scripts/youcan-local/run.mjs <commande> [args…]
```

Le lanceur :

1. **lit `.env.youcan.local`**, créé par `scripts/youcan-local/init-env.mjs`, et **refuse toute valeur qui contient `$`**. Pour chaque clé de `.env.local`, Next.js reprend la valeur fournie par le lanceur et y remplace `${X}` (ou `$X`) par la valeur de `X` ; une variable neutralisée vaut `''`, compte comme absente, et c'est alors la vraie valeur de `.env.local` qui serait insérée, après le contrôle. `init-env.mjs` ne produit jamais de `$` ;
2. **neutralise les autres fichiers** : il relève les **noms** des variables de `.env`, `.env.local`, `.env.development`, `.env.development.local`, `.env.production`, `.env.production.local`, `.env.test` et `.env.test.local`, puis les force à une valeur vide dans l'environnement de la commande. Ni dotenv ni Next.js ne remplacent une variable déjà définie, même vide : aucune valeur de ces fichiers n'est donc chargée. Les valeurs de `.env.youcan.local` gagnent toujours, y compris contre une variable du shell. Sous Windows, une variable du shell qui ne diffère que par la casse (`smtp_pass`) est retirée ;
3. **contrôle l'environnement final** avant de lancer quoi que ce soit (noms comparés sans tenir compte de la casse) :
   - `DATABASE_URL` et `DIRECT_URL` : PostgreSQL, hôte exactement `127.0.0.1` ou `localhost`, sans espace ni caractère de contrôle (une adresse entourée d'espaces est refusée, pas nettoyée), sans paramètre `host` ni `hostaddr`. node-postgres se sert de `host` pour remplacer l'hôte de l'adresse (et Prisma pour désigner une socket) ; node-postgres ignore `hostaddr`, mais libpq (psql…) l'utilise : il est refusé par prudence ;
   - `SUPABASE_URL`, `ML_API_URL` et `NEXT_PUBLIC_BASE_URL` : hôte local ;
   - `ML_ENABLED` différent de `true` ;
   - toutes les variables `TELEGRAM_*`, `WHATSAPP_*`, `SMTP_*`, `GMAIL_*` et `MAIL_FROM` : vides ou absentes.

   Au moindre écart, la commande n'est pas lancée et le lanceur sort en erreur ;
4. **lance la commande sans shell** (ni `cmd.exe` ni `sh`) : le lanceur lui-même n'interprète aucun argument (`&`, `%VAR%`, `$VAR`, retour à la ligne). `node` est le Node.js courant ; `npm` et `npx` passent par le npm livré avec ce Node.js ; tout autre exécutable (`.exe`, comme `docker`) est lancé tel quel. Un outil de `node_modules/.bin` (un script `.cmd` sous Windows) se lance par `npx <outil>`. Le lanceur relaie le code de sortie de la commande.

   Sous Windows, `npx` et `npm` relancent ensuite le binaire demandé par `cmd.exe`, qui couperait la ligne au premier retour à la ligne, sans erreur. Le lanceur refuse donc tout argument qui contient un retour à la ligne quand la commande est `npm` ou `npx` (`&`, `%` et `!` sont, eux, transmis intacts par npm).

Avant chaque commande, le lanceur affiche un bandeau : hôte, port et base de chaque adresse, nombre de variables neutralisées et fichiers d'origine, commande lancée. Il n'affiche jamais de mot de passe ni de valeur de secret. **Vérifiez toujours que l'hôte affiché est `127.0.0.1` ou `localhost`.**

Les règles sont dans `scripts/youcan-local/guard.mjs`. Elles sont testées dans `__tests__/scripts/youcan-local-guard.test.ts`, avec les vrais chargeurs installés (`@next/env` et dotenv) : si ces tests cassent après une mise à jour de Next ou de dotenv, l'isolement ne tient plus. Le lanceur et `init-env.mjs` sont testés de bout en bout dans `__tests__/scripts/youcan-local-run.test.ts`.

### Services externes

| Service | En local YouCan |
|---|---|
| Supabase (documents) | `SUPABASE_URL=http://127.0.0.1:9` : rien n'écoute sur le port 9, tout appel échoue immédiatement sans sortir de la machine |
| Modèle ML | coupé (`ML_ENABLED=false`), adresse sur le port 9 |
| E-mail | aucun envoi ; au démarrage, l'application logue `email.config_invalid` |
| WhatsApp, Telegram | désactivés (variables vides) |

---

## 2. Prérequis

- **Docker Desktop**, démarré.
- **Node.js 20.12+ (ou 21.7+)**, avec le npm livré avec lui (il faut `util.parseEnv`). `init-env.mjs` et `run.mjs` n'ont besoin d'aucun paquet npm : ils marchent dans un clone neuf, avant `npm ci`.

---

## 3. Première installation (clone neuf)

Depuis la racine du dépôt, dans cet ordre :

```
node scripts/youcan-local/init-env.mjs
docker compose -f docker-compose.youcan-local.yml up -d
node scripts/youcan-local/run.mjs npm ci
node scripts/youcan-local/run.mjs npx prisma migrate deploy
node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts
```

1. **`init-env.mjs`** crée `.env.youcan.local` : adresse de la base locale, secrets aléatoires, services externes désactivés, mot de passe du vendeur. Il refuse d'écraser un fichier existant, et supprime le fichier si git ne l'ignore pas.
2. **`docker compose … up -d`** démarre PostgreSQL 17. Attendez l'état `healthy` :
   ```
   docker inspect --format "{{.State.Health.Status}}" flowmerce-youcan-pg
   ```
   La base ne redémarre pas toute seule : après un redémarrage de la machine ou de Docker, relancez `up -d`.
3. **`npm ci`** passe aussi par le lanceur : son script `postinstall` exécute `prisma generate`, qui charge `prisma.config.ts`. Attention : `npm ci` remplace le dossier `node_modules` commun, celui qu'utilise aussi le `npm run dev` habituel. Il échoue en `EPERM` (ou `EBUSY`) sous Windows si un serveur de développement ou l'éditeur garde des fichiers de `node_modules` ouverts : arrêtez le serveur, puis relancez.
4. **`prisma migrate deploy`** applique les migrations existantes. La sortie de Prisma doit indiquer `Datasource "db": PostgreSQL database "flowmerce_youcan", schema "public" at "127.0.0.1:5434"`. N'utilisez jamais `migrate dev`, `migrate reset` ni `db push` dans cet environnement.
5. **Le seed** crée le compte vendeur et affiche une clé API.

### Ce que crée le seed

`scripts/youcan-local/seed.ts` est rejouable. À chaque exécution, dans une seule transaction :

- l'utilisateur `vendeur.local@flowmerce.test` (rôle VENDOR) est créé ou remis à jour. Son mot de passe est la variable `LOCAL_SEED_VENDOR_PASSWORD` de `.env.youcan.local` ;
- le vendeur « Boutique locale YouCan » passe au statut APPROVED ;
- la politique de retour accepte l'échange, le remboursement et la réparation. À la création, le reste prend les valeurs par défaut (validation manuelle). À la relance, seuls les types acceptés sont réécrits : les autres réglages faits depuis le tableau de bord sont conservés ;
- les clés actives nommées « YouCan local (seed) » sont désactivées, puis une nouvelle clé est créée.

La clé brute (`flk_…`) est **affichée une seule fois** : seule son empreinte SHA-256 est enregistrée. Copiez-la tout de suite. Le seed refuse de tourner si `DATABASE_URL` n'est pas locale. Il ne charge aucun fichier `.env` lui-même.

---

## 4. Usage quotidien

Démarrer la base (si elle est arrêtée), puis l'application sur le port 3001 :

```
docker compose -f docker-compose.youcan-local.yml up -d
node scripts/youcan-local/run.mjs npx next dev -H localhost -p 3001
```

Au démarrage, Next.js affiche `Environments: .env.local` : c'est normal. Il a lu le fichier, mais toutes ses variables étaient déjà définies (vides ou locales) par le lanceur, et aucune de ses valeurs n'est utilisée. C'est vrai parce que le lanceur refuse tout `$` dans `.env.youcan.local` : sans cette règle, Next.js insérerait des valeurs de `.env.local` à la place des `${X}`.

**Relancez le lanceur après toute modification d'un fichier `.env*`.** Pendant que `next dev` tourne, Next.js recharge à chaud les fichiers `.env*` : une clé ajoutée à `.env.local`, ou un `.env.development.local` créé après le lancement, serait chargée sans passer par le contrôle du lanceur.

Next 16.5 crée AGENTS.md à chaque `next dev` : supprimez-le, il ne doit pas être commité.

Connexion au tableau de bord : http://localhost:3001/auth/login, avec `vendeur.local@flowmerce.test` et le mot de passe `LOCAL_SEED_VENDOR_PASSWORD` de `.env.youcan.local`.

Tester la clé API (sous PowerShell 5.1, écrivez `curl.exe` et non `curl`, qui y désigne `Invoke-WebRequest`) :

```
curl.exe -H "Authorization: Bearer <clé flk_…>" http://localhost:3001/api/v1/return-form
```

L'en-tête `x-api-key: <clé>` est aussi accepté. Une clé absente, inconnue ou désactivée reçoit une réponse 401.

**Nouvelle clé :** relancez le seed. L'ancienne clé « YouCan local (seed) » est désactivée, et la nouvelle s'affiche :

```
node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts
```

Autres commandes utiles, toujours par le lanceur :

```
node scripts/youcan-local/run.mjs npx prisma migrate status
node scripts/youcan-local/run.mjs npx prisma studio
```

### Vendeurs de test

Le seed accepte l'option `--vendeurs-test`. Dans la même transaction, il crée ou remet à jour deux vendeurs de plus que A :

| Vendeur | E-mail | Boutique | Statut |
|---|---|---|---|
| A | `vendeur.local@flowmerce.test` | Boutique locale YouCan | APPROVED (approuvé) |
| B | `vendeur.b@flowmerce.test` | Boutique B (test) | APPROVED (approuvé) |
| C | `vendeur.attente@flowmerce.test` | Boutique C en attente (test) | PENDING (en attente d'approbation) |

Les trois comptes ont le même mot de passe : la variable `LOCAL_SEED_VENDOR_PASSWORD` de `.env.youcan.local`. Chacun a sa politique de retour. Comme pour A, chaque exécution désactive les clés « YouCan local (seed) » de chaque vendeur, puis en crée une nouvelle. Sans l'option, le seed ne traite que le vendeur A.

Les trois clés s'affichent une seule fois, chacune sur sa ligne, dans l'ordre A, B, C : `│ CLE_A=flk_…`, `│ CLE_B=flk_…`, `│ CLE_C=flk_…`. Pour les capturer sous PowerShell :

```
$sortie = node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts --vendeurs-test
$sortie | Select-String 'flk_[A-Za-z0-9_-]{43}'
```

La seconde commande affiche les trois lignes de clé. Pour ranger chaque clé dans sa variable :

```
$cleA = ($sortie | Select-String 'CLE_A=(flk_[A-Za-z0-9_-]{43})').Matches[0].Groups[1].Value
$cleB = ($sortie | Select-String 'CLE_B=(flk_[A-Za-z0-9_-]{43})').Matches[0].Groups[1].Value
$cleC = ($sortie | Select-String 'CLE_C=(flk_[A-Za-z0-9_-]{43})').Matches[0].Groups[1].Value
```

Les étiquettes `CLE_A`, `CLE_B` et `CLE_C` sont en ASCII : la capture marche même si PowerShell 5.1 affiche mal les accents de la sortie. Les variables `$cle…` ne vivent que dans la session PowerShell en cours, et relancer le seed désactive ces clés (réponse 401).

### Plateforme partenaire YouCan (étape 1)

L'app YouCan se lie à un compte Flowmerce par le **contrat partenaire** de Flowmerce, comme l'app Shopify. L'app est une plateforme partenaire : elle s'identifie par un `client_id` et un `client_secret` (authentification Basic). Elle prépare une demande de connexion (`POST /api/partners/connect-requests`, avec PKCE S256), puis envoie le vendeur sur la page d'autorisation Flowmerce (`/connect/authorize`). Quand le vendeur autorise la liaison, Flowmerce le renvoie vers l'app avec un code à usage unique. L'app échange ce code (`POST /api/partners/token`) contre une clé API propre à cette liaison.

En local, le seed crée cette plateforme. Depuis la racine du dépôt :

```
node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts --vendeurs-test --plateforme-youcan --env-app ..\youCan\flowmerce-youcan-app\.env
```

`--plateforme-youcan` exige `--env-app`, le chemin du `.env` de l'app YouCan (relatif à la racine du dépôt). `--vendeurs-test` est facultatif, mais il crée les vendeurs B et C du parcours ci-dessous. Dans la même transaction que les vendeurs, le seed crée ou remet à jour cette plateforme :

| Élément | Valeur |
|---|---|
| Plateforme | « YouCan (local) », statut APPROVED, identifiant fixe |
| E-mail de contact | `partenaire.youcan@flowmerce.test` |
| `redirect_uri` enregistrée | `http://localhost:3000/flowmerce/callback` |
| `client_id` | `fmc_…`, créé une fois puis conservé |
| `client_secret` | `fms_…`, nouveau à chaque exécution. Seule son empreinte est enregistrée, il n'est jamais affiché |

Après la transaction, le seed écrit dans le `.env` de l'app `FLOWMERCE_BASE_URL`, `FLOWMERCE_CLIENT_ID`, `FLOWMERCE_CLIENT_SECRET` et `FLOWMERCE_REDIRECT_URI=http://localhost:3000/flowmerce/callback`. `FLOWMERCE_BASE_URL` reprend `NEXT_PUBLIC_BASE_URL` de `.env.youcan.local` (fournie par le lanceur) quand c'est exactement `http://localhost:<port>` ou `http://127.0.0.1:<port>`. Sinon, elle vaut `http://localhost:3001`. Le seed affiche la valeur retenue. Il retire `FLOWMERCE_API_URL`, l'ancien nom de `FLOWMERCE_BASE_URL`. Toutes les autres lignes restent intactes, en particulier `FLOWMERCE_ENCRYPTION_KEY`, et les fins de ligne sont conservées. Avant toute écriture, le seed vérifie que le fichier existe, qu'il s'appelle `.env`, qu'il est hors de ce dépôt et que git l'ignore dans le dépôt de l'app. Sinon, il refuse et n'écrit rien, ni en base ni dans le fichier. Il affiche le `client_id` et « secret écrit dans <chemin> ».

Si l'écriture du fichier échoue après la transaction (par exemple `EPERM` sous Windows, quand un éditeur ou l'app lancée par `pnpm dev` garde le fichier ouvert), le seed sort en erreur avec le code de l'erreur et le chemin. **La base a déjà reçu le nouveau secret** : celui du `.env` ne fonctionne plus. Fermez ce qui garde le fichier ouvert, puis relancez le seed. Le secret n'est jamais affiché, même dans ce cas.

**Lancer l'app : `pnpm dev`, dans le dossier de l'app** (`..\youCan\flowmerce-youcan-app`). La CLI YouCan n'est pas installée globalement : `pnpm dev` lance le script `dev` du `package.json` de l'app, c'est-à-dire `youcan app dev` avec la CLI du projet. La CLI démarre l'app (Nuxt) sur le port 3000 et lui donne `APP_URL`, `YOUCAN_API_KEY` et `YOUCAN_API_SECRET` par l'environnement, sans les écrire dans le `.env` de l'app. Une commande `youcan …` tapée seule échoue (« commande introuvable ») : écrivez `pnpm youcan …` dans le dossier de l'app.

**Après la commande, relancez `pnpm dev`** : l'app ne relit son `.env` qu'au démarrage. **Relancer la commande change le secret** : l'ancien cesse aussitôt de fonctionner (réponse 401 `invalid_client`), relancez donc `pnpm dev` à chaque fois.

**Libérez le port 3000 avant de lancer l'app.** Si 3000 est occupé, la CLI prend le port libre suivant, alors que la `redirect_uri` enregistrée chez Flowmerce est figée sur `http://localhost:3000/flowmerce/callback`. Le retour de Flowmerce n'atteindrait pas l'app, et la connexion n'aboutirait pas. Sous PowerShell, `Get-NetTCPConnection -LocalPort 3000` montre le processus qui occupe le port.

Parcours de connexion :

1. Démarrez Flowmerce local (`next dev` par le lanceur, port 3001), puis l'app (`pnpm dev` dans le dossier de l'app, port 3000 libéré).
2. Dans l'app Flowmerce de l'admin YouCan, vérifiez le formulaire, acceptez les conditions et cliquez sur « Connecter Flowmerce ». L'app prépare la demande et ouvre un **nouvel onglet** sur la page d'autorisation Flowmerce, `http://localhost:3001/connect/authorize?request=fmr_…`. Si aucun onglet ne s'ouvre, cliquez sur le lien « Si rien ne s'est ouvert, continuez vers Flowmerce » affiché par l'app : l'onglet qu'il ouvre reste lui aussi relié à l'app. La demande est valable 10 minutes.
3. Dans cet onglet, connectez-vous avec le vendeur A, B ou C (e-mails dans le tableau « Vendeurs de test ») et le mot de passe `LOCAL_SEED_VENDOR_PASSWORD` de `.env.youcan.local`. A et B sont APPROVED, C est PENDING. Après la connexion, vous revenez sur la page d'autorisation.
   - La page propose « Se connecter » quand l'adresse e-mail transmise par l'app est celle d'un compte Flowmerce existant.
   - Si cette adresse est inconnue de Flowmerce, la page propose plutôt de créer un compte avec un code reçu par e-mail. En local, aucun e-mail ne part. Connectez-vous donc d'abord sur http://localhost:3001/auth/login avec A, B ou C, puis relancez la connexion depuis l'app : la page propose alors d'autoriser la liaison pour le compte connecté.
4. Cliquez sur « Autoriser » (ou « Refuser »). Flowmerce renvoie **ce même onglet** vers le retour de l'app, `http://localhost:3000/flowmerce/callback`, avec le code et le `state` de la demande. Cette page n'échange rien. Elle vérifie seulement que la demande existe et n'a pas expiré, retire le code de l'adresse, puis **transmet** le code et le `state` à l'app Flowmerce de l'admin YouCan, c'est-à-dire l'iframe qui a ouvert l'onglet. La transmission passe par `postMessage`, vers l'origine exacte de `APP_URL`. L'iframe termine la connexion avec son jeton de session YouCan. Le serveur de l'app vérifie que la demande appartient à cette boutique. Il échange ensuite le code contre la clé API de la liaison, une seule fois et avec le vérificateur PKCE. Le code n'est valable que 60 secondes après l'autorisation. L'iframe n'accepte que le `state` de sa propre demande : elle compare son empreinte SHA-256 à celle que l'app lui a donnée en préparant la demande, et ignore sans rien fermer le relais d'une autre demande. Si l'app ne répond pas (panne réseau, erreur 5xx), rien n'est gardé : l'onglet renvoie la connexion après 3 puis 6 secondes, et l'iframe retente.
5. L'app affiche le résultat dans l'admin : la boutique connectée, ou une alerte en cas de refus ou de demande expirée. Elle referme aussi l'onglet qu'elle a ouvert, une fois le résultat connu. Si l'onglet reste ouvert, par exemple avec le lien de secours, il affiche le même résultat : fermez-le. Rechargé ensuite, l'onglet n'a plus le `state` dans son adresse : il dit seulement que vous pouvez le fermer, sans rien affirmer sur la connexion. « Vérifier la connexion » relit seulement l'état de la connexion. Après un échec, recommencez par « Connecter Flowmerce ».

**Protection du jeton de session.** qantra, la bibliothèque YouCan de l'app, accepte sans contrôle le premier jeton de session qu'elle reçoit par `postMessage`. L'app pose donc, avant qantra, un filtre qui arrête tout message `QANTRA::…` ne venant pas de l'admin YouCan qui l'encadre. L'émetteur doit être `window.top`, et son origine doit figurer dans la liste `frame-ancestors` de l'app (`https://seller-area.youcan.shop` et les trois autres admins YouCan). Sans ce filtre, une page qui a ouvert l'admin, ou l'onglet d'autorisation qui garde `opener` vers l'app, pourrait glisser à qantra le jeton d'une autre boutique. L'app terminerait alors la connexion au nom de cette boutique.

**Un lien d'autorisation ouvert ailleurs ne termine jamais la connexion côté app, et c'est voulu.** C'est le cas d'un lien copié-collé dans un autre onglet, envoyé à quelqu'un ou ouvert dans un autre navigateur. La page de retour n'y trouve aucun onglet de l'app à qui transmettre la connexion, et elle affiche « Connexion non transmise ». Aucun code n'est échangé et la demande reste inutilisée. Recommencez depuis l'app, dans l'admin YouCan.

Cette garantie tient à trois protections ensemble. Le relais ne transmet le code qu'à l'iframe qui a ouvert l'onglet, vers l'origine exacte de `APP_URL`. La session impose que la fin de connexion porte le jeton de session YouCan de la boutique qui a préparé la demande. Le filtre des messages qantra empêche une autre page de remplacer ce jeton. Côté Flowmerce, « Autoriser » n'active rien non plus : une nouvelle liaison ne devient active qu'à l'échange du code (voir « Connexion et sessions (lot S2) »). Un lien autorisé ailleurs ne laisse donc aucun accès.

`APP_URL` vient de la CLI lancée par `pnpm dev` : c'est l'URL du tunnel, ou `http://localhost:<port>` sans tunnel (`pnpm dev --no-tunnel`, ou tunnel impossible, voir plus bas). Il n'y a rien à écrire dans le `.env` de l'app.

**Tunnel impossible.** `pnpm dev` ouvre un tunnel cloudflared pour que YouCan puisse joindre l'app. S'il n'y parvient pas (souvent un problème de DNS), la CLI écrit `could not establish a tunnel, using localhost instead` et continue avec `http://localhost:3000`. C'est suffisant pour l'étape 1 et pour « Ouvrir Flowmerce » : ces parcours passent par l'iframe et par votre navigateur. En revanche, YouCan ne peut pas livrer de webhook à `localhost` : la désinstallation n'atteint pas l'app. Dans ce cas, passez le DNS de la machine à `1.1.1.1` puis relancez `pnpm dev`, ou simulez la désinstallation avec le script décrit ci-dessous.

### Ouvrir Flowmerce et désinstallation (étape 2)

**« Ouvrir Flowmerce ».** Une fois la boutique connectée, la carte « Flowmerce » de l'app propose le bouton « Ouvrir Flowmerce » dans les états actif, en attente de validation, documents demandés et refusé, comme l'app Shopify. Il n'apparaît pas quand la plateforme est suspendue. Au clic, l'app ouvre tout de suite un onglet vide, sans lien vers l'app (`opener` coupé). Elle demande ensuite à Flowmerce un **ticket de connexion** (`POST /api/partners/login-tickets`, avec la clé API de la liaison), puis dirige l'onglet vers `http://localhost:3001/connect/entree?ticket=fmt_…`. Flowmerce consomme le ticket, ouvre la session du vendeur lié et affiche son tableau de bord.

- Le ticket est **à usage unique et valable 60 secondes**. Chaque clic en demande un nouveau. L'app n'accepte qu'une adresse sur l'origine exacte de `FLOWMERCE_BASE_URL`, avec le chemin `/connect/entree`, et ne journalise jamais l'adresse ni le ticket.
- Si l'onglet s'ouvre, l'app affiche seulement « Flowmerce s'ouvre dans un nouvel onglet. », sans lien. Si le navigateur l'a bloqué, elle affiche à la place « Aucun onglet ne s'est ouvert. Ouvrez Flowmerce avec le lien ci-dessous. » et le lien « Si rien ne s'est ouvert, ouvrez Flowmerce (lien valable 60 secondes) ». Il ouvre le même ticket dans un nouvel onglet, sans lien vers l'app ni référent.
- Au bout de 60 secondes, comptées depuis la demande du ticket, le texte « Flowmerce s'ouvre dans un nouvel onglet. » disparaît. Le lien, lui, laisse place à « Le lien a expiré. Cliquez de nouveau sur « Ouvrir Flowmerce ». » : il n'est jamais affiché après l'expiration de son ticket. Si le focus clavier était sur le lien, il passe au bouton « Ouvrir Flowmerce ». Un ticket déjà utilisé, expiré ou révoqué mène à la page « Lien expiré » de Flowmerce (`/connect/erreur`).
- Les lecteurs d'écran annoncent ces messages (ouverture en cours, onglet ouvert, lien disponible, lien expiré, erreur) par une région discrète, invisible à l'écran.
- Ce message appartient à la connexion affichée : il s'efface dès que l'app relit un état où elle a changé (déconnexion, connexion coupée ou suspendue, nouvelle connexion, par exemple refaite dans un autre onglet). L'iframe ne surveille pas l'état : elle le relit au chargement, et après une action sur la carte (« Ouvrir Flowmerce » refusé, connexion, déconnexion, « Réessayer »).
- **Tester la fenêtre bloquée.** Un clic sur le bouton ouvre l'onglet même si le navigateur bloque les fenêtres pop-up : il faut donc simuler le blocage. Ouvrez les outils de développement (F12), onglet « Console ». Dans le menu des contextes (`top` par défaut), choisissez l'iframe de l'app (`localhost:3000`, ou l'hôte du tunnel), tapez `window.open = () => null`, puis cliquez sur « Ouvrir Flowmerce » : le lien de secours apparaît. Pour le focus, atteignez le lien avec la touche Tab et attendez l'expiration sans toucher au clavier. Rechargez la page pour revenir au comportement normal ; tant que vous ne l'avez pas fait, « Connecter Flowmerce » n'ouvre pas d'onglet non plus.
- La session ouverte par le ticket remplace celle que le navigateur avait déjà sur `localhost:3001`. Pour garder un autre compte ouvert à côté, utilisez une fenêtre de navigation privée.
- Limites : 20 tickets par minute et par boutique côté app, 30 par minute et par clé côté Flowmerce. Au-delà, l'app affiche « Ouverture impossible » avec un message d'attente (« Trop de tentatives. Réessayez dans quelques minutes. »). Défaut connu de Flowmerce, reporté à l'étape de sécurisation : deux demandes simultanées avec la même clé peuvent recevoir ce refus bien en dessous des limites. C'est le cas de deux onglets de l'admin qui cliquent en même temps. Au chargement de deux onglets à la fois, l'un peut aussi afficher « Flowmerce injoignable ». Gardez un seul onglet de l'admin ouvert pendant les tests.
- Si Flowmerce refuse la clé (`invalid_key`), l'app passe la connexion à « coupée » et propose de reconnecter la boutique. Si la plateforme est suspendue (`partner_not_approved`), elle l'indique.

**Désinstallation : ce que fait l'app.** Quand le marchand désinstalle l'app, YouCan envoie le webhook `app.uninstalled` à `<APP_URL>/webhooks/app.uninstalled`, signé par HMAC-SHA256 avec `YOUCAN_API_SECRET` (en-tête `x-youcan-signature`). La route vérifie la signature, refuse (400) un corps illisible ou un `event_name` différent du nom de l'adresse, puis appelle les gestionnaires : celui du modèle (sessions de la boutique) et celui de Flowmerce.

- **Boutique visée** : d'abord la connexion dont l'identifiant YouCan vaut `data.store_id` (toutes, si la boutique a changé de slug), sinon celle dont le slug vaut `data.store_slug`, sinon celle dont le slug vaut `data.store_id`.
- **Révocation** : l'app révoque la clé chez Flowmerce (`POST /api/partners/revoke`), puis l'efface et passe la connexion à « déconnectée ». Une clé déjà révoquée (`invalid_key`) est simplement effacée.
- **Flowmerce injoignable** : la boutique est fermée tout de suite dans l'app (état `UNINSTALLED`, affiché « déconnectée »), la clé est gardée pour être révoquée, et la route répond 503. Quand l'app répond par une erreur 5xx ou ne répond pas, YouCan relivre le message jusqu'à 5 fois, sur environ 4 heures, puis abandonne ; l'app réessaie alors elle-même, chaque heure (voir « Robustesse et ménage (lot S4) »).
- **Refus de Flowmerce** (plateforme suspendue, autre refus) : la clé est effacée quand même, la raison est journalisée. Le marchand a désinstallé l'app : elle ne doit plus rien garder.
- **Message ancien** : si la connexion actuelle date d'après `event_happened_at` (désinstallation, puis réinstallation et reconnexion, avant la livraison du message), rien n'est touché, ni la clé ni les sessions de la boutique. Une date absente ou sans fuseau horaire ne permet pas ce contrôle : il n'est pas appliqué, et la désinstallation est traitée.
- **Sessions du modèle** : le gestionnaire du modèle efface le jeton d'accès YouCan des sessions de la boutique `data.store_slug`. Il lit ce slug comme le gestionnaire Flowmerce (espaces de début et de fin retirés, 255 caractères au plus) : les deux visent la même boutique. L'app redemande un jeton à la prochaine ouverture. Il applique le même contrôle du message ancien. Sans `store_slug` valable, il ne touche à aucune session et journalise un avertissement. Son journal dit ce qu'il a fait : `[Webhook] app.uninstalled pour "ma-boutique" : 1 session vidée.`, ou `aucune session à vider` quand plus aucune session de la boutique ne porte de jeton, par exemple pour un doublon envoyé aussitôt. Le slug y est toujours cité entre guillemets et échappé : un slug piégé ne peut pas fabriquer une fausse ligne de journal.
- **Doublon** : côté Flowmerce, un message déjà traité ne change plus rien et reçoit 200 (journal : « déjà déconnectée, rien à faire »). Il en va de même si le marchand avait déjà cliqué sur « Déconnecter ». Le gestionnaire du modèle, lui, vide de nouveau le jeton YouCan des sessions de la boutique qui en ont obtenu un depuis le premier message (voir « Second lancement du script » plus bas).
- Les demandes de connexion en cours de la boutique sont supprimées. Le journal de l'app ne cite que le sujet, la boutique, la façon dont elle a été trouvée et le résultat, par exemple `[flowmerce] app.uninstalled pour "ma-boutique" (trouvée par store_id) : déconnectée de Flowmerce, clé révoquée et effacée`. « trouvée par store_id » confirme que l'identifiant enregistré à la connexion (lu par `GET /me`) est bien celui que YouCan envoie ; « trouvée par store_slug » signale qu'il ne l'est pas.

**Simuler la désinstallation, sans tunnel.** Le script `scripts/flowmerce-simulate-uninstall.mjs` de l'app envoie à l'app un message `app.uninstalled` signé comme YouCan. Dans le dossier de l'app, pendant que `pnpm dev` tourne :

```
node scripts/flowmerce-simulate-uninstall.mjs
node scripts/flowmerce-simulate-uninstall.mjs --store <slug de la boutique>
```

- **Boutique visée.** Le script lit la base de l'app en lecture seule (`DATABASE_URL` si elle est définie, dans l'environnement ou le `.env` de l'app, sinon `prisma/dev.db`), affiche cette base (`Base : <fichier> (…)`), puis la boutique visée : `Boutique : <slug> (identifiant YouCan …, connexion ACTIVE)`. Sans `--store`, il prend la seule connexion ACTIVE ; s'il n'y en a aucune, ou plusieurs, il s'arrête sans rien envoyer et demande `--store`. Avec `--store <slug>`, il vise cette boutique quel que soit l'état de sa connexion : une boutique déjà déconnectée reçoit un doublon (200 ; rien ne change côté Flowmerce, mais le modèle peut vider un jeton YouCan obtenu depuis). Un slug absent de cette base est refusé sans rien envoyer (« Aucune connexion Flowmerce pour la boutique … »). Le plus simple : un premier lancement sans `--store` donne le slug, à reprendre ensuite avec `--store`.
- Il signe avec `YOUCAN_API_SECRET`, sans jamais l'afficher ni le journaliser. Il le cherche d'abord dans l'environnement, puis dans le `.env` de l'app. La CLI donne ce secret à `pnpm dev` sans l'écrire dans `.env`, et `pnpm youcan app env show` affiche sa valeur. Pour le fournir au script, par ordre de préférence :
  1. **Saisie masquée.** Lancez le script dans un terminal interactif : s'il ne trouve pas le secret, il le demande sans rien afficher (Entrée pour valider, Ctrl+C pour annuler). Hors d'un terminal (entrée redirigée, tâche automatique), il s'arrête avec une erreur, sans rien envoyer.
  2. **Variable de la session PowerShell.** `$env:YOUCAN_API_SECRET = '…'`, puis le script dans la même fenêtre. Attention : PSReadLine 2.0, livré avec Windows PowerShell 5.1, enregistre chaque ligne tapée dans un fichier d'historique (`(Get-PSReadLineOption).HistorySavePath`), secret compris. Pour taper la valeur sans la laisser dans l'historique : `$env:YOUCAN_API_SECRET = [Net.NetworkCredential]::new('', (Read-Host -AsSecureString 'Secret')).Password`. Ensuite, retirez-la par `Remove-Item Env:YOUCAN_API_SECRET`, ou fermez la fenêtre.
  3. **Ligne `YOUCAN_API_SECRET=…` dans le `.env` de l'app**, ajoutée à la main. N'utilisez jamais `pnpm youcan app env pull` sur ce fichier : il le remplace en entier, et les variables `FLOWMERCE_*` seraient perdues.
- Il n'envoie qu'à `http://localhost` ou `http://127.0.0.1` (`--url`, par défaut `http://localhost:3000/webhooks/app.uninstalled` ; une origine seule suffit). Il affiche le statut HTTP et la réponse de l'app : 200 `{"ok":true}` une fois le message traité, 503 si Flowmerce est arrêté (boutique fermée dans l'app, clé gardée pour être révoquée), 401 si le secret n'est pas celui de l'app. Sans réponse en 15 secondes, il s'arrête sur « Délai dépassé » : la désinstallation a pu être traitée quand même.
- **Journal de `pnpm dev`** après une simulation réussie : `[Webhook] app.uninstalled pour "<slug>" : 1 session vidée.` (le nombre suit les sessions de l'admin ouvertes pour cette boutique) et `[flowmerce] app.uninstalled pour "<slug>" (trouvée par store_id) : déconnectée de Flowmerce, clé révoquée et effacée`.
- **Second lancement du script.** Si vous avez cliqué sur « Ouvrir Flowmerce » entre les deux lancements, le second peut lui aussi journaliser `1 session vidée`, et non `aucune session à vider`. Ce clic a fait redemander un jeton YouCan par l'admin (nouvel échange du jeton de session), et le doublon l'efface de nouveau. La ligne `[flowmerce] …` dit, elle, « déjà déconnectée, rien à faire ».
- **Côté Flowmerce**, la clé de cette liaison est refusée (401 `invalid_key`). Dans le tableau de bord du vendeur, menu « Applications », la plateforme « YouCan (local) » est marquée « Déconnectée », avec sa date. La session Flowmerce ouverte par « Ouvrir Flowmerce » prend fin avec la révocation : « Applications » renvoie alors à la page de connexion. Connectez-vous par mot de passe, avec le vendeur de la liaison, pour voir « Déconnectée ». Un lien de secours encore affiché pour un ancien ticket mène à la page « Lien expiré ».

**Ce que montre l'app après la simulation.** L'iframe ne relit pas l'état d'elle-même : la carte montre encore la boutique connectée, avec le bouton « Ouvrir Flowmerce ». **Sans recharger**, cliquez sur « Ouvrir Flowmerce ». L'onglet vide ouvert au clic se referme aussitôt. L'app relit l'état, et la carte affiche « Boutique déconnectée de Flowmerce le … Vous pouvez la reconnecter ci-dessous. », avec le formulaire « Connecter votre boutique ». Le bouton « Ouvrir Flowmerce » a disparu, et il ne reste aucune alerte d'ouverture (ni « Ouverture de Flowmerce », ni « Ouverture impossible ») ; un message passager dit « Cette boutique n'est plus connectée à Flowmerce. ».

Recharger la page (F5) montre aussi la boutique déconnectée. Au clic sur « Ouvrir Flowmerce », l'ancien état d'ouverture (alerte « Ouverture de Flowmerce », lien de secours d'un ancien ticket) disparaît dès le clic, avant même que l'app relise l'état. Pour le voir :

1. Cliquez une première fois sur « Ouvrir Flowmerce », éventuellement avec la fenêtre bloquée pour faire apparaître le lien de secours.
2. Lancez la simulation dans les 60 secondes.
3. Cliquez de nouveau sur « Ouvrir Flowmerce » : l'alerte et le lien de l'ancien ticket disparaissent dès le clic, puis le bouton disparaît quand l'app a relu l'état.

Le retrait d'une alerte périmée quand l'app relit l'état sans ce clic (connexion changée ailleurs, puis « Réessayer » ou une autre action sur la carte) est vérifié par les tests automatiques de l'app (`tests/flowmerce/page.test.ts`).

**Reconnecter après la simulation.** Toujours sans recharger, cliquez sur « Connecter Flowmerce » : la case des conditions est restée cochée depuis la première connexion, elle ne se décoche qu'au rechargement de la page. Dans l'onglet Flowmerce, la page d'autorisation demande de se connecter, puisque la session ouverte par « Ouvrir Flowmerce » a pris fin à la révocation. Connectez-vous par mot de passe, puis autorisez la liaison, comme à l'étape 1. Flowmerce réactive la liaison avec une nouvelle clé API ; l'ancienne reste refusée. La carte revient à « Connectée », avec le bouton « Ouvrir Flowmerce » et sans rien de l'ouverture d'avant. « Applications » montre de nouveau « Active », et « Ouvrir Flowmerce » ouvre le tableau de bord.

**Désinstaller et réinstaller pour de vrai (tunnel nécessaire).**

1. Lancez `pnpm dev` et vérifiez que la CLI affiche `tunneled url obtained`. Sans tunnel, YouCan ne peut pas joindre l'app : utilisez le script ci-dessus.
2. Dans l'admin YouCan de la boutique de développement, désinstallez l'app. Le terminal de `pnpm dev` affiche les deux lignes décrites plus haut : `[Webhook] app.uninstalled pour "<slug>" : …` et `[flowmerce] app.uninstalled pour "<slug>" (trouvée par store_id) : …`. Dans Flowmerce, « Applications » marque « YouCan (local) » comme « Déconnectée ».
3. Réinstallez l'app (touche `i`, « install app », dans le terminal de `pnpm dev`), puis ouvrez-la. La carte « Flowmerce » affiche « Boutique déconnectée de Flowmerce le … ». Reconnectez-la par « Connecter Flowmerce », comme ci-dessus.
4. Si YouCan livre en retard le message de la première désinstallation, l'app voit une connexion plus récente que le message et n'y touche pas : la clé et les sessions de la boutique sont gardées. Le journal le dit : `… : message antérieur à la dernière connexion Flowmerce, sessions gardées.` et `… : connexion plus récente que l'événement, rien n'est touché`.

### Réclamation depuis la boutique (étape 3)

Les clients de la boutique déposent leur réclamation depuis une **page publique de l'app**, sans compte, comme avec l'app Shopify : `<APP_URL>/reclamation/<slug de la boutique>`. Ils indiquent le numéro de leur commande et l'e-mail ou le téléphone utilisés pour la passer. L'app retrouve la commande chez YouCan, avec le jeton d'accès de la boutique, et compare le contact sur le serveur. Elle propose ensuite les articles de la commande. Une fois l'article choisi, elle crée une session de retour chez Flowmerce (`POST /api/return-sessions`, avec la clé API de la liaison) et envoie le client sur le formulaire « Demande de retour » de Flowmerce, `http://localhost:3001/return/ret_…`, déjà rempli avec la commande.

**Avant de tester, relancez `pnpm dev`.** L'étape ajoute une table à la base de l'app (migration `20261219120000_flowmerce_return_session`). Au démarrage, `pnpm dev` régénère le client Prisma et applique les migrations à `prisma/dev.db`. Sans relance, le choix de l'article échoue sur « Le service de réclamation ne répond pas pour le moment » et la page revient à une recherche vide. Le journal dit `[flowmerce] réclamation pour "<slug>" : erreur inattendue (…)`, avec `TypeError` si le serveur de l'app tourne encore avec l'ancien client Prisma, qui ne connaît pas la table, ou `P2021` (table absente) si le client a été régénéré sans que la migration soit appliquée.

**Le lien, dans l'admin.** Quand la boutique est connectée et validée (état actif), la carte « Flowmerce » affiche, au-dessus de « Déconnecter » :

- la consigne « Page de réclamation de vos clients : ajoutez ce lien au menu ou au pied de page de votre boutique. » ;
- le lien, qui ouvre la page dans un nouvel onglet. Il tient sur une ligne : trop long, il est coupé par des points de suspension, et l'adresse entière s'affiche au survol ;
- le bouton « Copier le lien ». L'app essaie d'abord le presse-papiers. Dans l'iframe de l'admin, où le navigateur peut le refuser, elle sélectionne le lien et le copie par l'ancienne commande du navigateur. Le message « Lien copié » confirme la copie. Si rien ne marche, l'alerte « Copie impossible » demande de copier le lien au clavier (Ctrl+C, ⌘+C sur Mac).

Dans les autres états (en attente, documents demandés, refusée, suspendue, coupée, déconnectée), la carte ne montre pas le lien, et la page est fermée.

Ajoutez ce lien au menu ou au pied de page de la boutique, depuis l'admin YouCan. Il suit `APP_URL` : avec le tunnel, il change à chaque lancement de `pnpm dev`, puisque l'adresse du tunnel change. Recopiez-le alors. Sans tunnel, c'est `http://localhost:3000/reclamation/<slug>`, qui ne marche que dans votre navigateur.

**Parcours du client.**

1. Le client ouvre le lien. La page « Faire une réclamation » rappelle la boutique (son nom, ou son slug tant que l'app ne connaît pas le nom ; voir le lot S6). Elle demande le **numéro de commande** (`001`, `#001` ou `1`) et l'**e-mail ou le téléphone** de la commande (`0555 12 34 56`, `+213 555 12 34 56`…). Un téléphone est comparé à celui du client et à celui de l'adresse de livraison. Un e-mail n'est comparé qu'à celui du client : l'adresse de livraison YouCan n'a pas d'e-mail, et une commande sans e-mail client ne se retrouve donc que par téléphone. La casse et les espaces ne comptent pas.
2. Une commande introuvable et un contact faux reçoivent le même message : « Aucune commande ne correspond à ce numéro et à ce contact. Vérifiez votre saisie. » La page ne révèle donc jamais l'existence d'une commande.
3. Si la commande est éligible, la recherche redirige (303) vers la page « Choisissez l'article », à l'adresse `/reclamation/<slug>?etape=<jeton>`. Le jeton est chiffré, lié à la boutique et au navigateur du client, et valable 15 minutes : l'adresse ne laisse lire ni le numéro, ni le contact, ni les articles, et elle ne s'ouvre pas dans un autre navigateur (voir « Cookie technique » plus bas). (Si le navigateur refuse les cookies, ou si la liste des articles est trop longue pour tenir dans un jeton de 6 000 caractères, la page de choix répond directement à la recherche, sans cette adresse.) La page liste les articles de la commande (nom, options, quantité). Un article seul est déjà coché. Si la commande n'a pas d'e-mail ou pas de nom, la page demande ce qui manque, une seule fois par commande (voir « E-mail et nom donnés une fois par commande »). Elle annonce la suite : « À l'étape suivante, vous décrirez le problème sur le formulaire « Demande de retour » de Flowmerce. »
4. « Continuer vers le formulaire » envoie le client sur le formulaire Flowmerce. Le récapitulatif reprend la commande : le numéro `YC-<code de la boutique>-<numéro>-<position de l'article>` (par exemple `YC-7K2M-001-2` pour le deuxième article de la commande 001), l'article, le nom, l'e-mail et le téléphone masqués, la wilaya, le mode de paiement, les frais de livraison et la date. Le client n'a plus qu'à décrire son problème. Le préfixe `YC-` distingue les commandes YouCan : Flowmerce n'accepte qu'une réclamation par numéro de commande et par vendeur, toutes plateformes confondues, et la commande YouCan « 1001 » ne bute donc pas sur la commande Shopify « #1001 » du même vendeur (`1001-1`). Le code de 4 caractères est propre à la boutique YouCan et ne change jamais, même après une reconnexion : si le vendeur passe à une autre boutique YouCan, sa nouvelle commande « 1001 » ne bute pas sur l'ancienne. Un article réclamé avant le lot S3 garde son ancien numéro (`YC-001-2`) tant que l'app redonne son ancien formulaire. Quand elle en crée un nouveau (dernière heure des 30 jours, reconnexion, ou session de l'ancien format), l'article reçoit un numéro avec le code : Flowmerce ne reconnaît plus l'ancien et peut accepter une seconde réclamation pour lui. Cela ne concerne que les essais faits avant ce lot.
5. **Retour arrière et autre article.** La page de choix est une page ordinaire (GET) : depuis le formulaire Flowmerce, le bouton Retour du navigateur la rouvre, sans demander de renvoyer un formulaire. Elle est reconstruite depuis le jeton, sans interroger YouCan ni compter dans les limites. La page le rappelle : « Un article par réclamation. Pour un autre article, revenez ensuite sur cette page et faites une nouvelle demande. » Après 15 minutes, ou si l'adresse a été modifiée, la page revient à la recherche avec « Votre recherche a expiré : elle reste valable 15 minutes, dans le navigateur où elle a été faite. Recherchez de nouveau votre commande. ». Exceptions : si la page de choix a affiché une erreur (e-mail refusé, par exemple), ou si le navigateur refuse les cookies, elle est la réponse d'un envoi, et un retour arrière depuis Flowmerce peut alors demander de renvoyer le formulaire.

**Commandes éligibles.** Une commande est éligible quand sa livraison YouCan (`shipping_status`) vaut `shipped` ou `fulfilled`, et qu'aucun de ses statuts (général, de confirmation, de livraison) ne contient « cancel » ou « annul ». Le second couvre les statuts personnalisés en français, comme « Annulée ». Un autre statut général personnalisé (« Retour », « Refusée »…) n'est pas reconnu : seule la livraison compte alors.

| Statut YouCan | Réponse de la page |
|---|---|
| Livraison `shipped` ou `fulfilled` | Choix de l'article |
| Livraison `unfulfilled` ou `processing` | « Cette commande n'a pas encore été expédiée : la réclamation sera possible après son expédition. » |
| Livraison `canceled`, commande `canceled-by-seller`, ou statut contenant « cancel » ou « annul » (« Annulée », par exemple) | « Cette commande a été annulée : elle ne peut pas faire l'objet d'une réclamation. » |
| Autre statut de livraison, ou statut absent | Refusée comme non expédiée. Le journal le signale : `[flowmerce] réclamation pour "<slug>" : statut de livraison inconnu "<statut>", réclamation refusée` |

L'app n'applique aucun délai. Flowmerce, lui, applique la politique de retour du vendeur à partir de la date de la commande (voir « Tester en local »).

**Une session active par article.** Redemander le même article redonne le même formulaire, sans nouvelle session chez Flowmerce, tant qu'il lui reste plus d'une heure de validité. Des demandes simultanées pour le même article n'en créent qu'une. Une session est valable 30 jours (`expires_in` : 720 heures). Quand la commande n'a pas d'e-mail ou pas de nom, le formulaire est lié à ce que le client a saisi. Une autre saisie n'obtient alors ni ce formulaire ni une seconde session : la page répond « Un formulaire de réclamation est déjà ouvert pour cet article. Pour le retrouver, saisissez les mêmes informations que la première fois. ». Depuis la reprise de l'e-mail (paragraphe suivant), ce cas ne se présente plus qu'en marge : plusieurs saisies différentes envoyées en même temps pour le même article. Redemander l'article redonne alors le formulaire. Un e-mail ou un nom ajouté à la commande dans YouCan après la première demande, ou retiré, ne bloque rien : le client retrouve le même formulaire, avec l'e-mail donné la première fois. Dans la dernière heure de validité, après une reconnexion de la boutique, ou si l'app ne peut pas lire la session (valeur altérée ou ancien format), l'app crée une nouvelle session. Si Flowmerce ne répond pas à ce moment-là, l'ancienne ligne est rendue, avec l'e-mail et le nom du client. Pendant les quelques secondes de ce remplacement, la page peut redemander l'e-mail pour un autre article de la commande. Un autre article ouvre une autre session. Les montants (prix, total, frais de livraison) ne sont transmis que pour une commande en dinars (DZD). La wilaya vient de l'adresse de livraison (champ `state`).

**E-mail et nom donnés une fois par commande.** Flowmerce regroupe les clients par e-mail. Pour qu'une commande sans e-mail chez YouCan reste un seul client chez Flowmerce, le client ne donne son e-mail qu'une fois :

- Premier article : la page de choix affiche le champ « Votre adresse e-mail » (et « Votre nom » si la commande n'a pas de nom).
- Dès que le formulaire Flowmerce de cet article est créé, la page de choix de la même commande, dans la même boutique, n'affiche plus ces champs. Cela vaut pour la page rouverte par le bouton Retour comme pour une nouvelle recherche. À la place, elle écrit : « Nous utiliserons l'e-mail donné lors de votre première demande pour cette commande. » (« le nom donné », ou « l'e-mail et le nom donnés », selon ce qui avait été demandé). L'app envoie cet e-mail et ce nom à Flowmerce pour les autres articles. Une saisie envoyée malgré tout, depuis une page restée ouverte avec l'ancien champ, est ignorée, comme pour une commande qui a son propre e-mail.
- La page de l'app ne réaffiche ni l'e-mail ni le nom, même masqués. Le formulaire Flowmerce de chaque article montre le nom et l'e-mail masqué, comme pour une commande qui a son e-mail.
- Cas rare : deux articles choisis en même temps (deux onglets, par exemple), avec deux e-mails différents, gardent chacun leur saisie. Flowmerce voit alors deux clients pour la commande. Chaque article retrouve ensuite son propre formulaire, et les articles choisis après reprennent l'e-mail de la première de ces deux demandes.
- Une commande qui a son e-mail et son nom chez YouCan ne change pas : ni champ ni phrase.
- Rien n'est retenu si Flowmerce refuse ou ne répond pas : le champ reste affiché.
- Le champ réapparaît quand toutes les sessions de la commande ont expiré (30 jours), ou après une reconnexion de la boutique à Flowmerce.
- Stockage : pas de nouvelle table ni de migration. La colonne `urlEncrypted` de `FlowmerceReturnSession` garde, chiffrés ensemble (AES-256-GCM, avec `FLOWMERCE_ENCRYPTION_KEY`), l'adresse du formulaire, l'e-mail et le nom saisis, liés à la boutique, à la commande et à l'article : rien en clair dans `prisma/dev.db`. Une session que l'app ne peut pas lire (ancien format d'avant le 21 décembre 2026, par exemple) est ignorée, puis remplacée à la prochaine demande : la page redemande alors l'e-mail.

**Limites et protections.**

- **Par adresse IP** : 20 envois en 10 minutes, recherches et choix d'article confondus. En IPv6, la limite vaut pour un bloc `/64`, avec en plus 100 envois en 10 minutes pour tout le `/48`. Au-delà, la page répond « Trop de tentatives. Réessayez dans quelques minutes. ».
- **Par commande et par contact** : seules les recherches échouées comptent (commande introuvable ou contact faux). Par heure : 10 échecs par numéro de commande et 15 par contact depuis une même adresse IP (en IPv6, un même bloc `/64`), 30 par numéro ou par contact depuis un même `/48` (IPv6 seulement), et 50 par numéro ou par contact toutes adresses confondues. Au-delà, la page répond « Trop de tentatives. Réessayez dans une heure. », sans interroger YouCan. Une recherche qui trouve la commande ne compte pas. Un tiers qui essaie des contacts au hasard ne bloque donc le vrai client que dans deux cas. Soit ils partagent la même adresse IP (même Wi-Fi, ou opérateur mobile qui donne une seule IPv4 à beaucoup de clients), le même `/64` ou, après 30 échecs, le même `/48`. Soit il atteint le filet commun, depuis plusieurs adresses : après 50 échecs en une heure sur un numéro (ou sur un contact), toutes adresses confondues, ce numéro est refusé à tous pendant une heure, vrai client compris. Sous `pnpm dev`, toutes les demandes partagent la même adresse (voir plus bas) : 10 contacts faux sur une commande la bloquent pour une heure, même avec le bon contact. Pour voir le message « Aucune commande ne correspond… », utilisez donc un numéro qui n'existe pas (par exemple `999`) plutôt que celui de votre commande de test.
- **Échecs réservés avant YouCan** : chaque recherche réserve d'abord un échec dans chacun de ses compteurs (quatre, ou six en IPv6), avant d'interroger YouCan. Chaque compteur est augmenté par une seule requête atomique en base, comme la limite par adresse IP. Des recherches simultanées ne dépassent donc jamais une limite, même venues de nombreuses adresses IP. La réservation est rendue si la commande est trouvée, si YouCan ne répond pas, ou si la recherche est refusée par une limite : seule une recherche échouée reste comptée.
- La base ne garde que des empreintes HMAC : ni adresse IP, ni numéro, ni contact en clair.
- **Adresse IP retenue** : celle de la connexion. Les en-têtes de proxy ne sont crus que si la connexion vient de la machine elle-même (`127.0.0.1` ou `::1`), donc d'un proxy local. Sinon, ils sont ignorés.
  - `CF-Connecting-IP` passe en premier, mais seulement si `APP_URL` est une adresse `*.trycloudflare.com`, celle du tunnel Cloudflare ouvert par la CLI YouCan. Derrière un autre proxy local (nginx sur un serveur, par exemple), le client pourrait poser cet en-tête lui-même : il est ignoré.
  - Sinon, l'app retient le dernier élément de `X-Forwarded-For`, celui qu'ajoute le proxy.
  - Sous `pnpm dev`, le serveur de l'app reçoit les requêtes par un tube nommé, sans adresse : toutes les demandes partagent alors les mêmes limites.
  - Une adresse IPv6 compte pour tout son bloc : `/64`, que le fournisseur d'accès attribue en général à un même client, et `/48`, que certains hébergeurs donnent en entier à un seul client. Changer d'adresse dans un `/64` ne donne pas de compteurs neufs. Changer de `/64` dans un même `/48` en donne, mais les limites du `/48` (100 envois, 30 échecs) restent les mêmes. Une adresse IPv4 écrite en IPv6 (`::ffff:a.b.c.d`) compte comme l'IPv4.
  - L'hébergement de production (étape 7) remplacera cette règle par la liste explicite de ses proxys de confiance.
- **Taille des envois** : 16 Ko au plus. Une longueur annoncée invalide est refusée (400). Un envoi plus long est refusé (413), dès sa longueur annoncée ou dès le premier morceau qui dépasse, sans lire la suite. Un envoi qui n'est pas un formulaire n'est jamais lu.
- Le choix de l'article doit suivre la recherche de moins de 15 minutes. Sinon, la page revient à la recherche avec « Votre recherche a expiré : elle reste valable 15 minutes, dans le navigateur où elle a été faite. Recherchez de nouveau votre commande. ».
- Boutique inconnue, non connectée, pas encore validée, suspendue ou coupée : la même page neutre « Réclamation en ligne indisponible », sans le nom de la boutique : « La réclamation en ligne n'est pas disponible pour le moment. Réessayez plus tard, ou contactez directement la boutique. »
- Le statut de la liaison est relu chez Flowmerce au plus toutes les 2 minutes. Des chargements simultanés de la page attendent la même relecture : un seul appel part chez Flowmerce.
- **Cookie technique** : à l'ouverture, la page pose un seul cookie, `flowmerce_claim`. C'est une valeur aléatoire, sans aucune information sur le client, qui n'est ni gardée en base ni écrite au journal. Elle lie l'adresse de la page de choix au navigateur qui a fait la recherche : un lien copié, resté dans un historique ou lu dans un journal ne s'ouvre pas ailleurs. Le cookie est limité à la page de la boutique, illisible par un script (`HttpOnly`), envoyé en HTTPS seulement (sauf sur `localhost`), et disparaît à la fermeture du navigateur. Si le navigateur le refuse, tout marche, sauf le bouton Retour, qui peut demander de renvoyer le formulaire.
- La page n'est jamais mise en cache. Elle est exclue des moteurs de recherche (`noindex`) et n'envoie aucun référent : Flowmerce ne reçoit donc pas l'adresse de la page de choix, qui ne contient que le jeton chiffré. Sa politique de sécurité (CSP) n'autorise l'envoi du formulaire que vers l'app et vers Flowmerce. Un envoi venu d'un autre site est refusé (403). Toutes les étapes marchent sans JavaScript.
- Le journal ne cite jamais le numéro de commande, le contact, le nom, le jeton ni l'adresse du formulaire. Il cite seulement la boutique et la cause, par exemple `[flowmerce] réclamation pour "<slug>" : formulaire Flowmerce indisponible, unavailable (network)`.

**Pannes et refus.**

- Flowmerce ou l'API YouCan ne répondent pas : « Le service de réclamation ne répond pas pour le moment. Réessayez dans quelques minutes. » La saisie est gardée, et un nouvel envoi reprend là où le client s'était arrêté : à la recherche, le numéro et le contact ; au choix de l'article, la page de choix avec l'article coché, l'e-mail et le nom saisis. Il en va de même pour la limite par adresse IP atteinte au choix de l'article.
- Erreur imprévue (par exemple la table absente quand `pnpm dev` n'a pas été relancé) : même message, mais la page revient à une recherche vide. Le journal dit `[flowmerce] réclamation pour "<slug>" : erreur inattendue (<code ou nom de l'erreur>)`.
- Commande devenue non éligible au choix de l'article (annulée entre-temps, par exemple) : la page revient à la recherche avec le message du tableau ci-dessus. Commande supprimée chez YouCan : « Votre recherche a expiré… ».
- Flowmerce refuse la clé (`invalid_key`) : la connexion passe à « coupée » dans l'admin, et la page se ferme.
- Vendeur ou plateforme non approuvés (403) : la page se ferme, et l'app relit l'état chez Flowmerce à la visite suivante.
- YouCan refuse le jeton d'accès de la boutique (401) : l'app l'efface et refait aussitôt la lecture avec le jeton d'une autre session de la boutique, s'il en reste un (3 jetons au plus par demande). Une ancienne session, par exemple celle d'une désinstallation dont le webhook n'a pas été reçu, ne ferme donc pas la page. Journal : `jeton YouCan refusé (401), effacé de 1 session ; nouvel essai avec le jeton d'une autre session`. Quand il ne reste aucun jeton : `… ; page fermée`, et la page reste fermée jusqu'à la prochaine ouverture de l'app dans l'admin YouCan, qui en obtient un nouveau.

**Tester en local.**

1. La boutique est connectée et validée (vendeur A ou B, étape 1), et `pnpm dev` a été relancé depuis la mise à jour.
2. Dans l'admin YouCan de la boutique de développement, préparez deux commandes de test : l'une marquée expédiée, l'autre non. Notez leur numéro et l'e-mail ou le téléphone du client.
3. Copiez le lien de la carte « Flowmerce », puis ouvrez-le dans un nouvel onglet.
4. Avec la commande non expédiée, la page répond « Cette commande n'a pas encore été expédiée… ». Avec la commande expédiée, choisissez l'article : le formulaire Flowmerce s'ouvre, déjà rempli. Vérifiez le récapitulatif.
5. Revenez en arrière depuis le formulaire Flowmerce : la page de choix réapparaît. Avec une commande de deux articles, choisissez l'autre : un second formulaire s'ouvre, avec le numéro `YC-<code>-<numéro>-<position>` de cet article : même code et même numéro, seule la position change.
6. **Lien lié au navigateur.** Sur la page « Choisissez l'article », copiez l'adresse, puis ouvrez-la dans une fenêtre de navigation privée : la page de recherche s'affiche, vide, avec « Votre recherche a expiré… ». Dans la première fenêtre, la page marche toujours.
7. **E-mail repris.** Prenez une commande expédiée de deux articles, sans e-mail client chez YouCan (téléphone seul), et sans réclamation encore ouverte dans l'app. Recherchez-la avec le téléphone. Choisissez le premier article : la page demande l'e-mail. Revenez en arrière depuis le formulaire Flowmerce : le champ a disparu, remplacé par « Nous utiliserons l'e-mail donné lors de votre première demande pour cette commande. ». Choisissez le second article : dans Flowmerce, les deux réclamations tombent sous le même client.
8. En local, envoyer ce formulaire crée une vraie réclamation dans Flowmerce local, sans aucune notification : le lanceur vide les variables d'envoi. Flowmerce applique la politique de retour du vendeur : pour les vendeurs du seed, 14 jours au plus depuis la date de la commande YouCan (date de création, envoyée par l'app), sauf réglage changé dans le tableau de bord. Au-delà, Flowmerce affiche « Demande refusée », avec la raison (« Délai de retour dépassé. La politique du vendeur autorise 14 jours, votre demande arrive après … jours. ») et le lien « Suivre sur Telegram » si le bot est configuré : la réclamation est enregistrée refusée, et elle n'apparaît pas dans les réclamations du vendeur. Pour une réclamation acceptée, testez avec une commande de moins de 14 jours.

### Suivi Telegram et canal (étape 4)

Une réclamation YouCan suit le même circuit Telegram que les autres réclamations. Rien n'est propre à YouCan.

- **Vendeur** (bot marchand) : un message par nouvelle réclamation, envoyé aux seuls comptes Telegram liés à ce vendeur (liaison active, hors pause). Il contient le numéro de commande (`YC-7K2M-001-1`), le client, l'article, le motif, la résolution demandée, la recommandation du modèle quand il en a donné une, et le bouton « Examiner » vers `/dashboard/claims/<id>`. Aucun message pour une réclamation hors politique (refus d'office, cachée au vendeur). Une panne de Telegram n'empêche pas la création de la réclamation.
- **Client** (bot client) : après l'envoi du formulaire, l'écran de confirmation propose « Suivre sur Telegram », un lien à usage unique valable 30 minutes et limité à cette réclamation. En rejoignant le bot, le client reçoit le statut de sa demande (ou la décision, si elle est déjà prise), puis le passage « en cours d'examen » et la décision du vendeur. Ces messages ne partent qu'aux comptes liés à cette réclamation.
- Noms de client et d'article échappés : un `<`, un `>` ou un `&` s'affiche tel quel, sans casser le message.

**En local, rien ne part.** Le lanceur vide les variables `TELEGRAM_*` : les deux bots sont « non configurés », aucun message n'est envoyé, et le bouton « Suivre sur Telegram » n'apparaît pas. Tout le circuit est vérifié par des tests automatiques, sans réseau ni base : `__tests__/api/youcan-claim-telegram.test.ts`. Pour les lancer :

```
node scripts/youcan-local/run.mjs npx vitest run __tests__/api/youcan-claim-telegram.test.ts
```

Une réclamation refusée d'office donne aussi le lien Telegram au client (corrigé au lot S4).

**Colonne « Canal » du panneau super-admin.** `/admin/claims` montre, pour chaque réclamation, par où elle est arrivée, avec un filtre par canal au-dessus du tableau :

| Canal affiché | Clé du canal | Réclamation |
|---|---|---|
| Nom du partenaire (« YouCan (local) » en local) | `partner:<identifiant de la plateforme>` | déposée avec la clé d'une plateforme partenaire, formulaire hébergé compris |
| « API » | `api` | déposée avec une clé API ordinaire du vendeur |
| « Inconnu » | `unknown` | sans clé enregistrée (anciennes réclamations), ou clé introuvable |

Le canal se déduit de la clé API de la réclamation, sans migration. Une clé de partenaire désactivée, après une reconnexion par exemple, désigne toujours le partenaire. Le filtre suit la clé du canal, jamais son nom : un partenaire appelé « API », deux partenaires de même nom (distingués sur leur bouton par la fin de leur identifiant) ou un partenaire renommé restent des canaux distincts. Si le canal choisi n'a plus de réclamation après un rechargement, la page revient à « Tous les canaux ». L'API de la page accepte aussi ce filtre : `GET /api/admin/claims?channel=api`, `?channel=unknown` ou `?channel=partner:<identifiant>`. Chaque ligne renvoie `channel: { key, label }`. Le tableau de bord du vendeur ne change pas. Le seed ne crée pas de compte super-admin (rôle ADMIN) : la page n'est visible qu'avec un tel compte.

### Secrets et configuration de l'app (lot S1)

Changements côté app YouCan (`flowmerce-youcan-app`), sans effet sur Flowmerce :

- **Plus aucun secret dans le build.** `nuxt.config.ts` ne lit plus `process.env` : `YOUCAN_API_SECRET`, `FLOWMERCE_CLIENT_SECRET`, `FLOWMERCE_ENCRYPTION_KEY`, etc. sont lus à l'exécution (`server/utils/runtime-env.ts`), sous les mêmes noms. Le `.env` ne change pas.
- **Configuration incomplète.** Au démarrage, le journal de l'app donne les noms des variables manquantes (`[Config] configuration incomplète, variables manquantes : …`), jamais leurs valeurs. Les webhooks, l'ouverture dans l'admin YouCan et les routes Flowmerce de l'app (`/api/flowmerce/connection`, `connect`, `open`, `disconnect`, code `CONFIG`) répondent alors 503 (au lieu de 500 ou d'un 401), avec un message générique : le nom de la variable n'apparaît que dans le journal. Depuis le lot S5, une clé `FLOWMERCE_ENCRYPTION_KEY` absente ou invalide bloque toute l'app dans l'admin (503, journal `[session] configuration incomplète : …`).
- **Base : `DATABASE_URL`.** `pnpm dev` prend toujours `prisma/dev.db` par défaut (`scripts/with-database-url.mjs`). En production, `DATABASE_URL` est à fournir, en chemin absolu : le serveur avertit au démarrage si elle est relative. Sans `DATABASE_URL`, les routes qui lisent la base répondent 500, pas 503.
- **Après la mise à jour, relancez `pnpm dev`** (arrêtez l'ancien d'abord : il verrouille le moteur Prisma, que `prisma generate` doit remplacer).
- Vérifier qu'aucune valeur n'entre dans le build : dans le dossier de l'app, `node scripts/check-build-secrets.mjs` (sortie `OK : aucune occurrence de SENTINEL_S1`). Prérequis : le dossier `.nuxt` de l'app ; s'il manque, lancez d'abord `npx nuxi prepare`. Le build se fait dans un dossier temporaire à part, supprimé à la fin, même en cas d'échec : `.nuxt` et `.output` de l'app ne sont pas touchés. `--out <dossier>` choisit ce dossier : il doit être absent ou vide (ou déjà utilisé par le script), et ne peut être ni l'app, ni l'un de ses parents, ni l'un de ses sous-dossiers. À la fin, le script n'y supprime que ce qu'il a créé. `--keep` garde le build.

### Connexion et sessions (lot S2)

**Côté app YouCan :**

- **Le jeton de la boutique reste sur le serveur.** `GET` et `POST /auth/session` ne renvoient que `{ id, store }`. Le jeton d'accès YouCan de la boutique, qui n'expire pas, n'est plus envoyé au navigateur. Depuis le lot S5, il est aussi chiffré dans la base.
- **Un lien de lancement copié ne permet aucune action.** L'admin YouCan ouvre l'app par une adresse signée, rejouable pendant 90 secondes. Elle ne sert plus qu'à afficher la page : les routes de l'app n'acceptent que le jeton de session (`Authorization: Bearer`, une minute). Rejouer un lancement n'efface plus le jeton de la boutique, donc ne ferme plus la page de réclamation.
- **Routes de démonstration supprimées** : `POST /api/products/generate`, qui créait un produit au hasard dans la vraie boutique, et `GET /api/store`.
- **CORS** : seules les origines de l'admin YouCan reçoivent une autorisation, au lieu de `*`. Pour le vérifier, app lancée : `curl.exe -i -X OPTIONS -A "Mozilla/5.0" -H "Origin: https://seller-area.youcan.shop" http://localhost:3000/` répond 204 avec `access-control-allow-origin` ; avec une autre origine, 204 sans cet en-tête.
- **Qui peut ouvrir Flowmerce ?** Le propriétaire, et les personnes qu'il autorise : voir « Accès de l'équipe » ci-dessous.
- **Journal des ouvertures.** Chaque ouverture réussie de Flowmerce (`OPENED`), et chaque refus ou panne côté Flowmerce (`CONNECTION_LOST`, `OPEN_SUSPENDED`, `OPEN_REFUSED`, `FLOWMERCE_UNAVAILABLE`), enregistre la boutique, la personne (identifiant de son compte YouCan, sans nom ni e-mail), la date et l'issue dans la table `FlowmerceOpenEvent` de l'app. Les clics arrêtés avant (accès non donné, boutique non connectée, trop de tentatives, configuration incomplète, erreur interne) ne sont pas enregistrés. Si le journal ne peut pas s'écrire, Flowmerce ne s'ouvre pas. Les lignes de plus de 180 jours sont effacées par l'entretien horaire de l'app (lot S4). Pour le lire, dans le dossier de l'app : `node scripts/with-database-url.mjs "npx prisma studio"`.
- **Après la mise à jour, relancez `pnpm dev`** : il applique la migration `20261222120000_flowmerce_open_event`. Sans elle, « Ouvrir Flowmerce » répond par une erreur.

**Côté Flowmerce (contrat partenaire, commun à YouCan et Shopify) :**

- **Une liaison n'est active qu'après l'échange du code.** Entre « Autoriser » et l'échange (60 secondes au plus), une nouvelle liaison est `REVOKED` sans date de révocation, c'est-à-dire « jamais activée » : elle ne donne aucun accès et n'apparaît pas dans « Applications ». Une liaison révoquée puis ré-autorisée reste révoquée jusqu'à l'échange. Si le vendeur la déconnecte entre les deux, le code est supprimé : il ne la réactive pas, même après une nouvelle connexion.
- **Reconnexion d'une liaison déjà active** : elle reste active et garde sa clé jusqu'à l'échange. La suspendre aussi demande d'adapter l'app Shopify : à faire à la reprise de cette intégration.
- **Une seule boutique par plateforme et par vendeur.** Si le compte Flowmerce est déjà relié à une autre boutique YouCan, la page d'autorisation l'annonce et ne propose plus « Autoriser ». Il faut d'abord déconnecter l'autre boutique, depuis son app YouCan ou dans Flowmerce, page « Applications » (ouverte aussi à un vendeur en attente de validation ou suspendu : déconnecter ne fait que retirer un accès). Désinstaller l'app de cette autre boutique la déconnecte aussi. Avant, la première liaison était écrasée sans avertissement. Reconnecter la même boutique reste possible, ainsi qu'une autre boutique une fois la première déconnectée.
- **Limite connue : la page d'autorisation révèle si une adresse e-mail a un compte.** Elle propose « Se connecter » ou « Créer un compte » selon l'adresse transmise. Seule une plateforme approuvée, avec son `client_secret`, peut préparer une telle demande : le risque est accepté et le code n'a pas changé.

### Accès de l'équipe (lot S2 bis)

**Aujourd'hui, seul le propriétaire de la boutique entre dans Flowmerce depuis YouCan.** Essai du 22 décembre 2026 sur la boutique de développement : un compte de l'équipe, même avec toutes les permissions, ne voit pas l'app (« No apps installed yet »), et l'adresse directe de l'app lui répond « Unauthorized ».

La documentation de YouCan ne parle pas de cette règle, et ne dit pas si une app publiée se comporte de la même façon. L'app garde donc sa propre règle, avec une liste tenue par le propriétaire : elle servira si YouCan ouvre l'app à l'équipe.

| Personne | Ouvrir Flowmerce | Connecter, déconnecter, gérer les accès |
|---|---|---|
| Propriétaire de la boutique | oui | oui |
| Équipe, autorisée par le propriétaire | oui | non |
| Équipe, sans autorisation | non, bouton « Demander l'accès » | non |

- **Qui est la personne ?** YouCan le dit à chaque demande : l'app échange le jeton de session contre un jeton « online » et lit `associated_user` (`id`, nom, e-mail, `account_owner`). Ce jeton n'est pas gardé. Si YouCan ne répond pas dans les 5 secondes, ou sans ces informations, rien n'est permis : la page affiche « Compte non confirmé » et les routes répondent 503 (`PERSON_UNAVAILABLE`).
- **La section « Accès de votre équipe » est cachée tant qu'il n'y a aucune demande.** Elle apparaît chez le propriétaire dès la première, et se cache de nouveau quand la liste est vide.
- **La liste** est la table `FlowmerceAccess` de l'app (migration `20261222180000_flowmerce_access`). Refuser ou retirer efface la ligne. Une personne peut faire 5 demandes par 24 heures et par boutique.
- **« Déconnecter » et la désinstallation effacent toute la liste** : après une reconnexion, le propriétaire autorise de nouveau son équipe. Une connexion coupée côté Flowmerce, puis rétablie avec le même compte Flowmerce, garde la liste ; avec un autre compte, la liste repart de zéro.
- **Session Flowmerce déjà ouverte.** Flowmerce ne sait pas quelle personne de la boutique est entrée : retirer un accès empêche toute nouvelle ouverture, mais ne ferme pas la session en cours. Une session ouverte depuis YouCan ou Shopify dure donc 12 heures au plus, même utilisée sans arrêt (avant, elle ne se fermait jamais tant qu'on s'en servait). Pour fermer tout de suite les sessions ouvertes depuis l'app : « Déconnecter ». Les sessions ouvertes avant cette mise à jour se ferment aussitôt. À la fin des 12 heures, Flowmerce revient à la page de connexion, qui dit de rouvrir Flowmerce depuis l'app de la boutique.
- **Limite : une personne autorisée a tout le compte Flowmerce de la boutique**, y compris la page « Applications », d'où la boutique peut être déconnectée. Elle ne peut pas créer de clé API, et définir un mot de passe demande un code envoyé à l'e-mail du compte.
- **Limite : Telegram.** Une personne autorisée peut relier son propre Telegram dans Flowmerce, page « Notifications ». Cette liaison survit au retrait, aux 12 heures et à « Déconnecter » : la personne continue de recevoir les nouvelles réclamations. Après un retrait, vérifiez cette page et supprimez la liaison.
- **Pas de notification** : le propriétaire voit les demandes en ouvrant l'app.

**Essayer :**

1. Arrêtez puis relancez `pnpm dev` dans le dossier de l'app : il applique la migration. Sans elle, l'app affiche « État de la connexion indisponible ».
2. Ouvrez l'app avec le compte **propriétaire**. « Ouvrir Flowmerce » et « Déconnecter » marchent comme avant, sans section « Accès de votre équipe ».

La suite demande un compte de l'équipe qui voit l'app. **Elle n'a donc jamais été essayée en vrai, seulement par des tests automatiques : à faire avec l'app publiée, avant la production.**

3. Dans une fenêtre de navigation privée, ouvrez l'app avec un compte de l'**équipe** : « Demander l'accès » remplace « Ouvrir Flowmerce » (le lien public de réclamation reste visible). Cliquez : « Demande d'accès envoyée ».
4. Côté propriétaire, rechargez la page : la section « Accès de votre équipe » apparaît sous le lien de réclamation, et la demande porte le nom et l'e-mail du compte de l'équipe. Cliquez sur « Autoriser ».
5. Côté équipe, « Actualiser » : « Ouvrir Flowmerce » apparaît et fonctionne. « Déconnecter » n'apparaît pas.
6. Côté propriétaire, « Retirer ». Côté équipe, sans recharger, cliquez sur « Ouvrir Flowmerce » : refusé avec un message, et « Demander l'accès » revient.

Si le propriétaire voit « Compte non confirmé », regardez le journal de `pnpm dev` : `[flowmerce] personne YouCan non lue (…)` donne le statut HTTP de YouCan, et `personne YouCan illisible` signifie que sa réponse ne décrit pas la personne.

### Robustesse et ménage (lot S4)

- **Désinstallation pendant une panne de Flowmerce.** Avant, la boutique restait connectée dans l'app, et sa clé active pour toujours si la panne durait plus de 4 heures. Maintenant, la boutique est fermée tout de suite : « Ouvrir Flowmerce » et la page de réclamation ne marchent plus, la liste des accès de l'équipe et les demandes de connexion en cours sont effacées. La clé, chiffrée, reste le temps d'être révoquée : à la livraison suivante de YouCan, à l'entretien horaire, ou au clic sur « Connecter Flowmerce » après une réinstallation (la nouvelle demande ne part qu'une fois l'ancienne clé révoquée ; Flowmerce encore en panne : « Flowmerce est momentanément indisponible. Réessayez dans quelques minutes. »).
- **Le bouton « Déconnecter » ne change pas** : Flowmerce injoignable, la boutique reste connectée et la page demande de réessayer. Sur une page restée ouverte après une désinstallation, il confirme simplement que la boutique est déconnectée.
- **Entretien de l'app**, 30 secondes après son démarrage, puis chaque heure (`server/utils/flowmerce/maintenance.ts`). Il révoque les clés en attente et efface :
  - les demandes de connexion expirées depuis plus de 24 heures ;
  - les formulaires de réclamation expirés, qui contiennent l'e-mail et le nom du client, chiffrés ;
  - les compteurs des limites de fréquence dont la fenêtre est finie ;
  - le journal des ouvertures de plus de 180 jours.

  Le journal de l'app donne seulement des nombres : `[flowmerce] entretien : lignes périmées effacées (compteurs 12)`. Rien n'est écrit s'il n'y a rien à effacer. L'entretien suppose un serveur permanent.
- **Limite.** Si l'app elle-même est arrêtée ou mal configurée (variables `FLOWMERCE_*`) pendant toutes les livraisons de YouCan, elle ne note pas que la boutique est partie : la clé reste active. Le marchand peut couper la liaison dans Flowmerce, page « Applications ».
- **Réclamation refusée d'office.** Le client voit maintenant « Demande refusée » avec la raison, et peut recevoir cette réponse sur Telegram. Avant, la page disait « bien enregistrée », sans lien Telegram. Cette page de Flowmerce est commune à tous les canaux (YouCan, Shopify, API).
- **Accessibilité.** Quand la boutique n'est plus connectée au clic sur « Ouvrir Flowmerce », un message annoncé aux lecteurs d'écran le dit. Après ce clic ou « Confirmer la déconnexion », le focus passe au titre de la carte, au lieu de se perdre en haut de la page. Dans Flowmerce, après l'envoi d'une réclamation, le focus passe au titre « Demande envoyée » ou « Demande refusée », que le lecteur d'écran lit aussitôt.

**Essayer :**

1. **Réclamation refusée.** Prenez une commande expédiée créée il y a deux jours ou plus. Dans Flowmerce, page « Politique de retour », mettez le délai à 1 jour et enregistrez. Faites la réclamation depuis la page de la boutique : Flowmerce affiche « Demande refusée » et la raison. Remettez ensuite le délai à 14 jours.
2. **Désinstallation pendant une panne.** La boutique est connectée. Arrêtez Flowmerce (Ctrl+C dans son terminal), puis lancez `node scripts/flowmerce-simulate-uninstall.mjs` dans le dossier de l'app : HTTP 503. Rechargez l'app : « Boutique déconnectée de Flowmerce le … ».
3. Relancez Flowmerce, puis `pnpm dev` (pour ne pas attendre une heure). Environ 30 secondes après le démarrage, le journal dit : `[flowmerce] désinstallation de "<slug>" : terminée, clé Flowmerce effacée`. S'il dit « Flowmerce injoignable, clé encore à révoquer » (Flowmerce démarrait encore), relancez `pnpm dev`. Dans Flowmerce, « Applications » marque « YouCan (local) » comme « Déconnectée ».
4. Reconnectez la boutique par « Connecter Flowmerce ».
5. **Message de déconnexion.** Ouvrez l'app dans deux onglets. Déconnectez la boutique dans le premier. Dans le second, sans recharger, cliquez sur « Ouvrir Flowmerce » : un message dit « Cette boutique n'est plus connectée à Flowmerce. », et la carte propose de la reconnecter.

### Permissions et jeton YouCan (lot S5)

- **Deux permissions au lieu de toutes.** `youcan.app.json` ne demande plus `*`, mais `read-orders` (les commandes et leur client, pour la page de réclamation) et `view-store-info` (nom, e-mail, téléphone et devise de la boutique, pour le formulaire de connexion).
- **`pnpm dev` n'envoie pas ces permissions à YouCan.** La CLI ne les transmet qu'avec `youcan app deploy`, qui publie une version de l'app pour toutes les boutiques qui l'ont installée. Jusqu'à ce déploiement (étape 7), l'app de développement garde donc ses anciennes permissions, et les essais locaux ne prouvent pas que les deux nouvelles suffisent. Après ce déploiement, désinstallez puis réinstallez l'app sur la boutique d'essai avant de tester : l'app garde un jeton tant qu'il est lisible, et un jeton obtenu avec `*` fausserait l'essai. Ne lancez pas `pnpm youcan app config pull` : cette commande remplacerait les deux permissions du fichier par celles que YouCan connaît, donc `*`.
- **Permission manquante.** YouCan répond 403, comme pour une boutique fermée ou suspendue. Le journal de l'app le dit sans donnée du client : `… HTTP 403 : permission manquante (oauth.scopes de youcan.app.json) ou boutique fermée`. Une commande reçue sans son client est aussi signalée : l'e-mail ne peut alors pas être vérifié, et la page répond comme pour une commande introuvable (le téléphone de l'adresse de livraison peut encore l'être).
- **Le jeton YouCan de la boutique est chiffré** dans la base de l'app (`Session.accessTokenEncrypted`, AES-256-GCM, avec `FLOWMERCE_ENCRYPTION_KEY`), et lié à sa boutique. À côté, une empreinte (`accessTokenHash`) permet d'effacer un jeton refusé de toutes les sessions qui le portent, sans toucher à un jeton plus récent.
- **Clé de chiffrement changée** : l'app redemande un jeton YouCan à la prochaine ouverture de son admin. La clé Flowmerce de la boutique, chiffrée elle aussi, devient illisible : il faut reconnecter la boutique.
- **Webhook `order.created` retiré** : il venait du modèle YouCan et ne servait qu'à écrire dans le journal. Il ne reste que `app.uninstalled`.
- **Après la mise à jour, relancez `pnpm dev`** : il applique la migration `20261222200000_session_token_encrypted`. Elle supprime les anciens jetons, qui étaient en clair, sans les reprendre : la page de réclamation reste fermée jusqu'à ce que l'app soit ouverte une fois dans l'admin YouCan. En local, des restes de l'ancien jeton peuvent subsister dans le fichier `prisma/dev.db`. La base de production, neuve, n'en aura jamais contenu.

**Essayer** (Flowmerce et l'app relancés, boutique connectée) :

1. Avant d'ouvrir l'app, ouvrez la page de réclamation de la boutique : « Réclamation en ligne indisponible ». Ouvrez l'app dans l'admin YouCan, puis rechargez la page : la recherche s'affiche.
2. Cherchez une commande expédiée avec l'e-mail du client, puis avec son téléphone, et envoyez une réclamation jusqu'au bout.
3. Dans l'app, cliquez sur « Ouvrir Flowmerce », puis sur « Déconnecter ». Le formulaire de connexion est prérempli (nom, e-mail, téléphone) : reconnectez la boutique.
4. Désinstallez l'app dans l'admin YouCan. Le journal de `pnpm dev` dit `[Webhook] app.uninstalled pour "<slug>" : … vidée(s).` et `déconnectée de Flowmerce, clé révoquée et effacée`. Il faut pour cela le tunnel de `pnpm dev` ; sans lui, utilisez le script de simulation. Réinstallez l'app et reconnectez la boutique.

### Nom de la boutique et carte Telegram (lot S6)

- **Nom de la boutique sur la page de réclamation.** La page et son titre d'onglet montrent le nom de la boutique (« Boutique Flowmerce Demo ») au lieu de son slug. L'adresse de la page garde le slug. L'app lit ce nom chez YouCan (`GET /me`) à l'ouverture de son admin, une fois par jour au plus, et le garde dans sa base (`FlowmerceConnection.storeName`) : la page publique n'interroge jamais YouCan pour l'afficher. Un nom changé dans YouCan arrive donc sur la page à la première ouverture de l'app faite plus de 24 heures après la dernière lecture. Déconnecter puis reconnecter la boutique le fait relire aussitôt.
- **Nom inconnu** (app pas encore ouverte depuis la mise à jour, YouCan en panne, nom sans lettre ni chiffre) : la page montre le slug, comme avant. Une panne de YouCan ne bloque pas l'admin : l'ancien nom reste, et l'app réessaie à l'ouverture suivante. La page fermée (« Réclamation en ligne indisponible ») ne montre ni le nom ni le slug. Après une erreur imprévue de l'app, la page montre le slug, jamais le nom.
- **Carte « Suivre vos réclamations sur Telegram »** dans l'admin de l'app, sous la carte « Flowmerce ». Elle n'apparaît que pour le propriétaire, quand la boutique est connectée et validée. Son bouton ouvre Flowmerce comme « Ouvrir Flowmerce » : les messages et le lien de secours s'affichent au même endroit, dans la carte « Flowmerce » ; la liaison se fait ensuite dans Flowmerce, page « Notifications ». L'équipe ne voit pas la carte, car une liaison Telegram survit au retrait d'un accès (voir le lot S2 bis).
- **En local, la liaison Telegram ne peut pas être essayée** : le lanceur vide les variables `TELEGRAM_*`, et la page « Notifications » affiche « Telegram n'est pas encore configuré sur cette installation. ».
- **Mode de livraison** : la documentation de YouCan ne donne pas de mode de livraison dans une commande. L'app envoie donc à Flowmerce les frais de livraison, sans le mode (`shipping_method`).
- **Prix d'un article avec une remise** : l'app envoie le prix de la ligne de commande YouCan (`variants[].price`) et le total de la commande (`total`). La documentation de YouCan ne dit pas si le prix de la ligne est avant ou après la remise : à vérifier avec une vraie commande (essai 5).
- **Après la mise à jour, relancez `pnpm dev`** : il applique la migration `20261222230000_store_name`.

**Essayer** (Flowmerce et l'app relancés, boutique connectée et validée) :

1. Avant d'ouvrir l'app, ouvrez `http://localhost:3000/reclamation/<slug>` (l'adresse du tunnel, elle, a changé au redémarrage) : la page montre encore le slug. Ouvrez l'app dans l'admin YouCan, attendez quelques secondes, puis rechargez la page : elle montre le nom de la boutique, aussi dans l'onglet du navigateur.
2. Dans l'app, cliquez sur « Ouvrir Flowmerce pour connecter Telegram » : Flowmerce s'ouvre dans un nouvel onglet. Allez dans « Notifications ».
3. Arrêtez Flowmerce, puis cliquez de nouveau sur ce bouton : l'erreur s'affiche sous « Ouvrir Flowmerce », ramenée à l'écran. Relancez Flowmerce.
4. Déconnectez la boutique : la carte Telegram disparaît, et la page de réclamation, fermée, ne montre plus le nom. Reconnectez la boutique.
5. **Remise.** Créez un code promo de 10 % dans l'admin YouCan, passez une commande avec ce code, marquez-la expédiée, puis faites une réclamation. Dans Flowmerce, ouvrez cette réclamation et comparez le prix affiché avec le prix de l'article dans la boutique.

### Ménage (lot S7)

Rien ne change pour le marchand ni pour le client.

- **SQL portable** : le compteur des limites de fréquence (`server/utils/flowmerce/ratelimit.ts`) n'utilise plus une fonction propre à SQLite. Ses deux requêtes marchent aussi sous PostgreSQL. L'app reste sur SQLite.
- **Restes du modèle YouCan retirés** : la page de démonstration `/additional`, et dans `lib/youcan` l'accès aux produits, aux commandes, à la facturation et aux abonnements webhook, que l'app n'appelait pas. Ce client ne lit plus que la boutique (`GET /me`) ; les commandes passent toujours par `server/utils/flowmerce/youcan-orders.ts`. `pnpm typecheck` ne signale plus d'erreur.
- **README de l'app** réécrit : rôle, prérequis, commandes, et commandes à ne pas lancer.

**Essayer** (Flowmerce et l'app relancés) : ouvrez l'app dans l'admin YouCan, déconnectez puis reconnectez la boutique (le formulaire est prérempli), faites une recherche sur la page de réclamation, puis cliquez sur « Ouvrir Flowmerce ».

### Refus à la livraison

La carte « Signaler un refus à la livraison », dans l'admin de l'app, sert quand un client a refusé son colis. Le marchand choisit la commande dans la liste, ou la cherche par son numéro, vérifie qu'il s'agit de la bonne, choisit un motif et signale. Chaque refus ajoute 10 points au score de fraude du client (40 au plus), partagé entre toutes les boutiques Flowmerce. Le score monte aussi quand plusieurs boutiques différentes connaissent le client : 15 points par boutique en plus de la première, 30 au plus.

- **C'est le marchand qui signale.** YouCan n'a pas de statut « refusé » : l'app ne peut pas le deviner.
- **Vos dernières commandes** : cinq par page, les plus récentes d'abord, avec « Précédent » et « Suivant ». « Signaler » ouvre la commande, et rien n'est envoyé avant la confirmation. « Détails » le remplace quand la commande est déjà signalée ou ne peut pas l'être. La liste montre toutes les commandes, pas seulement les expédiées : sinon, celles que le marchand a passées à « annulée » ou « retournée », donc souvent les colis refusés, seraient cachées. Elle est relue quand le marchand revient sur l'onglet de l'app.
- **Le client vient de la commande.** L'app relit la commande chez YouCan à chaque action et envoie son e-mail et son téléphone. Le marchand ne les tape jamais.
- **Commandes acceptées** : celles qui sont parties et pas encore livrées, y compris annulées ou dans un statut propre à la boutique (« Retournée »…). Une commande que YouCan dit pas expédiée (`unfulfilled`, `processing`) ou livrée (`fulfilled`), ou sans e-mail ni téléphone algérien, est montrée avec la raison qui empêche de la signaler. L'app ne comprend pas un statut inventé par la boutique, même « Livrée » : elle l'affiche, et le marchand décide.
- **Une commande compte une seule fois.** Un signalement fait par erreur s'annule avec « Annuler le signalement », même si la commande est passée à « livrée » : le refus ne compte alors plus. Il faut que la commande existe encore dans YouCan : après sa suppression, l'app ne peut plus annuler.
- **Qui voit la carte** : le propriétaire, et les personnes qu'il a autorisées à ouvrir Flowmerce. La boutique doit être connectée et validée. L'app note qui a signalé ou annulé, et quand, sans la commande ni le client (`FlowmerceOpenEvent`, gardé 180 jours). Si Flowmerce n'a pas répondu, elle note la demande comme incertaine.
- **Limites** : 200 commandes signalées par boutique et par 24 heures dans Flowmerce (30 avec une clé API créée à la main), et 60 demandes par minute dans l'app, pages de la liste comprises.
- **Motif** : tant que l'app envoie ses anciens libellés au lieu des codes de Flowmerce, ses signalements sont acceptés mais « non précisés » : 0 point, jamais partagés.
- **Numéro envoyé à Flowmerce** : `YC-<code>-<numéro>-0`. Une réclamation se termine par la position de l'article (1, 2…), jamais par 0.
- **Où voir le résultat** : à la prochaine réclamation du client. Flowmerce calcule le score quand une réclamation arrive et ne le change plus ensuite : un refus ne modifie donc pas les réclamations déjà là. Flowmerce n'affiche nulle part la liste des refus ; l'app dit si une commande est signalée.
- **Flowmerce, pour toutes les plateformes** : `POST /api/fraud/report-refusal`, `GET /api/fraud/report-refusal?order_id=…` et `POST /api/fraud/report-refusal/cancel`, avec la clé de la boutique. L'app Shopify pourra s'en servir sans changement dans Flowmerce. Migrations : `20261223120000_refusal_report_fraud_record` et `20261223130000_refusal_report_fraud_record_index`.
- **Mise en production** : Flowmerce d'abord, l'app ensuite. Avec un ancien Flowmerce, la liste et la recherche d'une commande échouent.

**Essayer** (`node scripts/youcan-local/run.mjs npx prisma migrate deploy`, puis Flowmerce et l'app relancés, boutique connectée et validée) :

1. Dans YouCan, préparez deux commandes **expédiées** du même client (même e-mail). Faites une réclamation pour la première et notez, dans Flowmerce, son score de fraude.
2. Dans l'app, tapez le numéro de la première commande et cliquez sur « Chercher la commande ». Vérifiez le client, la date, le total et le statut de livraison.
3. Choisissez un motif, puis « Signaler le refus » : « Refus signalé » s'affiche avec la date. Faites une réclamation pour la seconde commande : dans Flowmerce, son score dépasse de 5 points celui de la première, pour la première réclamation (moins si le score a déjà atteint ses plafonds). Le refus n'ajoute rien tant que l'app n'envoie pas les codes de motif.
4. Rechargez l'app et cherchez de nouveau la première commande : elle est toujours marquée « Refus signalé ». Cliquez sur « Annuler le signalement » : la commande peut être signalée de nouveau.
5. Cherchez une commande **pas expédiée**, puis un numéro qui n'existe pas : l'app explique pourquoi, sans rien signaler.
6. Dans « Vos dernières commandes », vérifiez l'ordre (la plus récente en premier), passez à la page suivante puis revenez (il faut plus de cinq commandes). Signalez une commande avec « Signaler » : sa ligne affiche « Refus signalé ». Annulez avec « Détails ».
7. Faites arriver une vraie commande dans l'état où vous mettez vos colis refusés, et vérifiez que l'app accepte de la signaler. Les statuts réels des colis retournés n'ont pas pu être vérifiés dans la documentation de YouCan.

---

## 5. Arrêt et remise à zéro

| Besoin | Commande |
|---|---|
| Arrêter la base, en gardant les données | `docker compose -f docker-compose.youcan-local.yml down` |
| Tout effacer (conteneur et volume) | `docker compose -f docker-compose.youcan-local.yml down -v` |

Après un `down -v`, refaites `up -d`, `migrate deploy` puis le seed.

**Régénérer le fichier d'environnement :** supprimez `.env.youcan.local`, puis relancez `node scripts/youcan-local/init-env.mjs`. Les secrets et le mot de passe du vendeur changent : relancez le seed pour appliquer le nouveau mot de passe. Les sessions ouvertes dans le navigateur deviennent invalides.

---

## 6. Dépannage

| Symptôme | Cause | Solution |
|---|---|---|
| `docker compose` : « Cannot connect to the Docker daemon », ou `error during connect` | Docker Desktop est éteint | Démarrez Docker Desktop, attendez qu'il soit prêt, puis relancez `up -d` |
| `docker compose` : `port is already allocated` | Le port 5434 est déjà pris (autre conteneur ou autre service) | Trouvez le propriétaire (`docker ps`, ou `Get-NetTCPConnection -LocalPort 5434` sous PowerShell) et libérez le port |
| Prisma : erreur `P1001` (« Can't reach database server at 127.0.0.1:5434 ») | La base est arrêtée | `docker compose -f docker-compose.youcan-local.yml up -d`, puis attendez `healthy` |
| Lanceur : « Valeur refusée dans .env.youcan.local … contient le caractère « $ » » | Une valeur de `.env.youcan.local` contient `$` | Retirez le `$` de cette valeur. Les valeurs créées par `init-env.mjs` n'en contiennent jamais |
| Lanceur : « un argument contient un retour à la ligne » | Sous Windows, un argument de `npm` ou `npx` contient un retour à la ligne | Retirez le retour à la ligne de l'argument |
| `next dev` : `EADDRINUSE` sur le port 3001 | Le port 3001, donné explicitement, est déjà pris, souvent par un autre `next dev` resté ouvert | Trouvez le processus (`Get-NetTCPConnection -LocalPort 3001` sous PowerShell) et arrêtez-le. Pour utiliser un autre port, changez aussi `NEXT_PUBLIC_BASE_URL` dans `.env.youcan.local` |
| Lanceur : « Environnement refusé » | Une variable du shell ou de `.env.youcan.local` n'est pas locale, ou une variable d'envoi est renseignée | Lisez la ligne `✗` : elle nomme la variable. Retirez-la du shell, ou corrigez `.env.youcan.local` |
| Lanceur : « script .cmd ou .bat » ou `ENOENT` | La commande est un outil de `node_modules/.bin` | Lancez-le par `npx <outil>` |
| `npm ci` : `EPERM` ou `EBUSY` | Un serveur ou l'éditeur garde des fichiers de `node_modules` ouverts | Arrêtez le serveur de développement, puis relancez |
| Seed : « le .env de l'app n'a pas pu être écrit » | Le `.env` de l'app est verrouillé ou a disparu après la transaction ; la base a déjà le nouveau secret | Fermez ce qui garde le fichier ouvert (éditeur, `pnpm dev`), puis relancez le seed |
| `youcan` : commande introuvable | La CLI YouCan n'est pas installée globalement | Dans le dossier de l'app, lancez `pnpm dev`, ou `pnpm youcan …` pour une autre commande de la CLI |
| Après « Autoriser », l'onglet affiche une erreur de connexion sur `localhost:3000/flowmerce/callback` | L'app écoute sur un autre port, car 3000 était occupé au lancement de `pnpm dev` | Libérez le port 3000, relancez `pnpm dev`, puis recommencez la connexion depuis l'app |
| L'onglet ou l'app affiche « Demande expirée » ou « Connexion impossible » | Demande de plus de 10 minutes, code de plus de 60 secondes, demande inconnue ou déjà utilisée | Fermez l'onglet et recommencez la connexion depuis l'app Flowmerce dans YouCan |
| L'onglet affiche « Connexion non transmise » | Il n'a pas été ouvert par l'app (lien copié, autre navigateur, menu « Ouvrir dans un nouvel onglet »), l'admin YouCan a été rechargé ou une nouvelle demande a été préparée pendant l'autorisation, ou l'app n'a pas répondu dans les 18 secondes | Fermez l'onglet, puis recommencez par « Connecter Flowmerce » dans l'app, sans recharger l'admin pendant l'autorisation |
| La page de retour affiche « Connexion non terminée » (503) | `APP_URL` absente ou invalide (app lancée hors de `pnpm dev`), ou variable `FLOWMERCE_*` manquante | Lisez le journal de l'app (« configuration incomplète : … »), puis relancez l'app par `pnpm dev` |
| `pnpm dev` : `could not establish a tunnel, using localhost instead` | cloudflared n'a pas pu ouvrir le tunnel, souvent à cause du DNS | L'étape 1 et « Ouvrir Flowmerce » marchent quand même. Pour les webhooks, passez le DNS à `1.1.1.1` et relancez `pnpm dev`, ou simulez la désinstallation avec `node scripts/flowmerce-simulate-uninstall.mjs` |
| « Ouvrir Flowmerce » : l'onglet arrive sur `/connect/erreur` | Ticket déjà utilisé (lien de secours cliqué une seconde fois) ou de plus de 60 secondes | Cliquez de nouveau sur « Ouvrir Flowmerce » : chaque clic donne un nouveau ticket |
| Script de simulation : « YOUCAN_API_SECRET introuvable » | Ni l'environnement ni le `.env` de l'app ne contiennent le secret, et le script ne tourne pas dans un terminal interactif (il l'aurait demandé) | Relancez-le dans un terminal interactif pour saisir le secret, ou fournissez-le comme décrit dans « Simuler la désinstallation » (valeur : `pnpm youcan app env show`, jamais par `env pull`) |
| Script de simulation : HTTP 401 | Le secret fourni n'est pas celui que la CLI donne à l'app. L'environnement passe avant le `.env` : une ancienne variable `YOUCAN_API_SECRET` de la session masque la ligne du `.env` | Reprenez la valeur de `pnpm youcan app env show`. Retirez la variable périmée (`Remove-Item Env:YOUCAN_API_SECRET`) |
| Script de simulation : HTTP 503 | Flowmerce local est arrêté : la boutique est fermée dans l'app, la clé reste à révoquer | Démarrez Flowmerce (port 3001), puis relancez le script avec `--store <slug de la boutique>`, ou attendez l'entretien horaire de l'app |
| Script de simulation : « Délai dépassé » | L'app n'a pas répondu en 15 secondes, souvent parce que Flowmerce tarde à révoquer la clé. Le message a pu être traité quand même | Lisez le journal de `pnpm dev` (ligne `app.uninstalled pour …`) avant de relancer. Relancer est sans risque : côté Flowmerce, un message déjà traité ne change plus rien ; au pire, le modèle vide de nouveau un jeton YouCan, que l'admin redemande à sa prochaine ouverture |
| Après une vraie désinstallation, la liaison reste active dans Flowmerce (la clé est encore acceptée) | Flowmerce était injoignable : l'app garde la clé et la révoque à son entretien, chaque heure. Si l'app elle-même était arrêtée ou mal configurée pendant toutes les livraisons de YouCan (environ 4 heures), elle n'a rien su de la désinstallation | Démarrez Flowmerce et l'app, puis attendez l'entretien (30 secondes après le démarrage de l'app). Si l'app n'a rien reçu, simulez la désinstallation avec le script (`--store <slug de la boutique>`) |
| La page de réclamation affiche « Réclamation en ligne indisponible » | Boutique pas encore validée, suspendue, coupée ou déconnectée ; aucun jeton YouCan accepté pour la boutique (tous refusés en 401, puis effacés) ; ou configuration incomplète (`YOUCAN_API_URL`, `APP_URL`, variables `FLOWMERCE_*`) | Vérifiez l'état dans la carte « Flowmerce ». Ouvrez l'app dans l'admin YouCan : elle obtient un nouveau jeton. Lisez le journal de `pnpm dev` (« réclamation : configuration incomplète : … ») |
| Page de réclamation : « Le service de réclamation ne répond pas » au choix de l'article, à chaque essai | Flowmerce local est arrêté (la page de choix reste affichée), ou `pnpm dev` n'a pas été relancé depuis la mise à jour (table `FlowmerceReturnSession` absente de `prisma/dev.db` ; la page revient à une recherche vide, et le journal dit « erreur inattendue (TypeError) » ou « (P2021) ») | Démarrez Flowmerce (port 3001), relancez `pnpm dev`, puis recommencez la recherche |
| Journal de l'app : `HTTP 403 : permission manquante (oauth.scopes de youcan.app.json) ou boutique fermée` ; la page de réclamation dit que le service ne répond pas, ou l'app affiche « Boutique illisible » à la place du formulaire de connexion | YouCan refuse la lecture : une permission manque à l'app, ou la boutique est fermée ou suspendue | Vérifiez l'état de la boutique dans YouCan. Sinon, ajoutez à `oauth.scopes` la seule permission que la doc YouCan demande pour cette lecture, jamais `*`, puis redéployez. Désinstallez et réinstallez ensuite l'app, puis reconnectez Flowmerce : la désinstallation efface les anciens jetons de la boutique. Rouvrir l'app ne suffit pas, elle garde le jeton qu'elle a déjà |
| Page de réclamation : « Trop de tentatives. Réessayez dans une heure. » avec le bon contact | Sous `pnpm dev`, toutes les demandes partagent la même adresse : 10 recherches échouées sur ce numéro de commande en une heure suffisent | Attendez la fin de l'heure. Pour tester le message d'échec, utilisez un numéro de commande inexistant |

---

## 7. Avertissements

- **`npm run dev` lancé directement dans ce dossier utilise toujours `.env.local`, donc Neon.** Il en va de même pour `npx prisma …` sans le lanceur. En local YouCan, passez toujours par `node scripts/youcan-local/run.mjs`.
- **Un seul `next dev` à la fois dans ce dossier.** Deux serveurs partageraient le même dossier `.next` et se gêneraient. Arrêtez l'autre serveur (par exemple celui de `npm run dev`) avant de lancer celui-ci.
- **Le port 3000 est réservé à l'app YouCan.** Flowmerce local écoute sur 3001, et `NEXT_PUBLIC_BASE_URL` vaut `http://localhost:3001`.
- **Arguments transmis tels quels, sans shell :** n'utilisez pas de redirection (`>`, `|`) ni de variable (`%VAR%`, `$VAR`) dans les arguments du lanceur, ils ne seraient pas interprétés. Mettez-les autour de la commande `node scripts/youcan-local/run.mjs …` elle-même. Sous Windows, `npm` et `npx` repassent par `cmd.exe` : pas de retour à la ligne dans leurs arguments.
- **Fichiers `.env*` modifiés :** relancez le lanceur après toute modification d'un fichier `.env*`.
- **`.env.youcan.local` ne doit jamais être commité** : il est couvert par la règle `.env*.local` du `.gitignore`. Il ne contient que des valeurs factices propres à cette machine, à ne jamais réutiliser en production.
