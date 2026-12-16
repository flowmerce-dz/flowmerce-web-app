// Niveaux de protection contre les abus (politique de retour, champ
// `ReturnPolicy.fraudScoreThreshold`). Seule définition des niveaux : la page
// marchand (app/dashboard/return-policy) et la fiche admin
// (app/admin/clients/[vendorId]) la lisent toutes les deux.
//
// Un client est marqué suspect quand son score atteint le seuil
// (`Fraud_Score >= seuil`, app/api/predict/route.ts) : plus le seuil est bas,
// plus on alerte. Strict a donc le seuil le plus bas, Flexible le plus haut.

export type FraudLevel = "STRICT" | "BALANCED" | "FLEXIBLE";

export type FraudLevelDefinition = {
  id:        FraudLevel;
  label:     string;
  tagline:   string;
  impact:    string;
  warning?:  string;
  /** Valeur enregistrée dans `fraudScoreThreshold` quand le marchand choisit ce niveau. */
  threshold: number;
  badge?:    string;
};

export const FRAUD_LEVELS: readonly FraudLevelDefinition[] = [
  {
    id: "STRICT",
    label: "Strict",
    tagline: "Réduit fortement les abus",
    impact: "Meilleure protection de vos revenus",
    warning: "Peut bloquer certains clients légitimes",
    threshold: 40,
  },
  {
    id: "BALANCED",
    label: "Équilibré",
    tagline: "Bon compromis sécurité / ventes",
    impact: "Idéal pour la grande majorité des boutiques",
    threshold: 70,
    badge: "Recommandé",
  },
  {
    id: "FLEXIBLE",
    label: "Flexible",
    tagline: "Favorise les ventes",
    impact: "Moins de friction, meilleure conversion",
    warning: "Accepte davantage de risques d'abus",
    threshold: 85,
  },
];

/**
 * Niveau correspondant à un seuil enregistré : moins de 55 = Strict,
 * de 55 à 79 = Équilibré, 80 et plus = Flexible. Couvre aussi les valeurs
 * qui ne sont pas l'un des trois seuils proposés (réglage ancien, API).
 */
export function thresholdToLevel(threshold: number): FraudLevel {
  if (threshold < 55) return "STRICT";
  if (threshold < 80) return "BALANCED";
  return "FLEXIBLE";
}

/** Définition complète (libellé compris) du niveau d'un seuil enregistré. */
export function fraudLevelFor(threshold: number): FraudLevelDefinition {
  const id = thresholdToLevel(threshold);
  // Les trois identifiants de `thresholdToLevel` figurent dans FRAUD_LEVELS.
  return FRAUD_LEVELS.find((level) => level.id === id)!;
}
