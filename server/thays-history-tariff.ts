import type { SqlDatabase } from './database.ts';
import { appendAudit } from './controls-schema.ts';

export const THAYS_HISTORY_MIGRATION = 'thays-all-history-15-percent-300-active-v3';
/** Reprice the active Thays account history; preserve its profile and payments. */
export async function correctThaysHistory(db: SqlDatabase) {
  if (await db.prepare('SELECT id FROM schema_migrations WHERE id=?').get(THAYS_HISTORY_MIGRATION)) return;
  const accounts = await db.prepare("SELECT id,name FROM attendants WHERE account_kind='partner' AND active=1 AND lower(trim(name))='thays'").all();
  if (accounts.length !== 1) return;
  const account = accounts[0];
  const sales = await db.prepare("SELECT id,fee_cents,attendant_fee_cents,amount_cents,commission_bps,commission_mode FROM sales WHERE attendant_id=?").all(String(account.id));
  if (!sales.length) return;
  for (const sale of sales) {
    const fee = Math.floor((Number(sale.amount_cents) * 1500 + 5000) / 10000) + 300;
    if (Number(sale.fee_cents) === fee && sale.attendant_fee_cents != null && Number(sale.attendant_fee_cents) === fee && Number(sale.commission_bps) === 10000 && sale.commission_mode === 'gross-share-less-fees') continue;
    await appendAudit(db, { id:'system', name:'Sistema / correção histórica solicitada' }, 'partner.dated_sale_repriced', String(sale.id), String(account.name),
      { feeCents:Number(sale.fee_cents),attendantFeeCents:sale.attendant_fee_cents == null ? null : Number(sale.attendant_fee_cents),commissionBps:Number(sale.commission_bps),commissionMode:String(sale.commission_mode) },
      { feeCents:fee,attendantFeeCents:fee,commissionBps:10000,commissionMode:'gross-share-less-fees',scope:'all-history',feeBps:1500,fixedFeeCents:300 });
    await db.prepare("UPDATE sales SET fee_cents=?,attendant_fee_cents=?,commission_bps=10000,commission_mode='gross-share-less-fees' WHERE id=?").run(fee,fee,String(sale.id));
  }
  await db.prepare('INSERT INTO schema_migrations VALUES (?)').run(THAYS_HISTORY_MIGRATION);
}

export const THAYS_CURRENT_MIGRATION = 'thays-20-percent-300-from-2026-12-13-v1';
export async function applyThaysCurrentTariff(db: SqlDatabase) {
  if (await db.prepare('SELECT id FROM schema_migrations WHERE id=?').get(THAYS_CURRENT_MIGRATION)) return;
  const accounts = await db.prepare("SELECT id,name,partner_fee_rules FROM attendants WHERE account_kind='partner' AND active=1 AND lower(trim(name))='thays'").all();
  if (accounts.length !== 1) return;
  const account=accounts[0], actor={id:'system',name:'Sistema / alteração solicitada'};
  const rules=JSON.stringify([{effectiveFrom:'0001-01-01',feeBps:1500,fixedFeeCents:300},{effectiveFrom:'2026-12-13',feeBps:2000,fixedFeeCents:300}]);
  await db.prepare('UPDATE attendants SET partner_fee_rules=? WHERE id=?').run(rules,String(account.id));
  await appendAudit(db,actor,'partner.tariff_changed',String(account.id),String(account.name),{rules:String(account.partner_fee_rules)},{rules,effectiveFrom:'2026-12-13',feeBps:2000,fixedFeeCents:300});
  const sales=await db.prepare("SELECT id,fee_cents,attendant_fee_cents,amount_cents,commission_bps,commission_mode FROM sales WHERE attendant_id=? AND date>='2026-12-13'").all(String(account.id));
  for(const sale of sales){
    const fee=Math.floor((Number(sale.amount_cents)*2000+5000)/10000)+300;
    if(Number(sale.fee_cents)===fee&&sale.attendant_fee_cents!=null&&Number(sale.attendant_fee_cents)===fee&&Number(sale.commission_bps)===10000&&sale.commission_mode==='gross-share-less-fees')continue;
    await appendAudit(db,actor,'partner.dated_sale_repriced',String(sale.id),String(account.name),{feeCents:Number(sale.fee_cents),attendantFeeCents:sale.attendant_fee_cents==null?null:Number(sale.attendant_fee_cents),commissionBps:Number(sale.commission_bps),commissionMode:String(sale.commission_mode)},{feeCents:fee,attendantFeeCents:fee,commissionBps:10000,commissionMode:'gross-share-less-fees',effectiveFrom:'2026-12-13',feeBps:2000,fixedFeeCents:300});
    await db.prepare("UPDATE sales SET fee_cents=?,attendant_fee_cents=?,commission_bps=10000,commission_mode='gross-share-less-fees' WHERE id=?").run(fee,fee,String(sale.id));
  }
  await db.prepare('INSERT INTO schema_migrations VALUES (?)').run(THAYS_CURRENT_MIGRATION);
}
