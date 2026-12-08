// Journal d'audit des plateformes partenaires. Ne lève jamais.

import type { PartnerAuditAction, PartnerActorType, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'

const SENSITIVE_KEY = /secret|token|code|ticket|key|password/i

export interface AuditEvent {
  action:        PartnerAuditAction
  actorType:     PartnerActorType
  actorId?:      string
  partnerAppId?: string
  vendorId?:     string
  linkId?:       string
  ip?:           string | null
  metadata?:     Record<string, unknown>
}

export async function recordAudit(e: AuditEvent): Promise<void> {
  try {
    const metadata = e.metadata
      ? Object.fromEntries(Object.entries(e.metadata).filter(([k]) => !SENSITIVE_KEY.test(k)))
      : undefined
    await prisma.partnerAuditEvent.create({
      data: {
        action:       e.action,
        actorType:    e.actorType,
        actorId:      e.actorId,
        partnerAppId: e.partnerAppId,
        vendorId:     e.vendorId,
        linkId:       e.linkId,
        ip:           e.ip ?? undefined,
        metadata:     metadata as Prisma.InputJsonValue | undefined,
      },
    })
  } catch (err) {
    log.error('partners.audit_error', { action: e.action, err: String(err) })
  }
}
