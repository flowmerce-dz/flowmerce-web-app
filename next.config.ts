import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Build Docker uniquement : produit .next/standalone (serveur Node autonome).
  // Le build Vercel conserve le comportement par défaut.
  output: process.env.DOCKER_BUILD === "true" ? "standalone" : undefined,

  // `trailingSlash` reste à sa valeur par défaut (false). Activé, il faisait
  // répondre `POST /api/v1/returns` par un 308 vers `/api/v1/returns/` : les
  // clients HTTP qui suivent les redirections s'en accommodaient, mais pas
  // `curl` sans `-L` — c'est-à-dire l'exemple d'intégration de notre propre
  // documentation, qui ne soumettait donc rien du tout.
  // Documentation interne des transporteurs (docs/livraison/*.md), lue au
  // rendu par /admin/livraison/[doc] : embarquée dans le bundle serveur, le
  // traçage automatique ne suivant pas un chemin construit au runtime.
  outputFileTracingIncludes: {
    "/admin/livraison/*": ["./docs/livraison/*.md"],
  },

  // Le lien WhatsApp « Détails » porte un jeton dans son chemin : ces requêtes
  // ne sont pas journalisées par le serveur de développement.
  logging: {
    incomingRequests: {
      ignore: [/^\/mes-retours\/lien\//],
    },
  },
  images: {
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
  },
  // Historique client : jeton de lien WhatsApp dans l'URL, données personnelles
  // dans la page — jamais en cache, jamais transmis en Referer. Next applique
  // la dernière règle correspondante : elles viennent après la règle générale.
  {
    source: '/mes-retours',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ],
  },
  {
    source: '/mes-retours/:path*',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ],
  }];
}
};

export default nextConfig;