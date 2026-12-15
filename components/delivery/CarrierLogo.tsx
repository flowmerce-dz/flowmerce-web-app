// Vignette du logo d'une société de livraison, même taille pour toutes.
//
// Utilisée par le dashboard vendeur (DeliveryProviderCard) et les pages admin
// « API livraison ». Sans fichier de logo (`logo` absent dans
// lib/delivery/providers.ts), la vignette affiche une icône de camion neutre :
// on n'invente jamais le logo d'une société.

import Image from "next/image";
import { Truck } from "lucide-react";
import type { DeliveryProviderInfo } from "@/lib/delivery/providers";

export function CarrierLogo({
  logo,
  size = 44,
  className = "",
}: {
  logo: DeliveryProviderInfo["logo"];
  /** Côté en pixels : 44 (listes) ou 40 (en-tête de doc). */
  size?: 40 | 44;
  /** Classes ajoutées (ex. anneau de l'empilement des logos). */
  className?: string;
}) {
  const box = size === 40 ? "size-10" : "size-11";
  if (!logo) {
    return (
      <span
        aria-hidden
        className={`relative flex ${box} shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-page text-body ${className}`}
      >
        <Truck size={size === 40 ? 18 : 20} strokeWidth={1.75} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={`relative flex ${box} shrink-0 items-center justify-center overflow-hidden rounded-control bg-surface ${
        logo.bleed ? "" : `border border-line ${logo.tight ? "p-0.5" : "p-1.5"}`
      } ${className}`}
    >
      <Image src={logo.src} alt="" width={size} height={size} className="size-full object-contain" />
    </span>
  );
}
