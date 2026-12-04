#!/usr/bin/env node
// scripts/telegram-webhook.mjs — déclaration des webhooks des deux bots Telegram.
//
// <bot> : `vendor` (bot marchand) ou `customer` (bot client).
//
//   node scripts/telegram-webhook.mjs <bot> info
//       État du webhook chez Telegram (adresse, messages en attente, dernière erreur).
//   node scripts/telegram-webhook.mjs <bot> set https://<domaine>
//       Déclare https://<domaine>/api/telegram/<bot>/webhook avec le secret du bot.
//   node scripts/telegram-webhook.mjs <bot> delete
//       Retire le webhook.
//   node scripts/telegram-webhook.mjs <bot> commands
//       Menu des commandes (/menu, /stop) dans la langue de chaque utilisateur
//       (arabe, anglais, français). Aussi fait par « set ».
//   node scripts/telegram-webhook.mjs <bot> poll [http://localhost:3000]
//       Développement local, sans adresse publique : retire le webhook, lit les
//       messages du bot et les transmet à l'application locale. Ctrl+C pour arrêter.
//       ⚠ Ne pas lancer avec un bot de production : il cesserait de recevoir
//       les messages jusqu'au prochain « set ».
//
// Variables lues dans .env.local, puis .env :
//   TELEGRAM_VENDOR_BOT_TOKEN,   TELEGRAM_VENDOR_WEBHOOK_SECRET
//   TELEGRAM_CUSTOMER_BOT_TOKEN, TELEGRAM_CUSTOMER_WEBHOOK_SECRET
// Le jeton du bot n'est jamais affiché.

import dotenv from 'dotenv'

dotenv.config({ path: '.env.local', quiet: true })
dotenv.config({ path: '.env', quiet: true })

const BOTS = { vendor: 'VENDOR', customer: 'CUSTOMER' }
const USAGE =
  'Usage : node scripts/telegram-webhook.mjs <vendor | customer> ' +
  '<info | set https://<domaine> | delete | commands | poll [http://localhost:3000]>'

const [bot, command, arg] = process.argv.slice(2)
if (!BOTS[bot]) {
  console.error(USAGE)
  process.exit(1)
}

const TOKEN_VAR  = `TELEGRAM_${BOTS[bot]}_BOT_TOKEN`
const SECRET_VAR = `TELEGRAM_${BOTS[bot]}_WEBHOOK_SECRET`
const TOKEN  = process.env[TOKEN_VAR]?.trim()
const SECRET = process.env[SECRET_VAR]?.trim()
const WEBHOOK_PATH = `/api/telegram/${bot}/webhook`
// callback_query : appuis sur les boutons du menu (phase 2).
const ALLOWED_UPDATES = ['message', 'callback_query', 'my_chat_member']

// Menu des commandes, traduit par Telegram selon la langue de l'application.
const COMMANDS = {
  default: [
    { command: 'menu', description: 'القائمة · Menu' },
    { command: 'stop', description: 'إيقاف الإشعارات · Stop · Arrêter' },
  ],
  ar: [
    { command: 'menu', description: 'القائمة' },
    { command: 'stop', description: 'إيقاف الإشعارات' },
  ],
  en: [
    { command: 'menu', description: 'Menu' },
    { command: 'stop', description: 'Stop notifications' },
  ],
  fr: [
    { command: 'menu', description: 'Menu' },
    { command: 'stop', description: 'Arrêter les notifications' },
  ],
}

if (!TOKEN || !SECRET) {
  console.error(`${TOKEN_VAR} et ${SECRET_VAR} sont requis (.env.local).`)
  process.exit(1)
}

async function api(method, body = {}) {
  let res
  try {
    res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
      signal:  AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 10_000),
    })
  } catch (err) {
    // Le message d'une erreur réseau peut citer l'adresse, donc le jeton.
    throw new Error(`Telegram injoignable (${err?.name ?? 'erreur réseau'})`)
  }
  const data = await res.json().catch(() => null)
  if (!data?.ok) throw new Error(`Telegram a refusé ${method} : ${data?.description ?? res.status}`)
  return data.result
}

async function info() {
  const me = await api('getMe')
  const wh = await api('getWebhookInfo')
  console.log(`Bot             @${me.username}`)
  console.log(`Webhook         ${wh.url || '(aucun)'}`)
  console.log(`En attente      ${wh.pending_update_count}`)
  if (wh.last_error_message) {
    console.log(`Dernière erreur ${wh.last_error_message} (${new Date(wh.last_error_date * 1000).toISOString()})`)
  }
}

async function commands() {
  for (const [lang, list] of Object.entries(COMMANDS)) {
    await api('setMyCommands', {
      commands: list,
      scope:    { type: 'all_private_chats' },
      ...(lang === 'default' ? {} : { language_code: lang }),
    })
  }
  console.log('Menu des commandes mis à jour (défaut, ar, en, fr).')
}

async function set(base) {
  if (!base) throw new Error(`Adresse manquante : node scripts/telegram-webhook.mjs ${bot} set https://<domaine>`)
  const url = new URL(WEBHOOK_PATH, base)
  if (url.protocol !== 'https:') throw new Error('Telegram exige une adresse en https://')
  await api('setWebhook', {
    url:             url.toString(),
    secret_token:    SECRET,
    allowed_updates: ALLOWED_UPDATES,
    max_connections: 10,
  })
  console.log(`Webhook déclaré : ${url}`)
  await commands()
  await info()
}

async function poll(local = 'http://localhost:3000') {
  const target = new URL(WEBHOOK_PATH, local).toString()
  await api('deleteWebhook')
  await commands()
  console.log(`Webhook retiré. Transmission des messages vers ${target} (Ctrl+C pour arrêter).`)

  let offset = 0
  for (;;) {
    let updates = []
    try {
      updates = await api('getUpdates', { offset, timeout: 30, allowed_updates: ALLOWED_UPDATES })
    } catch (err) {
      console.error(err.message)
      await new Promise((r) => setTimeout(r, 3000))
      continue
    }
    for (const update of updates) {
      offset = update.update_id + 1
      try {
        const res = await fetch(target, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': SECRET },
          body:    JSON.stringify(update),
        })
        const kind = update.message
          ? (update.message.text?.startsWith('/') ? update.message.text.split(/\s+/)[0] : 'message')
          : update.callback_query ? `bouton ${update.callback_query.data ?? ''}` : Object.keys(update)[1]
        console.log(`${new Date().toISOString()}  ${kind}  → ${res.status}`)
      } catch {
        console.error('Application locale injoignable : est-elle démarrée (npm run dev) ?')
      }
    }
  }
}

const actions = { info, set, commands, delete: async () => { await api('deleteWebhook'); console.log('Webhook retiré.') }, poll }

if (!actions[command]) {
  console.error(USAGE)
  process.exit(1)
}

actions[command](arg).catch((err) => {
  console.error(err.message)
  process.exit(1)
})
