import assert from 'node:assert/strict';import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PortalStore } from '../server/store.ts';
import { pdfReceiptBytes } from './pdf-fixture.ts';
import { correctThaysHistory } from '../server/thays-history-tariff.ts';
const receipt={name:'receipt.pdf',mime:'application/pdf',base64:pdfReceiptBytes().toString('base64')};
test('Thays 12/13 December fees recalculate balance, preserving other dates, other partners and paid PIX',async()=>{
 const store=await PortalStore.open(':memory:');try{
  const thays=await store.createPartner('THAYS'),other=await store.createPartner('Outro');
  await store.saveProfile({id:thays.id},{name:'THAYS',email:'',phone:'',pixType:'email',pixKey:'thays@example.test',pixOwner:'THAYS'});
  for(const date of ['2026-12-11','2026-12-12','2026-12-13'])await store.recordCheckoutSale({orderId:randomUUID(),accountId:thays.id,amountCents:10000,provider:'beehive',gatewayCostCents:798,date,time:'12:00',receipt});
  await store.recordCheckoutSale({orderId:randomUUID(),accountId:other.id,amountCents:10000,provider:'beehive',date:'2026-12-12',time:'12:00',receipt});
  await store.recordManualPayout({attendantId:thays.id,amount:'10',note:'PIX pago'},'fixture_thays_payment_001');
  const before=await store.sql.prepare('SELECT * FROM sales ORDER BY id').all(),payments=await store.payouts({id:thays.id}),profile=await store.profile({id:thays.id}),balance=(await store.portal({id:thays.id},'all')).finance.availableCents;
  await store.sql.transaction(db=>correctThaysHistory(db));
  const after=await store.sql.prepare('SELECT * FROM sales ORDER BY id').all();
  assert.deepEqual(after.map(s=>({...s})),before.map(s=>({...s,...(s.attendant_id===thays.id&&String(s.date)>='2026-12-12'?{fee_cents:1800,attendant_fee_cents:1800}:{})})));
  assert.equal((await store.portal({id:thays.id},'all')).finance.availableCents,balance-before.filter(s=>s.attendant_id===thays.id&&String(s.date)>='2026-12-12').reduce((sum,s)=>sum+1800-Number(s.attendant_fee_cents),0));
  assert.deepEqual(await store.payouts({id:thays.id}),payments);assert.deepEqual(await store.profile({id:thays.id}),profile);
  const audit=await store.sql.prepare('SELECT count(*) AS n FROM audit_events').get();await store.sql.transaction(db=>correctThaysHistory(db));assert.deepEqual(await store.sql.prepare('SELECT count(*) AS n FROM audit_events').get(),audit);
 }finally{store.close();}
});
