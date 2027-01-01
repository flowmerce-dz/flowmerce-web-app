"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import {
  FileWarning,
  Search,
  ChevronUp,
  ChevronDown,
  ChevronsUpDown,
  Loader2,
  AlertTriangle,
  RefreshCw,
  CloudUpload,
} from "lucide-react";
import { Pagination } from "@/components/dashboard/ui";

// ── Types ────────────────────────────────────────────────────────────────────

// Ligne ML telle que dérivée côté serveur par buildReclamationInputFromClaim
// (cf. /api/admin/claims) : c'est le payload exact envoyé à /save_claim.
// Les clés absentes correspondent aux claims sans mlInput persisté.
type MlRow = Partial<Record<MlField, unknown>>;

interface ClaimRow {
  id: string;
  // N° de commande de la boutique : affiché, jamais envoyé au dataset.
  orderId: string;
  // Canal d'arrivée (cf. lib/services/claim-channel.ts), hors ligne ML :
  // clé stable (`partner:<id>`, `api`, `unknown`) pour le filtre, libellé
  // (nom du partenaire, « API », « Inconnu ») pour l'affichage.
  channel: Channel;
  exportedToML: boolean;
  exportedAt: string | null;
  hasMlInput: boolean;
  // Accord du client pour l'entraînement ; `exportable` est calculé par le
  // serveur avec la même règle que l'export.
  trainingConsent: boolean;
  exportable: boolean;
  row: MlRow;
}

interface FlatRow {
  id: string;
  Canal: string;
  Commande: string;
  Order_ID: string;
  Customer_ID: string;
  Customer_Age: string;
  Customer_Gender: string;
  Customer_Wilaya: string;
  Customer_Past_Returns: string;
  Shop_Name: string;
  Product_Category: string;
  Product_Name: string;
  Product_Price_DA: string;
  Order_Quantity: string;
  Total_Amount_DA: string;
  Payment_Method: string;
  Shipping_Method: string;
  Shipping_Cost_DA: string;
  Order_Date: string;
  Return_Date: string;
  Days_to_Return: string;
  Shop_Return_Window_Days: string;
  Within_Return_Policy: string;
  Return_Reason: string;
  Resolution: string;
  Fraud_Score: string;
  Is_Suspicious: string;
  Customer_Satisfaction: string;
}

// Toutes les colonnes ML, hors clé technique `id`, canal et n° de commande.
type MlField = Exclude<keyof FlatRow, "id" | "Canal" | "Commande">;

// Colonnes affichées : le canal, le n° de commande, puis la ligne ML.
type TableField = Exclude<keyof FlatRow, "id">;

type ExportFilter = "all" | "pending" | "exported";

interface Channel {
  key: string;
  label: string;
}

interface ExportProgress {
  processed: number;
  total: number;
  exported: number;
  failed: number;
  ignored: number;
}

// ── Column definitions ───────────────────────────────────────────────────────

const COLUMNS: { key: MlField; label: string; minW?: string }[] = [
  { key: "Order_ID", label: "Order ID", minW: "120px" },
  { key: "Customer_ID", label: "Customer ID", minW: "120px" },
  { key: "Customer_Age", label: "Age", minW: "60px" },
  { key: "Customer_Gender", label: "Gender", minW: "80px" },
  { key: "Customer_Wilaya", label: "Wilaya", minW: "110px" },
  { key: "Customer_Past_Returns", label: "Past Returns", minW: "100px" },
  { key: "Shop_Name", label: "Shop Name", minW: "140px" },
  { key: "Product_Category", label: "Category", minW: "110px" },
  { key: "Product_Name", label: "Product", minW: "160px" },
  { key: "Product_Price_DA", label: "Price (DA)", minW: "100px" },
  { key: "Order_Quantity", label: "Qty", minW: "50px" },
  { key: "Total_Amount_DA", label: "Total (DA)", minW: "100px" },
  { key: "Payment_Method", label: "Payment", minW: "100px" },
  { key: "Shipping_Method", label: "Shipping", minW: "100px" },
  { key: "Shipping_Cost_DA", label: "Ship Cost (DA)", minW: "110px" },
  { key: "Order_Date", label: "Order Date", minW: "110px" },
  { key: "Return_Date", label: "Return Date", minW: "110px" },
  { key: "Days_to_Return", label: "Days to Return", minW: "110px" },
  { key: "Shop_Return_Window_Days", label: "Return Window", minW: "110px" },
  { key: "Within_Return_Policy", label: "Within Policy", minW: "110px" },
  { key: "Return_Reason", label: "Return Reason", minW: "150px" },
  { key: "Resolution", label: "Resolution", minW: "110px" },
  { key: "Fraud_Score", label: "Fraud Score", minW: "100px" },
  { key: "Is_Suspicious", label: "Suspicious", minW: "90px" },
  { key: "Customer_Satisfaction", label: "Satisfaction", minW: "100px" },
];

