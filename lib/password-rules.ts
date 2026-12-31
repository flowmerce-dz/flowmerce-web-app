// Règles d'un nouveau mot de passe, communes à l'activation d'un compte
// (app/invite) et au mot de passe oublié (app/auth/nouveau-mot-de-passe).

import { z } from 'zod'

export const newPasswordSchema = z
  .string()
  .min(8, '8 caractères minimum.')
  // Au-delà, bcrypt ignore les octets suivants.
  .max(72, '72 caractères maximum.')

export const PASSWORD_MISMATCH_MESSAGE = 'Les deux mots de passe ne correspondent pas.'
