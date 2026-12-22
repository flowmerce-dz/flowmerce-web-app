// Styles et message communs à la carte DZBuild et à ses boutiques.

import type { DzbuildMessage } from "@/lib/dzbuild/outcomes";

export const CONNECT_URL = "/api/integrations/dzbuild/connect";

const BADGE =
  "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold";
export const BADGE_SUCCESS = `${BADGE} bg-success-soft text-success`;
export const BADGE_WARNING = `${BADGE} bg-warning-soft text-warning`;
export const BADGE_NEUTRAL = `${BADGE} bg-page text-body`;

const TONE: Record<DzbuildMessage["tone"], string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  error: "bg-error-soft text-error",
};

export function MessageBox({ message, className }: { message: DzbuildMessage; className: string }) {
  return (
    <p
      role={message.tone === "success" ? "status" : "alert"}
      className={`rounded-control px-3 py-2.5 text-[13px] font-medium leading-relaxed ${TONE[message.tone]} ${className}`}
    >
      {message.text}
    </p>
  );
}
