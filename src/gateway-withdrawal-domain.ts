export type GatewayWithdrawalProvider = 'beehive' | 'poseidon';
export type GatewayBank = { id: string; label: string; holder: string };
export type GatewayWithdrawalState = 'draft' | 'sending' | 'pending' | 'paid' | 'failed' | 'unknown';
export type GatewayWithdrawal = {
  id: string;
  provider: GatewayWithdrawalProvider;
  amountCents: number;
  feeCents: number | null;
  bank: GatewayBank;
  status: GatewayWithdrawalState;
  providerId: string | null;
  createdAt: string;
};
export type GatewayWithdrawalAccount = { balanceCents: number | null; available: boolean; reason?: string; banks: GatewayBank[] };
export type GatewayWithdrawalsView = {
  accounts: Record<GatewayWithdrawalProvider, GatewayWithdrawalAccount>;
  history: GatewayWithdrawal[];
};

/** The statement locates a debit. Only the authenticated provider can confirm the fee. */
export type StatementDebit = { providerId: string; date: string; debitCents: number };
export type ReconciliationResult =
  | { outcome: 'imported' | 'existing'; feeCents: number }
  | { outcome: 'pending' | 'failed' | 'unverified' | 'missingFee' | 'notFound' };
