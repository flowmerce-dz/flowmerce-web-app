-- Niveaux de protection contre les abus (ReturnPolicy.fraudScoreThreshold).
--
-- La page marchand enregistrait « Strict » = 85 et « Flexible » = 40, alors
-- qu'un client devient suspect quand Fraud_Score >= seuil : « Strict » alertait
-- donc moins que « Flexible ». Le code enregistre désormais Strict = 40,
-- Équilibré = 70, Flexible = 85 (lib/fraud-levels.ts).
--
-- Les marchands ont choisi un mot, pas un chiffre : chacun garde le mot qui
-- lui était affiché avant le correctif.
--   80 et plus  (affiché « Strict »)   → 40, Strict avec le nouveau sens ;
--   moins de 55 (affiché « Flexible ») → 85, Flexible avec le nouveau sens ;
--   de 55 à 79  (« Équilibré »)        : inchangé.
--
-- Une seule requête : deux UPDATE successifs annuleraient l'échange (les 40
-- passés à 85 repasseraient à 40). Migration de données seulement : aucune
-- autre colonne, aucun changement de schéma.

UPDATE "ReturnPolicy"
SET "fraudScoreThreshold" = CASE
    WHEN "fraudScoreThreshold" >= 80 THEN 40
    WHEN "fraudScoreThreshold" < 55  THEN 85
  END
WHERE "fraudScoreThreshold" >= 80
   OR "fraudScoreThreshold" < 55;
