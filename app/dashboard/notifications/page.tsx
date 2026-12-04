// /dashboard/notifications — canaux de notification du vendeur.
//
// Telegram : comptes reliés, connexion (lien t.me à usage unique),
// déconnexion, résumé du matin et reprise après une pause. WhatsApp et
// e-mail sont décrits ; leurs réglages viendront ici.

import { Mail, MessageCircle, Send } from "lucide-react";
import { BTN_GHOST, BTN_PRIMARY, Card, CardTitle, PageHeader } from "@/components/dashboard/ui";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { checkVendorAccess } from "@/lib/vendorGuard";
import { isTelegramConfigured } from "@/lib/telegram/client";
import { listVendorLinks } from "@/lib/telegram/links";
import { ConnectTelegramButton } from "@/components/telegram/ConnectTelegramButton";
import { connectTelegramAction, disconnectTelegramAction, updateTelegramSettingsAction } from "./actions";

export const dynamic = "force-dynamic";

const ALGIERS = "Africa/Algiers";

const fmtDate = (d: Date) =>
  d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: ALGIERS });

const fmtDateTime = (d: Date) =>
  d.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: ALGIERS });

export default async function NotificationsPage() {
  await checkVendorAccess();
  const session = await getSessionServer();

  const vendor = session?.user?.id
    ? await prisma.vendor.findUnique({ where: { userId: session.user.id }, select: { id: true } })
    : null;
  const configured = isTelegramConfigured("vendor");
  const links = vendor && configured ? await listVendorLinks(vendor.id) : [];
  const now = Date.now();

  return (
    <div className="w-full max-w-3xl space-y-6 p-5 sm:p-10">
      <PageHeader title="Notifications" subtitle="Choisissez où vous recevez les nouvelles réclamations." />

      <Card>
        <CardTitle>
          <span className="inline-flex items-center gap-2">
            <Send size={15} aria-hidden className="text-brand-ink" />
            Telegram
          </span>
        </CardTitle>
        <p className="text-[13px] leading-relaxed text-body">
          Recevez chaque nouvelle réclamation sur Telegram, en arabe, anglais et français, avec la
          recommandation de l&apos;IA et un bouton vers la réclamation.
        </p>

        {!configured ? (
          <p className="mt-4 text-[13px] text-faint">
            Telegram n&apos;est pas encore configuré sur cette installation.
          </p>
        ) : (
          <>
            <div className="mt-5">
              <h3 className="mb-2 text-[12px] font-semibold text-body">Comptes connectés</h3>
              {links.length === 0 ? (
                <p className="text-[13px] text-faint">Aucun compte Telegram connecté.</p>
              ) : (
                <ul className="m-0 list-none divide-y divide-line rounded-control border border-line p-0">
                  {links.map((link) => {
                    const paused = link.pausedUntil !== null && link.pausedUntil.getTime() > now;
                    return (
                      <li key={link.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0 text-[13px]">
                          <p dir="auto" className="truncate font-semibold text-ink">
                            {link.telegramName ?? "Compte Telegram"}
                          </p>
                          <p className="mt-0.5 text-faint">Connecté le {fmtDate(link.createdAt)}</p>
                          <p className="mt-0.5 text-body">
                            Résumé du matin (9 h) : {link.dailySummary ? "activé" : "désactivé"}
                          </p>
                          {paused && link.pausedUntil && (
                            <p className="mt-0.5 font-semibold text-amber-700">
                              ⏸ En pause jusqu&apos;au {fmtDateTime(link.pausedUntil)}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {paused && (
                            <form action={updateTelegramSettingsAction}>
                              <input type="hidden" name="linkId" value={link.id} />
                              <input type="hidden" name="action" value="resume" />
                              <button type="submit" className={BTN_GHOST}>Reprendre</button>
                            </form>
                          )}
                          <form action={updateTelegramSettingsAction}>
                            <input type="hidden" name="linkId" value={link.id} />
                            <input type="hidden" name="action" value={link.dailySummary ? "morning-off" : "morning-on"} />
                            <button type="submit" className={BTN_GHOST}>
                              {link.dailySummary ? "Désactiver le résumé" : "Activer le résumé"}
                            </button>
                          </form>
                          <form action={disconnectTelegramAction}>
                            <input type="hidden" name="linkId" value={link.id} />
                            <button type="submit" className={BTN_GHOST}>Déconnecter</button>
                          </form>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="mt-5">
              <ConnectTelegramButton
                action={connectTelegramAction}
                label={links.length === 0 ? "Connecter Telegram" : "Connecter un autre compte"}
                errorText="Le lien Telegram n’a pas pu être créé. Réessayez."
                className={BTN_PRIMARY}
              />
            </div>
            <p className="mt-2 text-[12px] text-faint">
              Le lien s&apos;ouvre dans Telegram : appuyez sur « Démarrer ». Il est valable 30 minutes et
              ne sert qu&apos;une fois.
            </p>
            {links.length > 0 && (
              <p className="mt-1 text-[12px] text-faint">
                Dans Telegram, envoyez /menu pour les réclamations en attente, le résumé, la recherche
                par numéro de commande et les réglages (pause, langue).
              </p>
            )}
            <p className="mt-1 text-[12px] text-faint">
              Un e-mail d&apos;alerte est envoyé à l&apos;adresse de votre compte à chaque nouvelle connexion.
            </p>
          </>
        )}
      </Card>

      <Card>
        <CardTitle>Autres canaux</CardTitle>
        <ul className="m-0 list-none space-y-2.5 p-0 text-[13px] text-body">
          <li className="flex items-start gap-2.5">
            <MessageCircle size={15} aria-hidden className="mt-0.5 shrink-0 text-faint" />
            WhatsApp : envoyé au numéro de votre boutique.
          </li>
          <li className="flex items-start gap-2.5">
            <Mail size={15} aria-hidden className="mt-0.5 shrink-0 text-faint" />
            E-mail : les décisions sont envoyées par e-mail à vos clients.
          </li>
        </ul>
      </Card>
    </div>
  );
}
