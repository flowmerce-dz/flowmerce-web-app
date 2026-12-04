// lib/waitlist.ts — validation du formulaire public « liste d'attente ».

import { z } from 'zod'

/**
 * Numéro algérien, mobile (05, 06, 07 + 8 chiffres) ou fixe (02, 03, 04 +
 * 7 chiffres), au format national ou international (+213 / 00213).
 * Espaces, points, tirets et parenthèses sont tolérés à la saisie.
 *
 * La valeur est normalisée au format national : « +213 555 12 34 56 »
 * devient « 0555123456 ».
 */
export const algerianPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s.\-()]/g, ''))
  .refine(
    (v) => /^(?:\+213|00213|0)(?:[567]\d{8}|[234]\d{7})$/.test(v),
    'Numéro de téléphone algérien invalide',
  )
  .transform((v) => v.replace(/^(?:\+213|00213)/, '0'))

export const WaitlistSchema = z.object({
  name:     z.string().trim().min(2, 'Nom trop court').max(120),
  shopName: z.string().trim().min(2, 'Nom de boutique trop court').max(200),
  phone:    algerianPhoneSchema,
  email:    z.string().trim().toLowerCase().email('Adresse email invalide').max(200),
  // Champ piège : invisible pour un humain, rempli par les robots. Nom sans
  // signification pour l'autofill (voir components/waitlist/WaitlistForm.tsx).
  fm_hp:    z.string().optional(),
})

export type WaitlistInput = z.infer<typeof WaitlistSchema>
