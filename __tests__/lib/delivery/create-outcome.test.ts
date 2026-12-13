// C2 — Distinction « échec certain » / « issue inconnue » d'une demande de
// création chez le transporteur (lib/delivery/errors.ts, `createOutcome`).

import { describe, it, expect } from 'vitest'
import { createOutcome, DeliveryProviderError, OperationInputError } from '@/lib/delivery/errors'
import { ZrExpressError } from '@/lib/delivery/zr-express/client'
import { EcotrackError } from '@/lib/delivery/ecotrack/client'
import { YalidineError } from '@/lib/delivery/yalidine/client'
import { ZimouError } from '@/lib/delivery/zimou/client'

describe('createOutcome', () => {
  it('échec certain : 4xx de validation, refus explicite, clé refusée, quota, saisie invalide', () => {
    expect(createOutcome(new ZrExpressError('unexpected', 400))).toBe('failed')
    expect(createOutcome(new ZrExpressError('unexpected', 422))).toBe('failed')
    expect(createOutcome(new ZrExpressError('unauthorized', 401))).toBe('failed')
    expect(createOutcome(new ZrExpressError('rate_limited', 429))).toBe('failed')
    expect(createOutcome(new OperationInputError('Adresse incomplète.'))).toBe('failed')
    // `success: false` explicite en HTTP 200.
    expect(createOutcome(new EcotrackError('unexpected', 'Anderson', 200, 'refus', 10002, true))).toBe('failed')
    expect(createOutcome(new YalidineError('unexpected', 200, 'Centre fermé', true))).toBe('failed')
  })

  it('issue inconnue : délai dépassé, réseau, 5xx, réponse illisible, erreur non typée', () => {
    expect(createOutcome(new ZrExpressError('timeout'))).toBe('unknown')
    expect(createOutcome(new ZrExpressError('unreachable'))).toBe('unknown')
    expect(createOutcome(new ZrExpressError('unexpected', 500))).toBe('unknown')
    expect(createOutcome(new ZrExpressError('unexpected', 503))).toBe('unknown')
    // 200 mais réponse inexploitable (ni succès ni refus explicite).
    expect(createOutcome(new YalidineError('unexpected', 200))).toBe('unknown')
    expect(createOutcome(new EcotrackError('unexpected', 'Anderson', 200))).toBe('unknown')
    expect(createOutcome(new DeliveryProviderError('unexpected', 'x'))).toBe('unknown')
    expect(createOutcome(new Error('boom'))).toBe('unknown')
    expect(createOutcome(new ZimouError('timeout'))).toBe('unknown')
  })
})
