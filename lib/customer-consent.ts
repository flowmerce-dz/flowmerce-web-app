// lib/customer-consent.ts — Flowmerce
//
// Accords demandés au client final et texte affiché au-dessus. SEULE source de
// ces textes : le formulaire servi aux boutiques (lib/services/return-form-builder)
// et la page hébergée (app/return/[token]) les lisent ici, donc disent la même
// chose. Aucun import : lisible côté navigateur.

/** Accord obligatoire : traiter la réclamation et calculer le score de risque. */
export const CONSENT_FIELD_ID = 'data_consent'

/** Accord facultatif : améliorer l'outil d'analyse. Seul `true` vaut accord. */
export const TRAINING_CONSENT_FIELD_ID = 'data_training_consent'

export const CONSENT_TITLE = 'Utilisation de vos données'

export const CONSENT_POINTS = [
  {
    id:   'purpose',
    text: 'Vos informations servent à traiter votre demande et à organiser l’échange, le retour, la réparation ou le remboursement.',
  },
  {
    id:   'history',
    text: 'Votre e-mail et votre téléphone servent à retrouver vos réclamations précédentes dans les boutiques qui utilisent Flowmerce, et les colis refusés signalés. Un colis refusé n’est partagé entre boutiques que si vous l’avez accepté.',
  },
  {
    id:   'score',
    text: 'Les autres boutiques voient un score, avec le nombre de boutiques, de réclamations et de refus pris en compte, jamais le détail.',
  },
  {
    id:   'hosting',
    text: 'Vos données sont hébergées hors d’Algérie par des prestataires techniques.',
  },
  {
    id:   'no_resale',
    text: 'Elles ne sont ni vendues, ni utilisées pour de la publicité.',
  },
] as const

export type ConsentPointId = (typeof CONSENT_POINTS)[number]['id']

/** Même texte en un seul paragraphe, pour `description` du formulaire JSON. */
export const CONSENT_DESCRIPTION = CONSENT_POINTS.map((p) => p.text).join(' ')

export const CONSENT_LABEL =
  'J’accepte que Flowmerce utilise ces informations pour traiter ma réclamation et calculer mon score de risque.'

export const TRAINING_CONSENT_LABEL =
  'J’accepte aussi que ces informations servent à améliorer l’outil d’analyse de Flowmerce. Ma réclamation sera traitée de la même façon si je refuse.'
