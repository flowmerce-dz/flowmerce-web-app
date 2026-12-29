import Link from "next/link";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";

// Onglets de /admin/partenaires : applications créées / candidatures reçues.
// Affichés seulement si le programme partenaires est ouvert (lib/partner-program.ts) :
// sans candidatures, il ne resterait qu'un onglet.
export function PartnerTabs({ active, newCount }: { active: "apps" | "applications"; newCount: number }) {
  if (!PARTNER_PROGRAM_ENABLED) return null;
  const tab = (key: "apps" | "applications", href: string, label: React.ReactNode) => (
    <Link
      href={href}
      aria-current={active === key ? "page" : undefined}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
        active === key ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
      }`}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Applications" className="inline-flex gap-1 rounded-lg bg-paper-2 p-1">
      {tab("apps", "/admin/partenaires", "Applications")}
      {tab(
        "applications",
        "/admin/partenaires/demandes",
        <>
          Demandes
          {newCount > 0 && (
            <span className="rounded-full bg-warning-fill px-1.5 text-[10px] font-bold leading-4 text-on-brand">{newCount}</span>
          )}
        </>,
      )}
    </nav>
  );
}
