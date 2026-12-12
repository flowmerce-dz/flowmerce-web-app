-- Transporteur Guepex : même API que Yalidine, autre URL de base
-- (https://api.guepex.app/v1/), servi par le même adaptateur
-- (lib/delivery/yalidine/adapter.ts, createYalidineFamilyAdapter).
-- Migration additive : une valeur d'enum, aucune table ni colonne, aucune
-- donnée existante modifiée (pas de RLS à ajouter).

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'GUEPEX';
