// app/dashboard/refusals/page.tsx — Flowmerce
//
// Clients signalés → les refus à la livraison signalés par le vendeur, une ligne
// par commande, avec recherche et pagination dans l'URL.
//
// Isolation : le vendeur est résolu depuis la SESSION, jamais depuis l'URL, et
// listVendorRefusals filtre en base sur son vendorId. Le score, le nombre de
// boutiques, l'accord de partage et la durée ne sont ni lus ni affichés.

import { redirect } from 'next/navigation'
import { Search, UserX } from 'lucide-react'
import { BTN_GHOST, Card, EmptyState, FIELD, Pagination } from '@/components/dashboard/ui'
import { REFUSAL_REASON_LABELS } from '@/lib/constants'
import { formatDate } from '@/lib/utils'
import { listVendorRefusals, parseRefusalQuery, type ListedRefusal } from '@/lib/services/refusal-list'
import { CancelRefusalButton, RefusalActions } from './RefusalActions'
import { approvedVendorId } from './vendor'

const PAGE_SIZE = 20
const PATH      = '/dashboard/refusals'

export default async function RefusalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const vendorId = await approvedVendorId()
  if (!vendorId) redirect('/dashboard')

  const query = parseRefusalQuery(await searchParams)
  const { refusals, total, page } = await listVendorRefusals(vendorId, query, PAGE_SIZE)

  function hrefFor(p: number): string {
    const params = new URLSearchParams()
    if (query.q) params.set('q', query.q)
    if (p > 1) params.set('page', String(p))
    const qs = params.toString()
    return qs ? `${PATH}?${qs}` : PATH
  }

  return (
    <div className="w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
      <RefusalActions>
        {total === 0 && !query.q ? (
          <Card padded={false}>
            <EmptyState
              icon={UserX}
              title="Aucun client signalé"
              hint="Quand un client refuse son colis, signalez-le ici. La commande apparaîtra dans cette liste."
            />
          </Card>
        ) : (
          <div className="space-y-6">
            <form
              method="get"
              action={PATH}
              role="search"
              className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface p-4"
            >
              <label className="relative block min-w-0 flex-1 basis-64">
                <span className="sr-only">Rechercher un signalement</span>
                <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  type="search"
                  name="q"
                  // Remonté quand la recherche change : le champ suit l'URL.
                  key={query.q ?? ''}
                  defaultValue={query.q ?? ''}
                  maxLength={200}
                  placeholder="Téléphone ou n° de commande"
                  className={`${FIELD} pl-9 max-sm:min-h-11 max-sm:text-[16px]`}
                />
              </label>
              {query.q && <a href={PATH} className={`${BTN_GHOST} max-sm:flex-1`}>Réinitialiser</a>}
              <button type="submit" className={`${BTN_GHOST} max-sm:flex-1`}>Rechercher</button>
            </form>

            {total === 0 ? (
              <Card padded={false}>
                <EmptyState
                  icon={Search}
                  title="Aucun signalement trouvé"
                  hint="Vérifiez le numéro de commande, ou saisissez le téléphone en entier."
                />
              </Card>
            ) : (
              <div className="overflow-hidden rounded-card border border-line bg-surface">
                <RefusalsTable refusals={refusals} />
                <Pagination
                  page={page}
                  pageSize={PAGE_SIZE}
                  total={total}
                  label={total > 1 ? 'signalements' : 'signalement'}
                  hrefFor={hrefFor}
                />
              </div>
            )}
          </div>
        )}
      </RefusalActions>
    </div>
  )
}

const TH = 'whitespace-nowrap px-4 py-3 text-left text-[12px] font-medium text-body'
const TD = 'px-4 py-3.5 text-[13px] text-body'
/** Colonnes regroupées sous le téléphone sur mobile : l'action reste à l'écran. */
const WIDE = 'max-sm:hidden'

function RefusalsTable({ refusals }: { refusals: ListedRefusal[] }) {
  return (
    <table className="w-full text-left">
      <caption className="sr-only">Refus signalés, du plus récent au plus ancien</caption>
      <thead>
        <tr className="border-b border-line bg-page">
          <th scope="col" className={TH}>Téléphone</th>
          <th scope="col" className={`${TH} ${WIDE}`}>N° de commande</th>
          <th scope="col" className={`${TH} ${WIDE}`}>Motif</th>
          <th scope="col" className={`${TH} ${WIDE}`}>Date du signalement</th>
          <th scope="col" className={TH}><span className="sr-only">Action</span></th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {refusals.map(r => {
          const reason = REFUSAL_REASON_LABELS[r.reasonCode]
          const date   = formatDate(r.createdAt)
          return (
            <tr key={r.orderId}>
              <td className={`${TD} [overflow-wrap:anywhere]`}>
                <span className="font-semibold tabular-nums text-ink">{r.contact ?? 'Sans contact'}</span>
                <span className="mt-1 block text-[12px] leading-relaxed sm:hidden">
                  <span className="block">Commande <span className="font-mono text-ink">{r.orderId}</span></span>
                  <span className="block">{reason}</span>
                  <span className="block tabular-nums">Signalé le {date}</span>
                </span>
              </td>
              <td className={`${TD} ${WIDE} font-mono text-[12px] text-ink [overflow-wrap:anywhere]`}>{r.orderId}</td>
              <td className={`${TD} ${WIDE}`}>{reason}</td>
              <td className={`${TD} ${WIDE} whitespace-nowrap tabular-nums`}>{date}</td>
              <td className="px-2 py-2 text-right align-middle sm:px-4">
                <CancelRefusalButton orderId={r.orderId} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
