// Tout namespace lu par un composant exécuté côté navigateur doit être transmis
// au client (i18n/client-namespaces.ts) — sinon le texte manque à l'exécution.

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CLIENT_NAMESPACES } from '@/i18n/client-namespaces'

const ROOT = process.cwd()

// Modules sans 'use client' mais importés par des composants clients.
const SHARED_WITH_CLIENT = ['components/dashboard/ui.tsx', 'components/auth/AuthShell.tsx']

function tsxFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`
    return statSync(join(ROOT, rel)).isDirectory() ? tsxFiles(rel) : rel.endsWith('.tsx') ? [rel] : []
  })
}

function clientNamespaces(): Map<string, string[]> {
  const used = new Map<string, string[]>()
  for (const file of [...tsxFiles('app'), ...tsxFiles('components')]) {
    const src = readFileSync(join(ROOT, file), 'utf8')
    const isClient = /^\s*['"]use client['"]/.test(src) || SHARED_WITH_CLIENT.includes(file)
    if (!isClient) continue
    for (const m of src.matchAll(/useTranslations\(\s*['"]([A-Za-z]+)/g)) {
      used.set(m[1], [...(used.get(m[1]) ?? []), file])
    }
  }
  return used
}

describe('CLIENT_NAMESPACES', () => {
  it('couvre chaque namespace utilisé par un composant client', () => {
    const missing = [...clientNamespaces().entries()]
      .filter(([ns]) => !(CLIENT_NAMESPACES as readonly string[]).includes(ns))
      .map(([ns, files]) => `${ns} (${files.join(', ')})`)
    expect(missing).toEqual([])
  })

  it('n’envoie pas les textes des pages serveur les plus lourdes', () => {
    for (const ns of ['landing', 'dashboard', 'claimDetail', 'claimsList']) {
      expect(CLIENT_NAMESPACES as readonly string[]).not.toContain(ns)
    }
  })
})
