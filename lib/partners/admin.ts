// Administration des plateformes partenaires : création, modification,
// statut et rotation du secret. Les secrets bruts ne sont jamais journalisés
// ni audités : ils sont renvoyés une seule fois à l'appelant.

import { z } from 'zod'
import type { PartnerApp } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { generateToken, hashToken } from './crypto'
import { normalizeRedirectUriForRegistration, type RedirectEnv } from './redirect'
import { recordAudit } from './audit'
import { isPublicPlatform } from './public-platform'

export interface PartnerInput {
  name:         string
  logoUrl?:     string
  website?:     string
  redirectUris: string[]
}

export type PartnerFieldErrors = Partial<
  Record<'name' | 'logoUrl' | 'website' | 'redirectUris', string>
>

export class PartnerValidationError extends Error {
  constructor(public readonly fieldErrors: PartnerFieldErrors) {
    super('Données de plateforme invalides')
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])
// Espaces et caractères de contrôle : une adresse enregistrée ne doit en contenir aucun.
const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/

function currentEnv(): RedirectEnv {
  const e = process.env.NODE_ENV
  return e === 'production' || e === 'test' ? e : 'development'
}

function parseUrl(value: string): URL | null {
  try { return new URL(value) } catch { return null }
}

const optionalUrl = (kind: 'website' | 'logo') =>
  z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().trim().max(2048, 'URL trop longue (2048 caractères maximum).').optional(),
    )
    .superRefine((value, ctx) => {
      if (!value) return
      const msg =
        kind === 'logo' ? 'Le logo doit être une URL https valide.' : 'Le site web doit être une URL https valide.'
      const u = parseUrl(value)
      if (!u) {
        ctx.addIssue({ code: 'custom', message: msg })
        return
      }
      // http n'est toléré que pour le site web, sur localhost, hors production.
      const localOk =
        kind === 'website' &&
        u.protocol === 'http:' &&
        LOCAL_HOSTS.has(u.hostname) &&
        process.env.NODE_ENV !== 'production'
      if (u.protocol !== 'https:' && !localOk) ctx.addIssue({ code: 'custom', message: msg })
    })

const partnerSchema = z.object({
  name: z.string().trim().min(1, 'Le nom est requis.').max(120, 'Nom trop long (120 caractères maximum).'),
  website: optionalUrl('website'),
  logoUrl: optionalUrl('logo'),
  redirectUris: z.array(z.string()),
})

export function validatePartnerInput(
  input: unknown,
): { ok: true; data: PartnerInput } | { ok: false; errors: PartnerFieldErrors } {
  const parsed = partnerSchema.safeParse(input)
  const errors: PartnerFieldErrors = {}
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof PartnerFieldErrors
      if (key && !errors[key]) errors[key] = issue.message
    }
  }

  // Adresses de redirection : chaque entrée est vérifiée telle quelle (aucune normalisation).
  const seen = new Set<string>()
  if (parsed.success) {
    for (const raw of parsed.data.redirectUris) {
      if (raw === '') continue
      if (CONTROL_OR_SPACE.test(raw)) {
        errors.redirectUris ??= 'Adresse de redirection invalide : espaces ou caractères de contrôle interdits.'
        continue
      }
      const check = normalizeRedirectUriForRegistration(raw, currentEnv())
      if (!check.ok) {
        errors.redirectUris ??= `Adresse de redirection invalide : ${check.reason}.`
        continue
      }
      seen.add(check.uri)
    }
    if (seen.size === 0) errors.redirectUris ??= 'Au moins une adresse de redirection est requise.'
    if (seen.size > 10) errors.redirectUris ??= '10 adresses de redirection maximum.'
  }

  if (!parsed.success || Object.keys(errors).length > 0) return { ok: false, errors }
  return {
    ok: true,
    data: {
      name: parsed.data.name,
      website: parsed.data.website,
      logoUrl: parsed.data.logoUrl,
      redirectUris: [...seen],
    },
  }
}

function assertValid(input: unknown): PartnerInput {
  const r = validatePartnerInput(input)
  if (!r.ok) throw new PartnerValidationError(r.errors)
  return r.data
}

