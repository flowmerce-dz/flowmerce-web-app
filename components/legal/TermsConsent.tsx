import Link from "next/link";
import { AUTH_LINK } from "@/components/auth/AuthShell";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/seo";
import { TERMS_CHECKBOX_LABEL, TERMS_VERSION } from "@/lib/terms";

const LINK = `${AUTH_LINK} underline decoration-1 underline-offset-4`;

/** Nouvel onglet : l'écran en cours n'est pas perdu. */
function NewTabLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} target="_blank" rel="noopener" className={LINK}>
      {children}
      <span className="sr-only"> (nouvel onglet)</span>
    </Link>
  );
}

/**
 * Liens et case d'acceptation des conditions, décochée. Sa valeur est la version
 * affichée : le serveur refuse l'accord si une autre est parue entre-temps.
 */
export function TermsConsent({ ref }: { ref?: React.Ref<HTMLInputElement> }) {
  return (
    <div>
      <p className="text-[13px] leading-relaxed text-body">
        Lisez les <NewTabLink href={TERMS_PATH}>conditions d’utilisation</NewTabLink> et la{" "}
        <NewTabLink href={PRIVACY_PATH}>politique de confidentialité</NewTabLink>.
      </p>
      <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-control border border-line p-3.5 transition-colors hover:border-brand/40 has-checked:border-brand has-checked:bg-brand-soft">
        <input
          ref={ref}
          type="checkbox"
          name="terms"
          value={TERMS_VERSION}
          required
          className="mt-0.5 size-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
        <span className="text-[13px] leading-relaxed text-ink">{TERMS_CHECKBOX_LABEL}</span>
      </label>
    </div>
  );
}
