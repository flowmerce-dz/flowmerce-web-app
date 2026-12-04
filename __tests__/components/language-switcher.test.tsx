import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => '/dashboard' }))
vi.mock('@/i18n/actions', () => ({ setLocaleAction: vi.fn(async () => ({ ok: true })) }))

import { LanguageSwitcher } from '@/components/i18n/LanguageSwitcher'
import { Flag } from '@/components/i18n/Flag'

describe('LanguageSwitcher', () => {
  it('bouton nommé, qui annonce un menu', () => {
    const html = renderToStaticMarkup(<LanguageSwitcher />)
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="Langue : Français. Changer de langue"')
    expect(html).toContain('>Français<')
  })

  it('compact : drapeau seul, même nom accessible', () => {
    const html = renderToStaticMarkup(<LanguageSwitcher variant="compact" />)
    expect(html).not.toContain('>Français<')
    expect(html).toContain('aria-label="Langue : Français. Changer de langue"')
  })
})

describe('Flag', () => {
  it('décoratif (le nom de la langue est écrit ailleurs)', () => {
    for (const locale of ['fr', 'ar', 'en'] as const) {
      const html = renderToStaticMarkup(<Flag locale={locale} />)
      expect(html).toMatch(/^<span aria-hidden="true"/)
      expect(html).toContain('<svg')
    }
  })
})
