import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { AuthShell, AUTH_LINK } from "@/components/auth/AuthShell";
import { WaitlistForm } from "@/components/waitlist/WaitlistForm";
import { getTranslations } from "next-intl/server";

export const metadata: Metadata = pageMetadata({
  title: "Liste d’attente",
  description:
    "Rejoignez la liste d’attente Flowmerce : notre équipe crée votre compte marchand et vous envoie un lien pour définir votre mot de passe.",
  path: "/liste-attente",
});

async function WaitlistAside() {
  const t = await getTranslations("waitlist.page");
  return (
    <div>
      <p className="text-lg font-bold leading-tight text-white">{t("asideTitle")}</p>
      <p className="mt-2 text-[14px] leading-relaxed text-white/70">{t("asideText")}</p>
    </div>
  );
}

export default async function WaitlistPage() {
  const t = await getTranslations("waitlist.page");
  return (
    <AuthShell
      title={t("title")}
      subtitle={t("subtitle")}
      aside={<WaitlistAside />}
      footer={
        <>
          {t("alreadyAccount")}{" "}
          <Link href="/auth/login" className={AUTH_LINK}>
            {t("signIn")}
          </Link>
        </>
      }
    >
      <WaitlistForm />
    </AuthShell>
  );
}
