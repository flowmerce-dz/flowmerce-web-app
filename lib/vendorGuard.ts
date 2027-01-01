import { getSessionServer } from "@/lib/getSession";
/**
 * vendorGuard.ts
 *
 * Appeler cette fonction en haut de chaque sous-page dashboard (Server Component).
 * Si le compte vendeur est bloqué (PENDING, DOCUMENTS_REQUESTED, ou SUSPENDU),
 * l'utilisateur est redirigé vers /dashboard qui affiche le banner d'erreur.
 * Sans accord sur la version actuelle des conditions : écran d'acceptation.
 *
 * `allowBlocked` : page « Applications » seulement. Un vendeur bloqué doit pouvoir
 * retirer l'accès d'une plateforme (déconnecter ne donne jamais de droit).
 */


import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { assertPartnerSessionActive } from "@/lib/partners/session";
import { requireTermsAccepted } from "@/lib/terms-guard";

export async function checkVendorAccess({ allowBlocked = false }: { allowBlocked?: boolean } = {}) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");

  // Session ouverte par une plateforme partenaire : lien et partenaire encore valides.
  await assertPartnerSessionActive(session);

  const user = session.user;

  const vendor = await prisma.vendor.findUnique({
    where: { userId: user.id },
    select: { status: true, rejectionReason: true },
  });

  // ADMIN sans Vendor → redirection vers /dashboard (qui gère l'affichage)
  if (!vendor && user?.role === "ADMIN") redirect("/dashboard");

  // VENDOR sans profil → créer son profil
  if (!vendor) redirect("/auth/register");

  // Avant le blocage : un compte en attente accepte lui aussi les conditions.
  await requireTermsAccepted(user);

  if (isVendorBlocked(vendor, user?.role) && !allowBlocked) {
    redirect("/dashboard");
  }
}

/**
 * Compte en attente, avec documents demandés ou suspendu : pas d'accès aux
 * sous-pages du dashboard ni aux API qui les servent. Un ADMIN avec un profil
 * vendeur n'est jamais bloqué.
 */
export function isVendorBlocked(
  vendor: { status: string; rejectionReason: string | null },
  role: string | undefined,
): boolean {
  if (role === "ADMIN") return false;

  const isSuspended =
    vendor.status === "REJECTED" &&
    (vendor.rejectionReason?.startsWith("[SUSPENDU]") ?? false);

  return (
    isSuspended ||
    vendor.status === "PENDING" ||
    vendor.status === "DOCUMENTS_REQUESTED"
  );
}
