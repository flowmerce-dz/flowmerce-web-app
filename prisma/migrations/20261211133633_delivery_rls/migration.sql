-- Tables de la livraison (intégrations transporteur, expéditions, opérations,
-- colis, événements de colis, webhooks) créées sans RLS par les migrations
-- 20261206120000 à 20261207000126.
-- Migration additive : aucune table, colonne ni donnée modifiée.

-- Pas d'accès via l'API Supabase (PostgREST) : seul le serveur, par Prisma, lit
-- et écrit ces tables.
ALTER TABLE "DeliveryIntegration" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClaimShipment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryOperation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryParcel" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryParcelEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WebhookEvent" ENABLE ROW LEVEL SECURITY;
