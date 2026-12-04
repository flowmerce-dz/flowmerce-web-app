// Styles de l'espace partenaire : mêmes champs et boutons que les formulaires
// publics (ContactForm, PartnerApplyForm).

export const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export const FIELD = `w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-[15px] text-ink placeholder:text-faint focus-visible:border-brand ${FOCUS}`;

export const LABEL = "block text-[13px] font-semibold text-ink mb-1.5";

export const BTN_PRIMARY = `inline-flex items-center justify-center gap-2 rounded-control bg-brand px-5 py-3 text-sm font-semibold text-on-brand transition-[background-color,transform] hover:bg-brand-dark active:translate-y-px disabled:opacity-60 ${FOCUS}`;

export const BTN_SECONDARY = `inline-flex items-center justify-center gap-2 rounded-control border border-line bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition-[border-color,transform] hover:border-brand/40 active:translate-y-px disabled:opacity-60 ${FOCUS}`;

export const CARD = "rounded-card border border-line bg-surface p-6 sm:p-8";

export const ALERT = "flex items-start gap-2 rounded-control bg-error-soft px-3.5 py-3 text-[13px] text-error";
