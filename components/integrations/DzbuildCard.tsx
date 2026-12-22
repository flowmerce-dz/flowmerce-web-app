"use client";

// Carte DZBuild (dashboard vendeur) : connexion et boutiques liées
// (DzbuildStoreRow). Même présentation que la liste des transporteurs
// (components/delivery/DeliveryProviderCard).

import { useState } from "react";
import { ShoppingBag } from "lucide-react";
import { BTN_GHOST, BTN_PRIMARY } from "@/components/dashboard/ui";
import type { DzbuildMessage } from "@/lib/dzbuild/outcomes";
import type { DzbuildConnectionView } from "@/lib/dzbuild/connections";
import type { ReturnLink } from "@/lib/dzbuild/return-link";
import { BADGE_NEUTRAL, BADGE_SUCCESS, CONNECT_URL, MessageBox } from "./dzbuild-ui";
import { DzbuildStoreRow } from "./DzbuildStoreRow";

export function DzbuildCard({
  available,
  connections,
  returnLink,
  message: initialMessage,
}: {
  /** Faux si la configuration du serveur est incomplète. */
  available: boolean;
  connections: DzbuildConnectionView[];
  /** Page publique de réclamation du marchand (/r/<slug>). */
  returnLink: ReturnLink;
  /** Résultat de la connexion qui vient de se terminer. */
  message: DzbuildMessage | null;
}) {
  const [message, setMessage] = useState(initialMessage);
  const connected = connections.some((c) => c.active);

  return (
    <section
      aria-labelledby="dzbuild-title"
      className="rounded-card border border-line bg-surface px-5 py-5 sm:px-6"
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
        <span
          aria-hidden
          className="flex size-11 shrink-0 items-center justify-center rounded-control border border-line bg-page text-body"
        >
          <ShoppingBag size={20} strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 id="dzbuild-title" className="text-[15px] font-semibold text-ink">
              DZBuild
            </h2>
            <span className={connected ? BADGE_SUCCESS : BADGE_NEUTRAL}>
              {connected ? "Connecté" : available ? "Non connecté" : "Indisponible"}
            </span>
          </div>
          <p className="mt-1 text-[13px] leading-snug text-body">
            {available
              ? "Ajoutez votre page de réclamation au menu de votre boutique."
              : "La connexion DZBuild n’est pas disponible pour le moment."}
          </p>
        </div>
        {available && (
          // Lien simple et non <Link> : la route pose un cookie et redirige
          // vers DZBuild, elle ne doit jamais être préchargée.
          <a
            href={CONNECT_URL}
            className={`${connected ? BTN_GHOST : BTN_PRIMARY} col-start-2 mt-3 justify-self-start whitespace-nowrap sm:col-start-3 sm:mt-0`}
          >
            {connected ? "Connecter une autre boutique" : "Connecter"}
          </a>
        )}
      </div>

      {available && !connected && (
        <p className="mt-4 text-[13px] leading-relaxed text-body">
          DZBuild vous demandera d&apos;autoriser Flowmerce. Cette autorisation sert seulement à
          ajouter ou retirer ce lien dans le menu. Flowmerce n&apos;accède ni à vos commandes, ni à
          vos clients.
        </p>
      )}

      {message && <MessageBox message={message} className="mt-4" />}

      {connections.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="text-[13px] font-semibold text-ink">Boutiques</h3>
          <ul className="m-0 list-none divide-y divide-line p-0">
            {connections.map((c) => (
              <DzbuildStoreRow
                key={c.id}
                connection={c}
                returnLink={returnLink}
                available={available}
                onAction={() => setMessage(null)}
              />
            ))}
          </ul>
          <p className="mt-2 text-[12px] leading-relaxed text-body">
            Déconnecter une boutique ici ne désinstalle pas l&apos;application côté DZBuild :
            désinstallez-la aussi dans votre espace DZBuild.
          </p>
        </div>
      )}
    </section>
  );
}
