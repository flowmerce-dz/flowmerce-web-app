// Traductions dans les tests : les composants lisent le catalogue français
// réel, sans fournisseur React ni requête Next. Les tests existants gardent
// donc leurs textes attendus en français.

import { vi } from 'vitest'

vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-intl')>()
  const { default: messages } = await import('@/messages/fr')
  return {
    ...actual,
    useTranslations: (namespace?: string) =>
      actual.createTranslator({ locale: 'fr', messages, namespace: namespace as never }),
    useLocale: () => 'fr',
  }
})

vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl')
  const { default: messages } = await import('@/messages/fr')
  return {
    getTranslations: async (arg?: string | { namespace?: string }) =>
      createTranslator({
        locale: 'fr',
        messages,
        namespace: (typeof arg === 'string' ? arg : arg?.namespace) as never,
      }),
    getLocale: async () => 'fr',
    getMessages: async () => messages,
  }
})
