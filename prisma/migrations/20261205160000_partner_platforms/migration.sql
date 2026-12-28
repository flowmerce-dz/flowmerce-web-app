-- Plateformes partenaires : connexion des vendeurs par une plateforme
-- e-commerce (autorisation, codes, tickets de connexion, liaisons, journal
-- d'audit), espace partenaire (/espace-partenaire) et candidatures
-- (/devenir-partenaire).
--
-- Seules modifications de tables existantes : nouvelles colonnes facultatives
-- (User, ApiKey) et User.password / Vendor.address rendus facultatifs (compte
-- créé par une plateforme, sans mot de passe tant que le vendeur n'en a pas
-- défini un). Aucune donnée supprimée ni réécrite.

-- CreateEnum
CREATE TYPE "PartnerAppStatus" AS ENUM ('PENDING', 'APPROVED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "PartnerLinkStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "PartnerAuditAction" AS ENUM ('PARTNER_CREATED', 'PARTNER_UPDATED', 'PARTNER_APPROVED', 'PARTNER_SUSPENDED', 'PARTNER_SECRET_ROTATED', 'CONNECT_REQUEST_CREATED', 'EMAIL_CODE_SENT', 'EMAIL_CODE_FAILED', 'EMAIL_CODE_VERIFIED', 'ACCOUNT_CREATED', 'AUTHORIZED', 'DENIED', 'CODE_EXCHANGED', 'CODE_REUSE_DETECTED', 'LOGIN_TICKET_CREATED', 'LOGIN_TICKET_USED', 'LOGIN_TICKET_REJECTED', 'LINK_REVOKED', 'PORTAL_INVITED', 'PORTAL_ACTIVATED', 'PORTAL_LOGIN', 'PORTAL_SECRET_CODE_SENT', 'PORTAL_SECRET_GENERATED');

-- CreateEnum
CREATE TYPE "PartnerActorType" AS ENUM ('PARTNER', 'VENDOR', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "PartnerApplicationStatus" AS ENUM ('NEW', 'CONTACTED', 'ACCEPTED', 'DECLINED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "createdViaPartnerAppId" TEXT,
ADD COLUMN     "passwordSetupCodeAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "passwordSetupCodeExpiresAt" TIMESTAMP(3),
ADD COLUMN     "passwordSetupCodeHash" TEXT,
ALTER COLUMN "password" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Vendor" ALTER COLUMN "address" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ApiKey" ADD COLUMN     "partnerAppId" TEXT;

-- CreateTable
CREATE TABLE "PartnerApp" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "website" TEXT,
    "contactEmail" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "secretSetAt" TIMESTAMP(3),
    "redirectUris" TEXT[],
    "status" "PartnerAppStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerApp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerApplication" (
    "id" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "platformName" TEXT NOT NULL,
    "website" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "shopCount" TEXT NOT NULL,
    "technology" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "status" "PartnerApplicationStatus" NOT NULL DEFAULT 'NEW',
    "adminNote" TEXT,
    "partnerAppId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerConnectRequest" (
    "id" TEXT NOT NULL,
    "partnerAppId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "shopName" TEXT NOT NULL,
    "externalVendorId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "emailCodeHash" TEXT,
    "emailCodeExpiresAt" TIMESTAMP(3),
    "emailCodeAttempts" INTEGER NOT NULL DEFAULT 0,
    "emailVerifiedUserId" TEXT,
    "emailVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerConnectRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerAuthCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "connectRequestId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "issuedApiKeyId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerAuthCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerLoginTicket" (
    "id" TEXT NOT NULL,
    "ticketHash" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerLoginTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerLink" (
    "id" TEXT NOT NULL,
    "partnerAppId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "externalVendorId" TEXT NOT NULL,
    "status" "PartnerLinkStatus" NOT NULL,
    "apiKeyId" TEXT,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "lastAuthorizedAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerAuditEvent" (
    "id" TEXT NOT NULL,
    "action" "PartnerAuditAction" NOT NULL,
    "actorType" "PartnerActorType" NOT NULL,
    "actorId" TEXT,
    "partnerAppId" TEXT,
    "vendorId" TEXT,
    "linkId" TEXT,
    "ip" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerAccount" (
    "id" TEXT NOT NULL,
    "partnerAppId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerAccountInvite" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerAccountInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerPortalSession" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerPortalSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerSecretCode" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerSecretCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PartnerApp_clientId_key" ON "PartnerApp"("clientId");

-- CreateIndex
CREATE INDEX "PartnerApp_status_idx" ON "PartnerApp"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerApplication_partnerAppId_key" ON "PartnerApplication"("partnerAppId");

-- CreateIndex
CREATE INDEX "PartnerApplication_status_createdAt_idx" ON "PartnerApplication"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerConnectRequest_tokenHash_key" ON "PartnerConnectRequest"("tokenHash");

-- CreateIndex
CREATE INDEX "PartnerConnectRequest_partnerAppId_idx" ON "PartnerConnectRequest"("partnerAppId");

-- CreateIndex
CREATE INDEX "PartnerConnectRequest_expiresAt_idx" ON "PartnerConnectRequest"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerAuthCode_codeHash_key" ON "PartnerAuthCode"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerAuthCode_connectRequestId_key" ON "PartnerAuthCode"("connectRequestId");

-- CreateIndex
CREATE INDEX "PartnerAuthCode_linkId_idx" ON "PartnerAuthCode"("linkId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLoginTicket_ticketHash_key" ON "PartnerLoginTicket"("ticketHash");

-- CreateIndex
CREATE INDEX "PartnerLoginTicket_apiKeyId_idx" ON "PartnerLoginTicket"("apiKeyId");

-- CreateIndex
CREATE INDEX "PartnerLoginTicket_linkId_idx" ON "PartnerLoginTicket"("linkId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLink_apiKeyId_key" ON "PartnerLink"("apiKeyId");

-- CreateIndex
CREATE INDEX "PartnerLink_vendorId_idx" ON "PartnerLink"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLink_partnerAppId_vendorId_key" ON "PartnerLink"("partnerAppId", "vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLink_partnerAppId_externalVendorId_key" ON "PartnerLink"("partnerAppId", "externalVendorId");

-- CreateIndex
CREATE INDEX "PartnerAuditEvent_partnerAppId_createdAt_idx" ON "PartnerAuditEvent"("partnerAppId", "createdAt");

-- CreateIndex
CREATE INDEX "PartnerAuditEvent_vendorId_createdAt_idx" ON "PartnerAuditEvent"("vendorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerAccount_partnerAppId_key" ON "PartnerAccount"("partnerAppId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerAccount_email_key" ON "PartnerAccount"("email");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerAccountInvite_tokenHash_key" ON "PartnerAccountInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "PartnerAccountInvite_accountId_idx" ON "PartnerAccountInvite"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPortalSession_tokenHash_key" ON "PartnerPortalSession"("tokenHash");

-- CreateIndex
CREATE INDEX "PartnerPortalSession_accountId_idx" ON "PartnerPortalSession"("accountId");

-- CreateIndex
CREATE INDEX "PartnerPortalSession_expiresAt_idx" ON "PartnerPortalSession"("expiresAt");

-- CreateIndex
CREATE INDEX "PartnerSecretCode_accountId_createdAt_idx" ON "PartnerSecretCode"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "ApiKey_partnerAppId_idx" ON "ApiKey"("partnerAppId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_createdViaPartnerAppId_fkey" FOREIGN KEY ("createdViaPartnerAppId") REFERENCES "PartnerApp"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_partnerAppId_fkey" FOREIGN KEY ("partnerAppId") REFERENCES "PartnerApp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerApplication" ADD CONSTRAINT "PartnerApplication_partnerAppId_fkey" FOREIGN KEY ("partnerAppId") REFERENCES "PartnerApp"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerConnectRequest" ADD CONSTRAINT "PartnerConnectRequest_partnerAppId_fkey" FOREIGN KEY ("partnerAppId") REFERENCES "PartnerApp"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerAuthCode" ADD CONSTRAINT "PartnerAuthCode_connectRequestId_fkey" FOREIGN KEY ("connectRequestId") REFERENCES "PartnerConnectRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerAuthCode" ADD CONSTRAINT "PartnerAuthCode_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "PartnerLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLoginTicket" ADD CONSTRAINT "PartnerLoginTicket_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "PartnerLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLink" ADD CONSTRAINT "PartnerLink_partnerAppId_fkey" FOREIGN KEY ("partnerAppId") REFERENCES "PartnerApp"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLink" ADD CONSTRAINT "PartnerLink_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLink" ADD CONSTRAINT "PartnerLink_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerAuditEvent" ADD CONSTRAINT "PartnerAuditEvent_partnerAppId_fkey" FOREIGN KEY ("partnerAppId") REFERENCES "PartnerApp"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerAccount" ADD CONSTRAINT "PartnerAccount_partnerAppId_fkey" FOREIGN KEY ("partnerAppId") REFERENCES "PartnerApp"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerAccountInvite" ADD CONSTRAINT "PartnerAccountInvite_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PartnerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPortalSession" ADD CONSTRAINT "PartnerPortalSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PartnerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerSecretCode" ADD CONSTRAINT "PartnerSecretCode_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PartnerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Pas d'accès via l'API Supabase (PostgREST) : seul le serveur, par Prisma, lit
-- et écrit ces tables.
ALTER TABLE "PartnerApp" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerApplication" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerConnectRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerAuthCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerLoginTicket" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerAuditEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerAccount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerAccountInvite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerPortalSession" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PartnerSecretCode" ENABLE ROW LEVEL SECURITY;
