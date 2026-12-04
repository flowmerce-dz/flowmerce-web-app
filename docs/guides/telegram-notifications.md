# Notifications Telegram (bot marchand et bot client)

Flowmerce utilise **deux bots Telegram distincts**, en arabe, anglais et français :

| Bot | Variables | Pour |
|---|---|---|
| **Bot marchand** (ex. `@FlowmerceMerchantBot`) | `TELEGRAM_VENDOR_*` | Nouvelles réclamations, menu, résumé du matin |
| **Bot client** (ex. `@FlowmerceRetoursBot`) | `TELEGRAM_CUSTOMER_*` | Décision de la réclamation |

Une même personne peut être marchand et client, et rejoindre les deux bots. Ils restent séparés : chaque bot ne voit et ne modifie que les liaisons de son rôle (menu, langue, pause, `/stop`, notifications « ouvertes »). Un jeton client présenté au bot marchand (ou l'inverse) est refusé sans être consommé, et `/stop` sur un bot ne coupe pas l'autre.

### Notifications

| Notification | Destinataire | Canaux | Moment |
|---|---|---|---|
| Nouvelle réclamation | Vendeur | Bot marchand, e-mail, WhatsApp | Après l'analyse du modèle, avec sa recommandation |
| En cours de traitement | Client | E-mail | À la soumission, quand aucune décision n'est prise sur le champ |
| En cours d'examen | Client | E-mail, bot client (s'il est relié) | Quand le marchand clique « En cours » (à côté de « Approuver ») |
| Décision | Client | E-mail, WhatsApp, bot client (s'il est relié) | Dès que la décision est établie : immédiatement (modèle en mode automatique, ou refus d'office), sinon quand le marchand tranche |

Le client reçoit donc **soit** la décision directement, **soit** « en cours de traitement », éventuellement « en cours d'examen », puis la décision. La recommandation du modèle n'est jamais annoncée avant la décision.