export async function createPartnerApp(
  input: PartnerInput,
  adminId: string,
): Promise<{ partner: PartnerApp; clientId: string }> {
  const data = assertValid(input)
  const clientId = generateToken('fmc')
  // Aucun secret utilisable à la création : l'admin le génère ensuite depuis la
  // fiche (rotatePartnerSecret). Cette empreinte d'une valeur aléatoire jetée
  // ne correspond à aucun secret.
  const unusable = generateToken('fms')
  const partner = await prisma.partnerApp.create({
    data: {
      name: data.name,
      logoUrl: data.logoUrl ?? null,
      website: data.website ?? null,
      redirectUris: data.redirectUris,
      clientId,
      secretHash: hashToken(unusable),
      status: 'PENDING',
    },
  })
  await recordAudit({ action: 'PARTNER_CREATED', actorType: 'ADMIN', actorId: adminId, partnerAppId: partner.id })
  return { partner, clientId }
}

export async function updatePartnerApp(id: string, input: PartnerInput, adminId: string): Promise<PartnerApp> {
  const data = assertValid(input)
  const partner = await prisma.partnerApp.update({
    where: { id },
    data: {
      name: data.name,
      logoUrl: data.logoUrl ?? null,
      website: data.website ?? null,
      redirectUris: data.redirectUris,
    },
  })
  await recordAudit({ action: 'PARTNER_UPDATED', actorType: 'ADMIN', actorId: adminId, partnerAppId: id })
  return partner
}

export async function setPartnerStatus(
  id: string,
  status: 'APPROVED' | 'SUSPENDED',
  adminId: string,
): Promise<PartnerApp> {
  if (status !== 'APPROVED' && status !== 'SUSPENDED') throw new Error('Statut invalide')
  const partner = await prisma.partnerApp.update({ where: { id }, data: { status } })
  await recordAudit({
    action: status === 'APPROVED' ? 'PARTNER_APPROVED' : 'PARTNER_SUSPENDED',
    actorType: 'ADMIN',
    actorId: adminId,
    partnerAppId: id,
  })
  return partner
}

export type RotateSecretResult =
  | { ok: true; clientId: string; clientSecret: string }
  | { ok: false; code: 'not_found' | 'suspended' | 'public_platform' | 'changed' }

/**
 * Génère (ou remplace) le client_secret d'une connexion. Seule l'empreinte est
 * enregistrée ; le secret brut est renvoyé une seule fois à l'appelant, jamais
 * journalisé ni audité. L'ancien secret cesse de marcher aussitôt ; les liaisons
 * et clés des boutiques déjà connectées ne sont pas touchées.
 *
 * Refusé pour une connexion suspendue et pour une plateforme publique, qui
 * s'identifie sans secret (lib/partners/public-platform.ts).
 */
export async function rotatePartnerSecret(id: string, adminId: string): Promise<RotateSecretResult> {
  const partner = await prisma.partnerApp.findUnique({
    where:  { id },
    select: { clientId: true, status: true, redirectUris: true },
  })
  if (!partner) return { ok: false, code: 'not_found' }
  if (partner.status === 'SUSPENDED') return { ok: false, code: 'suspended' }
  if (isPublicPlatform(partner.redirectUris)) return { ok: false, code: 'public_platform' }

  const clientSecret = generateToken('fms')
  // Conditions relues à l'écriture : une suspension ou un changement d'adresses
  // survenu entre-temps annule la génération.
  const updated = await prisma.partnerApp.updateMany({
    where: { id, status: { not: 'SUSPENDED' }, redirectUris: { equals: partner.redirectUris } },
    data:  { secretHash: hashToken(clientSecret), secretSetAt: new Date() },
  })
  if (updated.count !== 1) return { ok: false, code: 'changed' }

  await recordAudit({ action: 'PARTNER_SECRET_ROTATED', actorType: 'ADMIN', actorId: adminId, partnerAppId: id })
  return { ok: true, clientId: partner.clientId, clientSecret }
}
