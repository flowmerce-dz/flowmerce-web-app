-- Opérations logistiques : issue incertaine et doublons (audit
-- docs/securite/audit-livraison-2026-12.md, constats C2, C8 et C9).
--
--   · DeliveryOperationRequestStatus.UNKNOWN : création peut-être faite chez
--     le transporteur (délai dépassé, réseau, 5xx…) ; relance libre interdite,
--     l'opération est d'abord recherchée chez lui (lib/delivery/operations.ts) ;
--   · DeliveryOperation.externalReference : référence déterministe envoyée au
--     transporteur, clé de cette recherche ;
--   · DeliveryOperation.*NotifiedAt : chaque notification de l'opération ne
--     part qu'une fois ;
--   · DeliveryParcel.externalParcelId : unique par opération, et non plus sur
--     toute la table (deux sociétés Ecotrack peuvent attribuer le même n°).
--
-- Migration additive pour les données : aucune ligne modifiée ni supprimée.
-- Tables déjà sous RLS (migration 20261211133633), aucune table créée.

-- AlterEnum
ALTER TYPE "DeliveryOperationRequestStatus" ADD VALUE 'UNKNOWN';

-- AlterTable
ALTER TABLE "DeliveryOperation" ADD COLUMN "externalReference" TEXT,
ADD COLUMN "createdNotifiedAt" TIMESTAMP(3),
ADD COLUMN "completedNotifiedAt" TIMESTAMP(3),
ADD COLUMN "failedNotifiedAt" TIMESTAMP(3);

-- DropIndex
DROP INDEX "DeliveryParcel_externalParcelId_key";

-- DropIndex
DROP INDEX "DeliveryParcel_operationId_idx";

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryParcel_operationId_externalParcelId_key" ON "DeliveryParcel"("operationId", "externalParcelId");

-- CreateIndex
CREATE INDEX "DeliveryParcel_externalParcelId_idx" ON "DeliveryParcel"("externalParcelId");
