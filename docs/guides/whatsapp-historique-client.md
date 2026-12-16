# WhatsApp et l'historique des retours client

Ce guide couvre deux choses :

1. le bouton « Détails » de la notification de décision, qui ouvre la page **Mes retours** ;
2. une éventuelle connexion à **Mes retours** par code WhatsApp, à la place de l'e-mail.

La page `/mes-retours` fonctionne dès le déploiement avec un code reçu par e-mail, une fois la migration `20261205140000_customer_history` appliquée. Cette migration est additive : elle crée trois tables (`CustomerAccessCode`, `CustomerHistoryLink`, `CustomerSession`) avec la sécurité au niveau des lignes (RLS) activée, sans politique, et ne modifie aucune table existante. Le formulaire de retour propose le lien « Suivre mes retours » sur son écran de confirmation. Les étapes ci-dessous ne concernent que WhatsApp.

---

## 1. Bouton « Détails » de la décision (client)

### Fonctionnement

Quand le vendeur tranche une réclamation, Flowmerce envoie le modèle `decision_reclamation` au client. Si l'option est active, Flowmerce :

1. crée un lien personnel `fmh_…`, propre au numéro du client. Seule son empreinte SHA-256 est gardée en base (table `CustomerHistoryLink`) ;
2. ajoute ce jeton comme valeur variable du bouton URL du modèle ;
3. quand le client touche le bouton, `GET /mes-retours/lien/<jeton>` vérifie le lien, ouvre une session de **10 minutes** (cookie `fm_customer_session`, HttpOnly, limité à `/mes-retours`), puis redirige vers `/mes-retours`.

Le lien **n'expire pas** : le client peut rouvrir le message plus tard, chaque ouverture donne une nouvelle session de 10 minutes. Le client voit tous ses retours, dans toutes les boutiques, avec les décisions et le message du vendeur. Il **ne voit pas** son score de fraude ni les données internes.

Pour révoquer un lien (numéro réattribué, demande du client), remplissez `revokedAt` dans `CustomerHistoryLink`. Le lien est refusé dès lors ; une session déjà ouverte avec lui s'arrête d'elle-même dans les 10 minutes au plus.

### Étape A — Modifier le modèle chez Meta

Dans **WhatsApp Manager → Gestion des comptes → Modèles de message**, ouvrez `decision_reclamation` (langue `fr`), puis :

1. **Boutons → Ajouter un bouton → Consulter le site web** (« Visit website ») ;
2. libellé : `Détails`. Vous pouvez reprendre le libellé dans les trois langues, comme le corps du message, dans la limite de 25 caractères ;
3. type d'URL : **Dynamique** ;
4. URL : `https://<votre-domaine>/mes-retours/lien/{{1}}`, par exemple `https://app.flowmerce.com/mes-retours/lien/{{1}}` ;
5. exemple demandé par Meta : `fmh_exemple123`. Meta exige un exemple, pas un vrai jeton ;
6. soumettez. Le modèle repasse en **révision**, ce qui prend en général de quelques minutes à 24 h.

À respecter :

- **Ne changez ni le corps ni l'ordre des 9 variables.** `lib/whatsapp/claim-templates.ts` en dépend : un écart fait refuser chaque envoi.
- Le domaine doit être celui de production, en `https`.
- Un seul bouton URL dynamique : Flowmerce remplit le bouton d'index `0`.

### Étape B — Activer l'option

Activez l'option **seulement quand le modèle modifié est approuvé.** Si elle est active alors que le modèle n'a pas de bouton, Meta refuse le message (erreur de paramètres).

- **Production (Vercel)** : *Settings → Environment Variables*, ajoutez `WHATSAPP_DECISION_LINK_ENABLED` = `true` (environnement Production), puis redéployez.
- **Local** : ajoutez `WHATSAPP_DECISION_LINK_ENABLED="true"` dans `.env.local`, puis redémarrez `npm run dev`.

