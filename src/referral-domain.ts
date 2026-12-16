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

export interface ReferralPilotState { enabled: boolean; accounts: ReferralPilotAccount[] }

export interface ReferralAdminView {
  pilot: ReferralPilotState;
  applications: ReferralApplicationView[];
  grid: ReferralGridRow[];
  invites: ReferralInviteView[];
}

export interface ReferralMyView {
  pilotEnabled: boolean;
  invites: ReferralInviteView[];
  referrals: ReferralGridRow[];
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

export interface ReferralPilotInput { enabled: boolean; accounts?: Array<{ accountId: string; enabled: boolean }> }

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