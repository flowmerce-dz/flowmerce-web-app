import { describe, it, expect } from 'vitest'
import { zrStateLabel, zrStatePhase } from '@/lib/delivery/zr-express/states'
import { claimLogistics, computeLogisticStatus, type ParcelState } from '@/lib/delivery/logistic-status'

const NEW    = (rawStateName: string | null, isReturn = false): ParcelState => ({ role: 'NEW', rawStateName, isReturn })
const RETURN = (rawStateName: string | null, isReturn = true): ParcelState => ({ role: 'RETURN', rawStateName, isReturn })
const status = (type: Parameters<typeof computeLogisticStatus>[1], parcels: ParcelState[]) =>
  computeLogisticStatus('ZR_EXPRESS', type, parcels)

describe('table des états ZR (un seul fichier)', () => {
  it.each([
    ['commande_recue', 'CREATED'], ['en_attente_dechange', 'CREATED'], ['pret_a_expedier', 'CREATED'],
    ['dispatch', 'IN_TRANSIT'], ['sortie_en_livraison', 'IN_TRANSIT'], ['retour_sous_traitant', 'IN_TRANSIT'],
    ['livre', 'DELIVERED'], ['encaisse', 'DELIVERED'], ['recouvert', 'DELIVERED'],
    ['colis_recupere', 'PICKED_UP'],
    ['attente_recuperation_fournisseur', 'AWAITING_AT_OFFICE'],
    ['recupere_par_fournisseur', 'BACK_TO_VENDOR'], ['reinjecte_dans_stock', 'BACK_TO_VENDOR'], ['remboursement_reinjecte', 'BACK_TO_VENDOR'],
  ])('%s → %s', (state, phase) => expect(zrStatePhase(state)).toBe(phase))

  it('casse et espaces ignorés ; aucun état reçu → opération créée', () => {
    expect(zrStatePhase('  LIVRE ')).toBe('DELIVERED')
    expect(zrStatePhase(null)).toBe('CREATED')
  })

  it('état inconnu : UNKNOWN, libellé = nom brut, rien ne lève', () => {
    expect(zrStatePhase('etat_tout_neuf')).toBe('UNKNOWN')
    expect(zrStateLabel('etat_tout_neuf')).toBe('etat_tout_neuf')
    expect(zrStatePhase('constructor')).toBe('UNKNOWN')
    expect(zrStatePhase('__proto__')).toBe('UNKNOWN')
  })
})

describe('échange', () => {
  it('créé, puis en cours, puis terminé quand le nouveau est livré ET le retour revenu', () => {
    expect(status('EXCHANGE', [NEW(null), RETURN(null)])).toBe('CREATED')
    expect(status('EXCHANGE', [NEW('en_livraison'), RETURN(null)])).toBe('IN_PROGRESS')
    expect(status('EXCHANGE', [NEW('livre'), RETURN('colis_recupere')])).toBe('IN_PROGRESS')
    expect(status('EXCHANGE', [NEW('livre'), RETURN('attente_recuperation_fournisseur')])).toBe('IN_PROGRESS')
    expect(status('EXCHANGE', [NEW('en_livraison'), RETURN('recupere_par_fournisseur')])).toBe('IN_PROGRESS')
    expect(status('EXCHANGE', [NEW('encaisse'), RETURN('recupere_par_fournisseur')])).toBe('COMPLETED')
  })
  it('échec : isReturn sur le nouveau colis (le colis retour, lui, est toujours un retour)', () => {
    expect(status('EXCHANGE', [NEW('en_livraison', true), RETURN(null)])).toBe('FAILED')
    expect(status('EXCHANGE', [NEW('en_livraison'), RETURN('dispatch', true)])).toBe('IN_PROGRESS')
  })
  it('état inconnu : compte comme en cours, ne termine rien', () => {
    expect(status('EXCHANGE', [NEW('etat_inconnu'), RETURN('recupere_par_fournisseur')])).toBe('IN_PROGRESS')
  })
})

