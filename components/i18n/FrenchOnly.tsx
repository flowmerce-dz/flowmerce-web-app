import { getLocale, getTranslations } from "next-intl/server";

/**
 * Contenu disponible en français seulement (documentation) : affiché en
 * français, de gauche à droite, avec un avis dans la langue du visiteur.
 * L'en-tête et le pied de page, eux, restent dans sa langue.
 *
 * L'avis est placé dans l'espace libre sous la barre de navigation fixe
 * (h-16) : il ne décale pas la page et défile avec elle.
 */
export async function FrenchOnly({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const t = await getTranslations("frenchOnly");

  return (
    <>
      {locale !== "fr" && (
        <div className="absolute inset-x-0 top-16 z-30 px-4 pt-3 sm:px-6">
          <p
            role="note"
            className="mx-auto max-w-4xl rounded-control bg-brand-soft px-3.5 py-2 text-[13px] text-ink"
          >
            {t("notice")}
          </p>
        </div>
      )}
      <div lang="fr" dir="ltr">
        {children}
      </div>
    </>
  );
}
