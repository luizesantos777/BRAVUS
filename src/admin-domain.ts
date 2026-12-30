import { reportingGatewayCost } from './partner-business.ts';
import { businessToday, calculateMarketingSummary, dailyCommission, partnerTariffAt, payoutNet, saleEarnings, validDate } from './domain.ts';
import type { AdminAttendant, AdminCost, AdminPayout, AdminSale, AccountKind, MarketingSummary, PartnerAdsCost } from './domain.ts';
import type { ReferralPayoutState, ReferralPayoutView } from './referral-domain.ts';

export const auditActions = {
  'gateway.reconciled': 'Saque confirmado pela Beehive',
  'sale.approved': 'Venda aprovada', 'sale.rejected': 'Venda recusada',
  'sale.cancelled': 'Aprovação da venda cancelada',
  'sales.submitted': 'Vendas lançadas', 'costs.updated': 'Custos alterados', 'partner.ads_updated': 'ADS próprio do parceiro alterado',
  'checkout.updated': 'Taxas alteradas', 'payout.paid': 'Repasse confirmado',
  'payout.cancelled': 'Repasse cancelado', 'attendant.created': 'Atendente cadastrado',
  'attendant.access_changed': 'Acesso alterado', 'attendant.token_rotated': 'Token renovado',
  'attendant.deleted': 'Cadastro revogado excluído',
  'attendant.routing_updated': 'Checkout e gateway da conta alterados',
  'attendant.rule_updated': 'Regra financeira da conta alterada',
  'partner.sale_repriced': 'Taxa da venda do parceiro recalculada',
  'partner.sale_tariff_updated': 'Venda do parceiro atualizada para 12% + R$ 2,00',
  'partner.gateway_cost_recorded': 'Custo do gateway do parceiro registrado',
  'partner.tariff_changed': 'Taxa individual do parceiro alterada com vigência',
  'partner.team_margin_refunded': 'Margem da equipe ajustada por estorno',
  'partner.dated_sale_repriced': 'Venda atualizada pela taxa individual vigente',
  'referral.invite_created': 'Convite de indicação criado',
  'referral.invite_revoked': 'Convite de indicação revogado',
  'referral.application_submitted': 'Solicitação de indicação enviada',
  'referral.approved': 'Indicação aprovada',
  'referral.rejected': 'Indicação recusada',
  'referral.pilot_updated': 'Piloto de indicação atualizado',
  'referral.rule_published': 'Taxa de indicação publicada',
  'referral.credited': 'Crédito de indicação lançado',
  'referral.refund_recorded': 'Estorno de indicação registrado',
  'referral.reversed': 'Crédito de indicação revertido',
  'referral.payout_reserved': 'Reserva de repasse de indicação criada',
  'referral.payout_confirmed': 'Repasse de indicação confirmado',
  'referral.payout_cancelled': 'Reserva de repasse de indicação cancelada',
  'referral.payout_reviewed': 'Reserva de repasse devolvida à revisão',
  'referral.payout_settings_updated': 'Configuração de repasse de indicação atualizada',
  'referral.cost_cap_updated': 'Teto de custo do incentivo atualizado',
} as const;
export type AuditAction = keyof typeof auditActions;
export type AuditValues = Record<string, string | number | boolean | null>;
export interface AuditEntry { id: string; createdAt: string; actorName: string; action: AuditAction; targetId: string; targetName: string; before: AuditValues | null; after: AuditValues | null }
export interface AuditPage { entries: AuditEntry[]; total: number; page: number; pageSize: number }
export interface FinancialTotals {
  count: number; pendingCount: number; rejectedCount: number; grossCents: number;
  gatewayFeeCents: number; gatewayCostCents: number; commissionCents: number; adsCents: number; adsDebitedCents: number; adjustmentsCents: number;
  netCommissionCents: number; paidPayoutCents: number; paidPayoutNetCents: number;
  withdrawalGatewayFeeCents: number; attendantWithdrawalFeeCents: number; businessWithdrawalFeeCents: number;
  businessProfitCents: number; cashMovementCents: number;
}
export interface FinancialRow extends FinancialTotals { attendantId: string; attendantName: string; accountKind?: AccountKind; marketing?: MarketingSummary }
type GatewayTransfer = { createdAt: string; amountCents: number; feeCents: number | null };
export interface FinancialReport {
  gatewayWithdrawals?: { count: number; amountCents: number; feeCents: number; missingFees: number };
  start: string; end: string; generatedAt: string; totals: FinancialTotals; attendants: FinancialRow[]; marketing?: MarketingSummary }
