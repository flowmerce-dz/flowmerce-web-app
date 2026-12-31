-- Motif et accord du client sur un refus à la livraison.
--
-- Additive : aucune table, colonne ni donnée supprimée. Les valeurs par défaut
-- valent pour les refus déjà enregistrés et pour ceux que l'ancien code écrit
-- encore pendant le déploiement : « non précisé », non partagé.

-- CreateEnum
CREATE TYPE "RefusalReason" AS ENUM ('UNSPECIFIED', 'REFUSED_NO_REASON', 'ORDER_DENIED', 'UNREACHABLE', 'DAMAGED', 'WRONG_PRODUCT', 'LATE');

-- AlterTable
ALTER TABLE "RefusalReport" ADD COLUMN     "reasonCode" "RefusalReason" NOT NULL DEFAULT 'UNSPECIFIED',
ADD COLUMN     "sharingConsent" BOOLEAN NOT NULL DEFAULT false;

-- Index sur les chiffres du téléphone : « 0555 11 22 33 » et « +213555112233 »
-- sont comparés sans leurs séparateurs (lib/customer-lookup.ts). Prisma ne décrit
-- pas les index sur expression : il ne les signale pas comme une dérive et ne les
-- supprime pas. L'expression doit rester celle des requêtes.
CREATE INDEX "Claim_customerPhone_digits_idx" ON "Claim" (regexp_replace("customerPhone", '[^0-9]', '', 'g'));
CREATE INDEX "RefusalReport_customerPhone_digits_idx" ON "RefusalReport" (regexp_replace("customerPhone", '[^0-9]', '', 'g'));
CREATE INDEX "CustomerFraudRecord_customerPhone_digits_idx" ON "CustomerFraudRecord" (regexp_replace("customerPhone", '[^0-9]', '', 'g'));
