import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/seo'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { PartnerDocs } from '@/components/docs/PartnerDocs'

export const metadata: Metadata = pageMetadata({
  title: 'Connecter une plateforme',
  description:
    'Guide pour les plateformes e-commerce : connexion du vendeur à Flowmerce (autorisation avec PKCE), clé API, ouverture du tableau de bord, statut et révocation.',
  path: '/docs/developpeurs/partenaires',
})

// Coquille serveur : l'en-tête a besoin de `auth()` côté serveur.
export default function DocsPartnersPage() {
  return (
    <div className="min-h-dvh bg-page text-ink font-sans">
      <SiteHeader />
      <PartnerDocs />
      <SiteFooter />
    </div>
  )
}
