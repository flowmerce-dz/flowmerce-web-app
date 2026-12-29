-- Espace partenaire et candidatures retirés du code (page « Connexions » de
-- l'admin) : leurs 5 tables, l'enum des candidatures et PartnerApp.contactEmail
-- sont supprimés. Les valeurs PORTAL_* de PartnerAuditAction restent.

-- DropForeignKey
ALTER TABLE "PartnerApplication" DROP CONSTRAINT "PartnerApplication_partnerAppId_fkey";

-- DropForeignKey
ALTER TABLE "PartnerAccount" DROP CONSTRAINT "PartnerAccount_partnerAppId_fkey";

-- DropForeignKey
ALTER TABLE "PartnerAccountInvite" DROP CONSTRAINT "PartnerAccountInvite_accountId_fkey";

-- DropForeignKey
ALTER TABLE "PartnerPortalSession" DROP CONSTRAINT "PartnerPortalSession_accountId_fkey";

-- DropForeignKey
ALTER TABLE "PartnerSecretCode" DROP CONSTRAINT "PartnerSecretCode_accountId_fkey";

-- AlterTable
ALTER TABLE "PartnerApp" DROP COLUMN "contactEmail";

-- DropTable
DROP TABLE "PartnerApplication";

-- DropTable
DROP TABLE "PartnerAccount";

-- DropTable
DROP TABLE "PartnerAccountInvite";

-- DropTable
DROP TABLE "PartnerPortalSession";

-- DropTable
DROP TABLE "PartnerSecretCode";

-- DropEnum
DROP TYPE "PartnerApplicationStatus";

