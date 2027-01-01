// Applications Flowmerce pour boutiques : même bloc dans /docs et
// /docs/developpeurs. Chaque page garde son propre titre.

import { CarrierLogo } from '@/components/delivery/CarrierLogo'
import { STORE_PLATFORMS } from '@/lib/store-platforms'

// Commun aux trois applications (dépôts flowmerce-shopify-app,
// flowmerce-youcan-app et flowmerce-woocommerce).
const FEATURES = [
  {
    title: 'Réclamations.',
    desc: 'L’application vous donne le lien de votre page de réclamation, hébergée par Flowmerce. Ajoutez-le au menu ou au pied de page de votre boutique. La page accepte les demandes dès qu’une société de livraison est connectée.',
  },
  {
    title: 'Refus à la livraison.',
    desc: 'Signalez un colis refusé ou non récupéré depuis vos commandes, avec son motif.',
  },
  {
    title: 'Accès direct.',
    desc: 'Le bouton « Ouvrir Flowmerce » mène à votre tableau de bord, sans mot de passe.',
  },
]

export function StoreApps() {
  return (
    <div className="bg-surface border border-line rounded-card p-5 sm:p-8">
      <p className="text-sm text-body leading-relaxed max-w-2xl">
        Votre boutique est sur Shopify, YouCan ou WooCommerce ? Installez l’application Flowmerce
        sur votre plateforme et reliez-la à votre compte. La clé API est créée pendant la
        connexion : vous n’avez pas à en générer une.
      </p>
      <ul className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
        {STORE_PLATFORMS.map((p) => (
          <li key={p.name} className="flex items-center gap-3 text-sm font-semibold text-ink">
            <CarrierLogo logo={p.logo} />
            {p.name}
          </li>
        ))}
      </ul>
      <p className="mt-8 text-sm font-semibold text-ink">Les trois applications font la même chose :</p>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-body leading-relaxed max-w-2xl">
        {FEATURES.map((f) => (
          <li key={f.title}>
            <strong className="text-ink">{f.title}</strong> {f.desc}
          </li>
        ))}
      </ul>
    </div>
  )
}
