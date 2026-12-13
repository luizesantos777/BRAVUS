import type { SqlDatabase } from './database.ts';
import { appendAudit } from './controls-schema.ts';

export const THAYS_HISTORY_MIGRATION = 'thays-2026-12-12-13-history-15-percent-300-active-v2';
/** Historical correction only: do not change the profile or any other dates. */
export async function correctThaysHistory(db: SqlDatabase) {
  if (await db.prepare('SELECT id FROM schema_migrations WHERE id=?').get(THAYS_HISTORY_MIGRATION)) return;
  const accounts = await db.prepare("SELECT id,name FROM attendants WHERE account_kind='partner' AND active=1 AND lower(trim(name))='thays'").all();
  if (accounts.length !== 1) return;
  const account = accounts[0];
  const sales = await db.prepare("SELECT id,fee_cents,attendant_fee_cents,amount_cents,commission_bps,commission_mode FROM sales WHERE attendant_id=? AND date BETWEEN '2026-12-12' AND '2026-12-13'").all(String(account.id));
  if (!sales.length) return;
  for (const sale of sales) {
    const fee = Math.floor((Number(sale.amount_cents) * 1500 + 5000) / 10000) + 300;
    if (Number(sale.fee_cents) === fee && sale.attendant_fee_cents != null && Number(sale.attendant_fee_cents) === fee && Number(sale.commission_bps) === 10000 && sale.commission_mode === 'gross-share-less-fees') continue;
    await appendAudit(db, { id:'system', name:'Sistema / correção histórica solicitada' }, 'partner.dated_sale_repriced', String(sale.id), String(account.name),
      { feeCents:Number(sale.fee_cents),attendantFeeCents:sale.attendant_fee_cents == null ? null : Number(sale.attendant_fee_cents),commissionBps:Number(sale.commission_bps),commissionMode:String(sale.commission_mode) },
      { feeCents:fee,attendantFeeCents:fee,commissionBps:10000,commissionMode:'gross-share-less-fees',start:'2026-12-12',end:'2026-12-13',feeBps:1500,fixedFeeCents:300 });
    await db.prepare("UPDATE sales SET fee_cents=?,attendant_fee_cents=?,commission_bps=10000,commission_mode='gross-share-less-fees' WHERE id=?").run(fee,fee,String(sale.id));
  }
  await db.prepare('INSERT INTO schema_migrations VALUES (?)').run(THAYS_HISTORY_MIGRATION);
}
