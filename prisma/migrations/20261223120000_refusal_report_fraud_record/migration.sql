-- Un signalement de refus garde le dossier client où il a été compté : son
-- annulation décompte ce dossier-là, même si l'e-mail ou le téléphone du client
-- désigne depuis un autre dossier.
--
-- Sans perte de données : colonne facultative. Les signalements existants
-- gardent NULL : leur dossier est retrouvé par l'e-mail, puis par le téléphone.

-- AlterTable
ALTER TABLE "RefusalReport" ADD COLUMN     "fraudRecordId" TEXT;
