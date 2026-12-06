// lib/delivery/zr-express/adapter.ts — Flowmerce
//
// ZR Express dans le contrat commun des transporteurs. Serveur uniquement.

import { z } from 'zod'
import { maskSecret, type DeliveryProviderAdapter } from '@/lib/delivery/types'
import { verifyCredentials } from './client'

export const ZrExpressCredentialsSchema = z.object({
  secretKey: z.string().trim().min(1, 'Renseignez la Secret Key.').max(1024, 'Secret Key trop longue.'),
  tenantId:  z.string().trim().min(1, 'Renseignez le Tenant ID.').max(128, 'Tenant ID trop long.'),
})

export type ZrExpressCredentials = z.infer<typeof ZrExpressCredentialsSchema>

const MESSAGES = {
  invalid_key:     'Clé API invalide ou expirée',
  tenant_mismatch: 'Tenant ID ne correspond pas à cette clé',
  unreachable:     'ZR Express injoignable, réessayez',
  rate_limited:    'Trop de requêtes vers ZR Express. Réessayez dans une minute.',
  unexpected:      'Réponse inattendue de ZR Express. Réessayez.',
} as const

export const zrExpressAdapter: DeliveryProviderAdapter<ZrExpressCredentials> = {
  credentialsSchema: ZrExpressCredentialsSchema,

  async verify({ secretKey, tenantId }) {
    const res = await verifyCredentials(secretKey, tenantId)
    if (res.ok) return res
    return { ok: false, reason: res.reason, message: MESSAGES[res.reason] }
  },

  display({ secretKey, tenantId }) {
    return [
      { label: 'Tenant ID',  value: tenantId },
      { label: 'Secret Key', value: maskSecret(secretKey) },
    ]
  },
}
