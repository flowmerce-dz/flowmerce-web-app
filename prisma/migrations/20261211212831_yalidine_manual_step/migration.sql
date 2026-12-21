-- Transporteur Yalidine, et étape manuelle d'une opération logistique : ce que
-- le transporteur ne fait pas et que le marchand confirme lui-même
-- (« Remboursement effectué », « Produit reçu »).
-- Migration additive : aucune table créée (pas de RLS à ajouter), colonnes
-- nullables, aucune donnée existante modifiée. Les opérations ZR Express
-- gardent `manualStep` nul.

-- CreateEnum
CREATE TYPE "DeliveryManualStep" AS ENUM ('REFUND_PAID', 'PRODUCT_RECEIVED');

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'YALIDINE';

-- AlterTable
ALTER TABLE "DeliveryOperation" ADD COLUMN     "manualConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "manualConfirmedById" TEXT,
ADD COLUMN     "manualStep" "DeliveryManualStep";

-- Pas de confirmation sans étape manuelle.
ALTER TABLE "DeliveryOperation" ADD CONSTRAINT "DeliveryOperation_manual_confirmation_check"
  CHECK ("manualStep" IS NOT NULL OR ("manualConfirmedAt" IS NULL AND "manualConfirmedById" IS NULL));
