-- Historique des retours côté client final (/mes-retours) : codes d'accès par
-- e-mail, liens WhatsApp et sessions de consultation de 10 minutes.
-- Migration additive : trois nouvelles tables, aucune table existante modifiée.

-- CreateTable
CREATE TABLE "CustomerAccessCode" (
    "id" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerAccessCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerHistoryLink" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "claimId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerHistoryLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "contactType" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerAccessCode_contactHash_createdAt_idx" ON "CustomerAccessCode"("contactHash", "createdAt");

-- CreateIndex
CREATE INDEX "CustomerAccessCode_expiresAt_idx" ON "CustomerAccessCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerHistoryLink_tokenHash_key" ON "CustomerHistoryLink"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerHistoryLink_phone_idx" ON "CustomerHistoryLink"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSession_tokenHash_key" ON "CustomerSession"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerSession_expiresAt_idx" ON "CustomerSession"("expiresAt");

-- Pas d'accès via l'API Supabase (PostgREST) : seul le serveur, par Prisma, lit
-- et écrit ces tables.
ALTER TABLE "CustomerAccessCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CustomerHistoryLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CustomerSession" ENABLE ROW LEVEL SECURITY;
