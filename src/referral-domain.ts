/**
 * Shared types and helpers for the BRAVUS referral program (Sistema de Indicação).
 * Consumed by the Omega server (store/http) and the portal/admin interfaces.
 * See ESCOPO-INDICACAO-BRAVUS-20261213.md §3-§4.
 */
export type ReferralInviteState = 'active' | 'used' | 'revoked' | 'expired';
export type ReferralApplicationState = 'pending' | 'approved' | 'rejected';
export type ReferralContactKind = 'email' | 'phone';

export interface ReferralInviteView {
  id: string;
  referrerId: string;
  referrerName: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  consumedAt: string | null;
  state: ReferralInviteState;
  applicationId: string | null;
  applicationState: ReferralApplicationState | null;
  candidateName: string | null;
}

/** Returned once, at creation: the raw token is never stored or shown again. */
export interface ReferralInviteCreated { id: string; token: string; expiresAt: string }

export interface ReferralPublicInvite {
  state: 'active' | 'used' | 'revoked' | 'expired' | 'invalid';
  referrerName: string | null;
  expiresAt: string | null;
  applicationState: ReferralApplicationState | null;
  candidateName: string | null;
  pilotEnabled: boolean;
}

export interface ReferralApplicationView {
  id: string;
  inviteId: string;
  referrerId: string;
  referrerName: string;
  candidateName: string;
  contact: string;
  contactKind: ReferralContactKind;
  policyAccepted: boolean;
  state: ReferralApplicationState;
  submittedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  reason: string;
  accountId: string | null;
}

export interface ReferralGridRow {
  referrerId: string;
  referrerName: string;
  inviteeId: string;
  inviteeName: string;
  inviteeActive: boolean;
  activatedAt: string;
}

export interface ReferralPilotAccount {
  accountId: string;
  name: string;
  enabled: boolean;
  validFrom: string | null;
  validTo: string | null;
}

export interface ReferralPilotState { enabled: boolean; accounts: ReferralPilotAccount[]; slotsPerReferrer: number }

export interface ReferralAdminView {
  pilot: ReferralPilotState;
  applications: ReferralApplicationView[];
  grid: ReferralGridRow[];
  invites: ReferralInviteView[];
  ruleState: ReferralRuleState;
  payouts: ReferralPayoutView[];
  settings: ReferralPayoutSettings;
  costCap: ReferralCostSettings;
  reconciliation: ReferralReconciliationRow[];
  beneficiaryBalances: ReferralBeneficiaryBalance[];
}

export type ReferralEarningKind = 'credit' | 'refund' | 'cancellation';
export type ReferralEarningStatus = 'credited' | 'review';

/** Lançamento do extrato de indicação (escopo §4): crédito original, ajuste de estorno ou reversão. */
export interface ReferralEarningView {
  id: string;
  saleId: string | null;
  orderId: string | null;
  inviteeId: string | null;
  inviteeName: string | null;
  kind: ReferralEarningKind;
  amountCents: number;
  baseCents: number | null;
  rateBps: number | null;
  status: ReferralEarningStatus;
  confirmedAt: string | null;
  createdAt: string;
  note: string;
}

/** Versão publicada da taxa global (escopo §4): dados imutáveis após publicada. */
export type ReferralCalculationBase = 'paid' | 'after_checkout_fee';
export interface ReferralRuleInput { rate: string; validFrom?: string; calculationBase?: ReferralCalculationBase; checkoutOrigins?: string[]; }
export interface ReferralRuleView {
  id: string;
  rateBps: number;
  validFrom: string;
  calculationBase: ReferralCalculationBase;
  checkoutOrigins: string[];
  actorName: string;
  createdAt: string;
}
export interface ReferralRuleState { rules: ReferralRuleView[]; currentRateBps: number | null; }

/** Estado de um repasse de indicação (escopo §6): reserva → confirmação ou cancelamento. */
export type ReferralPayoutState = 'reserved' | 'review' | 'confirmed' | 'cancelled';

/** Saldos do indicador em centavos (escopo §6): retenção, disponível, reservado, pago e ajuste a compensar. */
export interface ReferralBalances {
  retainedCents: number;
  availableCents: number;
  reservedCents: number;
  paidCents: number;
  compensateCents: number;
  netCreditedCents: number;
}

