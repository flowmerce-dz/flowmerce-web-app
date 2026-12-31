// lib/services/refusal-purge.ts — Flowmerce
//
// Suppression des refus à la livraison qui ne comptent plus pour aucune boutique
// (lib/refusal-rules.ts). Appelée chaque jour par /api/cron/delivery-polling. Le
// score les ignore déjà : un passage manqué ne change aucun résultat.

import { prisma } from '@/lib/prisma'
import { log } from '@/lib/logger'
import { findLinkedContacts, type StoredRefusal } from '@/lib/customer-lookup'
import { findExpiredRefusals } from '@/lib/refusal-rules'
import { customerIdentities, resolveCustomers } from '@/lib/services/product-issues'

const BATCH_SIZE = 500
/** Contacts reliés de proche en proche ; au-delà, le lot est laissé en place. */
const MAX_LINK_ROUNDS = 20
const DAY_MS = 24 * 60 * 60 * 1000

type Contact = Pick<StoredRefusal, 'customerEmail' | 'customerPhone'>

const identitiesOf = (c: Contact) => customerIdentities(c.customerEmail, c.customerPhone)

/**
 * Clients entiers de ces refus. Deux refus sont du même client s'ils partagent un
 * e-mail ou un téléphone, directement ou par un dossier ou une réclamation :
 * c'est ainsi qu'une boutique peut les lire ensemble. `null` : trop de liens.
 */
async function loadCustomers(seed: readonly StoredRefusal[]): Promise<StoredRefusal[][] | null> {
  const refusals = new Map(seed.map((r) => [r.id, r]))
  const links: Contact[] = []
  const seen = new Set<string>()
  let pending: Contact[] = [...seed]

  for (let round = 0; pending.length > 0; round++) {
    if (round === MAX_LINK_ROUNDS) return null
    pending.flatMap(identitiesOf).forEach((id) => seen.add(id))
    const found = await findLinkedContacts(pending)
    found.refusals.forEach((r) => refusals.set(r.id, r))
    links.push(...found.links)
    pending = [...found.refusals, ...found.links].filter((c) => identitiesOf(c).some((id) => !seen.has(id)))
  }

  const customerOf = resolveCustomers([
    ...[...refusals.values()].map((r) => ({ claimId: r.id, identities: identitiesOf(r) })),
    ...links.map((c, i) => ({ claimId: `link:${i}`, identities: identitiesOf(c) })),
  ])
  const customers = new Map<string, StoredRefusal[]>()
  for (const refusal of refusals.values()) {
    const key = customerOf.ofClaim(refusal.id)
    customers.set(key, [...(customers.get(key) ?? []), refusal])
  }
  return [...customers.values()]
}

/** Nombre de refus supprimés. Une erreur de base est propagée. */
export async function purgeExpiredRefusals(now: Date = new Date()): Promise<number> {
  let deleted = 0
  let after   = ''

  for (;;) {
    // Un refus de moins de 12 mois compte toujours : seuls les plus anciens sont relus.
    const batch = await prisma.refusalReport.findMany({
      where:   { id: { gt: after }, createdAt: { lt: new Date(now.getTime() - 365 * DAY_MS) } },
      orderBy: { id: 'asc' },
      take:    BATCH_SIZE,
      select:  {
        id: true, vendorId: true, reasonCode: true, sharingConsent: true, createdAt: true,
        customerEmail: true, customerPhone: true,
      },
    })
    if (batch.length === 0) return deleted
    after = batch[batch.length - 1].id

    const customers = await loadCustomers(batch)
    if (!customers) log.warn('refusals.purge_batch_skipped', { refusals: batch.length })
    const ids = (customers ?? []).flatMap((refusals) => findExpiredRefusals(refusals, now)).map((r) => r.id)
    if (ids.length > 0) {
      deleted += (await prisma.refusalReport.deleteMany({ where: { id: { in: ids } } })).count
    }
  }
}
