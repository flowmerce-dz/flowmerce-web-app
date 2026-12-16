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

Si l'écriture du fichier échoue après la transaction (par exemple `EPERM` sous Windows, quand un éditeur ou `youcan app dev` garde le fichier ouvert), le seed sort en erreur avec le code de l'erreur et le chemin. **La base a déjà reçu le nouveau secret** : celui du `.env` ne fonctionne plus. Fermez ce qui garde le fichier ouvert, puis relancez le seed. Le secret n'est jamais affiché, même dans ce cas.

**Après la commande, relancez `youcan app dev`** : l'app ne relit son `.env` qu'au démarrage. **Relancer la commande change le secret** : l'ancien cesse aussitôt de fonctionner (réponse 401 `invalid_client`), relancez donc `youcan app dev` à chaque fois.

**Libérez le port 3000 avant de lancer l'app.** Si 3000 est occupé, `youcan app dev` prend le port libre suivant, alors que la `redirect_uri` enregistrée chez Flowmerce est figée sur `http://localhost:3000/flowmerce/callback`. Le retour de Flowmerce n'atteindrait pas l'app, et la connexion n'aboutirait pas. Sous PowerShell, `Get-NetTCPConnection -LocalPort 3000` montre le processus qui occupe le port.

Parcours de connexion :

1. Démarrez Flowmerce local (`next dev` par le lanceur, port 3001), puis l'app (`youcan app dev`, port 3000 libéré).
2. Dans l'app Flowmerce de l'admin YouCan, vérifiez le formulaire, acceptez les conditions et cliquez sur « Connecter Flowmerce ». L'app prépare la demande et ouvre un **nouvel onglet** sur la page d'autorisation Flowmerce, `http://localhost:3001/connect/authorize?request=fmr_…`. Si aucun onglet ne s'ouvre, cliquez sur le lien « Si rien ne s'est ouvert, continuez vers Flowmerce » affiché par l'app : l'onglet qu'il ouvre reste lui aussi relié à l'app. La demande est valable 10 minutes.
3. Dans cet onglet, connectez-vous avec le vendeur A, B ou C (e-mails dans le tableau « Vendeurs de test ») et le mot de passe `LOCAL_SEED_VENDOR_PASSWORD` de `.env.youcan.local`. A et B sont APPROVED, C est PENDING. Après la connexion, vous revenez sur la page d'autorisation.
   - La page propose « Se connecter » quand l'adresse e-mail transmise par l'app est celle d'un compte Flowmerce existant.
   - Si cette adresse est inconnue de Flowmerce, la page propose plutôt de créer un compte avec un code reçu par e-mail. En local, aucun e-mail ne part. Connectez-vous donc d'abord sur http://localhost:3001/auth/login avec A, B ou C, puis relancez la connexion depuis l'app : la page propose alors d'autoriser la liaison pour le compte connecté.
4. Cliquez sur « Autoriser » (ou « Refuser »). Flowmerce renvoie **ce même onglet** vers le retour de l'app, `http://localhost:3000/flowmerce/callback`, avec le code et le `state` de la demande. Cette page n'échange rien. Elle vérifie seulement que la demande existe et n'a pas expiré, retire le code de l'adresse, puis **transmet** le code et le `state` à l'app Flowmerce de l'admin YouCan, c'est-à-dire l'iframe qui a ouvert l'onglet. La transmission passe par `postMessage`, vers l'origine exacte de `APP_URL`. L'iframe termine la connexion avec son jeton de session YouCan. Le serveur de l'app vérifie que la demande appartient à cette boutique. Il échange ensuite le code contre la clé API de la liaison, une seule fois et avec le vérificateur PKCE. Le code n'est valable que 60 secondes après l'autorisation. L'iframe n'accepte que le `state` de sa propre demande : elle compare son empreinte SHA-256 à celle que l'app lui a donnée en préparant la demande, et ignore sans rien fermer le relais d'une autre demande. Si l'app ne répond pas (panne réseau, erreur 5xx), rien n'est gardé : l'onglet renvoie la connexion après 3 puis 6 secondes, et l'iframe retente.
5. L'app affiche le résultat dans l'admin : la boutique connectée, ou une alerte en cas de refus ou de demande expirée. Elle referme aussi l'onglet qu'elle a ouvert, une fois le résultat connu. Si l'onglet reste ouvert, par exemple avec le lien de secours, il affiche le même résultat : fermez-le. Rechargé ensuite, l'onglet n'a plus le `state` dans son adresse : il dit seulement que vous pouvez le fermer, sans rien affirmer sur la connexion. « Vérifier la connexion » relit seulement l'état de la connexion. Après un échec, recommencez par « Connecter Flowmerce ».

