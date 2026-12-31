import type { PartnerBusinessSummary } from './partner-business.ts';
export type Period = 'today' | 'yesterday' | 'week' | 'month' | 'all';
export type AccountKind = 'attendant' | 'partner';
export type CheckoutDomain = 'bravus' | 'biotwo' | 'raizbruta' | 'atlas';
export type GatewayProviderId = 'gestao' | 'poseidon' | 'beehive' | 'horizon';
export const gatewayProviderIds: GatewayProviderId[] = ['gestao', 'poseidon', 'beehive', 'horizon'];
export function isGatewayProviderId(value: unknown): value is GatewayProviderId { return typeof value === 'string' && gatewayProviderIds.some(provider => provider === value); }
export function defaultCheckoutDomain(accountKind?: AccountKind): CheckoutDomain { return accountKind === 'partner' ? 'raizbruta' : 'bravus'; }
export type PixType = '' | 'email' | 'cpf' | 'cnpj' | 'phone' | 'random';
export type PayoutStatus = 'pending' | 'paid' | 'cancelled';
export type SaleStatus = 'pending' | 'approved' | 'rejected';
export const saleStatusLabels: Record<SaleStatus, string> = { pending: 'Em análise', approved: 'Aprovada', rejected: 'Recusada' };
export const periodLabels: Record<Period, string> = { today: 'Hoje', yesterday: 'Ontem', week: 'Últimos 7 dias', month: 'Este mês', all: 'Todo o período' };
export const pixLabels: Record<PixType, string> = { '': 'Selecione o tipo', email: 'E-mail', cpf: 'CPF', cnpj: 'CNPJ', phone: 'Telefone', random: 'Chave aleatória' };
export interface SaleTariff { feeBps: number; fixedFeeCents: number }
export interface TeamPercentageTariff { partnerTariff: SaleTariff }
export interface SharedAdsRule { effectiveFrom: string; shareBps: number }
export interface PartnerFeeRule extends SaleTariff { effectiveFrom: string; effectiveAt?: string; teamPercentage?: TeamPercentageTariff; commissionAfterFees?: true; sharedAds?: SharedAdsRule }
export interface Profile { historicalTariffCheck?: HistoricalTariffCheck; id: string; accountKind?: AccountKind; checkoutDomain?: CheckoutDomain; gatewayProvider?: GatewayProviderId | null; partnerFeeRules?: PartnerFeeRule[]; name: string; email: string; phone: string; pixType: PixType; pixKey: string; pixOwner: string; commissionBps: number; photoUrl: string; saleAlertTemplate: string }
export interface CheckoutTier { aboveAmountCents: number; feeBps: number; fixedFeeCents: number }
export interface CheckoutTierInput { aboveAmount: string; fee: string; fixedFee: string }
export interface Checkout { id: string; name: string; feeBps: number; fixedFeeCents: number; minAmountCents: number; higherTier: CheckoutTier | null; maxAmountCents: number | null }
export interface Sale { id: string; date: string; time: string; checkoutId: string; checkoutName: string; amountCents: number; feeCents: number; attendantFeeCents?: number | null; commissionBps: number; commissionMode?: 'net-share' | 'gross-share-less-fees'; commissionAfterAds?: number; note: string; receiptId: string; createdAt: string; status: SaleStatus; reviewNote: string; reviewedAt: string | null; cancelledAt?: string | null }
export function saleStatusLabel(sale: Pick<Sale, 'status' | 'cancelledAt'>) { return sale.cancelledAt ? 'Cancelada' : saleStatusLabels[sale.status]; }
export interface ReceiptDuplicates { total: number; matches: (Pick<Sale, 'id' | 'date' | 'time' | 'amountCents' | 'status' | 'cancelledAt'> & { attendantName: string })[] }
export interface AdminSale extends Sale { attendantId: string; attendantName: string; accountKind?: AccountKind; gatewayCostCents?: number | null; teamFeeBps?: number | null; teamFixedFeeCents?: number | null; teamBaseFeeBps?: number | null; teamBaseFixedFeeCents?: number | null; teamMarginCents?: number | null; teamPaysFullTariff?: number | null; receiptDuplicates?: ReceiptDuplicates }
export interface AdminSalesPage { sales: AdminSale[]; total: number; page: number; pageSize: number; teamMarginTotalCents?: number }
export interface AdminCost extends DailyCost { attendantId: string; attendantName: string }
export interface DailyCost { date: string; adsCents: number; withdrawalFeeCents: number; adsCommissionBps?: number | null }
export interface PartnerAdsCost { date: string; adsCents: number }
export interface MarketingSummary { earningsCents: number; chargedAdsCents: number; ownAdsCents: number; totalAdsCents: number; profitCents: number; roiPercent: number | null }
export interface MarketingReport extends MarketingSummary { history: PartnerAdsCost[] }
export interface Payout { id: string; amountCents: number; withdrawalFeeCents?: number; gatewayFeeCents?: number; status: PayoutStatus; requestedAt: string; paidAt: string | null; note: string }
export interface ReceiptInput { name: string; mime: string; base64: string }
export interface SaleInput { amount: string; checkoutId: string; time: string; note: string; receipt: ReceiptInput | null }
export interface SaleBatch { date: string; sales: SaleInput[] }
export interface Finance { grossCents: number; feeCents: number; transactionFeeCents: number; gatewayFeeCents: number; businessGatewayFeeCents: number; withdrawalFeeCents: number; businessShareCents: number; adsCents: number; adsDebitedCents?: number; commissionCents: number; teamMarginCents?: number; availableCents: number; pendingPayoutCents: number; paidPayoutCents: number; paidPayoutNetCents: number; debtCents: number; count: number; pendingSalesCount: number; pendingSalesCents: number; rejectedSalesCount: number }
export interface Portal { maxRequestBytes?: number; profile: Profile; checkouts: Checkout[]; sales: Sale[]; payouts: Payout[]; finance: Finance; marketing?: MarketingReport; today: string; manualSales?: boolean; commissionPolicyEffectiveAt?: string | null }
export interface RankingEntry { id: string; name: string; photoUrl: string; grossCents: number; count: number; mine: boolean }
export interface HistoricalTariffCheck { count: number; grossCents: number; actualFeeCents: number; expectedFeeCents: number }
export interface AdminAttendant extends Pick<Profile, 'pixType' | 'pixKey' | 'pixOwner' | 'partnerFeeRules'> { historicalTariffCheck?: HistoricalTariffCheck; id: string; accountKind?: AccountKind; checkoutDomain?: CheckoutDomain; gatewayProvider?: GatewayProviderId | null; name: string; active: boolean; canDelete?: boolean; commissionBps: number; createdAt: string; salesCount: number; grossCents: number; finance: Finance; marketing?: MarketingReport; business?: PartnerBusinessSummary; teamRateMinimum?: SaleTariff }
export interface AdminPayout extends Payout { attendantId: string; attendantName: string; pixType: PixType; pixKey: string; pixOwner: string }
export interface AdminGatewayProvider { id: GatewayProviderId; configured: boolean; excluded: boolean; pausedUntil: number | null }
export interface GatewaySyncView {
  configured: boolean;
  state: 'not_configured' | 'synced' | 'stale' | 'error';
  revision: string | null;
  fetchedAt: string | null;
  error: string | null;
  activeProvider: GatewayProviderId | null;
  activeCost: { basisPoints: number; fixedCents: number; rounding: 'nearest' | 'up' } | null;
  activeMinAmountCents: number | null;
  activeMaxAmountCents: number | null;
  fallback: { enabled: boolean; autoSwitch: boolean; order: GatewayProviderId[] } | null;
}
export interface AdminDashboard { attendants: AdminAttendant[]; payouts: AdminPayout[]; checkouts: Checkout[]; pendingSalesCount: number; todayAdsCents: number; costs: AdminCost[]; gatewaySync?: GatewaySyncView; gatewayProviders?: AdminGatewayProvider[]; commissionPolicyEffectiveAt?: string | null }
export interface Invitation { attendantId: string; accountKind?: AccountKind; name: string; token: string }
export interface AttendantRateInput { commission?: string; fee?: string }
export interface PartnerTeamMember {
  id: string;
  name: string;
  active: boolean;
  commissionBps: number;
  tariff: SaleTariff | null;
  marginCents?: number;
  teamPercentage?: TeamPercentageTariff;
}
export interface PartnerTeamRegistration { member: PartnerTeamMember; token: string | null }
export interface PartnerTeamView { members: PartnerTeamMember[]; minimum: SaleTariff; beehiveMinimum?: SaleTariff }
export interface TeamMarginDay { partnerId: string; date: string; amountCents: number }
export interface DemoData { version: 1; settlementVersion?: 1; manualPayoutsVersion?: 1; submittedBatches?: Record<string, { hash: string; count: number }>; profile: Profile; sales: Sale[]; payouts: Payout[]; costs: DailyCost[]; receipts: Record<string, ReceiptInput> }
export const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
export const MAX_SALE_CENTS = 100_000_000;
export const MAX_CONFIRMED_CHECKOUT_CENTS = 2_147_483_647;
export const DEFAULT_COMMISSION_BPS = 5000;
export const PARTNER_GATEWAY_FEE_BPS = 1200;
export const PARTNER_FIXED_FEE_CENTS = 200;
export const PARTNER_CHECKOUT: Checkout = { id: 'partner', name: 'Gateway do parceiro', feeBps: PARTNER_GATEWAY_FEE_BPS, fixedFeeCents: PARTNER_FIXED_FEE_CENTS, minAmountCents: 1, maxAmountCents: 300000, higherTier: null };
export const ATTENDANT_GATEWAY_FEE_BPS = 5000;
export const DEMO_KEY = 'bravus.attendant.demo.v1';
export const DEFAULT_SALE_ALERT = '✅ Venda de {valor} lançada com sucesso!';
export const MAX_AVATAR_BYTES = 256 * 1024;
export function renderSaleAlert(template: string, amountCents: number, count: number, name: string): string {
  const values: Record<string, string> = { valor: money(amountCents), qtd: String(count), nome: name };
  return template.replace(/\{(valor|qtd|nome)\}/g, (_match, key: string) => values[key]);
}
export function detectPixType(value: string): PixType {
  const key = value.trim(), digits = key.replace(/\D/g, '');
  if (!key) return '';
  if (key.includes('@')) return 'email';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) return 'random';
  if (key.startsWith('+') || /[()]/.test(key)) return 'phone';
  if (digits.length === 14) return 'cnpj';
  if (digits.length === 11 && !/^(\d)\1+$/.test(digits)) {
    const check = (length: number) => { const sum = [...digits.slice(0, length)].reduce((total, digit, index) => total + Number(digit) * (length + 1 - index), 0); const mod = (sum * 10) % 11; return mod === 10 ? 0 : mod; };
    if (check(9) === Number(digits[9]) && check(10) === Number(digits[10])) return 'cpf';
  }
  return 'phone';
}
export function validateAvatar(value: string): string {
  if (!value) return '';
  const match = value.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || value.length > Math.ceil(MAX_AVATAR_BYTES / 3) * 4 + 40) throw new Error('Use uma foto PNG, JPG ou WEBP de até 256 KB após o ajuste.');
  let bytes: string;
  try { bytes = atob(match[2]); } catch { throw new Error('A foto de perfil é inválida.'); }
  const valid = match[1] === 'png' && bytes.startsWith('\x89PNG\r\n\x1a\n') || match[1] === 'jpeg' && bytes.startsWith('\xff\xd8\xff') || match[1] === 'webp' && bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP';
  if (!valid || bytes.length > MAX_AVATAR_BYTES) throw new Error('A foto de perfil é inválida.');
  return value;
}
export const money = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
export function splitGatewayFee(feeCents: number): number { return Math.floor((feeCents * ATTENDANT_GATEWAY_FEE_BPS + 5000) / 10000); }
/** Partners bear the gateway fee in full and retain the remaining gross amount. */
export function allocatedSaleFee(feeCents: number, accountKind?: AccountKind): number { return accountKind === 'partner' ? feeCents : splitGatewayFee(feeCents); }
export function partnerTariffAt(rules: PartnerFeeRule[] = [], date = businessToday(), confirmedAt?: string) {
  const rule = rules.filter(item => item.effectiveFrom <= date && (!confirmedAt || !item.effectiveAt || item.effectiveAt <= confirmedAt))
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || (a.effectiveAt ?? '').localeCompare(b.effectiveAt ?? '')).at(-1);
  return {
    feeBps: rule?.feeBps ?? PARTNER_GATEWAY_FEE_BPS,
    fixedFeeCents: rule?.fixedFeeCents ?? PARTNER_FIXED_FEE_CENTS,
    effectiveFrom: rule?.effectiveFrom ?? null,
    ...(rule?.teamPercentage && { teamPercentage: rule.teamPercentage }),
    ...(rule?.commissionAfterFees && { commissionAfterFees: rule.commissionAfterFees }),
    ...(rule?.sharedAds && { sharedAds: rule.sharedAds }),
  };
}
export function partnerTariffLabel(rules: PartnerFeeRule[] = [], date = businessToday()) {
  const tariff = partnerTariffAt(rules, date);
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(tariff.feeBps / 100) + '% + ' + money(tariff.fixedFeeCents);
}
/** Uma tarifa datada individual (parceiro ou atendente) substitui a taxa do checkout apenas a partir da vigência. */
export function accountCheckouts(checkouts: Checkout[], accountKind?: AccountKind, rules: PartnerFeeRule[] = [], date = businessToday()): Checkout[] {
  const base = accountKind === 'partner'
    ? [checkouts.find(item => item.id.startsWith('exclusive_')) ?? checkouts.find(item => item.id === PARTNER_CHECKOUT.id) ?? PARTNER_CHECKOUT]
    : checkouts.filter(checkout => checkout.id !== PARTNER_CHECKOUT.id);
  if (accountKind !== 'partner' && !rules.length) return base;
  const tariff = partnerTariffAt(rules, date);
  if (accountKind !== 'partner' && !tariff.effectiveFrom) return base;
  return base.map(checkout => ({ ...checkout, feeBps: tariff.feeBps, fixedFeeCents: tariff.fixedFeeCents, higherTier: null }));
}
export function attendantSaleFee(sale: Pick<Sale, 'feeCents' | 'attendantFeeCents'>): number { return sale.attendantFeeCents ?? sale.feeCents; }
export function commissionShare(amountCents: number, commissionBps: number): number {
  return Math.round(amountCents * commissionBps / 10000);
}
export function manualSaleUsesNetCommission(effectiveAt: string | null | undefined, date: string, time: string): boolean {
  return !!effectiveAt && Date.parse(`${date}T${time}:00-03:00`) >= Date.parse(effectiveAt);
}
/** Every sale keeps its own formula and allocated fee; missing allocations preserve historical full-fee records. */
export function saleEarnings(sale: Pick<Sale, 'amountCents' | 'feeCents' | 'attendantFeeCents' | 'commissionBps' | 'commissionMode'>): number {
  if (sale.commissionMode === 'gross-share-less-fees') return sale.amountCents - Math.floor((sale.amountCents * (10000 - sale.commissionBps) + 5000) / 10000) - attendantSaleFee(sale);
  return commissionShare(sale.amountCents - sale.feeCents, sale.commissionBps);
}
export function payoutNet(payout: Pick<Payout, 'amountCents' | 'withdrawalFeeCents'>): number { return payout.amountCents - (payout.withdrawalFeeCents ?? 0); }
export function payoutExpectedNet(payout: Pick<Payout, 'amountCents' | 'withdrawalFeeCents' | 'status'>): number {
  return payout.status === 'pending' ? payout.amountCents : payoutNet(payout);
}
export function validatePayoutAmount(amountCents: number, availableCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('Informe um valor de repasse maior que zero.');
  if (amountCents > availableCents) throw new Error('O valor ultrapassa seu saldo disponível para repasse.');
}
export function checkoutFee(amountCents: number, checkout: Checkout): number {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_SALE_CENTS) throw new Error('Informe um valor de venda válido.');
  if (amountCents < checkout.minAmountCents) throw new Error(`${checkout.name}: valor mínimo de ${money(checkout.minAmountCents)} por venda.`);
  if (checkout.maxAmountCents != null && amountCents > checkout.maxAmountCents) throw new Error(`${checkout.name}: valor máximo de ${money(checkout.maxAmountCents)} por venda.`);
  return checkoutTariffFee(amountCents, checkout);
}
export function checkoutTariffFee(amountCents: number, checkout: Checkout, verifiedProvider?: string, hasIndividualTariff = false): number {
  const configured = checkout.higherTier && amountCents > checkout.higherTier.aboveAmountCents ? checkout.higherTier : checkout;
  return saleTariffAmount(amountCents, checkoutProviderTariff(configured, verifiedProvider, hasIndividualTariff));
}
export function checkoutProviderTariff(configured: SaleTariff, verifiedProvider?: string, hasIndividualTariff = false): SaleTariff {
  const usesBeehive = verifiedProvider === 'beehive' || verifiedProvider === 'beehive_card';
  return usesBeehive && !hasIndividualTariff && configured.feeBps !== 1700 ? BEEHIVE_SALE_TARIFF : configured;
}
export function saleTariffAmount(amountCents: number, tariff: SaleTariff): number {
  return Math.floor((amountCents * tariff.feeBps + 5000) / 10000) + tariff.fixedFeeCents;
}
export function teamPercentageMinimum(feeBps: number, base: SaleTariff): number | null {
  if (feeBps < base.feeBps || (feeBps === base.feeBps && base.fixedFeeCents > 0)) return null;
  return base.fixedFeeCents === 0 ? 1 : Math.ceil(base.fixedFeeCents * 10000 / (feeBps - base.feeBps));
}
export function checkoutRateLabel(checkout: Checkout, amountCents?: number): string {
  const label = (tariff: Pick<Checkout, 'feeBps' | 'fixedFeeCents'>) => `${new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(tariff.feeBps / 100)}% + ${money(tariff.fixedFeeCents)} por venda`;
  const tier = checkout.higherTier;
  const maximum = checkout.maxAmountCents != null ? ` · Lançamento manual até ${money(checkout.maxAmountCents)}` : '';
  if (!tier) return label(checkout) + maximum;
  const limit = money(tier.aboveAmountCents);
  if (amountCents === undefined) return `Até ${limit}: ${label(checkout)} · Acima de ${limit}: ${label(tier)}${maximum}`;
  return (amountCents > tier.aboveAmountCents ? `${label(tier)} · Acima de ${limit}` : `${label(checkout)} · Até ${limit}`) + maximum;
}
export const MANUAL_PIX_TARIFF = { feeBps: 699, fixedFeeCents: 169, minAmountCents: 500, higherTier: null, maxAmountCents: null };
export const CHECKOUT_PIX_TARIFF = { feeBps: 1500, fixedFeeCents: 199, minAmountCents: 1, higherTier: null, maxAmountCents: 100000 };
export const BEEHIVE_SALE_TARIFF = { feeBps: 1500, fixedFeeCents: 200 };
export const BUCKPAY_TARIFF = { ...CHECKOUT_PIX_TARIFF, feeBps: 699, fixedFeeCents: 169 };
export function percentageToBps(value: string): number {
  if (!/^\d{1,3}(?:[.,]\d{1,2})?$/.test(value.trim())) throw new Error('Informe um percentual entre 0 e 100, com até duas casas decimais.');
  const [whole, fraction = ''] = value.trim().replace(',', '.').split('.');
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (bps > 10000) throw new Error('O percentual não pode ultrapassar 100%.');
  return bps;
}
export function businessToday(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export const businessTime = () => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export const dateLabel = (value: string) => new Intl.DateTimeFormat('pt-BR').format(new Date(`${value}T12:00:00Z`));
export function amountToCents(value: string): number {
  let normalized = value.trim();
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(normalized)) normalized = normalized.replaceAll('.', '');
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(normalized)) throw new Error('Informe um valor válido, como 197,00.');
  const [whole, fraction = ''] = normalized.replace(',', '.').split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_SALE_CENTS) throw new Error('O valor deve ser maior que zero e de até R$ 1.000.000,00.');
  return cents;
}
export function inPeriod(date: string, period: Period, today: string) {
  if (period === 'all') return true;
  if (period === 'today') return date === today;
  if (period === 'month') return date.slice(0, 7) === today.slice(0, 7) && date <= today;
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (period === 'yesterday' ? 1 : 6));
  const lower = start.toISOString().slice(0, 10);
  return period === 'yesterday' ? date === lower : date >= lower && date <= today;
}
type CommissionSale = Pick<Sale, 'amountCents' | 'feeCents' | 'attendantFeeCents' | 'commissionBps' | 'commissionMode' | 'commissionAfterAds'>;
function legacyDailyCommission(sales: CommissionSale[], adsCents: number, sharedAds?: SharedAdsRule) {
  if (!sharedAds) {
    return { commission: sales.reduce((sum, sale) => sum + saleEarnings(sale), 0), adsDebit: adsCents };
  }
  let afterFees = 0, separateCommission = 0;
  for (const sale of sales) {
    if (sale.commissionBps === sharedAds.shareBps) afterFees += sale.amountCents - sale.feeCents;
    else separateCommission += saleEarnings(sale);
  }
  const commission = commissionShare(afterFees, sharedAds.shareBps);
  const afterAds = commissionShare(afterFees - adsCents, sharedAds.shareBps);
  return { commission: commission + separateCommission, adsDebit: commission - afterAds };
}
export function dailyCommission(sales: CommissionSale[], adsCents: number, accountKind?: AccountKind, sharedAds?: SharedAdsRule, adsCommissionBps?: number | null) {
  if (accountKind === 'partner') return legacyDailyCommission(sales, 0);
  if (sales.length === 0 && adsCommissionBps != null) return { commission: 0, adsDebit: -commissionShare(-adsCents, adsCommissionBps) };
  if (!sales.some(sale => sale.commissionAfterAds === 1)) return legacyDailyCommission(sales, adsCents, sharedAds);

  // Rate changes and the activation day can leave multiple terms on the same day.
  // Distribute the day's ADS by each group's net revenue, preserving every cent.
  const groups = new Map<number, { sales: CommissionSale[]; net: number; weight: number; gross: number }>();
  for (const sale of sales) {
    const key = sale.commissionAfterAds === 1 ? sale.commissionBps : -1;
    const group = groups.get(key) ?? { sales: [], net: 0, weight: 0, gross: 0 };
    const net = sale.amountCents - sale.feeCents;
    group.sales.push(sale);
    group.net += net;
    group.weight += Math.max(0, net);
    group.gross += sale.amountCents;
    groups.set(key, group);
  }
  const byRate = [...groups].sort(([first], [second]) => first - second);
  const netWeight = byRate.reduce((sum, [, group]) => sum + group.weight, 0);
  const totalWeight = BigInt(netWeight || byRate.reduce((sum, [, group]) => sum + group.gross, 0));
  let cumulativeWeight = 0n, distributed = 0, commission = 0, adsDebit = 0;
  for (const [rate, group] of byRate) {
    cumulativeWeight += BigInt(netWeight ? group.weight : group.gross);
    const toDistribute = Number((2n * BigInt(adsCents) * cumulativeWeight + totalWeight) / (2n * totalWeight));
    const ads = toDistribute - distributed;
    distributed = toDistribute;
    if (rate === -1) {
      const legacy = legacyDailyCommission(group.sales, ads, sharedAds);
      commission += legacy.commission;
      adsDebit += legacy.adsDebit;
    } else {
      const beforeAds = commissionShare(group.net, rate);
      commission += beforeAds;
      adsDebit += beforeAds - commissionShare(group.net - ads, rate);
    }
  }
  return { commission, adsDebit };
}
export function calculateFinance(sales: Sale[], costs: DailyCost[], payouts: (Omit<Payout, 'note'> & { note?: string })[], period: Period, today: string, accountKind?: AccountKind, teamMargins: TeamMarginDay[] = [], sharedAds?: SharedAdsRule): Finance {
  const pending = sales.filter(sale => sale.status === 'pending' && inPeriod(sale.date, period, today));
  const rejectedSalesCount = sales.filter(sale => sale.status === 'rejected' && inPeriod(sale.date, period, today)).length;
  sales = sales.filter(sale => !sale.status || sale.status === 'approved');
  const marginsByDate = new Map(teamMargins.map(margin => [margin.date, margin.amountCents]));
  const dates = new Set([...sales.map(sale => sale.date), ...costs.map(cost => cost.date), ...marginsByDate.keys()]);
  let earned = 0, commissionCents = 0, teamMarginCents = 0, debtCents = 0, adsDebitedCents = 0;
  for (const date of dates) {
    const daily = sales.filter(sale => sale.date === date);
    // Partner ADS remain available to profit/ROI reporting, but never debit the
    // payout ledger, regardless of who entered the advertising cost or its date.
    const dayCosts = costs.filter(cost => cost.date === date);
    const ads = dayCosts.reduce((sum, cost) => sum + cost.adsCents, 0);
    const adsCommissionBps = dayCosts.find(cost => cost.adsCommissionBps != null)?.adsCommissionBps;
    const { commission, adsDebit } = dailyCommission(daily, ads, accountKind, sharedAds && date >= sharedAds.effectiveFrom ? sharedAds : undefined, adsCommissionBps);
    const cost = adsDebit + dayCosts.reduce((sum, entry) => sum + entry.withdrawalFeeCents, 0);
    const teamMargin = marginsByDate.get(date) ?? 0;
    earned += commission + teamMargin - cost;
    if (inPeriod(date, period, today)) {
      commissionCents += commission;
      adsDebitedCents += adsDebit;
      teamMarginCents += teamMargin;
      debtCents += Math.max(0, cost - commission - teamMargin);
    }
  }
  const filtered = sales.filter(sale => inPeriod(sale.date, period, today));
  const filteredCosts = costs.filter(cost => inPeriod(cost.date, period, today));
  const pendingPayoutCents = payouts.filter(payout => payout.status === 'pending').reduce((sum, payout) => sum + payout.amountCents, 0);
  const paidPayoutCents = payouts.filter(payout => payout.status === 'paid').reduce((sum, payout) => sum + payout.amountCents, 0);
  const transactionFeeCents = filtered.reduce((sum, sale) => sum + attendantSaleFee(sale), 0);
  const gatewayFeeCents = filtered.reduce((sum, sale) => sum + sale.feeCents, 0), businessGatewayFeeCents = gatewayFeeCents - transactionFeeCents;
  const withdrawalFeeCents = filteredCosts.reduce((sum, cost) => sum + cost.withdrawalFeeCents, 0) + payouts.filter(payout => payout.status === 'paid' && inPeriod(businessToday(new Date(payout.paidAt ?? payout.requestedAt)), period, today)).reduce((sum, payout) => sum + (payout.withdrawalFeeCents ?? 0), 0);
  const businessShareCents = filtered.reduce((sum, sale) => sum + sale.amountCents - sale.feeCents, 0) - commissionCents;
  const paidPayoutNetCents = payouts.filter(payout => payout.status === 'paid').reduce((sum, payout) => sum + payoutNet(payout), 0);
  const adsCents = filteredCosts.reduce((sum, cost) => sum + cost.adsCents, 0);
  return { grossCents: filtered.reduce((sum, sale) => sum + sale.amountCents, 0), feeCents: transactionFeeCents + withdrawalFeeCents, transactionFeeCents, gatewayFeeCents, businessGatewayFeeCents, withdrawalFeeCents, businessShareCents, adsCents, ...(accountKind !== 'partner' && adsDebitedCents !== adsCents && { adsDebitedCents }), commissionCents, ...(teamMarginCents ? { teamMarginCents } : {}), availableCents: earned - pendingPayoutCents - paidPayoutCents, pendingPayoutCents, paidPayoutCents, paidPayoutNetCents, debtCents, count: filtered.length, pendingSalesCount: pending.length, pendingSalesCents: pending.reduce((sum, sale) => sum + sale.amountCents, 0), rejectedSalesCount };
}
export function calculateMarketingSummary(earningsCents: number, chargedAdsCents: number, ownAdsCents: number): MarketingSummary {
  const totalAdsCents = chargedAdsCents + ownAdsCents, profitCents = earningsCents - totalAdsCents;
  return { earningsCents, chargedAdsCents, ownAdsCents, totalAdsCents, profitCents, roiPercent: totalAdsCents > 0 ? profitCents / totalAdsCents * 100 : null };
}
export function calculateMarketing(finance: Finance, ownCosts: PartnerAdsCost[], period: Period, today: string): MarketingReport {
  const history = ownCosts.filter(cost => inPeriod(cost.date, period, today)).map(cost => ({ date: cost.date, adsCents: cost.adsCents }));
  return { ...calculateMarketingSummary(finance.commissionCents + (finance.teamMarginCents ?? 0), finance.adsCents, history.reduce((sum, cost) => sum + cost.adsCents, 0)), history: history.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100) };
}
export function validateSaleReview(input: unknown): { status: 'approved' | 'rejected'; note: string } {
  if (!input || typeof input !== 'object') throw new Error('Informe a decisão sobre a venda.');
  const data = input as Record<string, unknown>;
  if (data.status !== 'approved' && data.status !== 'rejected' || typeof data.note !== 'string' || data.note.length > 500) throw new Error('Informe uma decisão válida e uma observação de até 500 caracteres.');
  const note = data.note.trim();
  if (data.status === 'rejected' && !note) throw new Error('Informe o motivo da recusa.');
  return { status: data.status, note };
}
export function validateSaleCancellation(input: unknown): string {
  const note = (input as { note?: unknown } | null)?.note;
  if (typeof note !== 'string' || !note.trim() || note.length > 500) throw new Error('Informe o motivo do cancelamento, com até 500 caracteres.');
  return note.trim();
}
export function validateProfile(value: unknown): Pick<Profile, 'name' | 'email' | 'phone' | 'pixType' | 'pixKey' | 'pixOwner'> & Partial<Pick<Profile, 'photoUrl' | 'saleAlertTemplate'>> {
  if (!value || typeof value !== 'object') throw new Error('Dados de perfil inválidos.');
  const source = value as Record<string, unknown>;
  function field(name: string, max: number) {
    if (typeof source[name] !== 'string' || source[name].length > max) throw new Error('Confira os dados do perfil.');
    return source[name].trim();
  }
  const name = field('name', 120), email = field('email', 160), phone = field('phone', 40), pixType = field('pixType', 10) as PixType, pixKey = field('pixKey', 180), pixOwner = field('pixOwner', 120);
  if (!name) throw new Error('Informe seu nome.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Informe um e-mail válido.');
  if (!Object.hasOwn(pixLabels, pixType)) throw new Error('Selecione um tipo de chave PIX válido.');
  if (pixType || pixKey || pixOwner) {
    if (!pixType || !pixKey || !pixOwner) throw new Error('Preencha o tipo, a chave PIX e o nome do titular.');
    const digits = pixKey.replace(/\D/g, '');
    if (pixType === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pixKey)) throw new Error('A chave PIX deve ser um e-mail válido.');
    if (pixType === 'cpf' && (digits.length !== 11 || /^(\d)\1+$/.test(digits))) throw new Error('Informe um CPF com 11 dígitos.');
    if (pixType === 'cnpj' && (digits.length !== 14 || /^(\d)\1+$/.test(digits))) throw new Error('Informe um CNPJ com 14 dígitos.');
    if (pixType === 'phone' && ![10, 11, 12, 13].includes(digits.length)) throw new Error('Informe um telefone PIX válido, com DDD.');
    if (pixType === 'random' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pixKey)) throw new Error('Informe uma chave aleatória PIX válida.');
  }
  const extra: Partial<Pick<Profile, 'photoUrl' | 'saleAlertTemplate'>> = {};
  if (source.photoUrl !== undefined) {
    if (typeof source.photoUrl !== 'string') throw new Error('A foto de perfil é inválida.');
    extra.photoUrl = validateAvatar(source.photoUrl);
  }
  if (source.saleAlertTemplate !== undefined) {
    if (typeof source.saleAlertTemplate !== 'string' || !source.saleAlertTemplate.trim() || source.saleAlertTemplate.length > 240) throw new Error('O alerta de venda deve ter de 1 a 240 caracteres.');
    if (/\{(?!valor\}|qtd\}|nome\})[^}]*\}/.test(source.saleAlertTemplate)) throw new Error('Use {valor}, {qtd} e {nome} como variáveis do alerta.');
    extra.saleAlertTemplate = source.saleAlertTemplate.trim();
  }
  return { name, email, phone, pixType, pixKey, pixOwner, ...extra };
}
export function demoInitial(): DemoData {
  return { version: 1, settlementVersion: 1, profile: { id: 'demo', name: 'Atendente de demonstração', email: '', phone: '', pixType: '', pixKey: '', pixOwner: '', commissionBps: DEFAULT_COMMISSION_BPS, photoUrl: '', saleAlertTemplate: DEFAULT_SALE_ALERT }, sales: [], payouts: [], costs: [], receipts: {} };
}
export const demoCheckouts: Checkout[] = [{ id: 'main', name: 'Checkout principal', ...CHECKOUT_PIX_TARIFF }, { id: 'pix', name: 'PIX manual', ...MANUAL_PIX_TARIFF, minAmountCents: 600 }, { id: 'buckpay', name: 'Checkout Buckpay', ...BUCKPAY_TARIFF }];
export function demoPortal(data: DemoData, period: Period): Portal {
  const today = businessToday();
  return { profile: data.profile, checkouts: demoCheckouts, sales: data.sales.filter(sale => inPeriod(sale.date, period, today)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), payouts: data.payouts, finance: calculateFinance(data.sales, data.costs, data.payouts, period, today, data.profile.accountKind), today };
}
