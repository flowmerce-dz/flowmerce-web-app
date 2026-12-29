import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { pageMetadata } from '@/lib/seo'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { PartnerDocs } from '@/components/docs/PartnerDocs'
import { PARTNER_PROGRAM_ENABLED } from '@/lib/partner-program'

// 404 tant que le programme partenaires est masqué (lib/partner-program.ts).
export const metadata: Metadata = PARTNER_PROGRAM_ENABLED ? pageMetadata({
  title: 'Connecter une plateforme',
  description:
    'Guide pour les plateformes e-commerce : connexion du vendeur à Flowmerce (autorisation avec PKCE), clé API, ouverture du tableau de bord, statut et révocation.',
  path: '/docs/developpeurs/partenaires',
}) : {}

// Coquille serveur : l'en-tête a besoin de `auth()` côté serveur.
export default function DocsPartnersPage() {
  if (!PARTNER_PROGRAM_ENABLED) notFound()
  return (
    <div className="min-h-dvh bg-page text-ink font-sans">
      <SiteHeader />
      <PartnerDocs />
      <SiteFooter />
    </div>
  )
}
