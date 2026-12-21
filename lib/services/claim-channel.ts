// lib/services/claim-channel.ts — Flowmerce
//
// Canal d'arrivée d'une réclamation, pour le panneau super-admin
// (/admin/claims) : par quel partenaire (YouCan, Shopify…) ou par l'API du
// vendeur elle est entrée dans Flowmerce. Le tableau de bord du vendeur ne
// l'affiche pas.
//
// Aucune colonne dédiée : le canal se déduit de la clé API de la réclamation.
// `Claim.apiKeyId` est renseigné sur les deux usages du canal de soumission
// (lib/services/return-submission.ts) : clé de la plateforme pour le
// formulaire embarqué, clé de la session de retour pour la page hébergée.
//
// Chaque canal a une clé stable, qui sert au filtre, et un libellé, qui sert
// à l'affichage :
//
//   · clé d'une application partenaire → `partner:<partnerAppId>`, libellé :
//     nom du partenaire (PartnerApp.name), tel qu'enregistré ;
//   · clé API ordinaire du vendeur     → `api`, libellé « API » ;
//   · réclamation sans clé, ou clé
//     introuvable                      → `unknown`, libellé « Inconnu ».
//
// Le nom d'un partenaire est libre et non unique : un partenaire appelé
// « API », deux partenaires homonymes ou un partenaire renommé restent des
// canaux distincts et stables, puisque le filtre ne lit que la clé.
//
// L'état de la clé n'entre pas en compte : une clé de partenaire désactivée
// (reconnexion, révocation) désigne toujours le partenaire qui a amené la
// réclamation.
//
// `Claim.apiKeyId` n'est pas une relation Prisma : les clés sont lues en une
// seule requête groupée pour toute la liste (pas de N+1).

import { prisma } from '@/lib/prisma'

export interface ClaimChannel {
  /** Identifiant stable du canal : `partner:<partnerAppId>`, `api` ou `unknown`. */
  key:   string
  /** Libellé affiché : nom du partenaire, « API » ou « Inconnu ». */
  label: string
}

export const CHANNEL_API: ClaimChannel     = { key: 'api',     label: 'API' }
export const CHANNEL_UNKNOWN: ClaimChannel = { key: 'unknown', label: 'Inconnu' }

/** Libellé d'un partenaire dont le nom enregistré est vide. */
export const UNNAMED_PARTNER_LABEL = 'Partenaire sans nom'

/** Ce qu'il faut savoir d'une clé API pour en déduire le canal. */
export interface ChannelKey {
  partnerAppId: string | null
  partnerApp:   { name: string } | null
}

/** Canal d'une réclamation à partir de sa clé API (absente : « Inconnu »). */
export function claimChannel(key: ChannelKey | null | undefined): ClaimChannel {
  if (!key) return CHANNEL_UNKNOWN
  if (key.partnerAppId === null) return CHANNEL_API
  // Clé de partenaire dont l'application ne se lit plus (impossible tant que
  // la relation interdit sa suppression) : on ne l'attribue pas à l'API.
  if (!key.partnerApp) return CHANNEL_UNKNOWN
  return {
    key:   `partner:${key.partnerAppId}`,
    label: key.partnerApp.name.trim() || UNNAMED_PARTNER_LABEL,
  }
}

/**
 * Canal de chaque réclamation, indexé par son identifiant. Une seule lecture
 * des clés API, quel que soit le nombre de réclamations.
 */
export async function loadClaimChannels(
  claims: ReadonlyArray<{ id: string; apiKeyId: string | null }>,
): Promise<Map<string, ClaimChannel>> {
  const keyIds = [...new Set(claims.map((c) => c.apiKeyId).filter((id): id is string => !!id))]

  const keys = keyIds.length === 0
    ? []
    : await prisma.apiKey.findMany({
        where:  { id: { in: keyIds } },
        select: { id: true, partnerAppId: true, partnerApp: { select: { name: true } } },
      })
  const byId = new Map(keys.map((k) => [k.id, k]))

  return new Map(
    claims.map((c) => [c.id, claimChannel(c.apiKeyId ? byId.get(c.apiKeyId) : null)]),
  )
}
