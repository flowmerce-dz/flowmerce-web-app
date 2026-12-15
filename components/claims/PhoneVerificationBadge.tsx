// Pastille « Téléphone non vérifié » d'une réclamation déposée depuis le
// portail de retour sans compte (`Claim.customerPhoneVerified === false`) :
// le transporteur ne fournit pas le téléphone du colis (Yalidine, Guepex), le
// client n'a donc pas pu être identifié par son téléphone. Rien pour les
// autres valeurs (null : canal par clé API ; true : téléphone conforme).
// Composant serveur, même forme que les pastilles de ShipmentBadges.

export function PhoneVerificationBadge({ verified }: { verified: boolean | null }) {
  if (verified !== false) return null
  return (
    <span
      className="inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-[10px] font-semibold text-warning"
      title="Demande déposée sans compte : le transporteur masque le téléphone du colis, il n'a pas pu être comparé."
    >
      Téléphone non vérifié
    </span>
  )
}
