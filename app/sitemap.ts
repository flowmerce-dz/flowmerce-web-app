import type { MetadataRoute } from "next";
import { PUBLIC_PATHS, SITE_URL } from "@/lib/seo";

// Pages publiques uniquement. Ni `lastModified`, ni `priority`, ni
// `changeFrequency` : Google ignore les deux derniers, et une date inventée
// (l'heure du build) ferait croire à une mise à jour à chaque déploiement.
export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PATHS.map((path) => ({
    url: path === "/" ? SITE_URL : `${SITE_URL}${path}`,
  }));
}
