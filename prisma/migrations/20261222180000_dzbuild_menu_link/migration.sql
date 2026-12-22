-- Lien vers la page de réclamation ajouté au menu d'une boutique DZBuild, et
-- token refusé par DZBuild (boutique à reconnecter).
-- Migration additive : nouvelles colonnes de "DzbuildConnection" (RLS déjà
-- active sur cette table), aucune donnée existante modifiée.

-- AlterTable
ALTER TABLE "DzbuildConnection" ADD COLUMN     "menuFingerprint" TEXT,
ADD COLUMN     "menuLinkAddedAt" TIMESTAMP(3),
ADD COLUMN     "menuLinkUrl" TEXT,
ADD COLUMN     "menuWasAutomatic" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "tokenRejectedAt" TIMESTAMP(3);
