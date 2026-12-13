import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderInline, renderMarkdown, slugify } from '@/lib/docs/markdown'

describe('renderInline', () => {
  it('échappe le HTML et garde les placeholders comme texte', () => {
    expect(renderInline('X-API-ID: <API_ID> & <script>')).toBe('X-API-ID: &lt;API_ID&gt; &amp; &lt;script&gt;')
  })

  it('protège le code en ligne de la mise en forme', () => {
    expect(renderInline('`**pas gras**` et **gras**')).toBe('<code>**pas gras**</code> et <strong>gras</strong>')
  })

  it('met en italique sans toucher aux astérisques isolés', () => {
    expect(renderInline('un *mot* ici')).toBe('un <em>mot</em> ici')
    expect(renderInline('2 * 3 * 4')).toBe('2 * 3 * 4')
  })

  it('ne rend que les liens http(s)', () => {
    expect(renderInline('[doc](https://exemple.dz/a)')).toContain('<a href="https://exemple.dz/a"')
    expect(renderInline('[x](javascript:alert(1))')).not.toContain('<a')
  })
})

describe('slugify', () => {
  it('retire accents et ponctuation', () => {
    expect(slugify('4. Échange, retour, enlèvement')).toBe('4-echange-retour-enlevement')
  })
})

describe('renderMarkdown', () => {
  it('sort le titre de niveau 1 et liste les titres 2 et 3 avec des ids uniques', () => {
    const doc = renderMarkdown('# Titre\n\n## Colis\n\n### Détail\n\n## Colis\n')
    expect(doc.title).toBe('Titre')
    expect(doc.html).not.toContain('<h1')
    expect(doc.headings).toEqual([
      { depth: 2, text: 'Colis', id: 'colis' },
      { depth: 3, text: 'Détail', id: 'detail' },
      { depth: 2, text: 'Colis', id: 'colis-2' },
    ])
  })

  it('rend un tableau, avec des cellules échappées', () => {
    const { html } = renderMarkdown('| A | B |\n|---|---|\n| `x` | <y> |\n')
    expect(html).toContain('<th>A</th><th>B</th>')
    expect(html).toContain('<td><code>x</code></td><td>&lt;y&gt;</td>')
  })

  it('rend une liste imbriquée contenant un bloc de code indenté', () => {
    const md = [
      '- **Événements** :',
      '  - `package.status.changed`',
      '    ```json',
      '    {"a":"<b>"}',
      '    ```',
      '- suite',
    ].join('\n')
    const { html } = renderMarkdown(md)
    expect(html).toContain('<ul><li><strong>Événements</strong> :<ul><li><code>package.status.changed</code>')
    expect(html).toContain('<pre><code class="language-json">{&quot;a&quot;:&quot;&lt;b&gt;&quot;}</code></pre>')
    expect(html).toContain('<li>suite</li>')
  })

  it('garde le numéro de départ d’une liste numérotée', () => {
    expect(renderMarkdown('3. trois\n4. quatre\n').html).toBe('<ol start="3"><li>trois</li><li>quatre</li></ol>')
  })

  it('rend une citation et un trait', () => {
    const { html } = renderMarkdown('> Source : *doc*\n\n---\n')
    expect(html).toBe('<blockquote><p>Source : <em>doc</em></p></blockquote>\n<hr>')
  })

  it('rend chaque document de docs/livraison sans HTML brut', () => {
    const dir = path.join(process.cwd(), 'docs/livraison')
    const files = readdirSync(dir).filter((f) => f.endsWith('.md'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const doc = renderMarkdown(readFileSync(path.join(dir, file), 'utf8'))
      expect(doc.title, file).toBeTruthy()
      expect(doc.headings.length, file).toBeGreaterThan(0)
      expect(doc.html, file).not.toMatch(/<(API|WEBHOOK|SECRET|TENANT)/)
      expect(doc.html, file).not.toContain('```')
    }
  })
})

describe('renderInline : gras autour du code', () => {
  it('rend un gras qui enjambe un bout de code', () => {
    expect(renderInline('**403 avec `{"m": ""}` signale**')).toBe(
      '<strong>403 avec <code>{&quot;m&quot;: &quot;&quot;}</code> signale</strong>',
    )
  })

  it("n'applique pas la mise en forme dans le code", () => {
    expect(renderInline('`a*b*c`')).toBe('<code>a*b*c</code>')
  })
})

describe('tableaux : barres verticales dans le code', () => {
  it('ne coupe pas une cellule sur un | dans du code', () => {
    const { html } = renderMarkdown('| A | B |\n|---|---|\n| `fr|en|ar` | x |\n')
    expect(html).toContain('<td><code>fr|en|ar</code></td><td>x</td>')
  })
})