/** Repasse de indicação: reserva constituída pela administração e confirmada com referência externa e comprovante. */
export interface ReferralPayoutView {
  id: string;
  beneficiaryId: string;
  beneficiaryName: string;
  amountCents: number;
  state: ReferralPayoutState;
  externalReference: string | null;
  receiptNote: string;
  reservedAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  responsible: string;
  destination: string;
  batchId: string;
  note: string;
}

/** Configuração de repasse do piloto: prazo de retenção (dias), pausa e valor mínimo de repasse (0 desativa). */
export interface ReferralPayoutSettings { retentionDays: number; paused: boolean; minimumCents: number; periodDays: number }

/** Linha de conciliação por lote (F5): repasses confirmados agrupados pelo lote manual da confirmação. */
export interface ReferralReconciliationRow { batch: string; payoutCount: number; paidCents: number; firstConfirmedAt: string | null; lastConfirmedAt: string | null }

/** Teto de custo do incentivo e financiador visível (F5): capCents 0 = sem teto. */
export interface ReferralCostSettings { capCents: number; periodDays: number; fundedBy: string }

/** Saldo de um indicador beneficiário, para a tela administrativa de repasse (escopo §6). */
export interface ReferralBeneficiaryBalance { beneficiaryId: string; beneficiaryName: string; balances: ReferralBalances }

export interface ReferralMyView {
  pilotEnabled: boolean;
  invites: ReferralInviteView[];
  referrals: ReferralGridRow[];
  earnings: ReferralEarningView[];
  payouts: ReferralPayoutView[];
  balances: ReferralBalances;
  balanceCents: number;
  currentRateBps: number | null;
  costFundedBy: string;
}

/** Approval result; the account token is shown once, at first approval. */
export interface ReferralApproval {
  accountId: string;
  accountName: string;
  accountKind: string;
  token: string | null;
  referralId: string;
  duplicate: boolean;
}

export interface ReferralPilotInput { enabled: boolean; accounts?: Array<{ accountId: string; enabled: boolean; validFrom?: string | null; validTo?: string | null }>; slotsPerReferrer?: number }

/** 32 random bytes encoded as base64url. */
export const REFERRAL_INVITE_TOKEN_LENGTH = 43;
export const REFERRAL_INVITE_TTL_DAYS = 7;

/** Normalizes an email or phone contact for duplicate comparison (escopo §3.3). */
export function normalizeReferralContact(raw: string): { kind: ReferralContactKind; normalized: string } | null {
  const value = raw.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { kind: 'email', normalized: value.toLowerCase() };
  const digits = value.replace(/\D+/g, '');
  if (digits.length >= 8 && digits.length <= 15) return { kind: 'phone', normalized: digits };
  return null;
}

export function referralInviteLink(token: string): string {
  return `${window.location.origin}/#/indicacao/${token}`;
}

export function referralInviteStateLabel(state: ReferralInviteState): string {
  return state === 'active' ? 'Ativo' : state === 'used' ? 'Usado' : state === 'revoked' ? 'Revogado' : 'Vencido';
}

export function referralApplicationStateLabel(state: ReferralApplicationState): string {
  return state === 'pending' ? 'Pendente' : state === 'approved' ? 'Aprovada' : 'Recusada';
}

/** Comissão de indicação em centavos inteiros, meio centavo para cima (escopo §5). */
export function referralCreditCents(baseCents: number, rateBps: number): number {
  return Math.floor((baseCents * rateBps + 5000) / 10000);
}

/** Dia civil America/Sao_Paulo (UTC-3, sem horário de verão) de um instante ISO UTC (escopo §5). */
export function saoPauloCivilDay(isoUtc: string): string {
  return new Date(Date.parse(isoUtc) - 3 * 3_600_000).toISOString().slice(0, 10);
}

export function referralRuleLabel(rateBps: number): string {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(rateBps / 100) + '%';
}

export function referralPayoutStateLabel(state: ReferralPayoutState): string {
  return state === 'reserved' ? 'Reservado' : state === 'review' ? 'Em revisão' : state === 'confirmed' ? 'Pago' : 'Cancelado';
}
