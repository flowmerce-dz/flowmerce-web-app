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

1. **`init-env.mjs`** crée `.env.youcan.local` : adresse de la base locale, secrets aléatoires (dont `YOUCAN_APP_SECRET`, à recopier dans l'app YouCan : voir « Secret d'application YouCan » en section 4), services externes désactivés, mot de passe du vendeur. Il refuse d'écraser un fichier existant, et supprime le fichier si git ne l'ignore pas.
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

### Secret d'application YouCan (étape 1)

La route de liaison des boutiques (`/api/v1/integrations/youcan`) exige, en plus de la clé `flk_…`, l'en-tête `x-flowmerce-app-secret`. La clé désigne le vendeur, mais elle ne prouve pas que l'appel vient du serveur de l'app YouCan : sans ce secret, n'importe quel vendeur approuvé pourrait lier, avec sa seule clé, une boutique qui n'est pas la sienne.

- Côté Flowmerce, le secret est la variable `YOUCAN_APP_SECRET` de `.env.youcan.local` (au moins 32 caractères). Absente, vide ou trop courte : toute requête reçoit **503** `APP_NOT_CONFIGURED`.
- Côté app YouCan, **la même valeur** va dans son `.env`, sous le même nom `YOUCAN_APP_SECRET`. En-tête absent ou différent : **401** `APP_UNAUTHORIZED`, avant tout contrôle de la clé.
- Le secret n'est jamais affiché ni logué. Ne le recopiez pas à la main dans un terminal partagé.

`init-env.mjs` le génère pour une installation neuve. Il refuse d'écraser un `.env.youcan.local` existant : pour ajouter le secret à un fichier qui n'en a pas, lancez sous PowerShell, depuis la racine du dépôt, ce bloc. Il génère une valeur et l'ajoute aux deux fichiers sans l'afficher, et n'écrit rien si l'un des deux fichiers a déjà la variable :

```
$appYouCan = '..\youCan\flowmerce-youcan-app'   # dossier de l'app YouCan, à adapter
$fichiers = '.env.youcan.local', (Join-Path $appYouCan '.env')
if ($fichiers | Where-Object { (Test-Path $_) -and (Select-String -Path $_ -Pattern '^YOUCAN_APP_SECRET=' -Quiet) }) {
  'YOUCAN_APP_SECRET existe déjà dans un des deux fichiers : rien n''est écrit.'
} else {
  $secret = node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))"
  foreach ($f in $fichiers) { Add-Content -Path $f -Value "`r`nYOUCAN_APP_SECRET=$secret" -Encoding ascii }
  Remove-Variable secret
  'YOUCAN_APP_SECRET ajouté aux deux fichiers.'
}
```

Relancez ensuite `next dev` par le lanceur, qui ne lit `.env.youcan.local` qu'à son démarrage, puis l'app YouCan.

**Attention, côté app YouCan : `youcan app env pull` réécrit tout le `.env`** et efface les variables ajoutées à la main (`FLOWMERCE_*` et `YOUCAN_APP_SECRET`). Après un `env pull`, remettez les `FLOWMERCE_*`, et recopiez le secret depuis `.env.youcan.local`, sans l'afficher :

```
$appYouCan = '..\youCan\flowmerce-youcan-app'
$ligne = (Select-String -Path .env.youcan.local -Pattern '^YOUCAN_APP_SECRET=' | Select-Object -First 1).Line
Add-Content -Path (Join-Path $appYouCan '.env') -Value "`r`n$ligne" -Encoding ascii
Remove-Variable ligne
```

### Vendeurs de test (étape 1)

Pour tester la liaison des boutiques (`/api/v1/integrations/youcan`), le seed accepte l'option `--vendeurs-test`. Dans la même transaction, il crée ou remet à jour deux vendeurs de plus que A :

| Vendeur | E-mail | Boutique | Statut | Sert à tester |
|---|---|---|---|---|
| A | `vendeur.local@flowmerce.test` | Boutique locale YouCan | APPROVED | la liaison normale |
| B | `vendeur.b@flowmerce.test` | Boutique B (test) | APPROVED | une boutique déjà liée à un autre compte : **409** `STORE_ALREADY_LINKED` |
| C | `vendeur.attente@flowmerce.test` | Boutique C en attente (test) | PENDING | un compte vendeur non approuvé : **403** |

