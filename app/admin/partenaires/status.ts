export const PARTNER_STATUS_LABELS: Record<string, string> = {
  PENDING: "En attente",
  APPROVED: "Approuvée",
  SUSPENDED: "Suspendue",
};

export const PARTNER_STATUS_CLASSES: Record<string, string> = {
  PENDING: "bg-warning-soft text-warning border-warning-line",
  APPROVED: "bg-success-soft text-success border-success-line",
  SUSPENDED: "bg-error-soft text-error border-error-line",
};

export const APPLICATION_STATUS_CLASSES: Record<string, string> = {
  NEW: "bg-warning-soft text-warning border-warning-line",
  CONTACTED: "bg-brand-soft text-brand-ink border-brand/25",
  ACCEPTED: "bg-success-soft text-success border-success-line",
  DECLINED: "bg-paper text-ink-2 border-line",
};
