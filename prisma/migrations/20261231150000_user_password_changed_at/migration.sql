-- Date du dernier changement de mot de passe par « Mot de passe oublié ».
-- NULL : jamais changé ainsi ; les sessions déjà ouvertes restent valables.
ALTER TABLE "User" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);
