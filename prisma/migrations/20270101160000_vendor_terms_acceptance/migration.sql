-- Acceptation des conditions d'utilisation par les marchands.
--
-- Additive : une nouvelle table, aucune donnée existante modifiée. L'ancien code
-- l'ignore et continue de fonctionner pendant le déploiement.

-- CreateTable
CREATE TABLE "VendorTermsAcceptance" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VendorTermsAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VendorTermsAcceptance_vendorId_version_key" ON "VendorTermsAcceptance"("vendorId", "version");

-- AddForeignKey
ALTER TABLE "VendorTermsAcceptance" ADD CONSTRAINT "VendorTermsAcceptance_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

