-- Accord d'entraînement du client et dossier compté par la réclamation.
--
-- Additive : deux colonnes facultatives, aucune donnée modifiée. Les réclamations
-- existantes restent sans accord d'entraînement (NULL), comme celles que l'ancien
-- code crée encore pendant le déploiement.

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "dataTrainingConsentAt" TIMESTAMP(3),
ADD COLUMN     "fraudRecordId" TEXT;

-- CreateIndex
CREATE INDEX "Claim_fraudRecordId_idx" ON "Claim"("fraudRecordId");

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_fraudRecordId_fkey" FOREIGN KEY ("fraudRecordId") REFERENCES "CustomerFraudRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;