Pour revenir en arrière, passez la variable à `false`. Les messages partent alors sans bouton. Si vous l'avez aussi retiré du modèle chez Meta, tout reste cohérent.

Si le lien ne peut pas être créé (base indisponible), le message WhatsApp n'est **pas** envoyé, plutôt qu'envoyé avec un bouton cassé. L'e-mail de décision part quand même. Le journal indique `notification.decision_link_unavailable`.

### Étape C — Vérifier

1. Sur un numéro de test, faites trancher une réclamation (accepter ou refuser).
2. Le message reçu doit afficher le bouton **Détails** ; touchez-le.
3. Vous arrivez sur **Mes retours**, déjà connecté, avec la mention « Session valable jusqu'à … ».
4. Rouvrez le même message après 10 minutes : le bouton fonctionne toujours et ouvre une nouvelle session.
5. Un lien modifié à la main doit mener à `/mes-retours?lien=invalide`, qui affiche le formulaire e-mail avec un message d'erreur.

---

## 2. Plus tard : un code de connexion par WhatsApp

Aujourd'hui, un client qui arrive sans le bouton reçoit un code par **e-mail**. On peut ajouter l'envoi du code par WhatsApp, pour les clients sans e-mail ou qui préfèrent WhatsApp.

### Côté Meta

- Créez un modèle de catégorie **Authentification** (« Authentication »), par exemple `code_mes_retours`, en arabe, anglais et français.
- Meta impose le texte (« *{{1}} est votre code de vérification.* ») et propose un bouton **Copier le code** (« Copy code »). Ajoutez la mention de sécurité et une durée de validité de **10 minutes**.
- **Coût** : chaque code envoyé est un message facturé au tarif *Authentication* du pays du destinataire. Pour l'Algérie, consultez la grille tarifaire de Meta : https://developers.facebook.com/docs/whatsapp/pricing. C'est la raison principale pour laquelle l'e-mail reste le canal par défaut.

### Côté code (estimation : une journée avec les tests)

- **Formulaire** (`app/mes-retours/AccessForm.tsx`) : un choix « E-mail / WhatsApp » et un champ numéro.
- **Logique** (`lib/customer-history.ts`) : les sessions et l'historique gèrent déjà un contact `phone` (c'est ce qu'utilise le lien WhatsApp). `requestCustomerCode` et `verifyCustomerCode`, eux, ne prennent qu'un e-mail. Il faut :
  - les généraliser à un contact `{ contactType, contact }`, avec une normalisation du numéro identique à celle de `createHistoryLink` ;
  - des compteurs propres au numéro, au même plafond que l'e-mail (3 envois par 15 minutes, 10 vérifications par heure) ;
  - la même réponse que le numéro ait des retours ou non, et aucun message envoyé s'il n'en a pas.
- **Envoi** : `sendWhatsAppTemplate` avec le modèle d'authentification. Le code va dans le corps **et** dans le paramètre du bouton « Copier le code » (composant `button`, `sub_type: "url"`, index `0`).
- **Option** : une variable `WHATSAPP_CUSTOMER_CODE_ENABLED`, sur le même principe que `WHATSAPP_DECISION_LINK_ENABLED`, activée seulement après l'approbation du modèle.
- **Tests** : non-énumération, plafonds, code expiré ou erroné, normalisation `0XXXXXXXXX` / `+213XXXXXXXXX` / `213XXXXXXXXX`.

---

## Résumé des réglages

| Élément | Où | Valeur |
|---|---|---|
| Bouton de `decision_reclamation` | WhatsApp Manager | URL dynamique `https://<domaine>/mes-retours/lien/{{1}}` |
| Activation du lien client | Vercel / `.env.local` | `WHATSAPP_DECISION_LINK_ENABLED=true`, **après** approbation |
| Durée d'une session client | code (`CUSTOMER_SESSION_TTL_MS`) | 10 minutes |
| Durée du lien WhatsApp | — | illimitée, révocable par `revokedAt` |
