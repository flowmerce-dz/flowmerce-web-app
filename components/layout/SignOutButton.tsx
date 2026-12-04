"use client";

import { signOut } from "next-auth/react";
import { useTranslations } from "next-intl";
import { LogOut } from "lucide-react";
import { SidebarTooltip } from "@/components/layout/SidebarTooltip";

// Menu réduit : icône seule, libellé lu par les lecteurs d'écran et affiché en
// infobulle. L'icône « sortie » suit le sens de lecture.
export function SignOutButton() {
  const t = useTranslations("shell");
  return (
    <SidebarTooltip label={t("signOut")}>
      <button
        type="button"
        onClick={() => signOut({ callbackUrl: "/" })}
        className="flex w-full items-center gap-2 rounded-control px-2 py-2 text-start text-[13px] font-medium text-body transition-colors hover:bg-error-soft hover:text-error focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand collapsed:justify-center collapsed:px-0"
      >
        <LogOut size={15} strokeWidth={1.75} aria-hidden className="shrink-0 rtl:-scale-x-100" />
        <span className="collapsed:sr-only">{t("signOut")}</span>
      </button>
    </SidebarTooltip>
  );
}
