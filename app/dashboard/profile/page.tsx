// /dashboard/profile — informations de la boutique et catégories vendues.
//
// L'email de connexion est affiché en lecture seule. L'enregistrement passe
// par PUT /api/vendors/profile, qui retrouve le marchand par la session.

import { redirect } from "next/navigation";
import { PageHeader } from "@/components/dashboard/ui";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { isVendorCategory } from "@/lib/vendor-categories";
import { env } from "@/lib/env";
import { ensureVendorPublicSlug } from "@/lib/services/public-slug";
import { PublicReturnLink } from "@/components/vendor/PublicReturnLink";
import { ProfileForm } from "./ProfileForm";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  await checkVendorAccess();
  const session = await getSessionServer();
  if (!session?.user?.id) redirect("/auth/login");

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      email: true,
      vendor: {
        select: {
          id: true,
          companyName: true,
          phone: true,
          address: true,
          website: true,
          vendorCategories: true,
          returnPolicy: { select: { exchangeOnlyCategories: true, nonRefundableCategories: true } },
        },
      },
    },
  });
  // checkVendorAccess a déjà écarté un compte sans profil vendeur.
  if (!user?.vendor) redirect("/dashboard");

  const { vendor } = user;
  const policy = vendor.returnPolicy;

  // Lien public du portail de retour sans compte. Le slug est attribué à la
  // création du compte (ou par la migration pour les comptes existants) ; un
  // compte créé entre les deux le reçoit ici, une fois. Jamais modifié ensuite.
  const slug = await ensureVendorPublicSlug(vendor.id).catch(() => null);
  const publicUrl = slug ? `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, "")}/r/${slug}` : null;

  return (
    <div className="w-full max-w-3xl p-5 sm:p-10">
      <PageHeader title="Profil" subtitle="Les informations de votre boutique et ce que vous vendez." />
      <PublicReturnLink url={publicUrl} />
      <ProfileForm
        email={user.email}
        initial={{
          companyName: vendor.companyName,
          phone: vendor.phone,
          address: vendor.address ?? "",
          website: vendor.website ?? "",
          categories: vendor.vendorCategories.filter(isVendorCategory),
        }}
        ruleCategories={[
          ...new Set([
            ...(policy?.exchangeOnlyCategories ?? []),
            ...(policy?.nonRefundableCategories ?? []),
          ]),
        ]}
      />
    </div>
  );
}
