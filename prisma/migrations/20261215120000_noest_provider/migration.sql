-- NOEST Express (https://app.noest-dz.com/api/public), servi par son propre
-- adaptateur (lib/delivery/noest). Migration additive : deux valeurs d'enum.
-- Aucune table ni colonne créée, aucune donnée existante modifiée.
--
--   · DeliveryProvider.NOEST : le transporteur ;
--   · ClaimShipmentFlag.REFERENCE_MISMATCH : colis lu par son n° de suivi
--     dont la référence n'est pas le n° de commande de la réclamation
--     (réclamation non vérifiée, avec cet avertissement).

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'NOEST';

-- AlterEnum
ALTER TYPE "ClaimShipmentFlag" ADD VALUE 'REFERENCE_MISMATCH';
