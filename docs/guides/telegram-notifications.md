# Notifications Telegram (@FlowmerceBot)

Flowmerce envoie trois notifications sur Telegram, en arabe, anglais et français :

| Notification | Destinataire | Moment |
|---|---|---|
| Nouvelle réclamation | Vendeur | Après l'analyse du modèle, avec sa recommandation |
| Réclamation reçue | Client | Dès qu'il relie Telegram depuis le formulaire de retour |
| Décision | Client | Quand la réclamation est acceptée ou refusée |

Ces envois s'ajoutent à l'e-mail et à WhatsApp sans les remplacer. Chacun part de son côté : si l'un échoue, les autres partent quand même.

---

## 1. Fonctionnement

### Liaison d'un compte

Un bot Telegram ne peut écrire qu'à une personne qui l'a démarré. La liaison se fait par un lien `https://t.me/FlowmerceBot?start=<jeton>`, et Flowmerce ne crée ce jeton que pour une personne déjà authentifiée :

| Origine du lien | Prouve | La liaison couvre |
|---|---|---|
| **Tableau de bord → Notifications** (vendeur) | Session du tableau de bord | Les nouvelles réclamations de la boutique |
| **Écran de confirmation du formulaire** (client) | Soumission de la réclamation | Cette réclamation seulement |

Le lien du formulaire ne couvre qu'une réclamation : avoir le lien du formulaire ne prouve pas qu'on possède l'adresse ou le numéro du client.

### Sécurité

- **Jeton** `fmg_…` : 32 octets aléatoires, dont seule l'empreinte SHA-256 est stockée (table `TelegramLinkToken`). Il sert une seule fois et expire au bout de **30 minutes**.
- **Identité** : elle vient de Telegram (`chat.id`). Le bot n'accepte jamais un numéro ou une adresse tapés à la main.
- **Webhook** : chaque appel doit porter l'en-tête `X-Telegram-Bot-Api-Secret-Token`, égal à `TELEGRAM_WEBHOOK_SECRET`, sinon il reçoit une réponse 401.
- **Alerte** : à chaque nouvelle liaison, un e-mail part à l'adresse du compte vendeur (avec un lien vers la page Notifications) ou à celle de la réclamation (avec la consigne d'envoyer `/stop` au bot).
- **Désactivation** : la liaison prend fin avec `/stop` dans Telegram, quand la personne bloque le bot, avec le bouton « Déconnecter » du tableau de bord (vendeur), ou après 180 jours sans activité pour un client.
- **Contenu** : les messages sont protégés contre le transfert et l'enregistrement (`protect_content`). Ils ne contiennent ni adresse, ni téléphone, ni e-mail, ni photo.
- **Jeton du bot** : il n'apparaît dans aucun journal. En cas de fuite, utilisez `/revoke` dans @BotFather, puis remplacez `TELEGRAM_BOT_TOKEN`.

### Journal des notifications

Chaque envoi tenté (e-mail, WhatsApp, Telegram) crée une ligne dans la table `ClaimNotificationLog`. Cette ligne contient le canal, le type, le destinataire, l'état (`SENT` ou `FAILED`) et un code d'erreur court, sans aucune donnée personnelle. Le journal s'affiche sur la fiche de la réclamation, dans la carte **Notifications**.

« Envoyé » veut dire que le service a accepté le message. Telegram ne signale pas la lecture aux bots, et la lecture WhatsApp (webhook Meta) n'est pas encore suivie.

---

## 2. Mise en place

### Variables

Dans `.env.local` en local, et dans les variables du projet en production :

```
TELEGRAM_BOT_TOKEN="<jeton de @BotFather>"
TELEGRAM_BOT_USERNAME="FlowmerceBot"
TELEGRAM_WEBHOOK_SECRET="<32+ caractères A-Za-z0-9_->"
```

Pour générer le secret :

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Si l'une des trois variables manque, Telegram est désactivé. Aucun envoi ne part et aucun bouton ne s'affiche.

