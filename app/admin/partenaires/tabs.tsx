import Link from "next/link";

// Onglets de /admin/partenaires : plateformes créées / candidatures reçues.
export function PartnerTabs({ active, newCount }: { active: "apps" | "applications"; newCount: number }) {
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
    <nav aria-label="Partenaires" className="inline-flex gap-1 rounded-lg bg-paper-2 p-1">
      {tab("apps", "/admin/partenaires", "Plateformes")}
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
