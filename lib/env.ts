import { z } from 'zod'

const optionalNonEmpty = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().min(1).optional(),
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
  // Compte WhatsApp Business : lecture des modèles, inutile pour l'envoi.
  WHATSAPP_BUSINESS_ACCOUNT_ID: optionalNonEmpty,

  // Telegram (lib/telegram). Facultatives : sans les trois, aucune
  // notification Telegram ne part et les boutons « Suivre sur Telegram »
  // ne s'affichent pas.
  TELEGRAM_BOT_TOKEN:      optionalNonEmpty,
  // Identifiant du bot, sans « @ » (liens t.me/<identifiant>?start=…).
  TELEGRAM_BOT_USERNAME:   z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim().replace(/^@/, '') : undefined),
    z.string().regex(/^[A-Za-z0-9_]{5,32}$/, 'TELEGRAM_BOT_USERNAME: identifiant de bot invalide').optional(),
  ),
  // Secret envoyé par Telegram à chaque appel du webhook (en-tête
  // X-Telegram-Bot-Api-Secret-Token) : 32 à 256 caractères A-Z a-z 0-9 _ -.
  TELEGRAM_WEBHOOK_SECRET: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined),
    z.string().regex(/^[A-Za-z0-9_-]{32,256}$/, 'TELEGRAM_WEBHOOK_SECRET: 32 à 256 caractères A-Z a-z 0-9 _ -').optional(),
  ),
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
