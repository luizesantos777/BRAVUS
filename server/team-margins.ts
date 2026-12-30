import type { SaleTariff, TeamMarginDay } from '../src/domain.ts';
import { checkoutProviderTariff, partnerTariffAt, saleTariffAmount } from '../src/domain.ts';
import type { PartnerFeeRule } from '../src/domain.ts';
import type { SqlDatabase } from './database.ts';

export const teamMarginSchema = `
  CREATE TABLE IF NOT EXISTS partner_team_sales (
    sale_id TEXT PRIMARY KEY NOT NULL REFERENCES sales(id),
    partner_id TEXT NOT NULL REFERENCES attendants(id),
    base_fee_bps INTEGER NOT NULL,
    base_fixed_fee_cents INTEGER NOT NULL,
    team_fee_bps INTEGER NOT NULL,
    team_fixed_fee_cents INTEGER NOT NULL,
    margin_cents INTEGER NOT NULL CHECK (margin_cents >= 0),
    full_tariff INTEGER NOT NULL DEFAULT 0 CHECK (full_tariff IN (0, 1)),
    refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0)
  );
  CREATE INDEX IF NOT EXISTS partner_team_sales_partner ON partner_team_sales(partner_id);
  CREATE TABLE IF NOT EXISTS partner_team_refunds (
    request_key TEXT PRIMARY KEY NOT NULL,
    sale_id TEXT NOT NULL REFERENCES partner_team_sales(sale_id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
  );`;

export function teamTariffFloor(rules: PartnerFeeRule[], date?: string, provider?: string): SaleTariff {
  const { effectiveFrom, feeBps, fixedFeeCents } = partnerTariffAt(rules, date);
  return checkoutProviderTariff({ feeBps, fixedFeeCents }, provider, Boolean(effectiveFrom));
}

export function effectiveTeamTariff(base: SaleTariff, individualFeeBps = base.feeBps): SaleTariff {
  return { ...base, feeBps: Math.max(base.feeBps, individualFeeBps) };
}

export function teamSaleMargin(amountCents: number, base: SaleTariff, tariff: SaleTariff) {
  return amountCents > 0 ? saleTariffAmount(amountCents, tariff) - saleTariffAmount(amountCents, base) : 0;
}

export function teamSaleMarginAfterRefund(amountCents: number, refundedCents: number, base: SaleTariff, tariff: SaleTariff) {
  if (refundedCents >= amountCents) return 0;
  const originalMargin = teamSaleMargin(amountCents, base, tariff);
  // Round the variable adjustment cumulatively. A full refund also reverses any historical fixed markup.
  const reversal = saleTariffAmount(refundedCents, { feeBps: tariff.feeBps - base.feeBps, fixedFeeCents: 0 });
  return Math.max(0, originalMargin - reversal);
}

export async function readTeamMarginDays(db: SqlDatabase, partnerId = '', start = '', end = ''): Promise<TeamMarginDay[]> {
  const partnerFilter = partnerId ? ' AND m.partner_id = ?' : '';
  const dateFilter = start && end ? ' AND s.date BETWEEN ? AND ?' : '';
  const params = [...(partnerId ? [partnerId] : []), ...(start && end ? [start, end] : [])];
  const rows = await db.prepare(`SELECT m.partner_id AS partnerId, s.date, SUM(m.margin_cents) AS amountCents
    FROM partner_team_sales m JOIN sales s ON s.id = m.sale_id
    WHERE s.status = 'approved' AND m.margin_cents > 0${partnerFilter}${dateFilter}
    GROUP BY m.partner_id, s.date`).all(...params);
  return rows.map(row => ({ partnerId: String(row.partnerId), date: String(row.date), amountCents: Number(row.amountCents) }));
}
