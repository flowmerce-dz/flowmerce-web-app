// Tests d'intégration sur base PostgreSQL réelle et temporaire
// (voir scripts/partners-db-check.mjs). Ignorés sans PARTNERS_TEST_DATABASE_URL.
import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['__tests__/integration/**/*.test.ts'],
    exclude: ['node_modules', '.next'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Une seule base partagée : pas d'exécution parallèle de fichiers.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
})
