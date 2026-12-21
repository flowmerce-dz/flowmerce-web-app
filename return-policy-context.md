# Contexte : Politique de retour (Flowmerce)

## 1. Modèles Prisma (extraits de `prisma/schema.prisma`)

```prisma
model Vendor {
  id                 String         @id @default(cuid())
  userId             String         @unique
  companyName        String
  phone              String
  address            String
  website            String?
  status             VendorStatus   @default(PENDING)
  rejectionReason    String?
  requestedDocuments DocumentType[] @default([])
  createdAt          DateTime       @default(now())
  updatedAt          DateTime       @updatedAt
  vendorCategories   String[]       @default([])
  apiKeys            ApiKey[]
  claims             Claim[]
  documents          Document[]
  returnPolicy       ReturnPolicy?
  user               User           @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([status])
}

model ReturnPolicy {
  id                      String         @id @default(cuid())
  vendorId                String         @unique
  allowRefusalOnDelivery  Boolean        @default(false)
  maxClaimDays            Int            @default(14)
  acceptedTypes           ClaimType[]
  validationMode          ValidationMode @default(MANUAL)
  createdAt               DateTime       @default(now())
  updatedAt               DateTime       @updatedAt
  fraudScoreThreshold     Int            @default(70)
  fraudReturnThreshold    Int            @default(4)
  acceptedReturnReasons   String[]       @default([])
  exchangeOnlyCategories  String[]       @default([])
  nonRefundableCategories String[]       @default([])
  partialRefundEnabled    Boolean        @default(false)
  partialRefundRules      Json?
  processingDays          Int            @default(5)
  vendor                  Vendor         @relation(fields: [vendorId], references: [id], onDelete: Cascade)
}

model ApiKey {
  id             String          @id @default(cuid())
  vendorId       String
  name           String
  key            String          @unique
  isActive       Boolean         @default(true)
  lastUsedAt     DateTime?
  createdAt      DateTime        @default(now())
  keyPrefix      String?
  vendor         Vendor          @relation(fields: [vendorId], references: [id], onDelete: Cascade)
  returnSessions ReturnSession[]

  @@index([vendorId])
  @@index([key])
}
```

Enums liés :

```prisma
enum ValidationMode {
  MANUAL
  AI_AUTO
}

enum ClaimType {
  EXCHANGE
  REFUND
  REPAIR
}
```

## 2. Route actuelle : `app/api/return-policy/route.ts`

```ts
import { getSessionFromRequest } from "@/lib/getSession";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/logger";
import { z } from "zod";

const ReturnPolicySchema = z.object({
  allowRefusalOnDelivery: z.boolean().optional(),
  maxClaimDays:           z.number().int().min(1).max(365).optional(),
  acceptedTypes:          z.array(z.enum(["EXCHANGE", "REFUND", "REPAIR"])).optional(),
  validationMode:         z.enum(["MANUAL", "AI_AUTO"]).optional(),
  fraudScoreThreshold:    z.number().int().min(0).max(100).optional(),
  fraudReturnThreshold:   z.number().int().min(1).max(100).optional(),
});

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const user = session.user;

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  const policy = await prisma.returnPolicy.findUnique({ where: { vendorId: vendor.id } });

  // Retourner aussi les catégories du vendeur (choisies à l'inscription)
  return NextResponse.json({
    policy,
    vendorCategories: vendor.vendorCategories ?? [],
  });
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const user = session.user;

  const vendor = await prisma.vendor.findUnique({ where: { userId: user.id } });
  if (!vendor) return NextResponse.json({ error: "Vendeur introuvable" }, { status: 404 });

  // ADMIN avec un Vendor peut modifier la politique même si le statut n'est pas APPROVED
  if (vendor.status !== "APPROVED" && user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Compte non approuvé" }, { status: 403 });
  }

  const parsed = ReturnPolicySchema.safeParse(await req.json());
  if (!parsed.success) {
    log.error("return_policy.validation_error", { issues: parsed.error.flatten() });
    return NextResponse.json({ error: "Données invalides" }, { status: 400 });
  }

  const { allowRefusalOnDelivery, maxClaimDays, acceptedTypes, validationMode, fraudScoreThreshold, fraudReturnThreshold } = parsed.data;
  const policyData = {
    allowRefusalOnDelivery,
    maxClaimDays,
    acceptedTypes,
    validationMode,
    fraudScoreThreshold:  fraudScoreThreshold  ?? 70,
    fraudReturnThreshold: fraudReturnThreshold ?? 4,
  };

  const policy = await prisma.returnPolicy.upsert({
    where:  { vendorId: vendor.id },
    update: policyData,
    create: { vendorId: vendor.id, ...policyData },
  });

  return NextResponse.json({ policy });
}
```

