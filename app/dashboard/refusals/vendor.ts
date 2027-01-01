// Boutique de la page « Clients signalés » et de ses actions : toujours lue
// depuis la session, et approuvée, comme l'exige l'API pour une clé.

import { getSessionServer } from '@/lib/getSession'
import { prisma } from '@/lib/prisma'
import { checkVendorAccess } from '@/lib/vendorGuard'

/** `null` : pas de boutique approuvée. Redirige sans session ou si le compte est bloqué. */
export async function approvedVendorId(): Promise<string | null> {
  await checkVendorAccess()
  const session = await getSessionServer()
  if (!session?.user?.id) return null

  const vendor = await prisma.vendor.findUnique({
    where:  { userId: session.user.id },
    select: { id: true, status: true },
  })
  return vendor?.status === 'APPROVED' ? vendor.id : null
}
