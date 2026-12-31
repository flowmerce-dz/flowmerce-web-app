// components/claims/DeliveryModeField.tsx — Flowmerce
//
// Mode de livraison et bureau (stop desk) d'un colis à créer, dans la fenêtre
// de confirmation d'une opération (ClaimLogistics.tsx).
//
//   · NOEST, MDM… : domicile ou stop desk ; en stop desk, un bureau à choisir ;
//   · Yalidine, Guepex (`choice.stopDeskOnly`) : jamais à domicile, seul le
//     bureau est demandé, et il est obligatoire.

import { AlertTriangle } from "lucide-react";
import { FIELD } from "@/components/dashboard/ui";
import type { DeliveryMode, DeliveryModeChoice } from "@/lib/delivery/types";

const LEGEND = "mb-2 block text-xs font-semibold text-ink";

export function DeliveryModeField({
  choice,
  provider,
  mode,
  station,
  onMode,
  onStation,
}: {
  choice: DeliveryModeChoice;
  /** Nom du transporteur, pour les textes. */
  provider: string;
  mode: DeliveryMode;
  /** Bureau choisi (`DeliveryDesk.code`) ; vide : aucun. */
  station: string;
  onMode: (mode: DeliveryMode) => void;
  onStation: (code: string) => void;
}) {
  const { desks, note, stopDeskOnly } = choice;

  return (
    <fieldset>
      <legend className={stopDeskOnly ? "sr-only" : LEGEND}>Mode de livraison</legend>
      {!stopDeskOnly && (
        <div className="flex flex-wrap gap-4 text-[13px] text-ink">
          {(["HOME", "STOP_DESK"] as const).map((m) => (
            <label key={m} className="flex items-center gap-2">
              <input
                type="radio"
                name="logistics-mode"
                checked={mode === m}
                onChange={() => onMode(m)}
                disabled={m === "STOP_DESK" && desks?.length === 0}
              />
              {m === "HOME" ? "À domicile" : "Stop desk (bureau)"}
            </label>
          ))}
        </div>
      )}
      {mode === "STOP_DESK" && desks && desks.length > 0 && (
        <div className={stopDeskOnly ? undefined : "mt-3"}>
          <label htmlFor="logistics-station" className="mb-1.5 block text-xs font-semibold text-ink">
            {stopDeskOnly ? `Bureau ${provider} (obligatoire)` : `Bureau ${provider}`}
          </label>
          <select
            id="logistics-station"
            value={station}
            onChange={(e) => onStation(e.target.value)}
            required={stopDeskOnly}
            aria-describedby={stopDeskOnly && note ? "logistics-station-note" : undefined}
            className={FIELD}
          >
            <option value="" disabled>Choisissez un bureau…</option>
            {desks.map((d) => (
              <option key={d.code} value={d.code}>
                {d.name}{d.commune && d.commune !== d.name ? ` (${d.commune})` : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      {note ? (
        <p id={stopDeskOnly ? "logistics-station-note" : undefined} className="mt-1.5 text-[12px] text-body">{note}</p>
      ) : choice.detected ? (
        <p className="mt-1.5 text-[12px] text-body">
          Prérempli avec le mode du colis d’origine ({choice.value === "HOME" ? "à domicile" : "stop desk"}).
        </p>
      ) : (
        <p role="status" className="mt-1.5 flex items-start gap-2 text-[12px] font-medium text-warning">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          Mode non détecté, vérifiez : « À domicile » est prérempli par défaut.
        </p>
      )}
    </fieldset>
  );
}