> L'ancienne route `app/api/return-policy/advanced` a été supprimée (aucun appelant) : les règles par catégorie passent par `POST /api/return-policy`.

## 3. Composant React : `app/dashboard/return-policy/page.tsx`

Page client (dashboard vendeur) qui charge et enregistre la politique via `/api/return-policy`.

```tsx
"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { VendorAccessGuard } from "@/components/vendor/VendorAccessGuard";
import {
  CheckCircle2,
  AlertCircle,
  Check,
  RefreshCw,
  CreditCard,
  Wrench,
  ShieldCheck,
  Clock,
  Users,
  Cpu,
  Info,
  AlertTriangle,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────────
type Policy = {
  allowRefusalOnDelivery:  boolean;
  maxClaimDays:            number;
  acceptedTypes:           string[];
  validationMode:          "MANUAL" | "AI_AUTO";
  fraudScoreThreshold:     number;
  fraudReturnThreshold:    number;
};

type FraudLevel = "STRICT" | "BALANCED" | "FLEXIBLE";

const FRAUD_LEVELS: {
  id: FraudLevel;
  label: string;
  tagline: string;
  impact: string;
  warning?: string;
  threshold: number;
  badge?: string;
}[] = [
  {
    id: "STRICT",
    label: "Strict",
    tagline: "Réduit fortement les abus",
    impact: "Meilleure protection de vos revenus",
    warning: "Peut bloquer certains clients légitimes",
    threshold: 85,
  },
  {
    id: "BALANCED",
    label: "Équilibré",
    tagline: "Bon compromis sécurité / ventes",
    impact: "Idéal pour la grande majorité des boutiques",
    threshold: 70,
    badge: "Recommandé",
  },
  {
    id: "FLEXIBLE",
    label: "Flexible",
    tagline: "Favorise les ventes",
    impact: "Moins de friction, meilleure conversion",
    warning: "Accepte davantage de risques d'abus",
    threshold: 40,
  },
];

function thresholdToLevel(t: number): FraudLevel {
  if (t >= 80) return "STRICT";
  if (t >= 55) return "BALANCED";
  return "FLEXIBLE";
}

const defaultPolicy: Policy = {
  allowRefusalOnDelivery: false,
  maxClaimDays:           14,
  acceptedTypes:          ["EXCHANGE", "REFUND"],
  validationMode:         "MANUAL",
  fraudScoreThreshold:    70,
  fraudReturnThreshold:   4,
};

// ─── Sous-composants ──────────────────────────────────────────

function SectionCard({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description?: string;
  icon?: React.ElementType;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
      <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-gray-100 flex items-start gap-2.5">
        {Icon && <Icon size={14} className="text-gray-400 shrink-0 mt-0.5" />}
        <div>
          <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
          {description && (
            <p className="text-xs text-gray-500 mt-0.5">{description}</p>
          )}
        </div>
      </div>
      <div className="px-4 sm:px-6 py-4 sm:py-5">{children}</div>
    </div>
  );
}


// ─── Page principale ──────────────────────────────────────────
export default function ReturnPolicyPage() {
  const { data: session } = useSession();
  const router = useRouter();
  const [policy, setPolicy]                         = useState<Policy>(defaultPolicy);
  const [loading, setLoading]                       = useState(true);
  const [saving, setSaving]                         = useState(false);
  const [success, setSuccess]                       = useState(false);
  const [error, setError]                           = useState("");
  const [isPolicyConfigured, setIsPolicyConfigured] = useState(false);

  useEffect(() => {
    fetch("/api/return-policy")
      .then((r) => r.json())
      .then((data) => {
        if (data.policy) {
          setIsPolicyConfigured(true);
          setPolicy((prev) => ({
            ...prev,
            ...data.policy,
            acceptedTypes:
              typeof data.policy.acceptedTypes === "string"
                ? data.policy.acceptedTypes.split(",")
                : (data.policy.acceptedTypes ?? prev.acceptedTypes),
            fraudScoreThreshold:  data.policy.fraudScoreThreshold  ?? 70,
            fraudReturnThreshold: data.policy.fraudReturnThreshold ?? 4,
          }));
        }
      })
      .catch(() => setError("Impossible de charger votre politique de retour"))
      .finally(() => setLoading(false));
  }, []);

  const sessionReady = session !== undefined;
  const [vendorCheck, setVendorCheck] = useState<"loading" | "ok" | "redirect">("loading");

  useEffect(() => {
    fetch("/api/vendors/me")
      .then((r) => r.json())
      .then((data) => {
        if (data.noVendor || data.isBlocked) setVendorCheck("redirect");
        else setVendorCheck("ok");
      })
      .catch(() => setVendorCheck("redirect"));
  }, []);

  useEffect(() => {
    if (vendorCheck === "redirect") router.push("/dashboard");
  }, [vendorCheck, router]);

  if (!sessionReady || loading || vendorCheck === "loading") {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-sm text-gray-400">Chargement...</p>
      </div>
    );
  }

  if (vendorCheck === "redirect") return null;

  const set = <K extends keyof Policy>(key: K, value: Policy[K]) =>
    setPolicy((p) => ({ ...p, [key]: value }));

  const currentFraudLevel = thresholdToLevel(policy.fraudScoreThreshold);
  const fraudLevelLabel   = FRAUD_LEVELS.find((f) => f.id === currentFraudLevel)?.label ?? "Équilibré";

  const handleSubmit = async () => {
    setSaving(true);
    setError("");
    setSuccess(false);
    try {
      const res = await fetch("/api/return-policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(policy),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Une erreur est survenue lors de la sauvegarde");
        return;
      }
      setSuccess(true);
      setIsPolicyConfigured(true);
      setTimeout(() => setSuccess(false), 5000);
    } catch {
      setError("Impossible de contacter le serveur. Vérifiez votre connexion.");
    } finally {
      setSaving(false);
    }
  };

  const summaryRows = [
    {
      Icon: RefreshCw,
      label: "Options acceptées",
      value:
        policy.acceptedTypes.length > 0
          ? policy.acceptedTypes
              .map((t) =>
                t === "EXCHANGE" ? "Échange" : t === "REFUND" ? "Remboursement" : "Réparation"
              )
              .join(", ")
          : "Aucune",
    },
    {
      Icon: Clock,
      label: "Délai de retour",
      value: `${policy.maxClaimDays} jour${policy.maxClaimDays > 1 ? "s" : ""}`,
    },
    {
      Icon: Users,
      label: "Traitement",
      value: policy.validationMode === "AI_AUTO" ? "Automatique" : "Manuel (vous validez)",
    },
    {
      Icon: ShieldCheck,
      label: "Protection",
      value: fraudLevelLabel,
    },
  ];

  return (
    <div className="min-h-screen bg-gray-50">
      <VendorAccessGuard />

      {/* ── En-tête de page ── */}
      <div className="bg-white border-b border-gray-200 px-4 sm:px-8 py-3 sm:py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-sm font-semibold text-gray-900">
                Politique de retours
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium border shrink-0 ${
                  isPolicyConfigured
                    ? "bg-green-50 text-green-700 border-green-200"
                    : "bg-gray-50 text-gray-500 border-gray-200"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isPolicyConfigured ? "bg-green-500" : "bg-gray-400"
                  }`}
                />
                {isPolicyConfigured ? "Active" : "Non configurée"}
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              Définissez comment vous souhaitez gérer les demandes de retour de vos clients.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {success && (
              <span className="flex items-center gap-1.5 text-xs text-green-700">
                <CheckCircle2 size={13} />
                <span className="hidden sm:inline">Politique enregistrée</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleSubmit}
              disabled={saving || policy.acceptedTypes.length === 0}
              className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-3 sm:px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              {saving ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span className="hidden sm:inline">Enregistrement...</span>
                </>
              ) : (
                "Enregistrer"
              )}
            </button>
          </div>
        </div>
      </div>

      {/* ── Bannière d'erreur ── */}
      {error && (
        <div className="px-4 sm:px-8 pt-4 sm:pt-5">
          <div className="flex items-start gap-2.5 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm max-w-4xl">
            <AlertCircle size={14} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {/* ── Contenu principal ── */}
      <div className="px-4 sm:px-8 py-4 sm:py-6 flex flex-col lg:flex-row gap-6 items-start max-w-5xl">

        {/* ─── Colonne principale ─── */}
        <div className="flex-1 min-w-0 space-y-4 w-full">

          {/* 1 — Ce que vous acceptez */}
          <SectionCard
            title="Ce que vous acceptez"
            description="Choisissez les solutions que vous proposez à vos clients en cas de problème."
            icon={RefreshCw}
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                {
                  value: "EXCHANGE",
                  Icon: RefreshCw,
                  label: "Échange",
                  desc: "Remplacement par un nouveau produit",
                },
                {
                  value: "REFUND",
                  Icon: CreditCard,
                  label: "Remboursement",
                  desc: "Remboursement du montant payé",
                },
                {
                  value: "REPAIR",
                  Icon: Wrench,
                  label: "Réparation",
                  desc: "Remise en état et renvoi",
                },
              ].map(({ value, Icon, label, desc }) => {
                const active = policy.acceptedTypes.includes(value);
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() =>
                      set(
                        "acceptedTypes",
                        active
                          ? policy.acceptedTypes.filter((t) => t !== value)
                          : [...policy.acceptedTypes, value]
                      )
                    }
                    className={`p-4 rounded-lg border text-left transition-all ${
                      active
                        ? "border-indigo-400 bg-indigo-50"
                        : "border-gray-200 bg-white hover:border-gray-300"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <Icon size={13} className={active ? "text-indigo-600" : "text-gray-400"} />
                      {active && <Check size={11} strokeWidth={3} className="text-indigo-600" />}
                    </div>
                    <p className={`text-xs font-semibold ${active ? "text-indigo-700" : "text-gray-800"}`}>
                      {label}
                    </p>
                    <p className="text-xs text-gray-500 mt-0.5">{desc}</p>
                  </button>
                );
              })}
            </div>
            {policy.acceptedTypes.length === 0 && (
              <p className="text-xs text-red-600 mt-3 flex items-center gap-1.5">
                <AlertCircle size={12} />
                Sélectionnez au moins une option pour pouvoir enregistrer.
              </p>
            )}
          </SectionCard>

          {/* 2 — Délai de retour */}
          <SectionCard
            title="Délai de retour"
            description="Combien de temps vos clients ont-ils pour déposer une demande après réception ?"
            icon={Clock}
          >
            <div className="flex flex-wrap items-end gap-4">
              <div className="flex-1 min-w-48">
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Nombre de jours
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={policy.maxClaimDays}
                    onChange={(e) => {
                      const v = Math.min(90, Math.max(1, parseInt(e.target.value) || 1));
                      set("maxClaimDays", v);
                    }}
                    className="w-24 px-3 py-2 text-sm font-semibold text-gray-900 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-400 tabular-nums"
                  />
                  <span className="text-sm text-gray-500">jours après réception</span>
                </div>
                <p className="text-xs text-gray-400 mt-2">Entre 1 et 90 jours.</p>
              </div>
              <div className="shrink-0 px-4 py-3 bg-indigo-50 border border-indigo-100 rounded-lg text-center min-w-28">
                <p className="text-2xl font-bold text-indigo-600 tabular-nums leading-none">
                  {policy.maxClaimDays}
                </p>
                <p className="text-xs text-indigo-500 mt-1">
                  jour{policy.maxClaimDays > 1 ? "s" : ""} accordé{policy.maxClaimDays > 1 ? "s" : ""}
                </p>
              </div>
            </div>
          </SectionCard>

          {/* 3 — Qui prend les décisions */}
          <SectionCard
            title="Qui prend les décisions ?"
            description="Choisissez si vous souhaitez valider les demandes vous-même ou les laisser traiter automatiquement."
            icon={Users}
          >
            <div className="space-y-2">
              {([
                {
                  mode: "MANUAL" as const,
                  Icon: Users,
                  label: "Je valide chaque demande",
                  desc: "Chaque retour vous est soumis avant traitement. Flowmerce vous propose une décision — vous l'acceptez, la modifiez ou la refusez.",
                  badge: undefined as string | undefined,
                },
                {
                  mode: "AI_AUTO" as const,
                  Icon: Cpu,
                  label: "Décisions automatiques",
                  desc: "Flowmerce traite les demandes selon vos règles, sans que vous ayez à intervenir. Idéal si vous gérez un volume important.",
                  badge: "Recommandé" as string | undefined,
                },
              ]).map(({ mode, Icon, label, desc, badge }) => (
                <label
                  key={mode}
                  className={`flex items-start gap-3 p-3.5 rounded-lg border cursor-pointer transition-all ${
                    policy.validationMode === mode
                      ? "border-indigo-400 bg-indigo-50"
                      : "border-gray-200 bg-white hover:border-gray-300"
                  }`}
                >
                  <input
                    type="radio"
                    name="validationMode"
                    value={mode}
                    checked={policy.validationMode === mode}
                    onChange={() => set("validationMode", mode)}
                    className="mt-0.5 accent-indigo-600"
                  />
                  <Icon
                    size={14}
                    className={`shrink-0 mt-0.5 ${
                      policy.validationMode === mode ? "text-indigo-600" : "text-gray-400"
                    }`}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`text-sm font-medium ${
                          policy.validationMode === mode ? "text-indigo-700" : "text-gray-800"
                        }`}
                      >
                        {label}
                      </span>
                      {badge && (
                        <span className="text-xs font-semibold bg-indigo-600 text-white px-2 py-0.5 rounded">
                          {badge}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">{desc}</p>
                  </div>
                </label>
              ))}
            </div>
            {policy.validationMode === "MANUAL" && (
              <div className="mt-3 flex items-start gap-2 px-3 py-2.5 bg-blue-50 border border-blue-100 rounded-lg">
                <Info size={12} className="text-blue-500 shrink-0 mt-0.5" />
                <p className="text-xs text-blue-700">
                  En mode manuel, vous recevez une notification à chaque demande. La décision finale vous appartient toujours.
                </p>
              </div>
            )}
          </SectionCard>

          {/* 4 — Protection contre les abus */}
          <SectionCard
            title="Protection contre les abus"
            description="À quel point souhaitez-vous filtrer les demandes de retour inhabituelles ?"
            icon={ShieldCheck}
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {FRAUD_LEVELS.map((level) => {
                const active = currentFraudLevel === level.id;
                return (
                  <button
                    key={level.id}
                    type="button"
                    onClick={() => set("fraudScoreThreshold", level.threshold)}
                    className={`p-4 rounded-lg border text-left transition-all relative ${
                      active
                        ? "border-indigo-400 bg-indigo-50"
                        : "border-gray-200 bg-white hover:border-gray-300"
                    }`}
                  >
                    {level.badge ? (
                      <span className="absolute top-2 right-2 text-[10px] font-semibold bg-indigo-600 text-white px-1.5 py-0.5 rounded">
                        {level.badge}
                      </span>
                    ) : active ? (
                      <Check size={11} strokeWidth={3} className="absolute top-2 right-2 text-indigo-600" />
                    ) : null}
                    <p className={`text-xs font-semibold mb-1 ${active ? "text-indigo-700" : "text-gray-800"}`}>
                      {level.label}
                    </p>
                    <p className="text-xs text-gray-500 leading-relaxed">{level.tagline}</p>
                    <div className="mt-3 space-y-1">
                      <p className="text-xs text-green-700 flex items-start gap-1">
                        <Check size={10} strokeWidth={3} className="shrink-0 mt-0.5" />
                        {level.impact}
                      </p>
                      {level.warning && (
                        <p className="text-xs text-amber-600 flex items-start gap-1">
                          <AlertTriangle size={10} className="shrink-0 mt-0.5" />
                          {level.warning}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </SectionCard>

          {/* 5 — Seuil de retours suspects */}
          <SectionCard
            title="Seuil de détection de fraude"
            description="Après combien de retours d'un même client le système doit-il signaler une suspicion de fraude ?"
            icon={ShieldCheck}
          >
            <div className="flex flex-wrap items-end gap-4">
              <div className="flex-1 min-w-48">
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Nombre de retours déclenchant l'alerte
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={policy.fraudReturnThreshold}
                    onChange={(e) => {
                      const v = Math.min(100, Math.max(1, parseInt(e.target.value) || 1));
                      set("fraudReturnThreshold", v);
                    }}
                    className="w-24 px-3 py-2 text-sm font-semibold text-gray-900 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-400 tabular-nums"
                  />
                  <span className="text-sm text-gray-500">retours par client</span>
                </div>
                <p className="text-xs text-gray-400 mt-2">
                  Par défaut : 4 retours. Un client atteignant ce seuil sera automatiquement marqué comme suspect.
                </p>
              </div>
              <div className="shrink-0 px-4 py-3 bg-red-50 border border-red-100 rounded-lg text-center min-w-28">
                <p className="text-2xl font-bold text-red-500 tabular-nums leading-none">
                  {policy.fraudReturnThreshold}
                </p>
                <p className="text-xs text-red-400 mt-1">retour{policy.fraudReturnThreshold > 1 ? "s" : ""} max</p>
              </div>
            </div>
          </SectionCard>

        </div>

        {/* ─── Colonne droite : résumé sticky ─── */}
        <div className="w-full lg:w-60 lg:shrink-0">
          <div className="lg:sticky lg:top-6 space-y-3">

            <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  Récapitulatif
                </p>
              </div>
              <div className="divide-y divide-gray-100">
                {summaryRows.map(({ Icon, label, value }) => (
                  <div key={label} className="flex items-start gap-2.5 px-4 py-3">
                    <Icon size={12} className="text-gray-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs text-gray-400">{label}</p>
                      <p className="text-xs font-medium text-gray-900 mt-0.5 wrap-break-word leading-relaxed">
                        {value}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleSubmit}
              disabled={saving || policy.acceptedTypes.length === 0}
              className="w-full flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white py-2.5 rounded-lg text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              {saving ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Enregistrement...
                </>
              ) : (
                "Enregistrer"
              )}
            </button>

          </div>
        </div>

      </div>
    </div>
  );
}
```

## 4. Middleware d'API Key : `lib/api-key-auth.ts`

```ts
import { NextResponse } from 'next/server'
import { prisma } from './prisma'
import { hashApiKey } from './utils'
import { log } from './logger'

async function _findKey(hash: string) {
  return prisma.apiKey.findUnique({
    where:   { key: hash },
    include: { vendor: { include: { returnPolicy: true } } },
  })
}

type KeyRecord = NonNullable<Awaited<ReturnType<typeof _findKey>>>

export type ApiKeyResult =
  | { ok: true;  keyRecord: KeyRecord }
  | { ok: false; response: NextResponse }

export async function validateApiKey(rawKey: string | null): Promise<ApiKeyResult> {
  if (!rawKey) {
    return { ok: false, response: NextResponse.json({ error: 'Clé API manquante' }, { status: 401 }) }
  }

  let keyRecord: KeyRecord | null
  try {
    keyRecord = await _findKey(hashApiKey(rawKey))
  } catch (err) {
    log.error('api-key-auth.db_error', { err: err instanceof Error ? err.message : String(err) })
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Service temporairement indisponible' },
        { status: 503, headers: { 'Retry-After': '30' } },
      ),
    }
  }

  if (!keyRecord || !keyRecord.isActive) {
    return { ok: false, response: NextResponse.json({ error: 'Clé API invalide ou révoquée' }, { status: 401 }) }
  }
  if (keyRecord.vendor.status !== 'APPROVED') {
    return { ok: false, response: NextResponse.json({ error: 'Compte vendeur non approuvé' }, { status: 403 }) }
  }

  return { ok: true, keyRecord }
}
```

## Notes

- **Validation des clés** : les clés sont stockées hachées (`hashApiKey` dans `lib/utils.ts`) et vérifiées avec `validateApiKey()`. Utilisée par : `/api/checkout-session`, `/api/return-sessions`, `/api/predict`, `/api/claims/create`, `/api/fraud/report-refusal`.
- **Route advanced** : supprimée (aucun appelant) ; `exchangeOnlyCategories` et `nonRefundableCategories` passent par `POST /api/return-policy`.
- **Champs non couverts par le formulaire actuel** : `acceptedReturnReasons`, `exchangeOnlyCategories`, `nonRefundableCategories`, `partialRefundEnabled`, `partialRefundRules`, `processingDays`, `allowRefusalOnDelivery` — présents dans le schéma Prisma mais pas dans le formulaire ni le schéma Zod de la route principale.