Les trois comptes ont le même mot de passe (`LOCAL_SEED_VENDOR_PASSWORD`) et chacun a sa politique de retour. Comme pour A, chaque exécution désactive les clés « YouCan local (seed) » de chaque vendeur, puis en crée une nouvelle. Sans l'option, le seed ne traite que le vendeur A, comme avant.

Les trois clés s'affichent une seule fois, chacune sur sa ligne, dans l'ordre A, B, C : `│ CLE_A=flk_…`, `│ CLE_B=flk_…`, `│ CLE_C=flk_…`. Pour les capturer sous PowerShell :

```
$sortie = node scripts/youcan-local/run.mjs node node_modules/jiti/lib/jiti-cli.mjs scripts/youcan-local/seed.ts --vendeurs-test
$sortie | Select-String 'flk_[A-Za-z0-9_-]{43}'
```

La seconde commande affiche les trois lignes de clé. Pour ranger chaque clé dans sa variable, puis l'utiliser :

```
$cleA = ($sortie | Select-String 'CLE_A=(flk_[A-Za-z0-9_-]{43})').Matches[0].Groups[1].Value
$cleB = ($sortie | Select-String 'CLE_B=(flk_[A-Za-z0-9_-]{43})').Matches[0].Groups[1].Value
$cleC = ($sortie | Select-String 'CLE_C=(flk_[A-Za-z0-9_-]{43})').Matches[0].Groups[1].Value
$secretApp = (Select-String -Path .env.youcan.local -Pattern '^YOUCAN_APP_SECRET=(.+)$').Matches[0].Groups[1].Value
curl.exe -H "x-flowmerce-app-secret: $secretApp" -H "Authorization: Bearer $cleA" "http://localhost:3001/api/v1/integrations/youcan?storeSlug=test-boutique"
```

Les étiquettes `CLE_A`, `CLE_B` et `CLE_C` sont en ASCII : la capture marche même si PowerShell 5.1 affiche mal les accents de la sortie. Les variables `$cle…` ne vivent que dans la session PowerShell en cours, et relancer le seed désactive ces clés (réponse 401).

Pour les essais, utilisez des slugs de test (`test-…`), jamais celui d'une vraie boutique : une boutique liée par erreur au vendeur B répondrait 409 à la vraie liaison, tant que B ne l'a pas déliée (`DELETE`).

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

---

## 7. Avertissements

- **`npm run dev` lancé directement dans ce dossier utilise toujours `.env.local`, donc Neon.** Il en va de même pour `npx prisma …` sans le lanceur. En local YouCan, passez toujours par `node scripts/youcan-local/run.mjs`.
- **Un seul `next dev` à la fois dans ce dossier.** Deux serveurs partageraient le même dossier `.next` et se gêneraient. Arrêtez l'autre serveur (par exemple celui de `npm run dev`) avant de lancer celui-ci.
- **Le port 3000 est réservé à l'app YouCan.** Flowmerce local écoute sur 3001, et `NEXT_PUBLIC_BASE_URL` vaut `http://localhost:3001`.
- **Arguments transmis tels quels, sans shell :** n'utilisez pas de redirection (`>`, `|`) ni de variable (`%VAR%`, `$VAR`) dans les arguments du lanceur, ils ne seraient pas interprétés. Mettez-les autour de la commande `node scripts/youcan-local/run.mjs …` elle-même. Sous Windows, `npm` et `npx` repassent par `cmd.exe` : pas de retour à la ligne dans leurs arguments.
- **Fichiers `.env*` modifiés :** relancez le lanceur après toute modification d'un fichier `.env*`.
- **`.env.youcan.local` ne doit jamais être commité** : il est couvert par la règle `.env*.local` du `.gitignore`. Il ne contient que des valeurs factices propres à cette machine, à ne jamais réutiliser en production.
