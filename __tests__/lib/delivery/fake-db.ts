// Base en mémoire pour les tests des opérations logistiques : remplace
// `prisma` sur les seuls modèles utilisés, avec les contraintes d'unicité qui
// comptent ici (opération par (réclamation, type), colis par (opération,
// identifiant transporteur),
// webhook par svix-id) et des transactions annulées sur erreur.
//
// Les `select` / `include` sont ignorés : chaque lecture renvoie la ligne
// complète, enrichie des relations lues par le code.

type Row = Record<string, unknown> & { id: string }

const uniqueError = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })

let seq = 0
const cuid = (p: string) => `${p}${String(++seq).padStart(12, '0')}`

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof Date) return row[k] instanceof Date && (row[k] as Date).getTime() === v.getTime()
    if (v && typeof v === 'object' && 'not' in (v as object)) return row[k] !== (v as { not: unknown }).not
    if (v && typeof v === 'object' && 'in' in (v as object)) return (v as { in: unknown[] }).in.includes(row[k])
    if (v && typeof v === 'object' && 'notIn' in (v as object)) return !(v as { notIn: unknown[] }).notIn.includes(row[k])
    return row[k] === v
  })
}

export function createFakeDb() {
  const t = {
    claims:       [] as Row[],
    integrations: [] as Row[],
    operations:   [] as Row[],
    parcels:      [] as Row[],
    parcelEvents: [] as Row[],
    webhookEvents: [] as Row[],
  }

  const withOperations = (claim: Row) => ({
    ...claim,
    deliveryOperations: t.operations.filter((o) => o.claimId === claim.id).map((o) => ({
      ...o,
      parcels: t.parcels.filter((p) => p.operationId === o.id).map((p) => ({
        ...p,
        events: t.parcelEvents.filter((e) => e.parcelId === p.id),
      })),
    })),
  })

  // Unicité (operationId, externalParcelId) : un même n° peut exister sous deux opérations.
  const parcelTaken = (d: Record<string, unknown>) =>
    t.parcels.some((p) => p.operationId === d.operationId && p.externalParcelId === d.externalParcelId)

  const withOperation = (p: Row | undefined) => {
    if (!p) return null
    const op = t.operations.find((o) => o.id === p.operationId)!
    const claim = t.claims.find((c) => c.id === op.claimId)!
    return { ...p, operation: { ...op, claim: { vendorId: claim.vendorId } } }
  }

  const opWithParcels = (o: Row | undefined) =>
    o ? {
      ...o,
      parcels: t.parcels.filter((p) => p.operationId === o.id),
      claim:   { vendorId: t.claims.find((c) => c.id === o.claimId)?.vendorId },
    } : null

  const prisma = {
    claim: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const c = t.claims.find((x) => x.id === where.id)
        return c ? withOperations(c) : null
      },
    },
    deliveryIntegration: {
      findUnique: async ({ where }: { where: { id?: string; vendorId_provider?: { vendorId: string; provider: string } } }) => {
        const r = where.id
          ? t.integrations.find((x) => x.id === where.id)
          : t.integrations.find((x) => x.vendorId === where.vendorId_provider!.vendorId && x.provider === where.vendorId_provider!.provider)
        return r ? { ...r } : null
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        t.integrations.filter((r) => matches(r, where)).map((r) => ({ ...r })),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const rows = t.integrations.filter((r) => matches(r, where))
        rows.forEach((r) => Object.assign(r, data, { updatedAt: new Date() }))
        return { count: rows.length }
      },
      upsert: async ({ where, create, update }: { where: { vendorId_provider: { vendorId: string; provider: string } }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const k = where.vendorId_provider
        const r = t.integrations.find((x) => x.vendorId === k.vendorId && x.provider === k.provider)
        if (r) { Object.assign(r, update); return r }
        const row: Row = { webhookEndpointId: null, webhookSecret: null, webhookUrl: null, webhookStatus: 'UNAVAILABLE', ...create, id: cuid('int') }
        t.integrations.push(row)
        return row
      },
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
        const before = t.integrations.length
        t.integrations = t.integrations.filter((r) => !matches(r, where))
        return { count: before - t.integrations.length }
      },
    },
    deliveryOperation: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (t.operations.some((o) => o.claimId === data.claimId && o.type === data.type)) throw uniqueError()
        const now = new Date()
        const row: Row = {
          id: cuid('op'), logisticStatus: null, deliveryPrice: null, returnPrice: null, errorMessage: null,
          manualStep: null, manualConfirmedAt: null, manualConfirmedById: null,
          completedAt: null, createdAt: now, updatedAt: now, ...data,
        }
        t.operations.push(row)
        return { ...row }
      },
      // `select` ignoré ; `orderBy` (objet ou liste, sur updatedAt / id), `skip` et `take` respectés ;
      // relations claim et parcels jointes. `parcels: { some: {} }` : opérations qui ont au moins un colis.
      findMany: async ({ where, orderBy, skip, take }: {
        where: Record<string, unknown>
        orderBy?: Record<string, 'asc' | 'desc'> | Record<string, 'asc' | 'desc'>[]
        skip?: number
        take?: number
      }) => {
        const { parcels: parcelFilter, ...rest } = where
        let rows = t.operations.filter((r) => matches(r, rest)
          && (!parcelFilter || t.parcels.some((p) => p.operationId === r.id)))
        const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((o) => Object.entries(o))
        if (keys.length > 0) {
          const value = (r: Row, k: string) => (r[k] instanceof Date ? (r[k] as Date).getTime() : String(r[k]))
          rows = [...rows].sort((a, b) => {
            for (const [k, dir] of keys) {
              const [x, y] = [value(a, k), value(b, k)]
              if (x !== y) return (x < y ? -1 : 1) * (dir === 'asc' ? 1 : -1)
            }
            return 0
          })
        }
        const from = skip ?? 0
        return rows.slice(from, from + (take ?? rows.length)).map((o) => ({
          ...o,
          claim:   { vendorId: t.claims.find((c) => c.id === o.claimId)?.vendorId },
          parcels: t.parcels.filter((p) => p.operationId === o.id),
        }))
      },
      findUnique: async ({ where }: { where: { id?: string; claimId_type?: { claimId: string; type: string } } }) => {
        const o = where.id
          ? t.operations.find((x) => x.id === where.id)
          : t.operations.find((x) => x.claimId === where.claimId_type!.claimId && x.type === where.claimId_type!.type)
        return opWithParcels(o)
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const rows = t.operations.filter((r) => matches(r, where))
        rows.forEach((r) => Object.assign(r, data, { updatedAt: new Date(Date.now() + 1) }))
        return { count: rows.length }
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const r = t.operations.find((x) => x.id === where.id)
        if (!r) throw new Error('not found')
        Object.assign(r, data, { updatedAt: new Date(Date.now() + 1) })
        return { ...r }
      },
    },
    deliveryParcel: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (parcelTaken(data)) throw uniqueError()
        const row = { id: cuid('pc'), rawStateName: null, isReturn: false, lastEventAt: null, createdAt: new Date(), updatedAt: new Date(), ...data }
        t.parcels.push(row)
        return { ...row }
      },
      createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
        for (const d of data) {
          if (parcelTaken(d)) throw uniqueError()
          t.parcels.push({ id: cuid('pc'), rawStateName: null, isReturn: false, lastEventAt: null, createdAt: new Date(), ...d })
        }
        return { count: data.length }
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        withOperation(t.parcels.find((x) => x.id === where.id)),
      // Filtre plat + `operation: { provider?, claim?: { vendorId } }`.
      findFirst: async ({ where }: { where: Record<string, unknown> & { operation?: { provider?: string; claim?: { vendorId?: string } } } }) => {
        const { operation: opFilter, ...rest } = where
        return withOperation(t.parcels.find((p) => {
          if (!matches(p, rest)) return false
          if (!opFilter) return true
          const op = t.operations.find((o) => o.id === p.operationId)
          if (!op) return false
          if (opFilter.provider !== undefined && op.provider !== opFilter.provider) return false
          const vendorId = opFilter.claim?.vendorId
          return vendorId === undefined || t.claims.find((c) => c.id === op.claimId)?.vendorId === vendorId
        }))
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const r = t.parcels.find((x) => x.id === where.id)!
        Object.assign(r, data)
        return { ...r }
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const rows = t.parcels.filter((r) => matches(r, where))
        rows.forEach((r) => Object.assign(r, data))
        return { count: rows.length }
      },
    },
    deliveryParcelEvent: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        t.parcelEvents.filter((r) => matches(r, where)).map((r) => ({ ...r })),
      createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
        for (const d of data) t.parcelEvents.push({ id: cuid('ev'), createdAt: new Date(), ...d })
        return { count: data.length }
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: cuid('ev'), createdAt: new Date(), ...data }
        t.parcelEvents.push(row)
        return row
      },
    },
    webhookEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (t.webhookEvents.some((w) => w.svixId === data.svixId)) throw uniqueError()
        const row = { id: cuid('wh'), receivedAt: new Date(), ...data }
        t.webhookEvents.push(row)
        return row
      },
    },
    $queryRaw: async () => [],
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const snapshot = structuredClone(t)
      try {
        return await fn(prisma)
      } catch (err) {
        Object.assign(t, snapshot)
        throw err
      }
    },
  }

  /** Nombre total de lignes métier (hors intégrations et réclamations). */
  const businessWrites = () =>
    t.operations.length + t.parcels.length + t.parcelEvents.length + t.webhookEvents.length

  return { prisma, t, businessWrites }
}

export type FakeDb = ReturnType<typeof createFakeDb>
