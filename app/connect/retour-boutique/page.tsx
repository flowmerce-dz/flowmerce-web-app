import type { Metadata } from "next";
import { RelayToStore } from "./RelayToStore";

// Adresse de retour des extensions distribuées aux marchands (lib/partners/public-platform.ts).
export const metadata: Metadata = {
  title: "Retour vers votre boutique | Flowmerce",
  robots: { index: false, follow: false },
};

export default function RetourBoutiquePage() {
  return <RelayToStore />;
}
