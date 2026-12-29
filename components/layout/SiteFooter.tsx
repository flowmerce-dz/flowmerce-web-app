import Link from "next/link";
import Image from "next/image";
import { Facebook, Instagram } from "lucide-react";
import { CONTACT, SOCIALS } from "@/lib/contact";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const FOOTER_LINK = `text-sm text-ink-2 hover:text-ink transition-colors duration-(--dur-short) rounded-control ${FOCUS}`;

// Les liens de la barre de navigation, repris à l'identique.
const NAV_LINKS = [
  { label: "Accueil", href: "/" },
  { label: "Tarifs", href: "/#tarifs" },
  { label: "Documentation", href: "/docs" },
  { label: "Contact", href: "/contact" },
];

// `href: null` = page pas encore écrite. On affiche l'entrée avec la mention
// « bientôt » plutôt qu'un lien mort : un 404 depuis son propre pied de page
// coûte plus cher en confiance qu'une promesse assumée.
// « Devenir partenaire » n'apparaît que si le programme est ouvert
// (lib/partner-program.ts).
const COMPANY_LINKS: { label: string; href: string | null }[] = [
  { label: "Ce que nous proposons", href: "/#plateforme" },
  ...(PARTNER_PROGRAM_ENABLED ? [{ label: "Devenir partenaire", href: "/devenir-partenaire" }] : []),
  { label: "À propos de nous", href: "/a-propos" },
];

// lucide ne fournit ni LinkedIn, ni TikTok, ni WhatsApp. Tracés officiels Simple Icons :
// une marque déposée ne s'approxime pas avec une icône générique.
function BrandIcon({ path, size = 16 }: { path: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      focusable="false"
    >
      <path d={path} />
    </svg>
  );
}

const TIKTOK_PATH =
  "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z";

const WHATSAPP_PATH =
  "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z";

const LINKEDIN_PATH =
  "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z";

const SOCIAL_ICONS: Record<string, React.ReactNode> = {
  LinkedIn: <BrandIcon path={LINKEDIN_PATH} />,
  Instagram: <Instagram size={16} strokeWidth={1.75} aria-hidden />,
  Facebook: <Facebook size={16} strokeWidth={1.75} aria-hidden />,
  TikTok: <BrandIcon path={TIKTOK_PATH} />,
  WhatsApp: <BrandIcon path={WHATSAPP_PATH} />,
};

// `span` est obligatoire : sans lui, la colonne retombe sur 1/12 de la grille
// et les libellés se cassent sur quatre lignes.
function FooterColumn({
  title,
  span,
  children,
}: {
  title: string;
  span: string;
  children: React.ReactNode;
}) {
  return (
    <div className={span}>
      <h2 className="mb-4 text-sm font-semibold tracking-normal text-ink">{title}</h2>
      {children}
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="pb-10">
      <div className="frame">
        <div className="border-t border-rule pt-16">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-12 lg:gap-8">

          <div className="sm:col-span-2 lg:col-span-6">
            <Link
              href="/"
              className={`inline-flex no-underline rounded-control ${FOCUS}`}
            >
              <Image src="/logos/logo-lockup.svg" alt="Flowmerce" width={175} height={35} />
            </Link>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-ink-2">
              Décisions de retour automatisées, et un réseau anti-fraude partagé
              entre boutiques algériennes.
            </p>
            <a
              href={`mailto:${CONTACT.email}`}
              className={`mt-4 inline-block break-all ${FOOTER_LINK} underline decoration-rule underline-offset-4 hover:decoration-ink`}
            >
              {CONTACT.email}
            </a>

            {/* Seuls les réseaux dont l'URL est renseignée (lib/contact.ts)
                sont affichés : un compte pas encore ouvert n'a rien à montrer. */}
            <ul className="mt-6 flex gap-2 list-none p-0">
              {SOCIALS.filter((s) => s.url).map((s) => (
                <li key={s.name}>
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={s.name}
                    className={`flex size-11 items-center justify-center rounded-control border border-rule bg-paper text-ink-2 transition-colors hover:border-edge hover:text-ink ${FOCUS}`}
                  >
                    {SOCIAL_ICONS[s.name]}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <FooterColumn title="Navigation" span="lg:col-span-3">
            <ul className="space-y-2.5 list-none p-0">
              {NAV_LINKS.map((l) => (
                <li key={l.label}>
                  <Link href={l.href} className={FOOTER_LINK}>
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </FooterColumn>

          <FooterColumn title="Entreprise" span="lg:col-span-3">
            <ul className="space-y-2.5 list-none p-0">
              {COMPANY_LINKS.map((l) => (
                <li key={l.label}>
                  {l.href ? (
                    <Link href={l.href} className={FOOTER_LINK}>
                      {l.label}
                    </Link>
                  ) : (
                    <span className="text-sm text-muted">
                      {l.label} (bientôt)
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </FooterColumn>

        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-3 border-t border-rule pt-6 text-sm text-muted sm:flex-row sm:items-center">
          <p>© 2026 Flowmerce. Tous droits réservés.</p>
          <p>Conçu pour le commerce algérien</p>
        </div>
        </div>
      </div>
    </footer>
  );
}
