// lib/delivery/ecotrack/companies.ts — Flowmerce
//
// Sociétés de livraison qui exposent la plateforme Ecotrack : une ligne par
// société (clé, nom affiché, hôte). Le marchand CHOISIT sa société dans cette
// liste (page Intégration livraison) ; l'URL de l'API est TOUJOURS construite
// ici, côté serveur, à partir de la clé enregistrée : jamais saisie, jamais
// détectée, jamais lue dans les identifiants.
//
// ⚠️ ADRESSES À VÉRIFIER : liste de départ issue d'une source NON officielle
// (Ecotrack ne publie pas la liste de ses sociétés clientes). Vérifier chaque
// hôte avec scripts/check-ecotrack-hosts.ts avant la mise en production, et
// confirmer auprès de chaque société.
//
// Données publiques, sans secret ni import serveur : importable côté client.
//
// Ajouter une société : une ligne ici (clé stable, en minuscules : elle est
// enregistrée en base dans `DeliveryIntegration.carrierKey`). Ne jamais
// renommer ni supprimer une clé déjà utilisée par un marchand.

export interface EcotrackCompany {
  /** Clé stable, enregistrée en base. */
  key:   string
  /** Nom affiché au marchand et à ses clients, partout (pas « Ecotrack »). */
  name:  string
  /** Hôte de la plateforme de la société : l'API est https://<hôte>/api/v1/. */
  host:  string
  /** Visible seulement hors production (compte de démonstration). */
  demo?: true
}

export const ECOTRACK_COMPANIES = [
  { key: 'anderson',       name: 'Anderson Delivery', host: 'anderson.ecotrack.dz' },
  { key: 'areex',          name: 'Areex',             host: 'areex.ecotrack.dz' },
  { key: 'ba_consult',     name: 'BA Consult',        host: 'bacexpress.ecotrack.dz' },
  { key: 'conexlog',       name: 'Conexlog',          host: 'app.conexlog-dz.com' },
  { key: 'coyote_express', name: 'Coyote Express',    host: 'coyoteexpressdz.ecotrack.dz' },
  // ⚠️ Une autre source donne platform.dhd-dz.com : à vérifier en priorité.
  { key: 'dhd',            name: 'DHD',               host: 'dhd.ecotrack.dz' },
  { key: 'distazero',      name: 'Distazero',         host: 'distazero.ecotrack.dz' },
  { key: '48hr',           name: '48Hr Livraison',    host: '48hr.ecotrack.dz' },
  { key: 'fret_direct',    name: 'FRET.Direct',       host: 'fret.ecotrack.dz' },
  { key: 'golivri',        name: 'GOLIVRI',           host: 'golivri.ecotrack.dz' },
  { key: 'mono_hub',       name: 'Mono Hub',          host: 'mono.ecotrack.dz' },
  { key: 'msm_go',         name: 'MSM Go',            host: 'msmgo.ecotrack.dz' },
  { key: 'negmar_express', name: 'Negmar Express',    host: 'negmar.ecotrack.dz' },
  { key: 'packers',        name: 'Packers',           host: 'packers.ecotrack.dz' },
  { key: 'prest',          name: 'Prest',             host: 'prest.ecotrack.dz' },
  { key: 'rb_livraison',   name: 'RB Livraison',      host: 'rblivraison.ecotrack.dz' },
  { key: 'rex_livraison',  name: 'Rex Livraison',     host: 'rex.ecotrack.dz' },
  { key: 'rocket',         name: 'Rocket Delivery',   host: 'rocket.ecotrack.dz' },
  { key: 'salva',          name: 'Salva Delivery',    host: 'salvadelivery.ecotrack.dz' },
  { key: 'speed_delivery', name: 'Speed Delivery',    host: 'speeddelivery.ecotrack.dz' },
  { key: 'tsl_express',    name: 'TSL Express',       host: 'tsl.ecotrack.dz' },
  { key: 'worldexpress',   name: 'WorldExpress',      host: 'worldexpress.ecotrack.dz' },
  // Compte de démonstration (docs/livraison/ecotrack-api.md §1) : jamais en production.
  { key: 'ecotrack_demo',  name: 'Ecotrack DEMO',     host: 'mono2.ecotrack.dz', demo: true },
] as const satisfies readonly EcotrackCompany[]

export type EcotrackCompanyKey = (typeof ECOTRACK_COMPANIES)[number]['key']

export const ECOTRACK_COMPANY_KEYS = ECOTRACK_COMPANIES.map((c) => c.key) as [EcotrackCompanyKey, ...EcotrackCompanyKey[]]

const BY_KEY: ReadonlyMap<string, EcotrackCompany> = new Map(ECOTRACK_COMPANIES.map((c) => [c.key, c]))

/** Société connue de la liste ; undefined sinon. */
export function ecotrackCompany(key: string | null | undefined): EcotrackCompany | undefined {
  return typeof key === 'string' ? BY_KEY.get(key) : undefined
}

/**
 * « Production » : déploiement de production Vercel (VERCEL_ENV), ou, hors
 * Vercel, NODE_ENV=production (même règle que lib/notifications-switch.ts).
 * Lu à chaque appel. Côté navigateur, VERCEL_ENV n'existe pas : la liste
 * affichée est donc calculée par le serveur (`selectableEcotrackCompanies`).
 */
export function isProductionDeployment(): boolean {
  const vercelEnv = process.env.VERCEL_ENV
  if (vercelEnv) return vercelEnv === 'production'
  return process.env.NODE_ENV === 'production'
}

/** Sociétés proposées au marchand : la démo seulement hors production. */
export function selectableEcotrackCompanies(): EcotrackCompany[] {
  const prod = isProductionDeployment()
  return ECOTRACK_COMPANIES.filter((c: EcotrackCompany) => !(prod && c.demo))
}

/** La clé désigne une société proposée au marchand dans cet environnement. */
export function isSelectableEcotrackCompany(key: unknown): key is EcotrackCompanyKey {
  return typeof key === 'string' && selectableEcotrackCompanies().some((c) => c.key === key)
}

/** URL de base de l'API d'une société, terminée par « / » (https://<hôte>/api/v1/). */
export function ecotrackApiBaseUrl(company: EcotrackCompany): string {
  return `https://${company.host}/api/v1/`
}
