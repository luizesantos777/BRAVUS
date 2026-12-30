import type { FinancialReport, FinancialTotals } from './admin-domain.ts';
import type { AdminAttendant, AdminCost, AdminPayout, Finance } from './domain.ts';

export type PartnerAdminAttendant = Omit<AdminAttendant, 'pixType' | 'pixKey' | 'pixOwner' | 'finance'> & {
  finance: Omit<Finance, 'gatewayFeeCents' | 'businessGatewayFeeCents' | 'businessShareCents'>;
};
export type PartnerAdminPayout = Pick<AdminPayout, 'id' | 'attendantId' | 'attendantName' | 'amountCents' | 'withdrawalFeeCents' | 'status' | 'requestedAt' | 'paidAt'> & { teamNote: string | null };
export type PartnerAdminPixDestination = Pick<AdminAttendant, 'pixType' | 'pixKey' | 'pixOwner'> & { version: string };
export interface PartnerAdminDashboard {
  attendants: PartnerAdminAttendant[];
  payouts: PartnerAdminPayout[];
  costs: AdminCost[];
  pendingSalesCount: number;
  todayAdsCents: number;
}

const reportAmounts = [
  ['grossCents', 'Faturamento aprovado'],
  ['commissionCents', 'Comissão após taxas'],
  ['adsCents', 'Custos de ADS'],
  ['adjustmentsCents', 'Ajustes financeiros'],
  ['netCommissionCents', 'Valor gerado para repasse'],
  ['paidPayoutNetCents', 'PIX pagos'],
  ['adsDebitedCents', 'Parte do atendente no ADS'],
] as const;
type PartnerReportTotals = Pick<FinancialTotals, typeof reportAmounts[number][0] | 'count'>;
export interface PartnerAdminReport {
  start: string;
  end: string;
  totals: PartnerReportTotals;
  attendants: (PartnerReportTotals & { attendantId: string; attendantName: string })[];
}

export function partnerAdminReport(report: FinancialReport): PartnerAdminReport {
  const fields = (values: FinancialTotals): PartnerReportTotals => ({
    count: values.count,
    grossCents: values.grossCents,
    commissionCents: values.commissionCents,
    adsCents: values.adsCents,
    adjustmentsCents: values.adjustmentsCents,
    netCommissionCents: values.netCommissionCents,
    paidPayoutNetCents: values.paidPayoutNetCents,
    adsDebitedCents: values.adsDebitedCents,
  });
  return {
    start: report.start, end: report.end, totals: fields(report.totals),
    attendants: report.attendants.map(({ attendantId, attendantName, ...values }) => ({
      attendantId, attendantName, ...fields(values),
    })),
  };
}

export function partnerAdminCsv(report: PartnerAdminReport) {
  const text = (value: string) => '"' + (/^[\s]*[=+\-@]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
  const row = (name: string, values: PartnerReportTotals) => [
    text(name), report.start, report.end, values.count,
    ...reportAmounts.map(([key]) => (values[key] / 100).toFixed(2).replace('.', ',')),
  ].join(';');
  const headers = ['Atendente', 'Início', 'Fim', 'Vendas aprovadas', ...reportAmounts.map(([, label]) => label)];
  return '\uFEFF' + [headers.map(text).join(';'), ...report.attendants.map(item => row(item.attendantName, item)), row('TOTAL', report.totals)].join('\r\n') + '\r\n';
}
