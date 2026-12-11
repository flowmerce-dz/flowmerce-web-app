-- Intégrations livraison : identifiants API du marchand chez une société de
-- livraison (ZR Express pour commencer), chiffrés en AES-256-GCM.
-- Migration additive : nouveau type et nouvelle table, aucune table existante modifiée.

-- CreateEnum
CREATE TYPE "DeliveryProvider" AS ENUM ('ZR_EXPRESS');

-- CreateTable
CREATE TABLE "DeliveryIntegration" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "provider" "DeliveryProvider" NOT NULL,
    "credentials" TEXT NOT NULL,
    "externalAccountName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryIntegration_vendorId_provider_key" ON "DeliveryIntegration"("vendorId", "provider");

-- AddForeignKey
ALTER TABLE "DeliveryIntegration" ADD CONSTRAINT "DeliveryIntegration_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
