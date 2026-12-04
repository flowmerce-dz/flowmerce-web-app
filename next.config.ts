import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Langues de l'interface : configuration par requête dans i18n/request.ts.
const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  // Build Docker uniquement : produit .next/standalone (serveur Node autonome).
  // Les builds Vercel et Capacitor conservent le comportement par défaut.
  output: process.env.DOCKER_BUILD === "true" ? "standalone" : undefined,

  // Réservé au build Capacitor, qui sert des fichiers depuis le système de
  // fichiers de l'appareil et a besoin des slashs finaux.
  //
  // Il était actif partout, y compris sur le web : `POST /api/v1/returns`
  // répondait alors un 308 vers `/api/v1/returns/`. Les clients HTTP qui
  // suivent les redirections s'en accommodaient, mais pas `curl` sans `-L` —
  // c'est-à-dire l'exemple d'intégration de notre propre documentation, qui ne
  // soumettait donc rien du tout.
  trailingSlash: process.env.MOBILE_BUILD === "true",
  images: {
    unoptimized: process.env.MOBILE_BUILD === "true", 
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
        pathname: "/**",
      },
    ],
  },
  async headers() {
  return [{
    // Toute copie du site servie sur un autre hôte que le domaine canonique
    // (alias *.vercel.app de production, prévisualisations, IP) est exclue de
    // l'index. flowmerce-dz.com sans www n'atteint jamais l'application :
    // Vercel le redirige en 308 vers www. Doit rester aligné sur SITE_URL
    // (lib/seo.ts).
    source: '/:path*',
    missing: [{ type: 'host', value: 'www\\.flowmerce-dz\\.com' }],
    headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
  }, {
    source: '/(.*)',
    headers: [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=()' },
      // HSTS — 2 ans. Volontairement sans `includeSubDomains` ni `preload` :
      // les deux sont retenus par le navigateur pendant toute la durée du
      // max-age, donc quasi irréversibles. Les ajouter une fois confirmé
      // qu'aucun sous-domaine ne sert en clair.
      { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
    ],
  }];
}
};

export default withNextIntl(nextConfig);