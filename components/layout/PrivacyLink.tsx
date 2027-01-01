import Link from "next/link";
import { PRIVACY_PATH } from "@/lib/seo";

/**
 * Lien vers la politique de confidentialité, placé près d'un formulaire.
 * Nouvel onglet : la saisie en cours ne doit pas être perdue.
 */
export function PrivacyLink({ className }: { className: string }) {
  return (
    <Link href={PRIVACY_PATH} target="_blank" rel="noopener" className={className}>
      Lire la politique de confidentialité
      <span className="sr-only"> (nouvel onglet)</span>
    </Link>
  );
}
