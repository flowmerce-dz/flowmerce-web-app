// scripts/check-ecotrack-hosts.ts — Flowmerce
//
// Vérifie que chaque hôte de la liste des sociétés Ecotrack
// (lib/delivery/ecotrack/companies.ts) répond bien comme une API Ecotrack.
// Les adresses de la liste viennent de sources publiques et sont À VÉRIFIER :
// ce script sert à les contrôler avant la mise en production.
//
// AUCUN TOKEN n'est utilisé ni lu : une seule requête par hôte,
//   GET https://<hôte>/api/v1/validate/token   (sans api_token, sans Authorization)
// Une API Ecotrack doit répondre INVALID_TOKEN (ou un 401 JSON « Unauthenticated »).
// Tout le reste (page HTML, redirection, DNS, TLS, délai) = KO.
//
// Usage (Node ≥ 23.6, TypeScript exécuté nativement) :
//   node scripts/check-ecotrack-hosts.ts
//   node scripts/check-ecotrack-hosts.ts dhd anderson   # seulement ces clés
//
// Code de sortie : 0 si tout est OK, 1 sinon.

import { ECOTRACK_COMPANIES, type EcotrackCompany } from '../lib/delivery/ecotrack/companies.ts'

const TIMEOUT_MS = 10_000
// Bien en dessous du quota documenté (50 req/min) : une requête par hôte, espacées.
const PAUSE_MS = 300
const TOKEN_CHECK_VALUES = ['INVALID_TOKEN', 'VALID_TOKEN', 'TOKEN_NOT_ALLOWED']

interface CheckResult {
  ok:     boolean
  detail: string
}

async function checkHost(company: EcotrackCompany): Promise<CheckResult> {
  const url = `https://${company.host}/api/v1/validate/token`
  let res: Response
  try {
    res = await fetch(url, {
      method:   'GET',
      headers:  { Accept: 'application/json' },
      redirect: 'manual',
      signal:   AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    const cause = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err)
    return { ok: false, detail: `injoignable (${cause})` }
  }

  if (res.status >= 300 && res.status < 400) {
    return { ok: false, detail: `redirection HTTP ${res.status} vers ${res.headers.get('location') ?? '?'}` }
  }

  const text = (await res.text().catch(() => '')).slice(0, 2_000)
  const contentType = res.headers.get('content-type') ?? ''
  const found = TOKEN_CHECK_VALUES.find((v) => text.includes(v))
  if (found) return { ok: true, detail: `HTTP ${res.status}, répond ${found}` }

  if (res.status === 401 && contentType.includes('json') && /unauthenticated/i.test(text)) {
    return { ok: true, detail: 'HTTP 401 JSON « Unauthenticated » (API Laravel)' }
  }
  if (res.status === 429) return { ok: false, detail: 'HTTP 429 (quota atteint), réessayez plus tard' }

  const looksHtml = contentType.includes('html') || /^\s*</.test(text)
  return {
    ok:     false,
    detail: `HTTP ${res.status}, ${looksHtml ? 'page HTML' : contentType || 'type inconnu'} : ${text.replace(/\s+/g, ' ').slice(0, 120)}`,
  }
}

async function main(): Promise<number> {
  const only = new Set(process.argv.slice(2))
  const companies = (ECOTRACK_COMPANIES as readonly EcotrackCompany[]).filter((c) => only.size === 0 || only.has(c.key))
  if (companies.length === 0) {
    console.error(`Aucune société pour : ${[...only].join(', ')}`)
    return 1
  }

  console.log(`Contrôle de ${companies.length} hôte(s) Ecotrack (sans token)…\n`)
  let failures = 0
  for (const [i, company] of companies.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS))
    const { ok, detail } = await checkHost(company)
    if (!ok) failures++
    const name = `${company.name}${company.demo ? ' (DEMO)' : ''}`
    console.log(`${ok ? 'OK' : 'KO'}  ${name.padEnd(26)} ${company.host.padEnd(32)} ${detail}`)
  }

  console.log(`\n${companies.length - failures} OK, ${failures} KO`)
  return failures === 0 ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err)
    process.exit(1)
  },
)
