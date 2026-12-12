/* eslint-disable no-console */
// scripts/youcan-local/init-env.mjs — crée .env.youcan.local
//
// Usage :
//   node scripts/youcan-local/init-env.mjs
//
// Écrit à la racine du dépôt le fichier d'environnement de l'intégration YouCan
// en local : base PostgreSQL du conteneur flowmerce-youcan-pg, secrets
// aléatoires (dont YOUCAN_APP_SECRET, le secret d'application à recopier dans
// le .env de l'app YouCan), services externes désactivés. Refuse d'écraser un fichier
// existant. Ne lit aucun autre fichier d'environnement et n'affiche aucun
// secret : seulement les noms des variables écrites.
//
// Aucune dépendance npm : ce script marche dans un clone neuf, avant `npm ci`.

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hasParseEnv, parseEnvContent, parseEnvMissingMessage } from './guard.mjs'

export const LOCAL_ENV_FILE = '.env.youcan.local'

export const LOCAL_DB_URL = 'postgresql://flowmerce_local:flowmerce_local@127.0.0.1:5434/flowmerce_youcan'

/**
 * Générateur par défaut : `bytes` octets aléatoires (CSPRNG) en base64url.
 * @param {number} bytes
 * @returns {string}
 */
export function generateSecret(bytes) {
  return randomBytes(bytes).toString('base64url')
}

/**
 * Contenu de .env.youcan.local. Fonction pure : tout l'aléa vient de
 * `randomSecret`, appelé une fois par secret.
 *
 * @param {(bytes: number) => string} randomSecret
 * @returns {string}
 */
export function buildLocalEnvContent(randomSecret) {
  return `# ${LOCAL_ENV_FILE} — Flowmerce × YouCan, environnement local
#
# Fichier local, ignoré par git, jamais en production. Valeurs factices,
# générées pour cette machine par scripts/youcan-local/init-env.mjs.
# Lu uniquement par le lanceur : node scripts/youcan-local/run.mjs <commande>
# (voir docs/guides/youcan-local.md).

# Base PostgreSQL du conteneur flowmerce-youcan-pg (docker-compose.youcan-local.yml)
DATABASE_URL=${LOCAL_DB_URL}
DIRECT_URL=${LOCAL_DB_URL}

# Secrets de session et de tâches planifiées : aléatoires, propres à ce fichier
AUTH_SECRET=${randomSecret(32)}
NEXTAUTH_SECRET=${randomSecret(32)}
CRON_SECRET=${randomSecret(32)}
ML_INTERNAL_SECRET=${randomSecret(32)}

# Secret d'application partagé avec l'app YouCan : elle l'envoie dans l'en-tête
# x-flowmerce-app-secret de /api/v1/integrations/youcan, qui refuse tout appel
# sans lui. La MÊME valeur doit aller dans le .env de l'app YouCan, sous le même
# nom (voir docs/guides/youcan-local.md).
YOUCAN_APP_SECRET=${randomSecret(32)}

# Adresse de l'application locale (le port 3000 est réservé à l'app YouCan)
NEXT_PUBLIC_BASE_URL=http://localhost:3001

# Supabase (stockage des documents) : port 9, rien n'y écoute.
# Tout appel échoue immédiatement, sans sortir de la machine.
SUPABASE_URL=http://127.0.0.1:9
SUPABASE_SERVICE_ROLE_KEY=local-factice-non-utilisee

# Modèle ML : coupé, et adresse sans service (port 9, même principe)
ML_API_URL=http://127.0.0.1:9
ML_ENABLED=false

# E-mail : aucun envoi. Au démarrage, l'application logue email.config_invalid.
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASS=
MAIL_FROM=

# WhatsApp : désactivé
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_BUSINESS_ACCOUNT_ID=

# Telegram : les deux bots désactivés
TELEGRAM_VENDOR_BOT_TOKEN=
TELEGRAM_VENDOR_BOT_USERNAME=
TELEGRAM_VENDOR_WEBHOOK_SECRET=
TELEGRAM_CUSTOMER_BOT_TOKEN=
TELEGRAM_CUSTOMER_BOT_USERNAME=
TELEGRAM_CUSTOMER_WEBHOOK_SECRET=

# Mot de passe du compte vendeur.local@flowmerce.test (scripts/youcan-local/seed.ts)
LOCAL_SEED_VENDOR_PASSWORD=${randomSecret(18)}
`
}

function main() {
  if (!hasParseEnv()) {
    console.error(parseEnvMissingMessage())
    process.exit(1)
  }

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const target = path.join(root, LOCAL_ENV_FILE)

  if (existsSync(target)) {
    console.error(`${LOCAL_ENV_FILE} existe déjà : il n'est pas écrasé.`)
    console.error('Pour le régénérer, supprimez-le puis relancez ce script.')
    process.exit(1)
  }

  const content = buildLocalEnvContent(generateSecret)
  // « wx » : échoue si le fichier est apparu entre-temps.
  writeFileSync(target, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })

  // git check-ignore : 0 = ignoré, 1 = pas ignoré, 128 = pas un dépôt git.
  const ignored = spawnSync('git', ['check-ignore', '-q', LOCAL_ENV_FILE], { cwd: root, stdio: 'ignore' })
  if (ignored.status !== 0) {
    unlinkSync(target)
    if (ignored.status === 1) {
      console.error(`Erreur : git n'ignore pas ${LOCAL_ENV_FILE}. Le fichier a été supprimé.`)
      console.error('Vérifiez que .gitignore contient .env*.local avant de relancer.')
    } else {
      console.error(`Erreur : ce dossier n'est pas un dépôt git (ou git est introuvable) : impossible de vérifier que ${LOCAL_ENV_FILE} est ignoré. Le fichier a été supprimé.`)
    }
    process.exit(1)
  }

  console.log(`Fichier créé : ${LOCAL_ENV_FILE} (ignoré par git)`)
  console.log('Variables :')
  for (const name of Object.keys(parseEnvContent(content))) console.log(`  ${name}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
