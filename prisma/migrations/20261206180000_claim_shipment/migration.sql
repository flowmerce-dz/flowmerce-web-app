-- Colis du transporteur rattaché à une réclamation, et unicité par produit.
--
-- Sans perte de données : deux colonnes ajoutées (l'une avec une valeur par
-- défaut, l'autre nullable), une table et deux enums créés. Aucune ligne
-- existante n'est modifiée.
--
-- Unicité des réclamations :
--   avant  : UNIQUE (vendorId, orderId)
--   après  : UNIQUE (vendorId, orderId, orderLineKey), orderLineKey = '' par défaut
-- Toutes les réclamations existantes reçoivent '' : la nouvelle contrainte
-- accepte exactement les mêmes lignes que l'ancienne, et tant que la clé reste
-- vide (marchand sans transporteur, produit non identifié) elle garantit la
-- même chose. Seule claim-ingestion écrit une autre clé : `zr:<colis>:<SKU>`.
--
-- La nouvelle contrainte est créée AVANT la suppression de l'ancienne : à
-- aucun moment la table n'est sans garantie d'unicité, même si cette migration
-- n'était pas exécutée dans une seule transaction.

-- CreateEnum
CREATE TYPE "ClaimVerificationStatus" AS ENUM ('VERIFIED', 'PARCEL_NOT_FOUND', 'UNVERIFIED');

-- CreateEnum
CREATE TYPE "ClaimShipmentFlag" AS ENUM ('PHONE_MISMATCH', 'PRODUCT_NOT_MATCHED');

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "orderLineKey" TEXT NOT NULL DEFAULT '';

-- CreateIndex (nouvelle unicité, avant suppression de l'ancienne)
CREATE UNIQUE INDEX "Claim_vendorId_orderId_orderLineKey_key" ON "Claim"("vendorId", "orderId", "orderLineKey");

-- DropIndex
DROP INDEX "Claim_vendorId_orderId_key";

-- AlterTable
ALTER TABLE "ReturnSession" ADD COLUMN     "productSku" TEXT;

-- CreateTable
CREATE TABLE "ClaimShipment" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "provider" "DeliveryProvider" NOT NULL,
    "externalParcelId" TEXT,
    "trackingNumber" TEXT,
    "externalOrderId" TEXT NOT NULL,
    "matchedProductSku" TEXT,
    "matchedProductName" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "verificationStatus" "ClaimVerificationStatus" NOT NULL,
    "flags" "ClaimShipmentFlag"[],
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClaimShipment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimShipment_claimId_key" ON "ClaimShipment"("claimId");

-- CreateIndex
-- Un produit d'un colis ne peut être réclamé qu'une fois. Postgres tient les
-- NULL pour distincts (NULLS DISTINCT, comportement par défaut) : la contrainte
-- ne s'applique que lorsque le colis ET le SKU sont connus, ce qui équivaut à
-- un index partiel « WHERE externalParcelId IS NOT NULL AND matchedProductSku
-- IS NOT NULL », tout en restant décrit par le schéma Prisma.
CREATE UNIQUE INDEX "ClaimShipment_provider_externalParcelId_matchedProductSku_key" ON "ClaimShipment"("provider", "externalParcelId", "matchedProductSku");

-- AddForeignKey
ALTER TABLE "ClaimShipment" ADD CONSTRAINT "ClaimShipment_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;