describe('remboursement', () => {
  it('terminé quand le colis retour est revenu chez le marchand', () => {
    expect(status('REFUND', [RETURN(null)])).toBe('CREATED')
    expect(status('REFUND', [RETURN('colis_recupere')])).toBe('IN_PROGRESS')
    expect(status('REFUND', [RETURN('remboursement_reinjecte')])).toBe('COMPLETED')
  })
  it('sans colis renvoyé par ZR : reste « créée »', () => {
    expect(status('REFUND', [])).toBe('CREATED')
  })
})

describe('réparation, en deux étapes', () => {
  it('étape 1 (récupération) terminée quand le produit est revenu chez le marchand', () => {
    expect(status('REPAIR_PICKUP', [RETURN('colis_recupere')])).toBe('IN_PROGRESS')
    expect(status('REPAIR_PICKUP', [RETURN('recupere_par_fournisseur')])).toBe('COMPLETED')
  })
  it('étape 2 (renvoi) : terminée à la livraison, échec si le colis de renvoi passe en retour', () => {
    expect(status('REPAIR_RESEND', [NEW(null)])).toBe('CREATED')
    expect(status('REPAIR_RESEND', [NEW('vers_wilaya')])).toBe('IN_PROGRESS')
    expect(status('REPAIR_RESEND', [NEW('livre')])).toBe('COMPLETED')
    expect(status('REPAIR_RESEND', [NEW('vers_wilaya', true)])).toBe('FAILED')
  })
  it('statut de la réclamation : étape 1 finie → « à renvoyer », puis celui du renvoi', () => {
    const pickupDone = { type: 'REPAIR_PICKUP' as const, requestStatus: 'CREATED' as const, logisticStatus: 'COMPLETED' }
    expect(claimLogistics([pickupDone])?.key).toBe('REPAIR_RETURNED')
    expect(claimLogistics([pickupDone, { type: 'REPAIR_RESEND', requestStatus: 'CREATED', logisticStatus: 'IN_PROGRESS' }])?.key)
      .toBe('IN_PROGRESS')
    const done = claimLogistics([pickupDone, { type: 'REPAIR_RESEND', requestStatus: 'CREATED', logisticStatus: 'COMPLETED' }])
    expect(done).toMatchObject({ key: 'COMPLETED', label: 'Réparation terminée' })
  })
})

describe('statut de la réclamation', () => {
  it('aucune opération → aucun badge', () => expect(claimLogistics([])).toBeNull())
  it('création en cours / échouée', () => {
    expect(claimLogistics([{ type: 'EXCHANGE', requestStatus: 'PENDING', logisticStatus: null }])?.key).toBe('REQUEST_PENDING')
    expect(claimLogistics([{ type: 'REFUND', requestStatus: 'FAILED', logisticStatus: null }])?.key).toBe('REQUEST_FAILED')
  })
  it('valeur inattendue en base → traitée comme « créée », sans lever', () => {
    expect(claimLogistics([{ type: 'REFUND', requestStatus: 'CREATED', logisticStatus: 'n_importe_quoi' }])?.key).toBe('CREATED')
  })
  it('libellés terminés par type', () => {
    expect(claimLogistics([{ type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'COMPLETED' }])?.label).toBe('Échange terminé')
    expect(claimLogistics([{ type: 'REFUND', requestStatus: 'CREATED', logisticStatus: 'COMPLETED' }])?.label).toBe('Remboursement terminé')
    expect(claimLogistics([{ type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'FAILED' }])?.tone).toBe('danger')
  })
})

