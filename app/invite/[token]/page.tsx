import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle } from "lucide-react";
import {
  AuthShell,
  AUTH_ASIDE_TEXT,
  AUTH_ASIDE_TITLE,
  AUTH_LINK,
  AUTH_NOTICE_ERROR,
} from "@/components/auth/AuthShell";
import { prisma } from "@/lib/prisma";
import { checkInvitation } from "@/lib/services/invitation";
import { InviteForm } from "./InviteForm";
import { getTranslations } from "next-intl/server";

export const metadata: Metadata = {
  title: "Activer votre compte",
  // Le jeton est dans l'URL : la page ne doit pas être indexée.
  robots: { index: false, follow: false },
};

async function InviteAside() {
  const t = await getTranslations("auth.invite");
  return (
    <div>
      <p className={AUTH_ASIDE_TITLE}>{t("asideTitle")}</p>
      <p className={`mt-2 ${AUTH_ASIDE_TEXT}`}>{t("asideText")}</p>
    </div>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const check = await checkInvitation(token);
  const t = await getTranslations("auth.invite");

  const user = check.ok
    ? await prisma.user.findUnique({ where: { id: check.userId }, select: { email: true } })
    : null;

  const footer = (
    <>
      {t("alreadyActivated")}{" "}
      <Link href="/auth/login" className={AUTH_LINK}>
        {t("signIn")}
      </Link>
    </>
  );

  if (!user) {
    const expired = !check.ok && check.reason === "EXPIRED";
    return (
      <AuthShell
        title={expired ? t("expiredTitle") : t("invalidTitle")}
        subtitle={t("invalidSubtitle")}
        aside={<InviteAside />}
        footer={footer}
      >
        <p role="alert" className={AUTH_NOTICE_ERROR}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          <span>
            {expired ? t("expiredText") : t("invalidText")} {t("contactUs")}
          </span>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={t("title")}
      subtitle={t("account", { email: user.email })}
      aside={<InviteAside />}
      footer={footer}
    >
      <InviteForm token={token} email={user.email} />
    </AuthShell>
  );
}
