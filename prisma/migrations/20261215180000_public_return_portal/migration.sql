-- Portail de retour sans compte (`/r/<publicSlug>`). Migration additive :
-- aucune donnée existante n'est supprimée ni modifiée, hormis le remplissage
-- de la nouvelle colonne `Vendor.publicSlug`.
--
--   · Vendor.publicSlug : identifiant public du marchand dans l'URL du portail,
--     unique, rempli ci-dessous pour les marchands existants ;
--   · ReturnSession : lien direct vers le marchand (`merchantId`), sans clé
--     API, et colis retrouvé par le portail (`trackingNumber`,
--     `deliveryProvider`, `customerPhoneVerified`). `vendorId` (clé API) devient
--     facultatif : les sessions existantes le gardent, la clé étrangère vers
--     ApiKey est inchangée (RESTRICT). La contrainte CHECK exige l'un des deux
--     liens sur chaque session ;
--   · Claim.customerPhoneVerified : « téléphone non vérifié » (false) quand le
--     transporteur ne fournit pas le téléphone du colis. Null pour toutes les
--     réclamations existantes et celles du canal par clé API.

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "publicSlug" TEXT;

-- AlterTable
ALTER TABLE "ReturnSession" ADD COLUMN     "customerPhoneVerified" BOOLEAN,
ADD COLUMN     "deliveryProvider" "DeliveryProvider",
ADD COLUMN     "merchantId" TEXT,
ADD COLUMN     "trackingNumber" TEXT,
ALTER COLUMN "vendorId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "customerPhoneVerified" BOOLEAN;

-- Remplissage de Vendor.publicSlug pour les marchands existants.
--
-- Même règle que `slugify` (lib/services/return-form-builder.ts) suivie de
-- `publicSlugBase` (lib/services/public-slug.ts) : accents retirés,
-- minuscules, toute suite de caractères hors [a-z0-9] remplacée par « - »,
-- tirets de bord retirés, 60 caractères au plus ; vide (nom sans lettre
-- latine) : « boutique ». Doublon : suffixe -2, -3… dans l'ordre de création
-- des comptes (le plus ancien garde le slug nu). Le slug n'est plus jamais
-- recalculé ensuite : une différence de translittération avec le code
-- applicatif sur un caractère rare est sans conséquence.
DO $$
DECLARE
  v         RECORD;
  base      TEXT;
  candidate TEXT;
  n         INT;
BEGIN
  FOR v IN
    SELECT "id", "companyName" FROM "Vendor"
    WHERE "publicSlug" IS NULL
    ORDER BY "createdAt", "id"
  LOOP
    base := lower(translate(
      coalesce(v."companyName", ''),
      'ÀÁÂÃÄÅàáâãäåÇçÈÉÊËèéêëÌÍÎÏìíîïÑñÒÓÔÕÖòóôõöÙÚÛÜùúûüÝýÿ',
      'AAAAAAaaaaaaCcEEEEeeeeIIIIiiiiNnOOOOOoooooUUUUuuuuYyy'
    ));
    base := regexp_replace(base, '[^a-z0-9]+', '-', 'g');
    base := regexp_replace(base, '^-+|-+$', '', 'g');
    base := regexp_replace(left(base, 60), '-+$', '');
    IF base = '' THEN
      base := 'boutique';
    END IF;

    candidate := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM "Vendor" WHERE "publicSlug" = candidate) LOOP
      n := n + 1;
      candidate := base || '-' || n;
    END LOOP;

    UPDATE "Vendor" SET "publicSlug" = candidate WHERE "id" = v."id";
  END LOOP;
END $$;

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_publicSlug_key" ON "Vendor"("publicSlug");

-- CreateIndex
CREATE INDEX "ReturnSession_merchantId_idx" ON "ReturnSession"("merchantId");

-- AddForeignKey
ALTER TABLE "ReturnSession" ADD CONSTRAINT "ReturnSession_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Chaque session appartient à une clé API (canal historique) ou directement à
-- un marchand (portail). Les sessions existantes ont toutes une clé API.
ALTER TABLE "ReturnSession" ADD CONSTRAINT "ReturnSession_owner_check"
  CHECK ("vendorId" IS NOT NULL OR "merchantId" IS NOT NULL);
