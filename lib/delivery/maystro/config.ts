// lib/delivery/maystro/config.ts — Flowmerce
//
// Serveur Maystro Delivery appelé. L'adresse est TOUJOURS choisie ici, dans une
// liste de deux : jamais saisie par le marchand, jamais lue des identifiants.
//
//   MAYSTRO_TEST_API  « true » ou « 1 » : serveur de développement de Maystro
//                     (comptes de démonstration). Ignoré en production. Absent
//                     ou toute autre valeur : serveur réel (défaut).
//
// Lu dans process.env à chaque appel (testable avec vi.stubEnv).

import { isProductionDeployment } from '@/lib/delivery/ecotrack/companies'

export const MAYSTRO_API_BASE      = 'https://orders-management.maystro-delivery.com/'
export const MAYSTRO_TEST_API_BASE = 'https://orders-management-dev.maystro-delivery.com/'

/** URL de base de l'API, terminée par « / ». */
export function maystroApiBase(): string {
  const raw = process.env.MAYSTRO_TEST_API?.trim().toLowerCase()
  return (raw === 'true' || raw === '1') && !isProductionDeployment() ? MAYSTRO_TEST_API_BASE : MAYSTRO_API_BASE
}
