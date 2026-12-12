-- Liaison des boutiques externes (YouCan) aux comptes Flowmerce : une ligne
-- par boutique (platform, externalStoreId), jamais supprimée. La déliaison la
-- passe à DISCONNECTED, et une nouvelle liaison, par n'importe quel vendeur,
-- reprend la même ligne. Voir lib/services/store-integration.ts et
-- app/api/v1/integrations/youcan/route.ts.

-- CreateEnum
CREATE TYPE "IntegrationPlatform" AS ENUM ('YOUCAN');

-- CreateEnum
CREATE TYPE "StoreIntegrationStatus" AS ENUM ('ACTIVE', 'DISCONNECTED');

-- CreateTable
CREATE TABLE "StoreIntegration" (
    "id" TEXT NOT NULL,
    "platform" "IntegrationPlatform" NOT NULL,
    "externalStoreId" TEXT NOT NULL,
    "storeName" TEXT,
    "storeDomain" TEXT,
    "vendorId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "status" "StoreIntegrationStatus" NOT NULL DEFAULT 'ACTIVE',
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreIntegration_vendorId_idx" ON "StoreIntegration"("vendorId");

-- CreateIndex
CREATE INDEX "StoreIntegration_apiKeyId_idx" ON "StoreIntegration"("apiKeyId");

-- CreateIndex
CREATE UNIQUE INDEX "StoreIntegration_platform_externalStoreId_key" ON "StoreIntegration"("platform", "externalStoreId");

-- AddForeignKey
ALTER TABLE "StoreIntegration" ADD CONSTRAINT "StoreIntegration_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreIntegration" ADD CONSTRAINT "StoreIntegration_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Pas d'accès via l'API Supabase (PostgREST) : seul le serveur, par Prisma, lit
-- et écrit cette table.
ALTER TABLE "StoreIntegration" ENABLE ROW LEVEL SECURITY;
