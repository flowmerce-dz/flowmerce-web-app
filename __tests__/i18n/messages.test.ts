// Les trois catalogues ont exactement les mêmes clés, et chaque traduction
// garde les variables ICU de la phrase française ({name}, {count}…).

import { describe, expect, it } from 'vitest'
import fr from '@/messages/fr'
import ar from '@/messages/ar'
import en from '@/messages/en'

type Tree = { [key: string]: string | Tree }

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') out[path] = value
    else Object.assign(out, flatten(value, path))
  }
  return out
}

// Noms de variables de premier niveau : `{count, plural, …}` → count,
// `<b>…</b>` → balise b. Le contenu des branches plural/select est ignoré.
function variables(message: string): string[] {
  const names = new Set<string>()
  let depth = 0
  for (let i = 0; i < message.length; i++) {
    const c = message[i]
    if (c === '{') {
      if (depth === 0) {
        const m = /^\{\s*([A-Za-z0-9_]+)/.exec(message.slice(i))
        if (m) names.add(m[1])
      }
      depth++
    } else if (c === '}') depth--
  }
  for (const m of message.matchAll(/<([A-Za-z0-9_]+)>/g)) names.add(`<${m[1]}>`)
  return [...names].sort()
}

const reference = flatten(fr as unknown as Tree)

describe.each([
  ['ar', ar],
  ['en', en],
])('catalogue %s', (_name, catalog) => {
  const flat = flatten(catalog as unknown as Tree)

  it('mêmes clés que le français', () => {
    expect(Object.keys(flat).sort()).toEqual(Object.keys(reference).sort())
  })

  it('mêmes variables et balises que le français', () => {
    for (const [key, message] of Object.entries(reference)) {
      expect({ key, vars: variables(flat[key] ?? '') }).toEqual({ key, vars: variables(message) })
    }
  })

  it('aucune traduction vide', () => {
    for (const [key, message] of Object.entries(flat)) {
      expect({ key, empty: message.trim() === '' }).toEqual({ key, empty: false })
    }
  })
})
