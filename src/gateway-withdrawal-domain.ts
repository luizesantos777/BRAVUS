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
