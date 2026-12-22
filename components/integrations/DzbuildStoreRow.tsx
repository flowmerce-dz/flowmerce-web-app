"use client";

// Une boutique DZBuild liée : état, lien de réclamation dans son menu (ajout,
// retrait, copie pour un ajout manuel) et déconnexion.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { CopyField } from "@/components/dashboard/CopyField";
import { BTN_GHOST, BTN_PRIMARY, FOCUS } from "@/components/dashboard/ui";
import { DZBUILD_PAGE, type DzbuildMessage } from "@/lib/dzbuild/outcomes";
import type { DzbuildConnectionView } from "@/lib/dzbuild/connections";
import type { ReturnLink } from "@/lib/dzbuild/return-link";
import { BADGE_NEUTRAL, BADGE_SUCCESS, BADGE_WARNING, CONNECT_URL, MessageBox } from "./dzbuild-ui";

const GENERIC_ERROR = "Une erreur est survenue. Réessayez.";

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Africa/Algiers",
  });

type Action = "add" | "remove" | "disconnect";
type ApiBody = { error?: string; menuLinkLeft?: boolean } | null;

export function DzbuildStoreRow({
  connection: c,
  returnLink,
  available,
  onAction,
}: {
  connection: DzbuildConnectionView;
  returnLink: ReturnLink;
  available: boolean;
  /** Une action démarre : le message de connexion de la carte est périmé. */
  onAction: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [running, setRunning] = useState<Action | null>(null);
  const [message, setMessage] = useState<DzbuildMessage | null>(null);

  const name = c.storeName ?? c.storeId;
  const added = c.menuLinkAddedAt !== null;
  const hintId = `dzbuild-hint-${c.id}`;

  const run = (action: Action, success: (body: ApiBody) => DzbuildMessage) => {
    onAction();
    setMessage(null);
    setRunning(action);
    startTransition(async () => {
      const base = `/api/integrations/dzbuild/${encodeURIComponent(c.id)}`;
      const res = await fetch(action === "disconnect" ? base : `${base}/menu-link`, {
        method: action === "add" ? "POST" : "DELETE",
      }).catch(() => null);
      const body = (await res?.json().catch(() => null)) as ApiBody | undefined;
      setMessage(res?.ok ? success(body ?? null) : { tone: "error", text: body?.error ?? GENERIC_ERROR });
      // Retire `?dzbuild=…` de l'URL et relit la liste, même après une erreur :
      // la boutique a pu passer « à reconnecter ».
      router.replace(DZBUILD_PAGE, { scroll: false });
      router.refresh();
    });
  };

  const onAdd = () =>
    run("add", () => ({ tone: "success", text: "Le lien est dans le menu de votre boutique." }));

  const onRemove = () =>
    run("remove", () => ({ tone: "success", text: "Le lien n’est plus dans le menu de votre boutique." }));

  const onDisconnect = () => {
    if (
      !confirm(
        `Déconnecter « ${name} » ? ${added ? "Le lien de réclamation sera retiré de son menu. " : ""}Pensez aussi à désinstaller l’application Flowmerce dans DZBuild.`,
      )
    )
      return;
    run("disconnect", (body) =>
      body?.menuLinkLeft
        ? {
            tone: "warning",
            text: `« ${name} » est déconnectée, mais le lien de réclamation n’a pas pu être retiré de son menu : retirez-le vous-même dans DZBuild. Désinstallez aussi l’application.`,
          }
        : {
            tone: "success",
            text: `« ${name} » est déconnectée de Flowmerce. Désinstallez aussi l’application dans DZBuild.`,
          },
    );
  };

  const spinner = (action: Action) =>
    pending &&
    running === action && (
      <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden />
    );

  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-[13px]">
          <div className="flex items-center gap-2.5">
            <h4 dir="auto" className="min-w-0 truncate font-semibold text-ink">
              {name}
            </h4>
            <span className={!c.active ? BADGE_NEUTRAL : c.needsReconnect ? BADGE_WARNING : BADGE_SUCCESS}>
              {!c.active ? "Déconnectée" : c.needsReconnect ? "À reconnecter" : "Active"}
            </span>
          </div>
          {c.active && (
            <p className="mt-0.5 tabular-nums text-body">Connectée le {fmtDate(c.connectedAt)}</p>
          )}
          {!c.active && added && (
            <p className="mt-0.5 text-body">
              Le lien de réclamation est peut-être encore dans son menu : retirez-le dans DZBuild.
            </p>
          )}
        </div>
        {c.active && (
          <button
            type="button"
            onClick={onDisconnect}
            disabled={pending}
            aria-label={`Déconnecter ${name}`}
            className={BTN_GHOST}
          >
            {spinner("disconnect")}
            Déconnecter
          </button>
        )}
      </div>

      {c.active && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[13px]">
              <p className="font-medium text-ink">Lien de réclamation dans le menu</p>
              <p className="mt-0.5 tabular-nums text-body">
                {c.menuLinkAddedAt ? `Ajouté le ${fmtDate(c.menuLinkAddedAt)}` : "Non ajouté"}
              </p>
            </div>
            {c.needsReconnect ? (
              available && (
                // Lien simple et non <Link> : jamais préchargé (voir DzbuildCard).
                <a href={CONNECT_URL} className={BTN_PRIMARY}>
                  Reconnecter la boutique
                </a>
              )
            ) : added ? (
              <button
                type="button"
                onClick={onRemove}
                disabled={pending}
                aria-label={`Retirer le lien du menu de ${name}`}
                className={BTN_GHOST}
              >
                {spinner("remove")}
                Retirer du menu
              </button>
            ) : (
              <button
                type="button"
                onClick={onAdd}
                disabled={pending || returnLink.status !== "ready"}
                aria-label={`Ajouter le lien au menu de ${name}`}
                aria-describedby={returnLink.status === "ready" ? undefined : hintId}
                className={BTN_PRIMARY}
              >
                {spinner("add")}
                Ajouter au menu
              </button>
            )}
          </div>

          {c.needsReconnect && (
            <p className="mt-2 text-[13px] leading-relaxed text-body">
              Reconnectez la boutique pour autoriser Flowmerce à modifier son menu.
            </p>
          )}
          {!c.needsReconnect && !added && returnLink.status !== "ready" && (
            <p id={hintId} className="mt-2 text-[13px] leading-relaxed text-body">
              {returnLink.status === "closed" ? (
                <>
                  Votre page de réclamation a besoin d&apos;une société de livraison pour retrouver
                  les colis.{" "}
                  <Link
                    href="/dashboard/delivery"
                    className={`font-semibold text-brand-ink underline underline-offset-2 ${FOCUS}`}
                  >
                    Connecter une société de livraison
                  </Link>
                </>
              ) : returnLink.status === "not_public" ? (
                "L’adresse publique de Flowmerce n’est pas configurée sur cette installation."
              ) : (
                "Votre lien est en cours de préparation. Rechargez la page."
              )}
            </p>
          )}

          {returnLink.url && (
            <div className="mt-3">
              <CopyField
                id={`dzbuild-link-${c.id}`}
                label={added ? "Votre page de réclamation" : "Pour l’ajouter vous-même, copiez ce lien :"}
                value={returnLink.url}
              />
            </div>
          )}
        </div>
      )}

      {message && <MessageBox message={message} className="mt-3" />}
    </li>
  );
}
