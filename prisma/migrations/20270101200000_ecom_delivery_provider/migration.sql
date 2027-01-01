-- E-com Delivery (https://ecom-dz.com/api_v2), servi par son propre adaptateur
-- (lib/delivery/ecom-delivery). Migration additive : une valeur d'enum.
-- Aucune table ni colonne créée, aucune donnée existante modifiée.

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'ECOM_DELIVERY';