export interface BackupRecord { id: string; kind: 'daily' | 'manual'; status: 'running' | 'verified' | 'failed'; startedAt: string; verifiedAt: string | null; sizeBytes: number; error: string }
export interface BackupStatus { configured: boolean; destination: 'private-blob' | 'private-folder' | 'unconfigured'; scheduled: boolean; automatic: string; retentionDays: number; records: BackupRecord[] }

export function validateDateRange(start: string, end: string) {
  if (!validDate(start) || !validDate(end) || start > end || end > businessToday()) throw new Error('Informe um período válido, com início até o fim e sem datas futuras.');
}
export function financialReport(input: { gatewayWithdrawals?: GatewayTransfer[]; attendants: Pick<AdminAttendant, 'id' | 'name' | 'accountKind' | 'partnerFeeRules'>[]; sales: (AdminSale & { teamMarginCents?: number | null })[]; costs: AdminCost[]; payouts: Pick<AdminPayout, 'attendantId' | 'amountCents' | 'status' | 'paidAt' | 'requestedAt' | 'withdrawalFeeCents' | 'gatewayFeeCents'>[]; partnerAds?: (PartnerAdsCost & { attendantId: string })[]; teamMargins?: { partnerId: string; date: string; amountCents: number }[] }, start: string, end: string, attendantId = ''): FinancialReport {
  validateDateRange(start, end);
  const inside = (date: string) => date >= start && date <= end;
  const empty = (): FinancialTotals => ({ count: 0, pendingCount: 0, rejectedCount: 0, grossCents: 0, gatewayFeeCents: 0, gatewayCostCents: 0, commissionCents: 0, adsCents: 0, adsDebitedCents: 0, adjustmentsCents: 0, netCommissionCents: 0, paidPayoutCents: 0, paidPayoutNetCents: 0, withdrawalGatewayFeeCents: 0, attendantWithdrawalFeeCents: 0, businessWithdrawalFeeCents: 0, businessProfitCents: 0, cashMovementCents: 0 });
  const rows = new Map<string, FinancialRow>(input.attendants.filter(a => !attendantId || a.id === attendantId).map(a => [a.id, { ...empty(), attendantId: a.id, attendantName: a.name, accountKind: a.accountKind }]));
  const marginsOnSales = new Map<string, number>();
  const marginsByPartner = new Map<string, number>();
  for (const sale of input.sales) {
    const row = rows.get(sale.attendantId); if (!row || !inside(sale.date)) continue;
    if (sale.status === 'pending') { row.pendingCount++; continue; }
    if (sale.status === 'rejected') { row.rejectedCount++; continue; }
    row.count++; row.grossCents += sale.amountCents; row.gatewayFeeCents += sale.feeCents; row.gatewayCostCents += reportingGatewayCost(sale.amountCents); row.commissionCents += saleEarnings(sale);
    if (sale.teamMarginCents) marginsOnSales.set(sale.attendantId, (marginsOnSales.get(sale.attendantId) ?? 0) + sale.teamMarginCents);
  }
  for (const margin of input.teamMargins ?? []) {
    const row = rows.get(margin.partnerId);
    if (row?.accountKind === 'partner' && inside(margin.date)) marginsByPartner.set(row.attendantId, (marginsByPartner.get(row.attendantId) ?? 0) + margin.amountCents);
  }
  for (const cost of input.costs) {
    const row = rows.get(cost.attendantId); if (!row || !inside(cost.date)) continue;
    row.adsCents += cost.adsCents; row.adjustmentsCents += cost.withdrawalFeeCents;
  }
  for (const payout of input.payouts) {
    const row = rows.get(payout.attendantId);
    if (!row || payout.status !== 'paid' || !inside(businessToday(new Date(payout.paidAt ?? payout.requestedAt)))) continue;
    row.paidPayoutCents += payout.amountCents; row.paidPayoutNetCents += payoutNet(payout);
    row.withdrawalGatewayFeeCents += payout.gatewayFeeCents ?? 0; row.attendantWithdrawalFeeCents += payout.withdrawalFeeCents ?? 0;
  }
  const ownAds = new Map<string, number>();
  for (const cost of input.partnerAds ?? []) if (inside(cost.date) && rows.get(cost.attendantId)?.accountKind === 'partner') ownAds.set(cost.attendantId, (ownAds.get(cost.attendantId) ?? 0) + cost.adsCents);
  for (const account of input.attendants) {
    const row = rows.get(account.id), rule = partnerTariffAt(account.partnerFeeRules).sharedAds;
    if (!row || row.accountKind !== 'attendant' || !rule) continue;
    const applicable = (item: { date: string; attendantId: string }) => item.attendantId === account.id && inside(item.date) && item.date >= rule.effectiveFrom;
    const days = new Map<string, { sales: AdminSale[]; ads: number }>();
    function day(date: string) {
      const existing = days.get(date);
      if (existing) return existing;
      const value = { sales: [] as AdminSale[], ads: 0 };
      days.set(date, value);
      return value;
    }
    for (const sale of input.sales) if (sale.status === 'approved' && applicable(sale)) day(sale.date).sales.push(sale);
    for (const cost of input.costs) if (applicable(cost)) day(cost.date).ads += cost.adsCents;
    for (const { sales, ads } of days.values()) {
      const { commission, adsDebit } = dailyCommission(sales, ads, 'attendant', rule);
      row.commissionCents += commission - sales.reduce((sum, sale) => sum + saleEarnings(sale), 0);
      row.adsDebitedCents += adsDebit - ads;
    }
  }
  let partnerEarnings = 0, partnerChargedAds = 0, partnerOwnAds = 0;
  const totals = empty();
  for (const row of rows.values()) {
    row.businessWithdrawalFeeCents = row.withdrawalGatewayFeeCents - row.attendantWithdrawalFeeCents;
    const cashAds = row.accountKind === 'partner' ? 0 : row.adsCents;
    row.adsDebitedCents += cashAds;
    const companyAds = cashAds - row.adsDebitedCents;
    // Partner ADS are reporting-only. Attendant ADS retain their existing debit. Payouts settle
    // an already accrued commission; subtracting them from profit again would double-count.
    row.businessProfitCents = row.grossCents - row.gatewayCostCents - row.commissionCents - (marginsOnSales.get(row.attendantId) ?? 0) - row.businessWithdrawalFeeCents - companyAds;
    row.commissionCents += marginsByPartner.get(row.attendantId) ?? 0;
    row.netCommissionCents = row.commissionCents - row.adsDebitedCents - row.adjustmentsCents - row.attendantWithdrawalFeeCents;
    row.cashMovementCents = row.grossCents - row.gatewayCostCents - cashAds - row.adjustmentsCents - row.paidPayoutNetCents - row.withdrawalGatewayFeeCents;
    if (row.accountKind === 'partner') {
      row.marketing = calculateMarketingSummary(row.commissionCents, row.adsCents, ownAds.get(row.attendantId) ?? 0);
      partnerEarnings += row.commissionCents;partnerChargedAds += row.adsCents;partnerOwnAds += row.marketing.ownAdsCents;
    }
    for (const key of Object.keys(totals) as (keyof FinancialTotals)[]) totals[key] += row[key];
  }
  const gatewayWithdrawals = attendantId ? undefined : { count: 0, amountCents: 0, feeCents: 0, missingFees: 0 };
  if (gatewayWithdrawals) {
    for (const transfer of input.gatewayWithdrawals ?? []) {
      if (!inside(businessToday(new Date(transfer.createdAt)))) continue;
      gatewayWithdrawals.count++;
      gatewayWithdrawals.amountCents += Number(transfer.amountCents);
      if (transfer.feeCents == null) gatewayWithdrawals.missingFees++;
      else gatewayWithdrawals.feeCents += Number(transfer.feeCents);
    }
    totals.businessProfitCents -= gatewayWithdrawals.feeCents;
    totals.cashMovementCents -= gatewayWithdrawals.feeCents;
  }
  return { start, end, gatewayWithdrawals, generatedAt: new Date().toISOString(), totals, marketing: calculateMarketingSummary(partnerEarnings, partnerChargedAds, partnerOwnAds), attendants: [...rows.values()].sort((a, b) => a.attendantName.localeCompare(b.attendantName, 'pt-BR')) };
}

