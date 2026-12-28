// Domaine de production : https://www.flowmerce-dz.com. L'ancienne adresse
// flowmerce.app (documentation développeur, maquette de la page d'accueil)
// n'appartient pas au produit et ne doit plus apparaître dans les pages.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(tsx?|mdx?)$/.test(name) ? [full] : []
  })
}

describe('domaine public', () => {
  const files = ['app', 'components', 'public']
    .flatMap((dir) => sourceFiles(path.join(ROOT, dir)))

  it('trouve bien les pages publiques', () => {
    const rel = files.map((f) => path.relative(ROOT, f))
    expect(rel).toContain('app/page.tsx')
    expect(rel).toContain('components/docs/DeveloperDocs.tsx')
  })

  it('plus aucune mention de flowmerce.app', () => {
    const offenders = files.filter((f) => /flowmerce\.app\b/.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([])
  })

  it('le signalement de refus pointe vers le domaine de production', () => {
    const docs = readFileSync(path.join(ROOT, 'components/docs/DeveloperDocs.tsx'), 'utf8')
    expect(docs).toContain('POST https://www.flowmerce-dz.com/api/fraud/report-refusal')
  })
})
