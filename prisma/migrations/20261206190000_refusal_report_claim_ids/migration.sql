-- Un refus de livraison porte sur le colis, donc sur toutes les réclamations
-- de la commande (une commande peut désormais en porter une par produit).
--
-- Sans perte de données : colonne ajoutée, `claimId` conservé. Les rapports
-- existants reçoivent leur réclamation unique dans `claimIds`.

-- AlterTable
ALTER TABLE "RefusalReport" ADD COLUMN     "claimIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Backfill
UPDATE "RefusalReport" SET "claimIds" = ARRAY["claimId"] WHERE "claimId" IS NOT NULL;
