// /dashboard/delivery — sociétés de livraison du vendeur.
//
// Liste des transporteurs pris en charge, avec leur statut. Connexion par
// identifiants API, vérifiés auprès du transporteur puis stockés chiffrés
// (lib/delivery). Cette page ne reçoit que des valeurs masquées : aucun
// identifiant en clair n'atteint le HTML ni le navigateur.

import { PageHeader } from "@/components/dashboard/ui";
import { DeliveryProviderCard } from "@/components/delivery/DeliveryProviderCard";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { DELIVERY_PROVIDER_KEYS, DELIVERY_PROVIDERS } from "@/lib/delivery/providers";
import { listDeliveryIntegrations } from "@/lib/delivery/integrations";
import { selectableEcotrackCompanies } from "@/lib/delivery/ecotrack/companies";
import { connectDeliveryAction, disconnectDeliveryAction, enableTrackingAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function DeliveryIntegrationPage() {
  await checkVendorAccess();
  const session = await getSessionServer();

  const vendor = session?.user?.id
    ? await prisma.vendor.findUnique({ where: { userId: session.user.id }, select: { id: true } })
    : null;
  const integrations = vendor ? await listDeliveryIntegrations(vendor.id) : [];
  // Transporteur masqué (`available: false`) : gardé seulement s'il est encore
  // connecté, pour que le marchand puisse le déconnecter.
  const rows = DELIVERY_PROVIDER_KEYS
    .map((provider) => ({ provider, integration: integrations.find((i) => i.provider === provider) ?? null }))
    .filter(({ provider, integration }) => DELIVERY_PROVIDERS[provider].available || integration !== null);
  // Sociétés Ecotrack proposées : calculées ici (la démo, hors production seulement).
  const ecotrackChoices = selectableEcotrackCompanies().map((c) => ({ value: c.key, label: c.name }));

  return (
    <div className="w-full max-w-3xl p-5 sm:p-10">
      <PageHeader
        title="Intégration livraison"
        subtitle="Connectez votre compte chez votre société de livraison."
      />

      {/* Une liste de réglages : une ligne par transporteur, ordre fixe (une
          connexion ne déplace pas la ligne ni son message de confirmation). */}
      <ul className="m-0 list-none divide-y divide-line overflow-hidden rounded-card border border-line bg-surface p-0">
        {rows.map(({ provider, integration }) => (
          <li key={provider}>
            <DeliveryProviderCard
              provider={provider}
              info={DELIVERY_PROVIDERS[provider]}
              integration={integration}
              connectAction={connectDeliveryAction}
              disconnectAction={disconnectDeliveryAction}
              enableTrackingAction={enableTrackingAction}
              choices={provider === "ECOTRACK" ? ecotrackChoices : undefined}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
