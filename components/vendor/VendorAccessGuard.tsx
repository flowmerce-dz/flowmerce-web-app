"use client";

/**
 * VendorAccessGuard
 * À placer en haut des pages client du dashboard (api-keys, return-policy).
 * Redirige vers /dashboard si le compte est bloqué, ou si les conditions
 * d'utilisation sont à accepter (le serveur y affiche alors l'écran d'accord).
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { TERMS_REQUIRED_CODE } from "@/lib/terms";

export function VendorAccessGuard() {
  const router = useRouter();

  useEffect(() => {
    fetch("/api/vendors/me")
      .then((r) => r.json())
      .then((data) => {
        if (data.noVendor || data.isBlocked || data.code === TERMS_REQUIRED_CODE) {
          router.replace("/dashboard");
        }
      })
      .catch(() => {});
  }, [router]);

  return null;
}