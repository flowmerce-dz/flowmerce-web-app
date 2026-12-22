// /dashboard/integrations — boutiques en ligne reliées à Flowmerce.
//
// DZBuild : connexion par OAuth (/api/integrations/dzbuild). La page ne reçoit
// que le nom et l'état des boutiques, jamais un token, même chiffré.

import { PageHeader } from "@/components/dashboard/ui";
import { DzbuildCard } from "@/components/integrations/DzbuildCard";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { getDzbuildConfig } from "@/lib/dzbuild/config";
import { listDzbuildConnections } from "@/lib/dzbuild/connections";
import { dzbuildMessage } from "@/lib/dzbuild/outcomes";
import { getReturnLink, type ReturnLink } from "@/lib/dzbuild/return-link";

export const dynamic = "force-dynamic";

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<{ dzbuild?: string | string[] }>;
}) {
  await checkVendorAccess();
  const session = await getSessionServer();
  const vendor = session?.user?.id
    ? await prisma.vendor.findUnique({ where: { userId: session.user.id }, select: { id: true } })
    : null;
  // Lues même sans configuration : une boutique liée doit pouvoir être déconnectée.
  const [connections, returnLink] = vendor
    ? await Promise.all([listDzbuildConnections(vendor.id), getReturnLink(vendor.id)])
    : [[], { status: "unavailable", url: null } satisfies ReturnLink];

  return (
    <div className="w-full max-w-3xl p-5 sm:p-10">
      <PageHeader title="Boutiques en ligne" subtitle="Reliez votre boutique en ligne à Flowmerce." />
      <DzbuildCard
        available={getDzbuildConfig() !== null}
        connections={connections}
        returnLink={returnLink}
        message={dzbuildMessage((await searchParams).dzbuild)}
      />
    </div>
  );
}
