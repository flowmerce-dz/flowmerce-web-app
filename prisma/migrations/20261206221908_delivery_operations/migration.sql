-- Opérations logistiques ZR Express et suivi automatique par webhooks.
--
-- Sans perte de données : uniquement des ajouts.
--   · 5 enums créés, 1 valeur ajoutée à ClaimNotificationKind (LOGISTICS) ;
--   · DeliveryIntegration : 3 colonnes ajoutées, deux nullables et une avec
--     valeur par défaut (webhookStatus = 'UNAVAILABLE') : les intégrations
--     existantes deviennent « suivi automatique indisponible », et le bouton
--     « Activer le suivi automatique » leur est proposé ;
--   · 4 tables créées (DeliveryOperation, DeliveryParcel, DeliveryParcelEvent,
--     WebhookEvent). Aucune ligne existante n'est modifiée ni supprimée.
--
-- Unicités qui portent des règles métier :
--   · DeliveryOperation (claimId, type) : verrou anti double soumission ;
--   · DeliveryParcel.externalParcelId   : rapprochement des webhooks ;
--   · WebhookEvent.svixId               : idempotence des webhooks.

-- CreateEnum
CREATE TYPE "DeliveryWebhookStatus" AS ENUM ('ACTIVE', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "DeliveryOperationType" AS ENUM ('EXCHANGE', 'REFUND', 'REPAIR_PICKUP', 'REPAIR_RESEND');

-- CreateEnum
CREATE TYPE "DeliveryOperationRequestStatus" AS ENUM ('PENDING', 'CREATED', 'FAILED');

-- CreateEnum
CREATE TYPE "DeliveryFeePayer" AS ENUM ('VENDOR', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "DeliveryParcelRole" AS ENUM ('NEW', 'RETURN');

-- AlterEnum
ALTER TYPE "ClaimNotificationKind" ADD VALUE 'LOGISTICS';

-- AlterTable
ALTER TABLE "DeliveryIntegration" ADD COLUMN     "webhookEndpointId" TEXT,
ADD COLUMN     "webhookSecret" TEXT,
ADD COLUMN     "webhookStatus" "DeliveryWebhookStatus" NOT NULL DEFAULT 'UNAVAILABLE';

-- CreateTable
CREATE TABLE "DeliveryOperation" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "provider" "DeliveryProvider" NOT NULL,
    "type" "DeliveryOperationType" NOT NULL,
    "requestStatus" "DeliveryOperationRequestStatus" NOT NULL DEFAULT 'PENDING',
    "logisticStatus" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "feePayer" "DeliveryFeePayer" NOT NULL,
    "deliveryPrice" DOUBLE PRECISION,
    "returnPrice" DOUBLE PRECISION,
    "errorMessage" TEXT,
    "createdById" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryParcel" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "role" "DeliveryParcelRole" NOT NULL,
    "externalParcelId" TEXT NOT NULL,
    "trackingNumber" TEXT,
    "rawStateName" TEXT,
    "isReturn" BOOLEAN NOT NULL DEFAULT false,
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryParcel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryParcelEvent" (
    "id" TEXT NOT NULL,
    "parcelId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "stateName" TEXT,
    "isReturn" BOOLEAN,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryParcelEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "svixId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryOperation_claimId_type_key" ON "DeliveryOperation"("claimId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryParcel_externalParcelId_key" ON "DeliveryParcel"("externalParcelId");

-- CreateIndex
CREATE INDEX "DeliveryParcel_operationId_idx" ON "DeliveryParcel"("operationId");

-- CreateIndex
CREATE INDEX "DeliveryParcelEvent_parcelId_occurredAt_idx" ON "DeliveryParcelEvent"("parcelId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_svixId_key" ON "WebhookEvent"("svixId");

-- AddForeignKey
ALTER TABLE "DeliveryOperation" ADD CONSTRAINT "DeliveryOperation_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryParcel" ADD CONSTRAINT "DeliveryParcel_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "DeliveryOperation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryParcelEvent" ADD CONSTRAINT "DeliveryParcelEvent_parcelId_fkey" FOREIGN KEY ("parcelId") REFERENCES "DeliveryParcel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
