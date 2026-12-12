-- Transporteur Zimou Express (https://zimou.express/api/v3), servi par son
-- propre adaptateur (lib/delivery/zimou/adapter.ts).
-- Migration additive : une valeur d'enum, aucune table ni colonne, aucune
-- donnée existante modifiée (pas de RLS à ajouter).

-- AlterEnum
ALTER TYPE "DeliveryProvider" ADD VALUE 'ZIMOU';
