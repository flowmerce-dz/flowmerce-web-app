"use client";

// Carte DZBuild (dashboard vendeur) : connexion, boutiques liées et
// déconnexion. Même présentation que la liste des transporteurs
// (components/delivery/DeliveryProviderCard).

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShoppingBag } from "lucide-react";
import { BTN_GHOST, BTN_PRIMARY } from "@/components/dashboard/ui";
import { DZBUILD_PAGE, type DzbuildMessage } from "@/lib/dzbuild/outcomes";
import type { DzbuildConnectionView } from "@/lib/dzbuild/connections";

const GENERIC_ERROR = "Une erreur est survenue. Réessayez.";

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Africa/Algiers",
  });

const BADGE =
  "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold";
const BADGE_SUCCESS = `${BADGE} bg-success-soft text-success`;
const BADGE_NEUTRAL = `${BADGE} bg-page text-body`;

const MESSAGE_TONE: Record<DzbuildMessage["tone"], string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  error: "bg-error-soft text-error",
};

export function DzbuildCard({
  available,
  connections,
  message: initialMessage,
}: {
  /** Faux si la configuration du serveur est incomplète. */
  available: boolean;
  connections: DzbuildConnectionView[];
  /** Résultat de la connexion qui vient de se terminer. */
  message: DzbuildMessage | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState(initialMessage);

  const connected = connections.some((c) => c.active);

  const onDisconnect = (connection: DzbuildConnectionView) => {
    const name = connection.storeName ?? connection.storeId;
    if (
      !confirm(
        `Déconnecter « ${name} » ? Flowmerce n’aura plus accès à cette boutique. Pensez aussi à désinstaller l’application Flowmerce dans DZBuild.`,
      )
    )
      return;
    setMessage(null);
    setBusyId(connection.id);
    startTransition(async () => {
      const res = await fetch(`/api/integrations/dzbuild/${encodeURIComponent(connection.id)}`, {
        method: "DELETE",
      }).catch(() => null);
      if (!res?.ok) {
        const body = (await res?.json().catch(() => null)) as { error?: string } | null | undefined;
        setMessage({ tone: "error", text: body?.error ?? GENERIC_ERROR });
        return;
      }
      setMessage({
        tone: "success",
        text: `« ${name} » est déconnectée de Flowmerce. Désinstallez aussi l’application dans DZBuild.`,
      });
      // Retire `?dzbuild=…` de l'URL et relit la liste.
      router.replace(DZBUILD_PAGE);
      router.refresh();
    });
  };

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
              ? "Autorisez Flowmerce à lire les commandes de votre boutique DZBuild."
              : "La connexion DZBuild n’est pas disponible pour le moment."}
          </p>
        </div>
        {available && (
          // Lien simple et non <Link> : la route pose un cookie et redirige
          // vers DZBuild, elle ne doit jamais être préchargée.
          // eslint-disable-next-line @next/next/no-html-link-for-pages -- route API, pas une page
          <a
            href="/api/integrations/dzbuild/connect"
            className={`${connected ? BTN_GHOST : BTN_PRIMARY} col-start-2 mt-3 justify-self-start whitespace-nowrap sm:col-start-3 sm:mt-0`}
          >
            {connected ? "Connecter une autre boutique" : "Connecter"}
          </a>
        )}
      </div>

      {message && (
        <p
          role={message.tone === "success" ? "status" : "alert"}
          className={`mt-4 rounded-control px-3 py-2.5 text-[13px] font-medium leading-relaxed ${MESSAGE_TONE[message.tone]}`}
        >
          {message.text}
        </p>
      )}

      {connections.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="text-[13px] font-semibold text-ink">Boutiques</h3>
          <ul className="m-0 mt-1 list-none divide-y divide-line p-0">
            {connections.map((c) => {
              const name = c.storeName ?? c.storeId;
              const busy = pending && busyId === c.id;
              return (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 text-[13px]">
                    <div className="flex items-center gap-2.5">
                      <p dir="auto" className="min-w-0 truncate font-semibold text-ink">
                        {name}
                      </p>
                      <span className={c.active ? BADGE_SUCCESS : BADGE_NEUTRAL}>
                        {c.active ? "Active" : "Déconnectée"}
                      </span>
                    </div>
                    {c.active && (
                      <p className="mt-0.5 tabular-nums text-body">
                        Connectée le {fmtDate(c.connectedAt)}
                      </p>
                    )}
                  </div>
                  {c.active && (
                    <button
                      type="button"
                      onClick={() => onDisconnect(c)}
                      disabled={pending}
                      aria-label={`Déconnecter ${name}`}
                      className={BTN_GHOST}
                    >
                      {busy && (
                        <Loader2
                          size={14}
                          className="animate-spin motion-reduce:animate-none"
                          aria-hidden
                        />
                      )}
                      Déconnecter
                    </button>
                  )}
                </li>
              );
            })}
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
