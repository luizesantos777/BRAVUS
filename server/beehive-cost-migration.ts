import type { SqlDatabase } from './database.ts';
import { appendAudit } from './controls-schema.ts';

export const BEEHIVE_COST_MIGRATION = 'beehive-pix-history-599-plus-199-2026-12-07-v1';
/** Run in initialization's transaction; only provider-confirmed PIX can be repriced. */
export async function recalculateBeehiveCosts(db: SqlDatabase) {
  if (await db.prepare('SELECT id FROM schema_migrations WHERE id=?').get(BEEHIVE_COST_MIGRATION)) return;
  const sales = await db.prepare(`SELECT s.id,s.amount_cents,s.gateway_cost_cents,a.name FROM sales s
    JOIN attendants a ON a.id=s.attendant_id
    WHERE EXISTS(SELECT 1 FROM audit_events e WHERE e.target_id=s.id AND e.action='sale.approved'
      AND e.actor_id='checkout-sites' AND json_valid(e.after_json)
      AND json_extract(e.after_json,'$.provider')='beehive')`).all();
  for (const sale of sales) {
    const fee = Math.floor((Number(sale.amount_cents) * 599 + 5000) / 10000) + 199;
    if (sale.gateway_cost_cents != null && Number(sale.gateway_cost_cents) === fee) continue;
    await appendAudit(db, { id:'system', name:'Sistema / custo Beehive confirmado' }, 'partner.gateway_cost_recorded', String(sale.id), String(sale.name),
      { gatewayCostCents: sale.gateway_cost_cents == null ? null : Number(sale.gateway_cost_cents) },
      { gatewayCostCents: fee, feeBps:599, fixedFeeCents:199, provider:'beehive', reason:'Recálculo histórico solicitado' });
    await db.prepare('UPDATE sales SET gateway_cost_cents=? WHERE id=?').run(fee,String(sale.id));
  }
  await db.prepare('INSERT INTO schema_migrations VALUES (?)').run(BEEHIVE_COST_MIGRATION);
}
