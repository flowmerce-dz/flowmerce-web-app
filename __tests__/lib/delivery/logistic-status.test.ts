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
