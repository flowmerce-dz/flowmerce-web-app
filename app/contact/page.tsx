import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { ContactForm } from "@/components/contact/ContactForm";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { CONTACT, whatsappUrl } from "@/lib/contact";
import { Mail, MessageCircle } from "lucide-react";

export const metadata: Metadata = pageMetadata({
  title: "Contact",
  description:
    "Une question sur Flowmerce, le réseau anti-fraude ou l’intégration API ? Écrivez-nous par formulaire, email ou WhatsApp : réponse sous un jour ouvré.",
  path: "/contact",
});

const STROKE = 1.75;

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const LINK_BTN = `inline-flex h-12 items-center gap-2 rounded-control border border-rule bg-paper px-5 text-md font-semibold text-ink transition-[border-color,transform] duration-(--dur-short) hover:border-edge active:translate-y-px ${FOCUS}`;

// Resserré pour tenir l’écran (gate 58). La troisième promesse (« la
// documentation couvre déjà l’API ») est portée par le lien vers /docs.
const POINTS = [
  "Réponse sous un jour ouvré, à l’adresse que vous indiquez.",
  "Rien n’est publié : votre message n’alimente aucun réseau ni aucun score.",
];

export default function ContactPage() {
  return (
    // `flex flex-col` + `flex-1` sur main : sur un écran plus haut que le
    // contenu, le pied de page est poussé en bas au lieu de flotter au milieu.
    <div className="site min-h-dvh flex flex-col">
      <SiteHeader />

      <main className="flex-1 flex min-h-dvh pt-28 pb-16 sm:pt-32 sm:pb-24">
        {/* `m-auto` plutôt que `items-center` : quand le contenu dépasse la
            hauteur disponible (mobile), les marges auto tombent à zéro au lieu
            de rendre le haut du bloc inatteignable. */}
        <div className="frame m-auto grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-x-8">

          <div className="lg:col-span-5">
            <h1>Parlons de vos retours.</h1>
            <p className="lead mt-6 text-ink-2">
              Une question sur le réseau anti-fraude, la politique de retour ou
              l’intégration API ? Écrivez-nous, une personne vous répond.
            </p>

            <div className="mt-8 flex flex-wrap gap-3">
              {whatsappUrl && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={LINK_BTN}
                >
                  <MessageCircle size={18} strokeWidth={STROKE} aria-hidden />
                  WhatsApp
                </a>
              )}
              <a href={`mailto:${CONTACT.email}`} className={LINK_BTN}>
                <Mail size={18} strokeWidth={STROKE} aria-hidden />
                {CONTACT.email}
              </a>
            </div>

            <ul className="mt-10 list-none border-t border-rule p-0">
              {POINTS.map((p) => (
                <li key={p} className="border-b border-rule py-4 text-ink-2">
                  {p}
                </li>
              ))}
            </ul>

            <Link
              href="/docs"
              className={`mt-8 inline-flex whitespace-nowrap text-md font-semibold text-accent underline decoration-1 underline-offset-4 hover:text-accent-hover rounded-control ${FOCUS}`}
            >
              Lire la documentation
            </Link>
          </div>

          <div className="lg:col-span-6 lg:col-start-7">
            <ContactForm />
          </div>

        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
