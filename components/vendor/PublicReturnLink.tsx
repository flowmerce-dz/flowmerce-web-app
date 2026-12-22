// Lien public du portail de retour sans compte (`/r/<slug>`), affiché dans le
// profil du marchand pour qu'il le diffuse à ses clients. Lecture seule : le
// slug est attribué à la création du compte et n'est jamais modifiable.

import { CopyField } from "@/components/dashboard/CopyField";
import { Card, CardTitle } from "@/components/dashboard/ui";

export function PublicReturnLink({ url }: { url: string | null }) {
  return (
    <Card className="mb-6">
      <CardTitle>Lien de retour pour vos clients</CardTitle>
      <p className="mb-3 text-[13px] text-body">
        Vos clients sans compte y retrouvent leur colis livré avec leur numéro de suivi et leur
        téléphone, puis déposent leur demande de retour.
      </p>
      {url ? (
        <CopyField id="public-return-link" label="Lien de retour" labelHidden value={url} />
      ) : (
        <p className="text-[13px] text-faint">Lien en cours de préparation. Rechargez la page.</p>
      )}
    </Card>
  );
}
