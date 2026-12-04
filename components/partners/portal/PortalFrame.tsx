import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";

/** Cadre des pages /espace-partenaire. */
export function PortalFrame({ children, narrow = false }: { children: React.ReactNode; narrow?: boolean }) {
  return (
    <div className="min-h-dvh flex flex-col bg-page text-ink font-sans">
      <SiteHeader />
      <main className="flex-1 flex px-4 sm:px-6 pt-28 pb-16 sm:pt-32 sm:pb-24">
        <div className={`w-full m-auto ${narrow ? "max-w-md" : "max-w-3xl"}`}>
          {children}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
