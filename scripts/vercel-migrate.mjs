#!/usr/bin/env node
// scripts/vercel-migrate.mjs — étape de migration de « npm run vercel-build ».
//
// Applique les migrations Prisma uniquement lors d'un déploiement de
// production (VERCEL_ENV=production). Un build Preview ne migre aucune base :
// sinon chaque branche poussée appliquerait ses migrations à la base
// configurée pour Preview, y compris quand c'est celle de la production.

import { spawnSync } from 'node:child_process'

const target = process.env.VERCEL_ENV

if (target !== 'production') {
  console.log(`[vercel-migrate] VERCEL_ENV=${target ?? '(absent)'} : migrations non appliquées.`)
  process.exit(0)
}

const result = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
process.exit(result.status ?? 1)
