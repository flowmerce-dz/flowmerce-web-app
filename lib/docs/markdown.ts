// lib/docs/markdown.ts — Flowmerce
//
// Rendu Markdown → HTML, sans dépendance, pour les documents internes du dépôt
// (docs/livraison/*.md) affichés dans l'admin. Couvre ce que ces documents
// utilisent : titres, paragraphes, listes (imbriquées, numérotées), tableaux,
// blocs de code (y compris dans une liste), citations, traits, code en ligne,
// gras, italique, liens http(s).
//
// TOUT le texte est échappé : un `<API_ID>` reste du texte, aucun HTML brut
// du document n'atteint la page. Seules les balises produites ici sortent.

export interface DocHeading {
  depth: 2 | 3
  text:  string
  id:    string
}

export interface RenderedDoc {
  /** Texte du premier titre de niveau 1, retiré du corps. */
  title:    string | null
  html:     string
  /** Titres de niveau 2 et 3, dans l'ordre, pour le sommaire. */
  headings: DocHeading[]
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Identifiant d'ancre stable : minuscules, sans accents, tirets. */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'section'
}

/** Gras, italique et liens sur un texte DÉJÀ échappé (hors code en ligne). */
function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noreferrer" target="_blank">$1</a>')
}

/**
 * Texte en ligne. Le code entre backticks est mis de côté (marqueurs), le
 * reste échappé puis mis en forme d'un seul tenant (un gras peut enjamber un
 * bout de code), et le code est réinséré, échappé.
 */
export function renderInline(text: string): string {
  const codes: string[] = []
  const masked = text.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${escapeHtml(code)}</code>`)
    return `\u0000${codes.length - 1}\u0000`
  })
  return emphasis(escapeHtml(masked)).replace(/\u0000(\d+)\u0000/g, (_, n: string) => codes[Number(n)])
}

/** Texte brut d'un titre (pour le sommaire) : sans backticks ni astérisques. */
const plainText = (text: string) => text.replace(/[`*]/g, '').trim()

