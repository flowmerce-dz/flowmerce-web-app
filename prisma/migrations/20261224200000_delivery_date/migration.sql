-- Date de livraison d'une commande, quand la boutique la donne : le délai de
-- retour part d'elle, et non plus de la date de commande.
--
-- Sans perte de données : deux colonnes facultatives, rien n'est réécrit. NULL
-- veut dire « livraison inconnue » : le délai part alors de la commande, comme
-- avant.

-- AlterTable
ALTER TABLE "ReturnSession" ADD COLUMN     "deliveryDate" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "deliveryDate" TIMESTAMP(3);
