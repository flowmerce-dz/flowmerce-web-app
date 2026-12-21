-- Boutiques DZBuild reliées à un marchand par OAuth. Token d'accès chiffré en
-- AES-256-GCM, effacé à la déconnexion.
-- Migration additive : nouveau type et nouvelle table, aucune table existante modifiée.

-- CreateEnum
CREATE TYPE "DzbuildConnectionStatus" AS ENUM ('ACTIVE', 'DISCONNECTED');

-- CreateTable
CREATE TABLE "DzbuildConnection" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "storeName" TEXT,
    "installId" TEXT NOT NULL,
    "accessToken" TEXT,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "DzbuildConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DzbuildConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DzbuildConnection_storeId_key" ON "DzbuildConnection"("storeId");

-- CreateIndex
CREATE INDEX "DzbuildConnection_vendorId_idx" ON "DzbuildConnection"("vendorId");

-- AddForeignKey
ALTER TABLE "DzbuildConnection" ADD CONSTRAINT "DzbuildConnection_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Pas d'accès via l'API Supabase (PostgREST) : seul le serveur, par Prisma, lit
-- et écrit cette table.
ALTER TABLE "DzbuildConnection" ENABLE ROW LEVEL SECURITY;
