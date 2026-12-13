-- Plateforme Ecotrack (https://<société>/api/v1), servie par un seul
-- adaptateur paramétré par la société du marchand (lib/delivery/ecotrack).
-- Migration additive : une valeur d'enum et une colonne nullable sur une
-- table existante (RLS déjà active, migration 20261211133633). Aucune table
-- créée, aucune donnée existante modifiée.

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'ECOTRACK';

-- AlterTable
ALTER TABLE "DeliveryIntegration" ADD COLUMN "carrierKey" TEXT;
