import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['**/*.test.ts', '**/*.test.tsx'],
    exclude: ['node_modules', '.next'],
    // Les tests des canaux d'envoi portent sur le comportement actif ; la
    // coupure des envois au client final est testée à part
    // (notifications-switch.test.ts).
    env: { CUSTOMER_NOTIFICATIONS_ENABLED: 'true' },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
})