const indentOf = (line: string) => line.length - line.trimStart().length
const FENCE_RE = /^(\s*)(```+)\s*([\w-]*)\s*$/
const LIST_RE  = /^(\s*)([-*]|\d+\.)\s+(.*)$/
const isBlank  = (line: string) => line.trim() === ''
const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line)
const isTableSep = (line: string) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(line)

/** Cellules d'une ligne de tableau : un `|` dans du code ou échappé (`\\|`) ne coupe pas. */
function splitRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cell = ''
  let inCode = false
  for (let k = 0; k < inner.length; k++) {
    const ch = inner[k]
    if (ch === '\\' && inner[k + 1] === '|') { cell += '|'; k++; continue }
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) { cells.push(cell.trim()); cell = ''; continue }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

interface Ctx {
  headings: DocHeading[]
  usedIds:  Map<string, number>
  title:    string | null
}

function headingId(ctx: Ctx, text: string): string {
  const base = slugify(plainText(text))
  const n = ctx.usedIds.get(base) ?? 0
  ctx.usedIds.set(base, n + 1)
  return n === 0 ? base : `${base}-${n + 1}`
}

/** Retire `n` espaces de tête au plus. */
const dedent = (line: string, n: number) => line.slice(Math.min(n, indentOf(line)))

function renderBlocks(lines: string[], ctx: Ctx): string {
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (isBlank(line)) { i++; continue }

    // Bloc de code, éventuellement indenté (dans une liste).
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const indent = fence[1].length
      const marker = fence[2]
      const lang   = fence[3]
      const body: string[] = []
      i++
      while (i < lines.length && !(lines[i].trim().startsWith(marker) && lines[i].trim().replace(/`/g, '') === '')) {
        body.push(dedent(lines[i], indent))
        i++
      }
      i++ // fence fermante
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : ''
      out.push(`<pre><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }

    // Titres.
    const h = /^(#{1,4})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) {
      const depth = h[1].length
      const text  = h[2]
      if (depth === 1 && ctx.title === null) {
        ctx.title = plainText(text)
      } else {
        const id = headingId(ctx, text)
        if (depth === 2 || depth === 3) ctx.headings.push({ depth, text: plainText(text), id })
        out.push(`<h${depth} id="${id}">${renderInline(text)}</h${depth}>`)
      }
      i++
      continue
    }

    // Trait.
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }

    // Citation.
    if (/^\s*>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      out.push(`<blockquote>${renderBlocks(body, ctx)}</blockquote>`)
      continue
    }

    // Tableau.
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitRow(lines[i]))
        i++
      }
      const th = head.map((c) => `<th>${renderInline(c)}</th>`).join('')
      const tb = rows
        .map((r) => `<tr>${head.map((_, k) => `<td>${renderInline(r[k] ?? '')}</td>`).join('')}</tr>`)
        .join('')
      out.push(`<div class="doc-table"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`)
      continue
    }

    // Liste.
    const li = LIST_RE.exec(line)
    if (li) {
      const baseIndent = li[1].length
      const ordered    = /\d/.test(li[2])
      const items: string[][] = []
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i])
        if (!m || m[1].length !== baseIndent || /\d/.test(m[2]) !== ordered) break
        const contentIndent = baseIndent + m[2].length + 1
        const item = [m[3]]
        i++
        // Lignes de l'élément : vides, ou plus indentées que la puce.
        while (i < lines.length) {
          const next = lines[i]
          if (isBlank(next)) {
            // Une ligne vide ne prolonge l'élément que si la suite reste indentée.
            let j = i + 1
            while (j < lines.length && isBlank(lines[j])) j++
            if (j < lines.length && indentOf(lines[j]) > baseIndent) {
              item.push('')
              i++
              continue
            }
            break
          }
          if (indentOf(next) <= baseIndent) break
          item.push(dedent(next, contentIndent))
          i++
        }
        items.push(item)
        // Une ligne vide entre deux éléments de la même liste ne la coupe pas.
        let j = i
        while (j < lines.length && isBlank(lines[j])) j++
        const after = j < lines.length ? LIST_RE.exec(lines[j]) : null
        if (after && after[1].length === baseIndent && /\d/.test(after[2]) === ordered) i = j
      }
      const tag = ordered ? 'ol' : 'ul'
      const start = ordered ? Number(/\d+/.exec(li[2])![0]) : 1
      const startAttr = ordered && start !== 1 ? ` start="${start}"` : ''
      const body = items.map((item) => {
        const [first, ...rest] = item
        const restHtml = rest.some((l) => !isBlank(l)) ? renderBlocks(rest, ctx) : ''
        return `<li>${renderInline(first)}${restHtml}</li>`
      })
      out.push(`<${tag}${startAttr}>${body.join('')}</${tag}>`)
      continue
    }

    // Paragraphe : lignes consécutives jusqu'à un autre bloc.
    const para: string[] = []
    while (
      i < lines.length &&
      !isBlank(lines[i]) &&
      !FENCE_RE.test(lines[i]) &&
      !/^#{1,4}\s/.test(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !LIST_RE.test(lines[i]) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && isTableSep(lines[i + 1])) &&
      !/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])
    ) {
      para.push(lines[i].trim())
      i++
    }
    if (para.length === 0) {
      // Ligne isolée qu'aucune règle n'a prise (ex. `|` seul) : texte simple.
      para.push(line.trim())
      i++
    }
    out.push(`<p>${renderInline(para.join(' '))}</p>`)
  }

  return out.join('\n')
}

export function renderMarkdown(source: string): RenderedDoc {
  const ctx: Ctx = { headings: [], usedIds: new Map(), title: null }
  const html = renderBlocks(source.replace(/\r\n?/g, '\n').split('\n'), ctx)
  return { title: ctx.title, html, headings: ctx.headings }
}