Le bouton « Suivre sur Telegram » est toujours proposé après la soumission. Quand le client rejoint le bot client :
- si la décision est déjà prise, elle lui est envoyée tout de suite (une seule fois par conversation) ;
- sinon, il reçoit un message de bienvenue avec le statut de sa demande (en cours de traitement, ou en cours d'examen).

Rejoindre un bot n'envoie aucun e-mail, ni au client ni au marchand.

Ces envois s'ajoutent les uns aux autres sans se remplacer. Chacun part de son côté : si l'un échoue, les autres partent quand même.

---

## 1. Fonctionnement

### Liaison d'un compte

Un bot Telegram ne peut écrire qu'à une personne qui l'a démarré. La liaison se fait par un lien `https://t.me/<bot>?start=<jeton>`, et Flowmerce ne crée ce jeton que pour une personne déjà authentifiée :

| Origine du lien | Bot | Prouve | La liaison couvre |
|---|---|---|---|
| **Tableau de bord → Notifications** (vendeur) | Marchand | Session du tableau de bord | Les nouvelles réclamations de la boutique |
| **Écran de confirmation du formulaire** (client) | Client | Soumission de la réclamation | Cette réclamation seulement |

Le lien du formulaire ne couvre qu'une réclamation : avoir le lien du formulaire ne prouve pas qu'on possède l'adresse ou le numéro du client.

### Sécurité

- **Jeton** `fmg_…` : 32 octets aléatoires, dont seule l'empreinte SHA-256 est stockée (table `TelegramLinkToken`). Il sert une seule fois et expire au bout de **30 minutes**.
- **Identité** : elle vient de Telegram (`chat.id`). Le bot n'accepte jamais un numéro ou une adresse tapés à la main.
- **Webhooks** : un par bot, `/api/telegram/vendor/webhook` et `/api/telegram/customer/webhook`. Chaque appel doit porter l'en-tête `X-Telegram-Bot-Api-Secret-Token`, égal au secret de CE bot (`TELEGRAM_VENDOR_WEBHOOK_SECRET` ou `TELEGRAM_CUSTOMER_WEBHOOK_SECRET`), sinon il reçoit une réponse 401.
- **Pas d'e-mail à la liaison** : ni le marchand ni le client ne reçoivent d'e-mail en rejoignant un bot. Le marchand voit et peut déconnecter ses comptes reliés sur **Tableau de bord → Notifications**.
- **Désactivation** : la liaison prend fin avec `/stop` dans Telegram, quand la personne bloque le bot, avec le bouton « Déconnecter » du tableau de bord (vendeur), ou après 180 jours sans activité pour un client.
- **Contenu** : les messages sont protégés contre le transfert et l'enregistrement (`protect_content`). Ils ne contiennent ni adresse, ni téléphone, ni e-mail, ni photo.
- **Jetons des bots** : ils n'apparaissent dans aucun journal. En cas de fuite, utilisez `/revoke` dans @BotFather, puis remplacez `TELEGRAM_VENDOR_BOT_TOKEN` ou `TELEGRAM_CUSTOMER_BOT_TOKEN`.

### Journal des notifications

Chaque envoi tenté (e-mail, WhatsApp, Telegram) crée une ligne dans la table `ClaimNotificationLog`. Cette ligne contient le canal, le type, le destinataire, l'état (`SENT` ou `FAILED`) et un code d'erreur court, sans aucune donnée personnelle. Le journal s'affiche sur la fiche de la réclamation, dans la carte **Notifications**.

« Envoyé » veut dire que le service a accepté le message. Telegram ne signale pas la lecture aux bots, et la lecture WhatsApp (webhook Meta) n'est pas encore suivie.

---

## 2. Mise en place

### Variables

Dans `.env.local` en local, et dans les variables du projet en production :

```
TELEGRAM_VENDOR_BOT_TOKEN="<jeton du bot marchand, @BotFather>"
TELEGRAM_VENDOR_BOT_USERNAME="FlowmerceMerchantBot"
TELEGRAM_VENDOR_WEBHOOK_SECRET="<32+ caractères A-Za-z0-9_->"

TELEGRAM_CUSTOMER_BOT_TOKEN="<jeton du bot client, @BotFather>"
TELEGRAM_CUSTOMER_BOT_USERNAME="FlowmerceRetoursBot"
TELEGRAM_CUSTOMER_WEBHOOK_SECRET="<32+ caractères A-Za-z0-9_-, différent du précédent>"
```

Pour générer chaque secret :

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Si l'une des trois variables d'un bot manque, ce bot est désactivé : sans bot marchand, pas de connexion Telegram dans le tableau de bord ; sans bot client, pas de bouton « Suivre sur Telegram » après la soumission. L'autre bot n'est pas affecté.

### Base de données

Appliquez la migration `20261205120000_telegram_notifications`. Elle est additive : elle crée de nouvelles tables (`TelegramLink`, `TelegramLinkToken`, `ClaimNotificationLog`) et de nouveaux types, sans modifier les tables existantes. Comme les autres tables du projet, ces trois tables ont la sécurité au niveau des lignes (RLS) activée, sans politique : seul le serveur, par Prisma, y accède.

### Webhook

**En production**, déclarez le webhook de chaque bot une fois par domaine :

```
node scripts/telegram-webhook.mjs vendor   set https://<domaine>
node scripts/telegram-webhook.mjs customer set https://<domaine>
node scripts/telegram-webhook.mjs vendor   info
node scripts/telegram-webhook.mjs customer info
```

**En local**, sans adresse publique, le script relaie les messages d'un bot vers l'application locale (un terminal par bot) :

```
npm run dev
node scripts/telegram-webhook.mjs vendor poll
node scripts/telegram-webhook.mjs customer poll
```

`poll` retire d'abord le webhook. Avec un même bot, la production cesse donc de recevoir les « Démarrer » tant que `set` n'a pas été relancé. Si la production est déjà en ligne, utilisez des bots distincts pour le développement.

En local, les boutons qui ouvrent Flowmerce (Examiner, Tableau de bord) sont retirés : Telegram refuse les adresses `http://localhost`. Le texte des messages reste complet.

---

## 3. Menu interactif

Le menu s'ouvre avec `/menu` ou avec le bouton **🏠 Menu** placé sous chaque notification. Le bot client n'affiche que l'écran client, le bot marchand que les écrans vendeur. Il s'affiche dans la langue de l'application Telegram (arabe, anglais ou français, sinon français), et l'utilisateur peut la changer avec **🌐 Langue**. Les notifications, elles, restent toujours en trois langues.

| Écran | Pour | Contenu |
|---|---|---|
| 📦 Mes retours | Client (bot client) | Les réclamations reliées depuis le formulaire (5 par page), puis une fiche de suivi : Reçue, En examen, Décision |
| 📥 En attente | Vendeur | Réclamations à traiter, les plus anciennes d'abord, avec leur ancienneté et l'avis de l'IA |
| 📊 Résumé | Vendeur | Aujourd'hui, 7 jours ou 30 jours : réclamations reçues avec l'évolution par rapport à la période précédente, acceptées avec leur taux, refusées, motif n°1, produit le plus retourné |
| 🔍 Recherche | Vendeur | Il suffit d'envoyer un numéro de commande, par exemple `CMD-10482` |
| ⚙️ Réglages | Vendeur | Pause d'1 heure ou jusqu'au lendemain 8 h, résumé du matin, langue |

**Sécurité :**
- Un bouton ne contient qu'un code court, par exemple `vd:<id>:<page>`.
- À chaque appui, le serveur relit les liaisons actives de la conversation pour le rôle de ce bot, et vérifie que la réclamation demandée en fait partie. Le vendeur ne voit que sa boutique, hors refus d'office, et le client que ses propres réclamations.
- La limite de débit est partagée entre messages et boutons : 20 par minute et par conversation.

**« Ouverte » dans le journal :** quand quelqu'un appuie sur **🏠 Menu** sous une notification Telegram, la ligne correspondante passe à « 👆 Ouverte ». Le journal ne garde qu'une empreinte de la conversation (`telegramChatHash`), jamais son identifiant.

**Résumé du matin :**
- Il est envoyé à 9 h, heure d'Alger, par la tâche `/api/cron/telegram-daily-summary` déclarée dans `vercel.json` (8 h UTC) et protégée par `CRON_SECRET`.
- Il couvre les réclamations de la veille et celles qui restent en attente.
- Rien n'est envoyé s'il n'y a rien à signaler, et chaque conversation le reçoit une seule fois par jour, même si la tâche est relancée.
- La pause ne le bloque pas.
- Il se désactive dans **⚙️ Réglages** ou sur **Tableau de bord → Notifications**.

**Mise en place :** `node scripts/telegram-webhook.mjs <vendor|customer> set https://<domaine>` déclare aussi les appuis sur les boutons (`callback_query`) et le menu des commandes dans chaque langue. En local, `poll` fait les deux.