**Protection du jeton de session.** qantra, la bibliothèque YouCan de l'app, accepte sans contrôle le premier jeton de session qu'elle reçoit par `postMessage`. L'app pose donc, avant qantra, un filtre qui arrête tout message `QANTRA::…` ne venant pas de l'admin YouCan qui l'encadre. L'émetteur doit être `window.top`, et son origine doit figurer dans la liste `frame-ancestors` de l'app (`https://seller-area.youcan.shop` et les trois autres admins YouCan). Sans ce filtre, une page qui a ouvert l'admin, ou l'onglet d'autorisation qui garde `opener` vers l'app, pourrait glisser à qantra le jeton d'une autre boutique. L'app terminerait alors la connexion au nom de cette boutique.

**Un lien d'autorisation ouvert ailleurs ne termine jamais la connexion côté app, et c'est voulu.** C'est le cas d'un lien copié-collé dans un autre onglet, envoyé à quelqu'un ou ouvert dans un autre navigateur. La page de retour n'y trouve aucun onglet de l'app à qui transmettre la connexion, et elle affiche « Connexion non transmise ». Aucun code n'est échangé et la demande reste inutilisée. Recommencez depuis l'app, dans l'admin YouCan.

Cette garantie tient à trois protections ensemble. Le relais ne transmet le code qu'à l'iframe qui a ouvert l'onglet, vers l'origine exacte de `APP_URL`. La session impose que la fin de connexion porte le jeton de session YouCan de la boutique qui a préparé la demande. Le filtre des messages qantra empêche une autre page de remplacer ce jeton. Cette garantie porte sur l'app et sa clé API, pas sur la liaison côté Flowmerce : Flowmerce active la liaison dès « Autoriser », avant l'échange du code. Un lien autorisé ailleurs laisse donc une liaison active dans Flowmerce, sans qu'aucune clé ne soit remise à l'app. C'est un défaut connu de Flowmerce, dont la correction est reportée.

`APP_URL` vient de `youcan app dev` : c'est l'URL du tunnel, ou `http://localhost:<port>` avec `--no-tunnel`. Il n'y a rien à écrire dans le `.env` de l'app. Si `APP_URL` manque ou n'est pas valable, la page de retour répond 503 « Connexion non terminée », et le journal de l'app en donne la cause sans afficher la valeur.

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
| Seed : « le .env de l'app n'a pas pu être écrit » | Le `.env` de l'app est verrouillé ou a disparu après la transaction ; la base a déjà le nouveau secret | Fermez ce qui garde le fichier ouvert (éditeur, `youcan app dev`), puis relancez le seed |
| Après « Autoriser », l'onglet affiche une erreur de connexion sur `localhost:3000/flowmerce/callback` | `youcan app dev` écoute sur un autre port, car 3000 était occupé au lancement | Libérez le port 3000, relancez `youcan app dev`, puis recommencez la connexion depuis l'app |
| L'onglet ou l'app affiche « Demande expirée » ou « Connexion impossible » | Demande de plus de 10 minutes, code de plus de 60 secondes, demande inconnue ou déjà utilisée | Fermez l'onglet et recommencez la connexion depuis l'app Flowmerce dans YouCan |
| L'onglet affiche « Connexion non transmise » | Il n'a pas été ouvert par l'app (lien copié, autre navigateur, menu « Ouvrir dans un nouvel onglet »), l'admin YouCan a été rechargé ou une nouvelle demande a été préparée pendant l'autorisation, ou l'app n'a pas répondu dans les 12 secondes | Fermez l'onglet, puis recommencez par « Connecter Flowmerce » dans l'app, sans recharger l'admin pendant l'autorisation |
| La page de retour affiche « Connexion non terminée » (503) | `APP_URL` absente ou invalide (app lancée hors de `youcan app dev`), ou variable `FLOWMERCE_*` manquante | Lisez le journal de l'app (« configuration incomplète : … »), puis relancez l'app par `youcan app dev` |

---

## 7. Avertissements

- **`npm run dev` lancé directement dans ce dossier utilise toujours `.env.local`, donc Neon.** Il en va de même pour `npx prisma …` sans le lanceur. En local YouCan, passez toujours par `node scripts/youcan-local/run.mjs`.
- **Un seul `next dev` à la fois dans ce dossier.** Deux serveurs partageraient le même dossier `.next` et se gêneraient. Arrêtez l'autre serveur (par exemple celui de `npm run dev`) avant de lancer celui-ci.
- **Le port 3000 est réservé à l'app YouCan.** Flowmerce local écoute sur 3001, et `NEXT_PUBLIC_BASE_URL` vaut `http://localhost:3001`.
- **Arguments transmis tels quels, sans shell :** n'utilisez pas de redirection (`>`, `|`) ni de variable (`%VAR%`, `$VAR`) dans les arguments du lanceur, ils ne seraient pas interprétés. Mettez-les autour de la commande `node scripts/youcan-local/run.mjs …` elle-même. Sous Windows, `npm` et `npx` repassent par `cmd.exe` : pas de retour à la ligne dans leurs arguments.
- **Fichiers `.env*` modifiés :** relancez le lanceur après toute modification d'un fichier `.env*`.
- **`.env.youcan.local` ne doit jamais être commité** : il est couvert par la règle `.env*.local` du `.gitignore`. Il ne contient que des valeurs factices propres à cette machine, à ne jamais réutiliser en production.
