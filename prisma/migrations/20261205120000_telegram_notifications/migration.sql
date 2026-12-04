-- Telegram (@FlowmerceBot) : liaisons de conversations, jetons du lien
-- « Démarrer », et journal des notifications (e-mail, WhatsApp, Telegram).
-- Migration additive : nouvelles tables et types, aucune table existante modifiée.

-- CreateEnum
CREATE TYPE "TelegramLinkRole" AS ENUM ('VENDOR', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "ClaimNotificationChannel" AS ENUM ('EMAIL', 'WHATSAPP', 'TELEGRAM');

-- CreateEnum
CREATE TYPE "ClaimNotificationKind" AS ENUM ('NEW_CLAIM', 'CLAIM_RECEIVED', 'DECISION');

-- CreateEnum
CREATE TYPE "ClaimNotificationRecipient" AS ENUM ('VENDOR', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "ClaimNotificationStatus" AS ENUM ('SENT', 'FAILED');

-- CreateTable
CREATE TABLE "TelegramLink" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "role" "TelegramLinkRole" NOT NULL,
    "userId" TEXT,
    "vendorId" TEXT,
    "claimId" TEXT,
    "telegramName" TEXT,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "language" TEXT,
    "pausedUntil" TIMESTAMP(3),
    "dailySummary" BOOLEAN NOT NULL DEFAULT true,
    "lastSummaryOn" TEXT,

    CONSTRAINT "TelegramLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramLinkToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "role" "TelegramLinkRole" NOT NULL,
    "userId" TEXT,
    "vendorId" TEXT,
    "claimId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramLinkToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimNotificationLog" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "channel" "ClaimNotificationChannel" NOT NULL,
    "kind" "ClaimNotificationKind" NOT NULL,
    "recipient" "ClaimNotificationRecipient" NOT NULL,
    "status" "ClaimNotificationStatus" NOT NULL,
    "providerMessageId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "telegramChatHash" TEXT,
    "openedAt" TIMESTAMP(3),

    CONSTRAINT "ClaimNotificationLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TelegramLink_chatId_idx" ON "TelegramLink"("chatId");

-- CreateIndex
CREATE INDEX "TelegramLink_vendorId_revokedAt_idx" ON "TelegramLink"("vendorId", "revokedAt");

-- CreateIndex
CREATE INDEX "TelegramLink_claimId_idx" ON "TelegramLink"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLinkToken_tokenHash_key" ON "TelegramLinkToken"("tokenHash");

-- CreateIndex
CREATE INDEX "TelegramLinkToken_expiresAt_idx" ON "TelegramLinkToken"("expiresAt");

-- CreateIndex
CREATE INDEX "ClaimNotificationLog_claimId_createdAt_idx" ON "ClaimNotificationLog"("claimId", "createdAt");

-- CreateIndex
CREATE INDEX "ClaimNotificationLog_telegramChatHash_providerMessageId_idx" ON "ClaimNotificationLog"("telegramChatHash", "providerMessageId");

-- AddForeignKey
ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimNotificationLog" ADD CONSTRAINT "ClaimNotificationLog_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Pas d'accès via l'API Supabase (PostgREST) : seul le serveur, par Prisma, lit
-- et écrit ces tables.
ALTER TABLE "TelegramLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TelegramLinkToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClaimNotificationLog" ENABLE ROW LEVEL SECURITY;
