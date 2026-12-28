-- URL déclarée chez le transporteur pour l'endpoint de suivi. Colonne
-- nullable, ajout seul : aucune donnée touchée. Les intégrations déjà
-- enregistrées (ancienne URL sans identifiant) ont NULL et s'affichent
-- « à réactiver » jusqu'au clic sur « Activer le suivi automatique ».

-- AlterTable
ALTER TABLE "DeliveryIntegration" ADD COLUMN     "webhookUrl" TEXT;
