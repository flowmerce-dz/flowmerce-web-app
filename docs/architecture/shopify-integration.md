# Intégration Shopify : architecture préliminaire

Statut : préliminaire, 8 décembre 2026. Rien de ce document n'est développé.
Le contrat partenaire décrit ici est celui de `feat/partner-platforms` (2983b17).

## Principe

L'application Shopify est une **plateforme partenaire** de Flowmerce, comme
Flowmerce Sites. Elle utilise le contrat partenaire existant pour relier une
boutique à un vendeur. Aucun second système d'association n'est créé.

Elle vit dans un dépôt séparé (`shopify/flowmerce`) : Shopify CLI, React Router,
TypeScript, API Admin GraphQL. Elle a sa propre base et n'accède jamais à celle
de Flowmerce.

```
Admin Shopify ──▶ App Shopify ──(serveur à serveur, HTTPS)──▶ API Flowmerce ──▶ service ML
Boutique (app proxy) ──▶ App Shopify
Webhooks Shopify ──▶ App Shopify
Navigateur ──(onglet principal)──▶ /connect/authorize, /connect/entree, /return/[token]
```

## 1. Responsabilités de l'application Shopify

- Installation OAuth Shopify, sessions et jetons Shopify.
- Connexion de la boutique à Flowmerce et conservation de la clé `flk_`.
- Lecture de la commande dans Shopify et contrôle que le client en est bien l'auteur.
- Traduction de la commande vers le format Flowmerce (référence, téléphone, paiement, montant).
- Création de la session de retour, puis redirection du client vers la page hébergée.
- Webhooks Shopify, y compris ceux de conformité, et nettoyage à la désinstallation.
- Écran intégré à l'admin : état de la connexion, réglages, bouton « Ouvrir Flowmerce ».

## 2. Responsabilités de Flowmerce

- Comptes vendeurs, approbation, connexion, tableau de bord.
- Autorisation, clés, tickets d'entrée, révocation, journal d'audit.
- Formulaire de retour hébergé, politique de retour, décision, notifications.
- Score de fraude et appels au service ML. L'application Shopify n'appelle jamais le service ML.

## 3. Communication

| Besoin | Appel Flowmerce | Authentification |
|---|---|---|
| Démarrer la connexion | `POST /api/partners/connect-requests` | Basic `fmc_` / `fms_` |
| Échanger le code | `POST /api/partners/token` | Basic |
| Ouvrir le tableau de bord | `POST /api/partners/login-tickets` | clé `flk_` |
| Vérifier l'état | `GET /api/partners/status` | clé `flk_` |
| Déconnecter | `POST /api/partners/revoke` | clé `flk_` |
| Créer un lien de retour | `POST /api/return-sessions` | clé `flk_` |

- Tous les appels partent du serveur : l'API n'ouvre pas CORS et la clé ne doit jamais atteindre le navigateur.
- Les pages Flowmerce refusent l'affichage en iframe (`X-Frame-Options: DENY`) : les ouvrir dans l'onglet principal.
- Le client HTTP de `flowmerce-sites` (`lib/flowmerce/client.ts`, `crypto.ts`) sert de référence : délai de 8 s, redirections refusées, réponses validées.
- Flowmerce n'envoie aucun événement sortant et n'a pas de route de lecture du statut d'une réclamation. La V1 ne peut donc pas afficher la décision dans Shopify.

## 4. Association boutique et vendeur

`external_vendor_id` = identifiant numérique de la boutique Shopify, et non son nom de domaine.

1. Dans l'admin Shopify, le marchand clique sur « Connecter Flowmerce ».
2. Le serveur crée une tentative (boutique, `state` haché, `code_verifier` chiffré, expiration), puis appelle `connect-requests`.
3. Le navigateur ouvre `authorize_url` dans l'onglet principal. Le marchand se connecte, ou confirme son adresse par code, puis autorise.
4. Flowmerce renvoie vers l'application avec un code valable 60 secondes.
5. L'application renvoie le navigateur dans l'admin de la boutique concernée. L'échange du code n'a lieu que si la session Shopify active est celle de la boutique qui a lancé la tentative.
6. La clé reçue est chiffrée et enregistrée, la tentative supprimée.

L'étape 5 empêche un attaquant de faire autoriser **sa** boutique par un autre
vendeur en lui envoyant le lien. Le code ne doit donc pas être stocké côté
serveur en attendant l'échange.

Comportements existants à respecter :

- Un vendeur a une seule liaison par plateforme. Relier une seconde boutique au même vendeur remplace la première sans avertir et désactive sa clé.
- Chaque nouvelle autorisation change la clé et invalide les liens de retour encore ouverts. Ne relancer la connexion que si `status` répond 401.
- Un compte créé par la connexion est en attente d'approbation : les retours répondent 403 tant qu'un administrateur ne l'a pas approuvé.

## 5. Stockage des identifiants

