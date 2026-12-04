import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo";

// Portail de retour du client final. Chaque URL porte un jeton personnel :
// jamais indexée. La page est un composant client et ne peut pas exporter de
// métadonnées elle-même, d'où ce layout qui ne fait que les porter.
export const metadata: Metadata = {
  title: "Demande de retour",
  robots: NOINDEX,
};

export default function ReturnLayout({ children }: { children: React.ReactNode }) {
  return children;
}
