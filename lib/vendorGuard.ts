import { getSessionServer } from "@/lib/getSession";
/**
 * vendorGuard.ts
 *
 * Appeler cette fonction en haut de chaque sous-page dashboard (Server Component).
 * Si le compte vendeur est bloqué (PENDING, DOCUMENTS_REQUESTED, ou SUSPENDU),
 * l'utilisateur est redirigé vers /dashboard qui affiche le banner d'erreur.
 *
 * `allowBlocked` : page « Applications » seulement. Un vendeur bloqué doit pouvoir
 * retirer l'accès d'une plateforme (déconnecter ne donne jamais de droit).
 */


import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { assertPartnerSessionActive } from "@/lib/partners/session";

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

  // ADMIN avec Vendor : accès complet quel que soit le statut
  if (user?.role === "ADMIN") return;

  const isSuspended =
    vendor.status === "REJECTED" &&
    (vendor.rejectionReason?.startsWith("[SUSPENDU]") ?? false);

  const isBlocked =
    isSuspended ||
    vendor.status === "PENDING" ||
    vendor.status === "DOCUMENTS_REQUESTED";

  if (isBlocked && !allowBlocked) {
    redirect("/dashboard");
  }
}