| Donnée | Emplacement | Protection |
|---|---|---|
| Jeton Admin Shopify (expirant) et jeton de renouvellement | base de l'app Shopify | chiffrement au repos |
| Clé `flk_` | base de l'app Shopify | AES-256-GCM, boutique en donnée authentifiée |
| `fms_`, secret Shopify, clé de chiffrement | variables d'environnement | jamais en base ni en journal |
| Empreinte de la clé `flk_` | base Flowmerce | SHA-256, déjà en place |

Le jeton Shopify n'est jamais envoyé à Flowmerce. SQLite, présent dans le
modèle, est à remplacer par PostgreSQL avant tout déploiement.

## 6. Données à transmettre

Pas de synchronisation en masse. Une commande est transmise quand un client demande un retour.

| Champ Flowmerce | Source Shopify | Règle |
|---|---|---|
| `order_id` | commande + ligne | `1001-<lineItemId>` : Flowmerce accepte une réclamation par référence |
| `customer_email` | commande | obligatoire ; absent, le demander au client, ne jamais l'inventer |
| `customer_name` | commande | obligatoire |
| `customer_phone` | commande ou adresse | convertir `+213…` en `0…` (recherche exacte du score de fraude) |
| `product_name` | ligne de commande | obligatoire |
| `payment_method` | passerelle de paiement | `Cash on Delivery`, `Card`, `CCP` ou `Bank Transfer` |
| `product_price` | ligne de commande | en DZD uniquement |
| `order_date` | livraison, commande ou expédition : à décider | sert au délai de retour ; jamais dans le futur |

La catégorie du produit ne peut pas être transmise par une session de retour :
les règles par catégorie ne s'appliquent pas sur la page hébergée.

## 7. Webhooks

| Sujet | Action |
|---|---|
| `app/uninstalled` | révoquer la liaison Flowmerce, puis effacer la clé et les sessions |
| `app/scopes_update` | mettre à jour les autorisations enregistrées |
| `customers/data_request` | fournir les données détenues, Flowmerce compris |
| `customers/redact` | effacer les données du client |
| `shop/redact` | effacer les données de la boutique (48 h après désinstallation) |

Vérifier la signature HMAC (401 sinon), répondre en moins de 5 s, traiter en
différé, dédoublonner avec `X-Shopify-Webhook-Id` et ne pas supposer d'ordre.
Les webhooks de commande ne sont pas nécessaires en V1.

**Manque côté Flowmerce :** aucune route d'effacement ni d'export n'existe. Elle
devra accepter l'authentification Basic, car la clé `flk_` est déjà révoquée
quand `shop/redact` arrive.

## 8. Autorisations et sécurité

- Autorisations V1 : `read_orders` et `write_app_proxy`. `read_all_orders` seulement si des commandes de plus de 60 jours sont nécessaires. Retirer les autorisations `write_*` du modèle.
- Nom, adresse, e-mail et téléphone sont des données client protégées de niveau 2 : examen par Shopify pour une application publique.
- App proxy : vérifier `signature`, limiter les tentatives, exiger deux éléments (numéro de commande et e-mail ou téléphone), donner la même réponse si la commande n'existe pas.
- Aucun secret, jeton de retour ou donnée client dans les journaux.
- Les conditions de l'API Shopify (2.3.24) interdisent d'entraîner un modèle avec ces données sans accord préalable.

## 9. Variables d'environnement

Application Shopify :

| Variable | Rôle |
|---|---|
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` | identifiants de l'application |
| `SHOPIFY_APP_URL` | adresse publique |
| `SCOPES` | autorisations demandées |
| `DATABASE_URL` | base propre à l'application |
| `FLOWMERCE_BASE_URL` | `https://www.flowmerce-dz.com` en production |
| `FLOWMERCE_CLIENT_ID`, `FLOWMERCE_CLIENT_SECRET` | identifiants partenaire |
| `FLOWMERCE_REDIRECT_URI` | identique, au caractère près, à l'adresse enregistrée |
| `CREDENTIALS_ENCRYPTION_KEY` | 32 octets aléatoires |

Flowmerce : aucune nouvelle variable obligatoire. `FREE_UNTIL` est facultative.

Prévoir une plateforme partenaire par environnement. En développement, utiliser
un tunnel à adresse fixe, sinon l'adresse de redirection ne correspondra plus.

## 10. Décisions ouvertes

| Décision | Proposition |
|---|---|
| Données Shopify et entraînement ML | exclues par défaut |
| Score de fraude partagé entre boutiques | avis juridique avant une application publique |
| Approbation des vendeurs | manuelle pour le pilote, automatique pour l'App Store |
| Nombre de boutiques par vendeur | une seule, avec un refus explicite de la seconde |
| Devises | DZD uniquement |
| Distribution | une application personnalisée sert un seul marchand ; publique ensuite |
| Point d'entrée du client | app proxy, puis extension du compte client |
| Statut de la réclamation dans Shopify | route de lecture Flowmerce, après la V1 |
| Effacement et export des données | route Flowmerce, avant toute application publique |
| Hébergement de l'application et de sa base | à choisir |
