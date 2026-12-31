// components/claims/CommuneField.tsx — Flowmerce
//
// Commune du client, dans la fenêtre de confirmation d'une opération
// (ClaimLogistics.tsx), quand le transporteur ne donne pas celle du colis
// d'origine (Ecotrack : `deliveryMode.communes`). Choix obligatoire, sans
// présélection ; en stop desk, seules les communes avec un bureau.

import { AlertTriangle } from "lucide-react";
import { FIELD } from "@/components/dashboard/ui";
import { communesForMode, type DeliveryCommune, type DeliveryMode } from "@/lib/delivery/types";

export function CommuneField({
  communes,
  provider,
  mode,
  commune,
  onCommune,
}: {
  communes: DeliveryCommune[];
  /** Nom du transporteur, pour les textes. */
  provider: string;
  mode: DeliveryMode;
  /** Commune choisie (`DeliveryCommune.name`) ; vide : aucune. */
  commune: string;
  onCommune: (name: string) => void;
}) {
  const options = communesForMode(communes, mode);

  if (options.length === 0) {
    return (
      <p role="status" className="flex items-start gap-2 text-[12px] font-medium text-warning">
        <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
        {provider} n’a aucun bureau dans cette wilaya : choisissez « À domicile ».
      </p>
    );
  }

  return (
    <div>
      <label htmlFor="logistics-commune" className="mb-1.5 block text-xs font-semibold text-ink">
        Commune du client (obligatoire)
      </label>
      <select
        id="logistics-commune"
        value={commune}
        onChange={(e) => onCommune(e.target.value)}
        required
        aria-describedby="logistics-commune-note"
        className={FIELD}
      >
        <option value="" disabled>Choisissez une commune…</option>
        {options.map((c) => (
          <option key={c.name} value={c.name}>{c.name}</option>
        ))}
      </select>
      <p id="logistics-commune-note" aria-live="polite" className="mt-1.5 text-[12px] text-body">
        {provider} n’indique pas la commune du colis d’origine.
        {mode === "STOP_DESK" && " Seules les communes avec un bureau sont proposées."}
      </p>
    </div>
  );
}
