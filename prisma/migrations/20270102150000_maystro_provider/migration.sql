-- Maystro Delivery (https://orders-management.maystro-delivery.com), servi par
-- son propre adaptateur (lib/delivery/maystro). Migration additive : une valeur
-- d'enum. Aucune table ni colonne créée, aucune donnée existante modifiée.

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'MAYSTRO';
