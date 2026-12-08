import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Journal des requêtes de `next dev` (développement seulement) : il écrit l'URL
  // complète. Les URL qui portent un ticket, une demande de connexion ou un jeton
  // de retour en sont écartées ; les autres requêtes restent journalisées.
  logging: {
    incomingRequests: {
      ignore: [/^\/connect\/(authorize|entree)\?/, /^\/(api\/)?return\/ret_/],
    },
  },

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
  },
  // Pages /connect/* et API partenaires : tickets et jetons en URL ou en
  // réponse — jamais en cache, jamais transmis en Referer. Next applique la
  // dernière règle correspondante : ces règles restent après la règle générale.
  {
    source: '/connect/:path*',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ],
  },
  // Espace partenaire : jeton d'invitation (fragment), session, secret affiché
  // une fois — jamais en cache, jamais transmis en Referer.
  {
    source: '/espace-partenaire',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ],
  },
  {
    source: '/espace-partenaire/:path*',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ],
  },
  {
    source: '/api/partners/:path*',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ],
  }];
}
};

export default nextConfig;