// Canal d'arrivée en tête : qui a amené la réclamation (partenaire ou API).
const TABLE_COLUMNS: { key: TableField; label: string; minW?: string }[] = [
  { key: "Canal", label: "Canal", minW: "110px" },
  { key: "Commande", label: "Commande", minW: "120px" },
  ...COLUMNS,
];

const PAGE_SIZE = 25;

const FILTERS: { key: ExportFilter; label: string }[] = [
  { key: "all", label: "Toutes" },
  { key: "pending", label: "Non exportées" },
  { key: "exported", label: "Exportées" },
];

// Chaîne vide : aucun canal ne porte ce nom (un partenaire appelé « all »
// resterait filtrable).
const ALL_CHANNELS = "";
// Mêmes clés que le serveur (lib/services/claim-channel.ts) : rangées après
// les partenaires dans le filtre.
const LAST_CHANNELS = ["api", "unknown"];

function channelOrder(a: Channel, b: Channel): number {
  const ra = LAST_CHANNELS.indexOf(a.key);
  const rb = LAST_CHANNELS.indexOf(b.key);
  if (ra !== rb) return ra - rb;
  return a.label.localeCompare(b.label, "fr") || a.key.localeCompare(b.key);
}

// Un canal par clé. Deux canaux de même libellé (partenaires homonymes, ou
// partenaire appelé « API ») sont distingués par la fin de leur clé.
function distinctChannels(claims: ClaimRow[]): Channel[] {
  const byKey = new Map<string, Channel>();
  for (const c of claims) byKey.set(c.channel.key, c.channel);
  const list = [...byKey.values()].sort(channelOrder);
  const count = new Map<string, number>();
  for (const c of list) count.set(c.label, (count.get(c.label) ?? 0) + 1);
  return list.map((c) =>
    (count.get(c.label) ?? 0) > 1 && c.key.startsWith("partner:")
      ? { key: c.key, label: `${c.label} · ${c.key.slice(-6)}` }
      : c
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function str(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

// La ligne arrive déjà dérivée du serveur : on ne fait que la mettre en
// chaînes pour l'affichage, colonne par colonne.
function flattenClaim(claim: ClaimRow): FlatRow {
  const flat = { id: claim.id, Canal: str(claim.channel.label), Commande: str(claim.orderId) } as FlatRow;
  for (const col of COLUMNS) flat[col.key] = str(claim.row[col.key]);
  return flat;
}

// ── Component ────────────────────────────────────────────────────────────────

export default function AdminClaimsPage() {
  const [rows, setRows] = useState<FlatRow[]>([]);
  const [claims, setClaims] = useState<ClaimRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    msg: string;
    type: "success" | "error";
  } | null>(null);

  // Export state
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(
    null
  );

  // Table state
  const [search, setSearch] = useState("");
  const [exportFilter, setExportFilter] = useState<ExportFilter>("pending");
  const [channelFilter, setChannelFilter] = useState<string>(ALL_CHANNELS);
  const [sortKey, setSortKey] = useState<keyof FlatRow | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);

  function showToast(msg: string, type: "success" | "error") {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  }

  // ── Fetch ──────────────────────────────────────────────────────────────────

  const fetchClaims = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/claims");
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Erreur ${res.status}`);
      }
      const data = await res.json();
      const raw = data.claims as ClaimRow[];
      setClaims(raw);
      setRows(raw.map(flattenClaim));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur inconnue");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchClaims();
  }, [fetchClaims]);

  // ── Stats ──────────────────────────────────────────────────────────────────

  const byId = useMemo(
    () => new Map(claims.map((c) => [c.id, c])),
    [claims]
  );
  const toExport = useMemo(
    () => claims.filter((c) => c.exportable).length,
    [claims]
  );
  const exportedCount = useMemo(
    () => claims.filter((c) => c.exportedToML).length,
    [claims]
  );
  // Canaux présents dans la liste : partenaires, puis « API » et « Inconnu ».
  const channels = useMemo(() => distinctChannels(claims), [claims]);
  // Canal choisi absent après un rechargement : retour à « Tous les canaux »,
  // plutôt qu'un tableau vide sans bouton actif.
  const activeChannel = channels.some((c) => c.key === channelFilter)
    ? channelFilter
    : ALL_CHANNELS;
  const activeChannelLabel =
    channels.find((c) => c.key === activeChannel)?.label ?? "";
  // Ignorées par l'export : aucune donnée ML persistée sur la claim.
  const noMlDataCount = useMemo(
    () => claims.filter((c) => !c.hasMlInput).length,
    [claims]
  );
  // Jamais exportées : le client n'a pas accepté l'entraînement.
  const noConsentCount = useMemo(
    () => claims.filter((c) => !c.trainingConsent).length,
    [claims]
  );

  // ── Export vers le dataset ML ──────────────────────────────────────────────

  async function exportToML() {
    if (exporting || toExport === 0) return;

    setExporting(true);
    setExportProgress({
      processed: 0,
      total: toExport,
      exported: 0,
      failed: 0,
      ignored: 0,
    });

    let summary: ExportProgress | null = null;
    try {
      const res = await fetch("/api/admin/claims/export", {
        method: "POST",
      });

      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        showToast(body.error ?? `Erreur ${res.status}`, "error");
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line) as { type: string } & ExportProgress;
            if (msg.type === "progress") {
              setExportProgress(msg);
            } else if (msg.type === "done") {
              summary = msg;
            }
          } catch {
            // Ligne malformée du stream — ignorée.
          }
        }
      }
    } catch {
      showToast("Erreur réseau. Veuillez réessayer.", "error");
    } finally {
      setExporting(false);
      setExportProgress(null);
      await fetchClaims();

      if (summary) {
        showToast(
          `Export terminé : ${summary.exported} exportée${summary.exported > 1 ? "s" : ""}, ${summary.failed} échec${summary.failed > 1 ? "s" : ""}, ${summary.ignored} ignorée${summary.ignored > 1 ? "s" : ""}`,
          summary.failed > 0 ? "error" : "success"
        );
      }
    }
  }

  // ── Filter, sort, paginate ─────────────────────────────────────────────────

  const channelFiltered = useMemo(() => {
    if (activeChannel === ALL_CHANNELS) return rows;
    return rows.filter((r) => byId.get(r.id)?.channel.key === activeChannel);
  }, [rows, byId, activeChannel]);

  const exportFiltered = useMemo(() => {
    if (exportFilter === "all") return channelFiltered;
    const target = exportFilter === "exported";
    return channelFiltered.filter((r) => byId.get(r.id)?.exportedToML === target);
  }, [channelFiltered, byId, exportFilter]);

  const filtered = useMemo(() => {
    if (!search.trim()) return exportFiltered;
    const q = search.toLowerCase();
    return exportFiltered.filter((r) =>
      TABLE_COLUMNS.some((c) => r[c.key].toLowerCase().includes(q))
    );
  }, [exportFiltered, search]);

  const sorted = useMemo(() => {
    if (!sortKey) return filtered;
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      // Try numeric comparison
      const an = Number(av);
      const bn = Number(bv);
      if (!isNaN(an) && !isNaN(bn)) return (an - bn) * dir;
      return av.localeCompare(bv, "fr") * dir;
    });
  }, [filtered, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paginated = sorted.slice(
    safePage * PAGE_SIZE,
    (safePage + 1) * PAGE_SIZE
  );

  // Reset to first page when search/filter changes
  useEffect(() => {
    setPage(0);
  }, [search, exportFilter, activeChannel]);

  // ── Sort handler ───────────────────────────────────────────────────────────

  function toggleSort(key: keyof FlatRow) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <>
      {/* ── Header ── */}
      <div className="bg-paper border-b border-rule px-4 sm:px-8 py-3 sm:py-4 sticky top-0 z-10">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-sm font-semibold text-ink">
                Réclamations
              </h1>
              {!loading && !error && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-accent/8 text-accent border border-accent/25">
                  {filtered.length} résultat
                  {filtered.length !== 1 ? "s" : ""}
                </span>
              )}
            </div>
            <p className="text-xs text-muted mt-0.5">
              Données ML de toutes les réclamations vendeurs.
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <FileWarning size={12} />
            <span>
              {claims.length} réclamation{claims.length !== 1 ? "s" : ""} au
              total
            </span>
          </div>
        </div>
      </div>

      {/* ── Content ── */}
      <div className="px-4 sm:px-8 py-4 sm:py-6 space-y-4 sm:space-y-5">
        {/* Stats + Export */}
        {!loading && !error && (
          <div className="bg-paper border border-rule rounded-lg p-4 sm:p-5">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {[
                {
                  label: "Réclamations totales",
                  value: claims.length,
                },
                {
                  label: "À exporter",
                  value: toExport,
                },
                {
                  label: "Déjà exportées",
                  value: exportedCount,
                },
                {
                  label: "Sans accord d'entraînement",
                  value: noConsentCount,
                },
                {
                  label: "Sans données ML",
                  value: noMlDataCount,
                },
              ].map(({ label, value }) => (
                <div key={label}>
                  <p className="text-xs text-muted">{label}</p>
                  <p className="text-2xl font-semibold mt-1 tabular-nums text-ink">
                    {value}
                  </p>
                </div>
              ))}
            </div>

            <div className="mt-4 pt-4 border-t border-rule">
              {exporting ? (
                <div className="flex items-center gap-3">
                  <Loader2
                    size={16}
                    className="text-accent animate-spin motion-reduce:animate-none shrink-0"
                  />
                  <div className="text-sm">
                    <p className="font-medium text-ink-2">
                      Exportation…
                      {exportProgress &&
                        exportProgress.total > 0 && (
                          <>
                            {" "}
                            <span className="tabular-nums">
                              {exportProgress.processed} /{" "}
                              {exportProgress.total}
                            </span>
                          </>
                        )}
                    </p>
                    {exportProgress && (
                      <p className="text-xs text-muted mt-0.5 tabular-nums">
                        {exportProgress.exported} exportée
                        {exportProgress.exported > 1 ? "s" : ""},{" "}
                        {exportProgress.failed} échec
                        {exportProgress.failed > 1 ? "s" : ""}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={exportToML}
                  disabled={toExport === 0}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap px-3 rounded-lg text-xs font-medium bg-accent text-accent-ink hover:bg-accent-hover active:translate-y-px motion-reduce:transform-none transition-[background-color,transform] disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                >
                  <CloudUpload size={14} />
                  Exporter vers le dataset ML
                  {toExport > 0 && (
                    <span className="ml-1 inline-flex items-center px-1.5 py-0.5 rounded bg-paper/20 text-xs font-semibold tabular-nums">
                      {toExport}
                    </span>
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── Loading ── */}
        {loading && (
          <div className="bg-paper rounded-lg border border-rule py-24 text-center">
            <Loader2
              size={24}
              className="mx-auto text-accent mb-3 animate-spin motion-reduce:animate-none"
            />
            <p className="text-sm font-medium text-muted">
              Chargement des réclamations…
            </p>
          </div>
        )}

        {/* ── Error ── */}
        {!loading && error && (
          <div className="bg-paper rounded-lg border border-error/25 py-12 px-6 text-center">
            <AlertTriangle
              size={24}
              className="mx-auto text-error mb-3"
            />
            <p className="text-sm font-medium text-error mb-1">
              Impossible de charger les réclamations
            </p>
            <p className="text-xs text-error mb-4">{error}</p>
            <button
              onClick={fetchClaims}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-error/8 text-error border border-error/25 hover:bg-error/15 transition-colors"
            >
              <RefreshCw size={12} />
              Réessayer
            </button>
          </div>
        )}

        {/* ── Empty ── */}
        {!loading && !error && claims.length === 0 && (
          <div className="bg-paper rounded-lg border border-dashed border-rule py-16 text-center">
            <FileWarning size={24} className="mx-auto text-edge mb-2" />
            <p className="text-sm font-medium text-muted">
              Aucune réclamation
            </p>
            <p className="text-xs text-muted mt-1">
              Les réclamations apparaîtront ici lorsqu&apos;elles seront
              soumises.
            </p>
          </div>
        )}

        {/* ── Table ── */}
        {!loading && !error && claims.length > 0 && (
          <>
            {/* Search + filter + pagination info */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                <div className="inline-flex self-start rounded-lg border border-rule bg-paper p-0.5">
                  {FILTERS.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setExportFilter(f.key)}
                      aria-pressed={exportFilter === f.key}
                      className={`whitespace-nowrap px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
                        exportFilter === f.key
                          ? "bg-accent/8 text-accent"
                          : "text-muted hover:text-ink-2"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div
                  role="group"
                  aria-label="Filtrer par canal"
                  className="inline-flex self-start flex-wrap rounded-lg border border-rule bg-paper p-0.5"
                >
                  {[{ key: ALL_CHANNELS, label: "Tous les canaux" }, ...channels].map((channel) => (
                    <button
                      key={channel.key}
                      type="button"
                      onClick={() => setChannelFilter(channel.key)}
                      aria-pressed={activeChannel === channel.key}
                      className={`whitespace-nowrap px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
                        activeChannel === channel.key
                          ? "bg-accent/8 text-accent"
                          : "text-muted hover:text-ink-2"
                      }`}
                    >
                      {channel.label}
                    </button>
                  ))}
                </div>
                <div className="relative w-full sm:w-64">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
                  />
                  <input
                    id="claims-search"
                    type="text"
                    placeholder="Rechercher…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-sm border border-rule rounded-lg bg-paper focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent/25 transition-colors"
                  />
                </div>
              </div>
              <p className="text-xs text-muted tabular-nums whitespace-nowrap">
                Page {safePage + 1} / {totalPages}, {sorted.length} ligne
                {sorted.length !== 1 ? "s" : ""}
              </p>
            </div>

            {/* Data table */}
            <div className="bg-paper border border-rule rounded-lg">
              <div className="overflow-x-auto">
                <table className="w-full" style={{ minWidth: "3040px" }}>
                  <thead className="bg-paper-2 border-b border-rule">
                    <tr>
                      {TABLE_COLUMNS.map((col) => {
                        const isActive = sortKey === col.key;
                        return (
                          <th
                            key={col.key}
                            className="text-left text-xs font-semibold text-muted px-4 py-3 select-none cursor-pointer hover:bg-paper-3 transition-colors"
                            style={{ minWidth: col.minW }}
                            onClick={() => toggleSort(col.key)}
                          >
                            <span className="inline-flex items-center gap-1">
                              {col.label}
                              {isActive ? (
                                sortDir === "asc" ? (
                                  <ChevronUp size={12} className="text-accent" />
                                ) : (
                                  <ChevronDown size={12} className="text-accent" />
                                )
                              ) : (
                                <ChevronsUpDown size={12} className="text-edge" />
                              )}
                            </span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule">
                    {paginated.length === 0 ? (
                      <tr>
                        <td
                          colSpan={TABLE_COLUMNS.length}
                          className="px-4 py-12 text-center text-sm text-muted"
                        >
                          {activeChannel !== ALL_CHANNELS
                            ? `Aucune réclamation du canal « ${activeChannelLabel} » pour ces filtres.`
                            : exportFilter === "all"
                            ? `Aucun résultat pour "${search}"`
                            : exportFilter === "exported"
                              ? "Aucune réclamation exportée pour le moment."
                              : "Toutes les réclamations ont été exportées."}
                        </td>
                      </tr>
                    ) : (
                      paginated.map((row) => {
                        const claim = byId.get(row.id);
                        const noMlData = claim?.hasMlInput === false;
                        return (
                          <tr
                            key={row.id}
                            className={`hover:bg-paper-2 transition-colors ${
                              noMlData ? "bg-paper-2" : ""
                            }`}
                            title={
                              noMlData
                                ? "Aucune donnée ML enregistrée : cette réclamation sera ignorée par l'export."
                                : claim?.trainingConsent === false
                                  ? "Le client n'a pas accepté l'entraînement : cette réclamation n'est jamais exportée."
                                  : undefined
                            }
                          >
                            {TABLE_COLUMNS.map((col) => (
                              <td
                                key={col.key}
                                className={`px-4 py-3 text-sm whitespace-nowrap ${
                                  noMlData ? "text-muted italic" : "text-ink-2"
                                }`}
                              >
                                {row[col.key]}
                              </td>
                            ))}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* La liste est déjà chargée et filtrée en mémoire : la
                  pagination change un état local, sans passer par l'URL. */}
              <Pagination
                page={safePage + 1}
                pageSize={PAGE_SIZE}
                total={sorted.length}
                label="réclamations"
                onPageChange={(p) => setPage(p - 1)}
              />
            </div>
          </>
        )}
      </div>

      {/* Toast notification */}
      {toast && (
        <div
          className={`
            fixed right-4 top-4 z-50
            px-3 py-2 rounded-lg text-xs font-medium shadow-lg
            ${toast.type === "success"
              ? "bg-success/8 text-success border border-success/25"
              : "bg-error/8 text-error border border-error/25"
            }
          `}
        >
          {toast.msg}
        </div>
      )}
    </>
  );
}