// Remboursement / récupération dont tous les colis retour ont échoué (annulé,
// perdu) : FAILED, au lieu de rester « en cours » pour toujours. Règle commune,
// vérifiée sur chaque transporteur concerné.
describe('remboursement et récupération : colis retour en échec', () => {
  it('Ecotrack : retour `annule` → FAILED ; un seul colis retour sur deux en échec : en cours', () => {
    expect(computeLogisticStatus('ECOTRACK', 'REFUND', [RETURN('annule')])).toBe('FAILED')
    expect(computeLogisticStatus('ECOTRACK', 'REPAIR_PICKUP', [RETURN('annule')])).toBe('FAILED')
    expect(computeLogisticStatus('ECOTRACK', 'REFUND', [RETURN('annule'), RETURN(null)])).not.toBe('FAILED')
  })

  it('Zimou : colis annulé → FAILED', () => {
    expect(computeLogisticStatus('ZIMOU', 'REFUND', [RETURN('WAREHOUSE ANNULÉE')])).toBe('FAILED')
  })

  it('Yalidine : `Annulé` → FAILED', () => {
    expect(computeLogisticStatus('YALIDINE', 'REFUND', [RETURN('Annulé')])).toBe('FAILED')
  })

  it('ZR : aucun état FAILED, rien ne change', () => {
    expect(status('REFUND', [RETURN('colis_recupere')])).toBe('IN_PROGRESS')
    expect(status('REFUND', [RETURN('remboursement_reinjecte')])).toBe('COMPLETED')
    expect(status('REFUND', [])).toBe('CREATED')
  })

  it('MDM : REF archivé, perdu → FAILED ; refund-collected → en cours ; returned → terminé', () => {
    expect(computeLogisticStatus('MDM', 'REFUND', [RETURN('archived', false)])).toBe('FAILED')
    expect(computeLogisticStatus('MDM', 'REFUND', [RETURN('lost', false)])).toBe('FAILED')
    expect(computeLogisticStatus('MDM', 'REFUND', [RETURN('refund-pending', false)])).toBe('CREATED')
    expect(computeLogisticStatus('MDM', 'REFUND', [RETURN('refund-collected', false)])).toBe('IN_PROGRESS')
    expect(computeLogisticStatus('MDM', 'REFUND', [RETURN('returned')])).toBe('COMPLETED')
  })

  it('MDM échange : `returned` sur NEW = échec ; `exchange-failed` sur RETURN seul : en cours', () => {
    expect(computeLogisticStatus('MDM', 'EXCHANGE', [NEW('returned', true), RETURN('exchange-pending', false)])).toBe('FAILED')
    expect(computeLogisticStatus('MDM', 'EXCHANGE', [NEW('delivered', false), RETURN('returned')])).toBe('COMPLETED')
  })

  it('opération sans colis (étape manuelle) : inchangée', () => {
    expect(computeLogisticStatus('YALIDINE', 'REPAIR_PICKUP', [])).toBe('CREATED')
  })
})

describe('statut de la réclamation : opération en échec avec une étape du marchand', () => {
  const failedRefund = { type: 'REFUND' as const, requestStatus: 'CREATED' as const, logisticStatus: 'FAILED', manualStep: 'REFUND_PAID' as const }

  it('échec : « Récupération échouée », jamais « remboursement à effectuer »', () => {
    expect(claimLogistics([failedRefund])).toMatchObject({ key: 'FAILED', label: 'Récupération échouée', tone: 'danger' })
    expect(claimLogistics([{ type: 'REPAIR_PICKUP', requestStatus: 'CREATED', logisticStatus: 'FAILED' }]))
      .toMatchObject({ key: 'FAILED', label: 'Récupération échouée' })
  })

  it('en cours : étape du marchand affichée, comme avant', () => {
    expect(claimLogistics([{ ...failedRefund, logisticStatus: 'IN_PROGRESS' }])).toMatchObject({ key: 'CREATED', tone: 'warning' })
  })

  it('échange et renvoi en échec : « Échec de livraison », comme avant', () => {
    expect(claimLogistics([{ type: 'EXCHANGE', requestStatus: 'CREATED', logisticStatus: 'FAILED', manualStep: 'PRODUCT_RECEIVED' }]))
      .toMatchObject({ key: 'FAILED', label: 'Échec de livraison' })
    expect(claimLogistics([{ type: 'REPAIR_RESEND', requestStatus: 'CREATED', logisticStatus: 'FAILED' }]))
      .toMatchObject({ key: 'FAILED', label: 'Échec de livraison' })
  })
})
