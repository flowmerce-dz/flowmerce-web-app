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
import { getLocale, getTranslations } from "next-intl/server";
import { formatDate, formatDateTime } from "@/i18n/format";
import type { Locale } from "@/i18n/config";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  await checkVendorAccess();
  const session = await getSessionServer();
  const t = await getTranslations("notifications");
  const locale = (await getLocale()) as Locale;

  const vendor = session?.user?.id
    ? await prisma.vendor.findUnique({ where: { userId: session.user.id }, select: { id: true } })
    : null;
  const configured = isTelegramConfigured("vendor");
  const links = vendor && configured ? await listVendorLinks(vendor.id) : [];
  const now = Date.now();

  return (
    <div className="w-full max-w-3xl space-y-6 p-5 sm:p-10">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <Card>
        <CardTitle>
          <span className="inline-flex items-center gap-2">
            <Send size={15} aria-hidden className="text-brand-ink rtl:-scale-x-100" />
            {t("telegram")}
          </span>
        </CardTitle>
        <p className="text-[13px] leading-relaxed text-body">{t("telegramIntro")}</p>

        {!configured ? (
          <p className="mt-4 text-[13px] text-faint">{t("notConfigured")}</p>
        ) : (
          <>
            <div className="mt-5">
              <h3 className="mb-2 text-[12px] font-semibold text-body">{t("connectedAccounts")}</h3>
              {links.length === 0 ? (
                <p className="text-[13px] text-faint">{t("noAccounts")}</p>
              ) : (
                <ul className="m-0 list-none divide-y divide-line rounded-control border border-line p-0">
                  {links.map((link) => {
                    const paused = link.pausedUntil !== null && link.pausedUntil.getTime() > now;
                    return (
                      <li key={link.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0 text-[13px]">
                          <p dir="auto" className="truncate font-semibold text-ink">
                            {link.telegramName ?? t("defaultAccountName")}
                          </p>
                          <p className="mt-0.5 text-faint">{t("connectedOn", { date: formatDate(link.createdAt, locale) })}</p>
                          <p className="mt-0.5 text-body">
                            {link.dailySummary ? t("morningOn") : t("morningOff")}
                          </p>
                          {paused && link.pausedUntil && (
                            <p className="mt-0.5 font-semibold text-amber-700">
                              {t("pausedUntil", { date: formatDateTime(link.pausedUntil, locale) })}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {paused && (
                            <form action={updateTelegramSettingsAction}>
                              <input type="hidden" name="linkId" value={link.id} />
                              <input type="hidden" name="action" value="resume" />
                              <button type="submit" className={BTN_GHOST}>{t("resume")}</button>
                            </form>
                          )}
                          <form action={updateTelegramSettingsAction}>
                            <input type="hidden" name="linkId" value={link.id} />
                            <input type="hidden" name="action" value={link.dailySummary ? "morning-off" : "morning-on"} />
                            <button type="submit" className={BTN_GHOST}>
                              {link.dailySummary ? t("disableSummary") : t("enableSummary")}
                            </button>
                          </form>
                          <form action={disconnectTelegramAction}>
                            <input type="hidden" name="linkId" value={link.id} />
                            <button type="submit" className={BTN_GHOST}>{t("disconnect")}</button>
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
                label={links.length === 0 ? t("connect") : t("connectAnother")}
                errorText={t("linkError")}
                className={BTN_PRIMARY}
              />
            </div>
            <p className="mt-2 text-[12px] text-faint">{t("linkHint")}</p>
            {links.length > 0 && (
              <p className="mt-1 text-[12px] text-faint">{t("menuHint")}</p>
            )}
          </>
        )}
      </Card>

      <Card>
        <CardTitle>{t("otherChannels")}</CardTitle>
        <ul className="m-0 list-none space-y-2.5 p-0 text-[13px] text-body">
          <li className="flex items-start gap-2.5">
            <MessageCircle size={15} aria-hidden className="mt-0.5 shrink-0 text-faint" />
            {t("whatsapp")}
          </li>
          <li className="flex items-start gap-2.5">
            <Mail size={15} aria-hidden className="mt-0.5 shrink-0 text-faint" />
            {t("email")}
          </li>
        </ul>
      </Card>
    </div>
  );
}
