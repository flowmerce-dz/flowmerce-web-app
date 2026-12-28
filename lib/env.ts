import { z } from 'zod'

const optionalNonEmpty = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().min(1).optional(),
)

// Identifiant d'un bot Telegram, sans « @ » (liens t.me/<identifiant>?start=…).
const telegramBotUsername = (name: string) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim().replace(/^@/, '') : undefined),
  z.string().regex(/^[A-Za-z0-9_]{5,32}$/, `${name}: identifiant de bot invalide`).optional(),
)

// Secret envoyé par Telegram à chaque appel du webhook (en-tête
// X-Telegram-Bot-Api-Secret-Token) : 32 à 256 caractères A-Z a-z 0-9 _ -.
const telegramWebhookSecret = (name: string) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined),
  z.string().regex(/^[A-Za-z0-9_-]{32,256}$/, `${name}: 32 à 256 caractères A-Z a-z 0-9 _ -`).optional(),
)

// Clé AES-256 en base64 : doit décoder vers exactement 32 octets.
const aes256KeyBase64 = (name: string) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined),
  z.string()
    .refine(
      (v) => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && Buffer.from(v, 'base64').length === 32,
      `${name}: 32 octets encodés en base64 attendus (openssl rand -base64 32)`,
    )
    .optional(),
)

const ServerSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  DATABASE_URL: z.string().url(),
  DIRECT_URL: z.string().url(),

  NEXTAUTH_SECRET: z
    .string()
    .min(32, "NEXTAUTH_SECRET must be at least 32 characters"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),

  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1, "SUPABASE_SERVICE_ROLE_KEY is required"),
  CRON_SECRET: z.string().min(32, "CRON_SECRET must be at least 32 characters"),

  ML_API_URL: z.string().url(),
  ML_INTERNAL_SECRET: z
    .string()
    .min(8, "ML_INTERNAL_SECRET must be at least 8 characters"),
  // Interrupteur du modèle ML. Tant qu'il ne vaut pas "true", aucune
  // réclamation n'est envoyée au service de prédiction : le marchand valide
  // tout manuellement.
  ML_ENABLED: z.enum(["true", "false"]).default("false"),

  // WhatsApp Cloud API (lib/whatsapp/client.ts). Facultatives : sans elles,
  // aucune notification WhatsApp ne part, et l'e-mail reste seul. Une valeur
  // vide vaut absence : elle ne doit jamais empêcher l'application de démarrer.
  WHATSAPP_PHONE_NUMBER_ID:     optionalNonEmpty,
  WHATSAPP_ACCESS_TOKEN:        optionalNonEmpty,
  // "true" quand le modèle decision_reclamation approuvé chez Meta a un bouton
  // à adresse variable (…/mes-retours/lien/{{1}}). Absente ou "false" : aucun
  // paramètre de bouton envoyé (sinon Meta refuse le message).
  WHATSAPP_DECISION_LINK_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined),
    z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  ),
  // Compte WhatsApp Business : lecture des modèles, inutile pour l'envoi.
  WHATSAPP_BUSINESS_ACCOUNT_ID: optionalNonEmpty,

  // Telegram (lib/telegram) : deux bots distincts, chacun facultatif et activé
  // seulement avec ses trois variables.
  //   · bot marchand : nouvelles réclamations, menu, résumé du matin
  //     (sans lui : pas de connexion Telegram dans le tableau de bord) ;
  //   · bot client   : décision de la réclamation
  //     (sans lui : pas de bouton « Suivre sur Telegram » après la soumission).
  TELEGRAM_VENDOR_BOT_TOKEN:        optionalNonEmpty,
  TELEGRAM_VENDOR_BOT_USERNAME:     telegramBotUsername('TELEGRAM_VENDOR_BOT_USERNAME'),
  TELEGRAM_VENDOR_WEBHOOK_SECRET:   telegramWebhookSecret('TELEGRAM_VENDOR_WEBHOOK_SECRET'),
  TELEGRAM_CUSTOMER_BOT_TOKEN:      optionalNonEmpty,
  TELEGRAM_CUSTOMER_BOT_USERNAME:   telegramBotUsername('TELEGRAM_CUSTOMER_BOT_USERNAME'),
  TELEGRAM_CUSTOMER_WEBHOOK_SECRET: telegramWebhookSecret('TELEGRAM_CUSTOMER_WEBHOOK_SECRET'),

  // Chiffrement des identifiants d'intégrations tierces (sociétés de
  // livraison), lib/crypto/encryption.ts. Une valeur mal formée empêche le
  // démarrage. Une valeur absente laisse démarrer l'application, mais tout
  // chiffrement ou déchiffrement lève une erreur explicite : aucune valeur par
  // défaut.
  INTEGRATION_ENCRYPTION_KEY: aes256KeyBase64('INTEGRATION_ENCRYPTION_KEY'),

  // Plateformes partenaires : date ISO (YYYY-MM-DD) jusqu'à laquelle la
  // connexion est gratuite. Le format est vérifié dans getFreeUntil(), pas ici.
  FREE_UNTIL:                   optionalNonEmpty,
});

const ClientSchema = z.object({
  NEXT_PUBLIC_BASE_URL: z.string().url(),
})

type ServerEnv = z.infer<typeof ServerSchema>
type ClientEnv = z.infer<typeof ClientSchema>
export type Env  = ServerEnv & ClientEnv

const isServer = typeof window === 'undefined'

function formatIssues(err: z.ZodError): string {
  return err.issues
    .map((i) => `  • ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n')
}

const rawClient = {
  NEXT_PUBLIC_BASE_URL: process.env.NEXT_PUBLIC_BASE_URL,
}
const clientParsed = ClientSchema.safeParse(rawClient)
if (!clientParsed.success) {
  throw new Error(
    `[env] Invalid public environment variables:\n${formatIssues(clientParsed.error)}`,
  )
}

let serverData: ServerEnv | null = null
if (isServer) {
  const r = ServerSchema.safeParse(process.env)
  if (!r.success) {
    throw new Error(
      `[env] Invalid server environment variables — refusing to boot:\n${formatIssues(r.error)}`,
    )
  }
  serverData = r.data
}

const merged = { ...(serverData ?? {}), ...clientParsed.data } as Env

export const env = new Proxy(merged, {
  get(target, prop: string) {
    if (!isServer && !prop.startsWith('NEXT_PUBLIC_')) {
      throw new Error(
        `[env] Server-only variable "${prop}" cannot be accessed from the client bundle.`,
      )
    }
    return target[prop as keyof Env]
  },
}) as Env
