// Tickets de connexion à usage unique : la plateforme partenaire ouvre
// Flowmerce pour le vendeur lié, sans mot de passe.

import type { ApiKey, PartnerLink, Role, VendorStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { env } from '@/lib/env'
import { log } from '@/lib/logger'
import { generateToken, hashToken } from './crypto'
import { recordAudit } from './audit'

export const LOGIN_TICKET_TTL_MS = 60_000

export type LoginTicketRejection = 'invalid' | 'expired' | 'used' | 'revoked'

export type ConsumeLoginTicketResult =
  | {
      ok: true
      user: {
        id: string; email: string; name: string; role: Role; vendorId: string; vendorStatus: VendorStatus
        passwordChangedAt: Date | null
      }
      partnerAppId: string
      linkId: string
    }
  | { ok: false; reason: LoginTicketRejection }

export async function createLoginTicket(
  ctx: { apiKey: Pick<ApiKey, 'id'>; link: Pick<PartnerLink, 'id' | 'partnerAppId' | 'vendorId'> },
  ip: string | null,
): Promise<{ url: string; expiresIn: 60 }> {
  const ticket = generateToken('fmt')
  const created = await prisma.partnerLoginTicket.create({
    data: {
      ticketHash: hashToken(ticket),
      apiKeyId:   ctx.apiKey.id,
      linkId:     ctx.link.id,
      expiresAt:  new Date(Date.now() + LOGIN_TICKET_TTL_MS),
    },
  })

  await recordAudit({
    action:       'LOGIN_TICKET_CREATED',
    actorType:    'PARTNER',
    actorId:      ctx.link.partnerAppId,
    partnerAppId: ctx.link.partnerAppId,
    vendorId:     ctx.link.vendorId,
    linkId:       ctx.link.id,
    ip,
    metadata:     { passId: created.id },
  })

  // new URL : une base terminée par « / » ne produit pas de « // ».
  const url = new URL('/connect/entree', env.NEXT_PUBLIC_BASE_URL)
  url.searchParams.set('ticket', ticket)

  return { url: url.toString(), expiresIn: 60 }
}

export async function consumeLoginTicket(rawTicket: string): Promise<ConsumeLoginTicketResult> {
  const ticket = await prisma.partnerLoginTicket.findUnique({
    where:   { ticketHash: hashToken(rawTicket) },
    include: { link: { include: { partnerApp: true } } },
  })
  // Ticket inconnu : rien à rattacher (ni partenaire ni vendeur), pas d'audit.
  if (!ticket) {
    log.warn('partners.login_ticket.unknown')
    return { ok: false, reason: 'invalid' }
  }

  const reject = async (reason: LoginTicketRejection): Promise<ConsumeLoginTicketResult> => {
    log.warn('partners.login_ticket.rejected', { passId: ticket.id, linkId: ticket.linkId, reason })
    await recordAudit({
      action:       'LOGIN_TICKET_REJECTED',
      actorType:    'SYSTEM',
      partnerAppId: ticket.link.partnerAppId,
      vendorId:     ticket.link.vendorId,
      linkId:       ticket.linkId,
      metadata:     { passId: ticket.id, reason },
    })
    return { ok: false, reason }
  }

  const now = new Date()
  if (ticket.usedAt) return reject('used')
  if (ticket.expiresAt.getTime() <= now.getTime()) return reject('expired')

  // Consommation conditionnelle : une seule ouverture gagne.
  const consumed = await prisma.partnerLoginTicket.updateMany({
    where: { id: ticket.id, usedAt: null, expiresAt: { gt: now } },
    data:  { usedAt: now },
  })
  if (consumed.count !== 1) return reject('used')

  // Contrôles APRÈS consommation, sur un état relu : un refus laisse le ticket brûlé.
  const [apiKey, link] = await Promise.all([
    prisma.apiKey.findUnique({ where: { id: ticket.apiKeyId } }),
    prisma.partnerLink.findUnique({
      where:   { id: ticket.linkId },
      include: { partnerApp: true, vendor: { include: { user: true } } },
    }),
  ])
  if (
    !apiKey || !apiKey.isActive
    || !link || link.status !== 'ACTIVE' || link.apiKeyId !== ticket.apiKeyId
    || link.partnerApp.status !== 'APPROVED'
    || link.vendor.user.role === 'ADMIN'
  ) {
    return reject('revoked')
  }

  await prisma.partnerLink.update({ where: { id: link.id }, data: { lastUsedAt: now } })

  const { vendor } = link
  await recordAudit({
    action:       'LOGIN_TICKET_USED',
    actorType:    'VENDOR',
    actorId:      vendor.user.id,
    partnerAppId: link.partnerAppId,
    vendorId:     vendor.id,
    linkId:       link.id,
    metadata:     { passId: ticket.id },
  })

  return {
    ok: true,
    user: {
      id:           vendor.user.id,
      email:        vendor.user.email,
      name:         vendor.user.name,
      role:         vendor.user.role,
      vendorId:     vendor.id,
      vendorStatus: vendor.status,
      passwordChangedAt: vendor.user.passwordChangedAt,
    },
    partnerAppId: link.partnerAppId,
    linkId:       link.id,
  }
}