export function financialCsv(report: FinancialReport): string {
  const text = (value: string) => '"' + (/^[\s]*[=+\-@]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
  const headings = ['Atendente', 'Início', 'Fim', 'Vendas aprovadas', 'Faturamento', 'Taxas de venda', 'Comissão após taxas de venda', 'ADS', 'Ajustes', 'Parte do atendente no saque', 'Valor gerado para repasse', 'Repasses brutos pagos', 'PIX líquido pago', 'Taxa total de saque', 'Parte BRAVUS no saque', 'Lucro BRAVUS', 'Movimentação de caixa', 'ADS próprios do parceiro (controle)', 'ADS totais do parceiro (controle)', 'Lucro do parceiro após ADS', 'ROI do parceiro (%)', 'Custo real do gateway', 'Saques pagos do gateway', 'Valor transferido', 'Tarifas de saque do gateway', 'Saques sem tarifa informada'];
  const withdrawals = report.gatewayWithdrawals;
  const decimal = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
  const row = (name: string, values: FinancialTotals, marketing?: MarketingSummary) => [text(name), report.start, report.end, values.count, ...(['grossCents', 'gatewayFeeCents', 'commissionCents', 'adsCents', 'adjustmentsCents', 'attendantWithdrawalFeeCents', 'netCommissionCents', 'paidPayoutCents', 'paidPayoutNetCents', 'withdrawalGatewayFeeCents', 'businessWithdrawalFeeCents', 'businessProfitCents', 'cashMovementCents'] as const).map(key => (values[key] / 100).toFixed(2).replace('.', ',')), ...(['ownAdsCents', 'totalAdsCents', 'profitCents'] as const).map(key => marketing ? (marketing[key] / 100).toFixed(2).replace('.', ',') : ''), marketing?.roiPercent == null ? '' : marketing.roiPercent.toFixed(2).replace('.', ','), decimal(values.gatewayCostCents ?? values.gatewayFeeCents),
    ...(values === report.totals && withdrawals
      ? [withdrawals.count, decimal(withdrawals.amountCents), decimal(withdrawals.feeCents), withdrawals.missingFees]
      : ['', '', '', ''])].join(';');
  return '\uFEFF' + [headings.map(text).join(';'), ...report.attendants.map(a => row(a.attendantName, a, a.marketing)), row('TOTAL', report.totals, report.marketing)].join('\r\n') + '\r\n';
}

/** CSV dos repasses de indicação (gate §7 da F4): exportação da lista administrativa. */
export function referralPayoutsCsv(payouts: ReferralPayoutView[]): string {
  const text = (value: string) => '"' + (/^[\s]*[=+\-@]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
  const stateLabel = (state: ReferralPayoutState) => state === 'confirmed' ? 'Pago' : state === 'cancelled' ? 'Cancelado' : state === 'review' ? 'Em revisão' : 'Reservado';
  const cents = (value: number) => (value / 100).toFixed(2).replace('.', ',');
  const headings = ['Indicador', 'Valor', 'Estado', 'Referência externa', 'Comprovante', 'Responsável', 'Destino', 'Lote', 'Reservado em', 'Confirmado em'];
  return '\uFEFF' + [headings.map(text).join(';'), ...payouts.map(payout => [text(payout.beneficiaryName), cents(payout.amountCents), text(stateLabel(payout.state)), text(payout.externalReference ?? ''), text(payout.receiptNote), text(payout.responsible), text(payout.destination), text(payout.batchId), payout.reservedAt, payout.confirmedAt ?? ''].join(';'))].join('\r\n') + '\r\n';
}