### Base de données

Appliquez la migration `20261205120000_telegram_notifications`. Elle est additive : elle crée de nouvelles tables (`TelegramLink`, `TelegramLinkToken`, `ClaimNotificationLog`) et de nouveaux types, sans modifier les tables existantes. Comme les autres tables du projet, ces trois tables ont la sécurité au niveau des lignes (RLS) activée, sans politique : seul le serveur, par Prisma, y accède.

### Webhook

**En production**, déclarez le webhook une fois par domaine :

```
node scripts/telegram-webhook.mjs set https://<domaine>
node scripts/telegram-webhook.mjs info
```

**En local**, sans adresse publique, le script relaie les messages du bot vers l'application locale :

```
npm run dev
node scripts/telegram-webhook.mjs poll
```

`poll` retire d'abord le webhook. Avec un même bot, la production cesse donc de recevoir les « Démarrer » tant que `set` n'a pas été relancé. Si la production est déjà en ligne, utilisez un second bot pour le développement.

En local, les boutons qui ouvrent Flowmerce (Examiner, Tableau de bord) sont retirés : Telegram refuse les adresses `http://localhost`. Le texte des messages reste complet.

---

## 3. Menu interactif

Le menu s'ouvre avec `/menu` ou avec le bouton **🏠 Menu** placé sous chaque notification. Il s'affiche dans la langue de l'application Telegram (arabe, anglais ou français, sinon français), et l'utilisateur peut la changer avec **🌐 Langue**. Les notifications, elles, restent toujours en trois langues.

| Écran | Pour | Contenu |
|---|---|---|
| 📦 Mes retours | Client | Les réclamations reliées depuis le formulaire (5 par page), puis une fiche de suivi : Reçue, En examen, Décision |
| 📥 En attente | Vendeur | Réclamations à traiter, les plus anciennes d'abord, avec leur ancienneté et l'avis de l'IA |
| 📊 Résumé | Vendeur | Aujourd'hui, 7 jours ou 30 jours : réclamations reçues avec l'évolution par rapport à la période précédente, acceptées avec leur taux, refusées, motif n°1, produit le plus retourné |
| 🔍 Recherche | Vendeur | Il suffit d'envoyer un numéro de commande, par exemple `CMD-10482` |
| ⚙️ Réglages | Vendeur | Pause d'1 heure ou jusqu'au lendemain 8 h, résumé du matin, langue |

**Sécurité :**
- Un bouton ne contient qu'un code court, par exemple `vd:<id>:<page>`.
- À chaque appui, le serveur relit les liaisons actives de la conversation et vérifie que la réclamation demandée en fait partie. Le vendeur ne voit que sa boutique, hors refus d'office, et le client que ses propres réclamations.
- La limite de débit est partagée entre messages et boutons : 20 par minute et par conversation.

**« Ouverte » dans le journal :** quand quelqu'un appuie sur **🏠 Menu** sous une notification Telegram, la ligne correspondante passe à « 👆 Ouverte ». Le journal ne garde qu'une empreinte de la conversation (`telegramChatHash`), jamais son identifiant.

**Résumé du matin :**
- Il est envoyé à 9 h, heure d'Alger, par la tâche `/api/cron/telegram-daily-summary` déclarée dans `vercel.json` (8 h UTC) et protégée par `CRON_SECRET`.
- Il couvre les réclamations de la veille et celles qui restent en attente.
- Rien n'est envoyé s'il n'y a rien à signaler, et chaque conversation le reçoit une seule fois par jour, même si la tâche est relancée.
- La pause ne le bloque pas.
- Il se désactive dans **⚙️ Réglages** ou sur **Tableau de bord → Notifications**.

**Mise en place :** `node scripts/telegram-webhook.mjs set https://<domaine>` déclare aussi les appuis sur les boutons (`callback_query`) et le menu des commandes dans chaque langue. En local, `poll` fait les deux.
