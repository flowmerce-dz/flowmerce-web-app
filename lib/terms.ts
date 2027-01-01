// Conditions d'utilisation des marchands : version, textes de l'accord et noms
// partagés entre le serveur et le navigateur.

/**
 * Date affichée sur /conditions. Elle est aussi la version enregistrée avec
 * l'accord : la changer redemande l'accord à tous les marchands.
 */
export const TERMS_UPDATED_AT = { iso: '2027-01-01', label: '1er janvier 2027' }
export const TERMS_VERSION: string = TERMS_UPDATED_AT.iso

export const TERMS_CHECKBOX_LABEL =
  'J’ai lu et j’accepte les conditions d’utilisation de Flowmerce'

export const TERMS_SUMMARY = [
  'Demandez l’accord du client avant de partager un colis refusé.',
  'Signalez seulement des refus réels et corrigez vos erreurs.',
  'Ne refusez pas un client uniquement à cause de son score.',
  'Vous confirmez et payez les colis créés chez vos transporteurs.',
]

/** Écran d'acceptation, montré avant le tableau de bord. */
export const TERMS_ACCEPT_PATH = '/conditions/accepter'
/** Code des routes du tableau de bord (403) quand l'accord manque. */
export const TERMS_REQUIRED_CODE = 'terms_required'
/** En-tête posé par le proxy : chemin de la page du tableau de bord demandée. */
export const DASHBOARD_PATH_HEADER = 'x-dashboard-path'
