-- MDM Express (https://api.mdm.express), servi par son propre adaptateur
-- (lib/delivery/mdm). Migration additive : une valeur d'enum.
-- Aucune table ni colonne créée, aucune donnée existante modifiée.

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'MDM';
