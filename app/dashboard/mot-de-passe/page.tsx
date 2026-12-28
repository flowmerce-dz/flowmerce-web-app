import Link from "next/link";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { Card, FOCUS, PageHeader } from "@/components/dashboard/ui";
import { SetPasswordForm } from "./SetPasswordForm";

export default async function SetPasswordPage() {
  await checkVendorAccess();

  const session = await getSessionServer();
  // Lu en base, jamais depuis la session.
  const user = session?.user?.id
    ? await prisma.user.findUnique({
        where: { id: session.user.id },
        select: { password: true },
      })
    : null;
  const hasPassword = Boolean(user?.password);

  return (
    <div className="w-full max-w-3xl p-5 sm:p-10">
      <PageHeader
        title="Définir un mot de passe"
        subtitle="Facultatif : il permet de vous connecter directement à Flowmerce et de créer des clés API."
      />

      {hasPassword ? (
        <Card>
          <p className="text-[14px] text-ink">Votre compte a déjà un mot de passe.</p>
          <Link
            href="/dashboard"
            className={`mt-3 inline-flex rounded-control text-[12px] font-semibold text-brand-ink hover:underline ${FOCUS}`}
          >
            Retour au tableau de bord
          </Link>
        </Card>
      ) : (
        <SetPasswordForm requireCode={session?.user?.authMethod === "partner"} />
      )}
    </div>
  );
}
