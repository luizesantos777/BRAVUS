import type { SqlDatabase } from './database.ts';
import { businessToday, calculateFinance, partnerTariffAt } from '../src/domain.ts';
import type { AdminCost, AdminSale, SaleTariff } from '../src/domain.ts';
import { financialReport } from '../src/admin-domain.ts';
import { partnerAdminReport } from '../src/partner-admin-domain.ts';
import type { PartnerAdminAttendant, PartnerAdminDashboard, PartnerAdminPayout, PartnerAdminReport } from '../src/partner-admin-domain.ts';

async function readTeamFinance(db: SqlDatabase, partnerId: string, filter?: { start: string; end: string; attendantId: string }) {
  const accountFilter = filter?.attendantId ? ' AND a.id = ?' : '';
  const scope = `FROM attendants a JOIN partner_team_members m ON m.attendant_id = a.id
    WHERE m.partner_id = ? AND a.account_kind = 'attendant'${accountFilter}`;
  const scopeValues = filter?.attendantId ? [partnerId, filter.attendantId] : [partnerId];
  const accounts = await db.prepare(`SELECT a.id, a.name, a.active, a.account_kind AS accountKind,
    a.commission_bps AS commissionBps, a.partner_fee_rules, a.created_at AS createdAt
    ${scope} ORDER BY a.name, a.id`).all(...scopeValues);
  const members = 'attendant_id IN (SELECT a.id ' + scope + ')';
  const period = filter ? ' AND date BETWEEN ? AND ?' : '';
  const datedValues = filter ? [...scopeValues, filter.start, filter.end] : scopeValues;
  const sales = await db.prepare(`SELECT attendant_id AS attendantId, date, status, amount_cents AS amountCents,
    fee_cents AS feeCents, attendant_fee_cents AS attendantFeeCents, commission_bps AS commissionBps,
    commission_mode AS commissionMode, commission_after_ads AS commissionAfterAds FROM sales WHERE ${members}${period}`).all(...datedValues) as unknown as AdminSale[];
  const costs = await db.prepare(`SELECT attendant_id AS attendantId, date, ads_cents AS adsCents,
    withdrawal_fee_cents AS withdrawalFeeCents, ads_commission_bps AS adsCommissionBps FROM costs WHERE ${members}${period} ORDER BY date DESC`).all(...datedValues);
  const payoutStatus = filter ? " AND p.status = 'paid'" : '';
  const payouts = await db.prepare(`SELECT p.id, p.attendant_id AS attendantId, a.name AS attendantName,
    p.amount_cents AS amountCents, p.withdrawal_fee_cents AS withdrawalFeeCents, p.status,
    p.requested_at AS requestedAt, p.paid_at AS paidAt,
    CASE WHEN p.id GLOB 'manual_team_*' THEN p.note ELSE NULL END AS teamNote
    FROM payouts p JOIN attendants a ON a.id = p.attendant_id
    WHERE p.${members}${payoutStatus} ORDER BY p.requested_at DESC, p.id`).all(...scopeValues) as unknown as PartnerAdminPayout[];
  const names = new Map(accounts.map(row => [String(row.id), String(row.name)]));
  return {
    accounts, sales, payouts,
    costs: costs.map(row => ({
      attendantId: String(row.attendantId), attendantName: names.get(String(row.attendantId)) ?? '',
      date: String(row.date), adsCents: Number(row.adsCents), withdrawalFeeCents: Number(row.withdrawalFeeCents),
      adsCommissionBps: row.adsCommissionBps == null ? null : Number(row.adsCommissionBps),
    }) satisfies AdminCost),
  };
}

export async function readPartnerAdminDashboard(db: SqlDatabase, partnerId: string, minimum: SaleTariff): Promise<PartnerAdminDashboard> {
  const { accounts, sales, costs, payouts } = await readTeamFinance(db, partnerId);
  const today = businessToday();
  const attendants: PartnerAdminAttendant[] = accounts.map(row => {
    const id = String(row.id);
    const records = sales.filter(sale => sale.attendantId === id);
    const { gatewayFeeCents: _gatewayFee, businessGatewayFeeCents: _businessFee, businessShareCents: _businessShare, ...finance } =
      calculateFinance(records, costs.filter(cost => cost.attendantId === id), payouts.filter(payout => payout.attendantId === id), 'all', today, 'attendant', [], partnerTariffAt(JSON.parse(String(row.partner_fee_rules))).sharedAds);
    return {
      id, name: String(row.name), accountKind: 'attendant', active: row.active === 1,
      commissionBps: Number(row.commissionBps), createdAt: String(row.createdAt),
      salesCount: records.length, grossCents: finance.grossCents, finance, teamRateMinimum: minimum,
    };
  });
  return {
    attendants, payouts, costs: costs.slice(0, 100),
    pendingSalesCount: sales.filter(sale => sale.status === 'pending').length,
    todayAdsCents: costs.filter(cost => cost.date === today).reduce((total, cost) => total + cost.adsCents, 0),
  };
}

export async function readPartnerAdminReport(db: SqlDatabase, partnerId: string, start: string, end: string, attendantId: string): Promise<PartnerAdminReport> {
  const { accounts, sales, costs, payouts } = await readTeamFinance(db, partnerId, { start, end, attendantId });
  const attendants = accounts.map(row => ({ id: String(row.id), name: String(row.name), accountKind: 'attendant' as const, partnerFeeRules: JSON.parse(String(row.partner_fee_rules)) }));
  return partnerAdminReport(financialReport({ attendants, sales, costs, payouts }, start, end, attendantId));
}
