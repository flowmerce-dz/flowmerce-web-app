// lib/claim-customer-note.ts — Flowmerce
//
// Commentaire du marchand qu'un client a le droit de voir.
//
// `prediction.override.note` n'est PAS une source fiable : il porte soit le
// commentaire d'une décision (PATCH /api/claims/[claimId], destiné au client),
// soit le motif d'une correction (lib/services/claim-amendment.ts), qui est une
// note interne promise « non envoyée au client ». On ne le lit donc jamais ici.
//
// Sources lues, dans l'ordre :
//   · `vendorNote` (+ `vendorNoteAt`) : commentaire saisi avec la décision ;
//   · `overrideNote` : ancien champ de l'API, déjà envoyé au client par e-mail.
//
// Une correction postérieure au commentaire (`override.at` > `vendorNoteAt`)
// le masque : il parlait de l'ancienne décision. Faute de pouvoir dater le
// commentaire par rapport à la dernière correction, on ne montre rien.
//
// Les pages du marchand et de l'admin continuent d'afficher la note interne :
// elles ne passent pas par cette fonction.

/**
 * Note à montrer au client comme « message de la boutique », ou `null`.
 * Fonction pure : une donnée absente ou mal formée donne `null`, sans erreur.
 */
export function customerVisibleNote(prediction: unknown): string | null {
  if (!isRecord(prediction)) return null

  const vendorNote   = text(prediction.vendorNote)
  const overrideNote = text(prediction.overrideNote)
  if (vendorNote === undefined || overrideNote === undefined) return null // mal formé

  const comment = vendorNote ?? overrideNote
  if (!comment) return null

  // Aucune décision modifiée : rien ne peut avoir rendu le commentaire caduc.
  const override = prediction.override
  if (override === undefined || override === null) return comment
  if (!isRecord(override)) return null

  // Décision modifiée : le commentaire n'est montré que s'il date de cette
  // modification ou d'après (même PATCH : `override.at` ≤ `vendorNoteAt`).
  // `overrideNote` n'a pas de date : il ne survit pas à une modification.
  const overrideAt = time(override.at)
  const commentAt  = vendorNote ? time(prediction.vendorNoteAt) : null
  if (overrideAt === null || commentAt === null) return null
  return overrideAt > commentAt ? null : comment
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Texte non vide (rogné), `null` si absent ou vide, `undefined` si mal formé. */
function text(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return undefined
  return v.trim() || null
}

function time(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : t
}
