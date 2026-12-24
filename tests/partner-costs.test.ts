import { randomUUID } from 'node:crypto';
import { pdfReceiptBytes } from './pdf-fixture.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createClient } from '@libsql/client';
import { PortalStore } from '../server/store.ts';
import { libsqlDatabase } from '../server/turso-database.ts';
import { createPortalServer } from '../server/http.ts';
import { createArchive, restoreArchive } from '../server/backups.ts';
import { readAudit, readFinancialReport } from '../server/admin-controls.ts';
import { businessToday } from '../src/domain.ts';
import { calculatePartnerBusiness, partnerGatewayCost, recordedPartnerGatewayCost } from '../src/partner-business.ts';
import { disposeTestStore } from './test-cleanup.ts';

const today = businessToday(), migration = 'partner-provider-cost-300-100-2026-11-24-v1';
const receipt = { name: 'custo.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=' };
const batch = (amounts: string[], checkoutId?: string) => ({ date: today, sales: amounts.map(amount => ({ amount, checkoutId, time: '12:00', note: 'Transação sintética', receipt, gatewayCostCents: 0 })) });
const privateSales = async (store: PortalStore, id: string) => (await store.adminSales('all', id)).sales;

test('Fechamento usa 6% + R$ 2,00 por venda e preserva o custo original do checkout', () => {
  for (const [amount, expected] of [[10000, 400], [21900, 757], [50000, 1600], [300000, 9100], [500, 115], [5, 100]]) assert.equal(partnerGatewayCost(amount), expected);
  assert.equal(partnerGatewayCost(10000, { basisPoints: 599, fixedCents: 199, rounding: 'nearest' }), 798);
  assert.equal(partnerGatewayCost(10000, { basisPoints: 700, fixedCents: 200, rounding: 'nearest' }), 900);
  for (const amount of [0, -1, 1.1, NaN, Infinity]) assert.throws(() => partnerGatewayCost(amount));
  const rounded = calculatePartnerBusiness([1008, 1008, 1009].map(amountCents => ({
    amountCents, feeCents: 300, gatewayCostCents: 777, date: today, status: 'approved' as const
  })), 'all', today);
  assert.equal(rounded.gatewayCostCents, 260 + 260 + 261);
  const five = calculatePartnerBusiness(Array.from({ length: 5 }, () => ({ amountCents: 10000, feeCents: 1200, status: 'approved' as const, date: today })), 'all', today);
  assert.deepEqual(five, { saleCount: 5, partnerFeeCents: 6000, gatewayCostCents: 4000, profitCents: 2000 });
  const one = calculatePartnerBusiness([{ amountCents: 50000, feeCents: 6000, status: 'approved', date: today }], 'all', today);
  assert.equal(one.gatewayCostCents, 3200);assert.equal(one.profitCents, 2800);
  assert.equal(calculatePartnerBusiness([{ amountCents: 500, feeCents: 60, status: 'approved', date: today }], 'all', today).profitCents, -170);
  assert.equal(recordedPartnerGatewayCost({ amountCents: 10000, gatewayCostCents: 777 }), 777);
  assert.equal(recordedPartnerGatewayCost({ amountCents: 10000, gatewayCostCents: 0 }), 0);
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: custo histórico é registrado uma vez, sem alterar vendas, pagamentos ou dados públicos`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-provider-cost-')), file = join(directory, 'portal.sqlite');
  const open = () => driver === 'sqlite' ? PortalStore.open(file) : PortalStore.open(libsqlDatabase(createClient({ url: `file:${file}`, intMode: 'number' })));
  let store = await open();
  try {
    const account = await store.createPartner('Parceiro custo'), auth = { id: account.id }, ordinary = await store.createAttendant('Atendente original', 5000);
    await store.recordSales(auth, batch(['219', '100', '6', '50']), 'fixture_provider_cost_history');
    const initial = await store.sales(auth);
    for (const sale of initial) {
      if (sale.amountCents === 21900 || sale.amountCents === 5000) await store.reviewSale(sale.id, { status: 'approved', note: 'Original' });
      if (sale.amountCents === 600) await store.reviewSale(sale.id, { status: 'rejected', note: 'Original' });
    }
    await store.cancelSale(initial.find(sale => sale.amountCents === 5000)!.id, { note: 'Cancelamento original' });
    await store.recordSales({ id: ordinary.id }, batch(['100'], 'main'), 'fixture_provider_cost_ordinary');
    await store.setCosts(account.id, today, 5000, 0);await store.savePartnerAds(auth, { date: today, ads: '10' });
    await store.saveProfile(auth, { name: 'Parceiro custo', email: '', phone: '', pixType: 'email', pixKey: 'fixture@example.test', pixOwner: 'Parceiro custo' });
    await store.recordManualPayout({ attendantId: account.id, amount: '20', note: 'PIX já realizado simulado' }, 'fixture_provider_cost_payment');
    const publicBefore = await store.portal(auth, 'all'), ordinaryBefore = await store.portal({ id: ordinary.id }, 'all');
    const receiptBefore = await store.receipt(auth, initial[0].receiptId);
    // Simulate the old schema's missing snapshots. Preserve an explicitly saved cost.
    await store.sql.prepare('UPDATE sales SET gateway_cost_cents=NULL WHERE attendant_id=?').run(account.id);
    const pending = initial.find(sale => sale.amountCents === 10000)!;
    await store.sql.prepare('UPDATE sales SET gateway_cost_cents=777 WHERE id=?').run(pending.id);
    await store.sql.prepare('DELETE FROM schema_migrations WHERE id=?').run(migration);
    store.close();store = await open();
    const sales = await privateSales(store, account.id);
    assert.equal(sales.find(sale => sale.amountCents === 21900)!.gatewayCostCents, 757);
    assert.equal(sales.find(sale => sale.amountCents === 600)!.gatewayCostCents, 118);
    assert.equal(sales.find(sale => sale.amountCents === 5000)!.gatewayCostCents, 250);
    assert.equal(sales.find(sale => sale.id === pending.id)!.gatewayCostCents, 777);
    assert.equal((await privateSales(store, ordinary.id))[0].gatewayCostCents, null);
    assert.deepEqual(await store.portal(auth, 'all'), publicBefore);
    assert.deepEqual(await store.portal({ id: ordinary.id }, 'all'), ordinaryBefore);
    assert.deepEqual(await store.receipt(auth, initial[0].receiptId), receiptBefore);
    const accountAdmin = (await store.adminDashboard()).attendants.find(row => row.id === account.id)!;
    assert.deepEqual(accountAdmin.business, { saleCount: 1, partnerFeeCents: 2828, gatewayCostCents: 1514, profitCents: 1314 });
    const report = await readFinancialReport(store, today, today, account.id);
    assert.equal(report.totals.gatewayFeeCents, 2828);assert.equal(report.totals.gatewayCostCents, 1514);assert.equal(report.totals.businessProfitCents, 1314);
    assert.equal(report.totals.netCommissionCents, 19072);assert.equal(report.totals.cashMovementCents, 18386);
    const audits = await readAudit(store, new URLSearchParams({ action: 'partner.gateway_cost_recorded' }));assert.equal(audits.total, 3);
    assert.ok(audits.entries.every(row => row.before?.gatewayCostCents === null && row.after?.feeBps === 300 && row.after?.fixedFeeCents === 100));
    await store.rotateToken(account.id);store.close();store = await open();
    assert.equal((await readAudit(store, new URLSearchParams({ action: 'partner.gateway_cost_recorded' }))).total, 3);
    assert.equal((await privateSales(store, account.id)).find(sale => sale.id === pending.id)!.gatewayCostCents, 777);
  } finally { await disposeTestStore(store, directory); }
});

test('falha de migração desfaz custo e auditoria juntos, permitindo nova tentativa', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-cost-rollback-')), file = join(directory, 'portal.sqlite');
  let store = await PortalStore.open(file);
  try {
    const account = await store.createPartner('Parceiro rollback');await store.recordSales({ id: account.id }, batch(['100']), 'fixture_provider_cost_rollback');
    await store.sql.exec('UPDATE sales SET gateway_cost_cents=NULL');await store.sql.prepare('DELETE FROM schema_migrations WHERE id=?').run(migration);
    await store.sql.exec("CREATE TRIGGER stop_cost BEFORE UPDATE OF gateway_cost_cents ON sales BEGIN SELECT RAISE(ABORT,'synthetic cost failure'); END;");
    store.close();await assert.rejects(PortalStore.open(file), /synthetic cost failure/);
    const raw = new DatabaseSync(file);
    try {
      assert.equal(raw.prepare('SELECT gateway_cost_cents FROM sales').get()!.gateway_cost_cents, null);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='partner.gateway_cost_recorded'").get()!.n, 0);
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE id=?').get(migration)!.n, 0);
      raw.exec('DROP TRIGGER stop_cost');
    } finally { raw.close(); }
    store = await PortalStore.open(file);assert.equal((await privateSales(store, account.id))[0].gatewayCostCents, 400);
    assert.equal((await readAudit(store, new URLSearchParams({ action: 'partner.gateway_cost_recorded' }))).total, 1);
  } finally { await disposeTestStore(store, directory); }
});

test('API guarda custo por venda, ignora custo adulterado e mantém margem privada no admin', async t => {
  const store = await PortalStore.open(':memory:'), token = 'fixture_provider_cost_token_01234567890123456789', key = 'fixture_provider_admin_01234567890123456789';
  const account = await store.createPartner('Parceiro API', token), server = createPortalServer(store, { adminKey: key, manualSalesEnabled: true });server.listen(0, '127.0.0.1');await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => { store.close();resolve(); });server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const submit = () => fetch(base + '/api/sales', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'fixture_provider_five_sales' }, body: JSON.stringify(batch(['100', '100', '100', '100', '100'])) });
  assert.equal((await submit()).status, 200);assert.equal((await (await submit()).json()).duplicate, true);
  for (const sale of await store.sales({ id: account.id })) await store.reviewSale(sale.id, { status: 'approved', note: '' });
  const call = (path: string, credential: string) => fetch(base + path, { headers: { Authorization: `Bearer ${credential}` } });
  for (const path of ['/api/portal?period=all', '/api/portal?period=today']) {
    const response = await call(path, token);assert.equal(response.status, 200);const data = await response.json();
    assert.ok(!JSON.stringify(data).includes('gatewayCostCents'));assert.ok(!JSON.stringify(data).includes('partnerFeeCents'));assert.ok(!JSON.stringify(data).includes('3% + R$ 1,00'));
  }
  const adminResponse = await call('/api/admin/dashboard', key);assert.equal(adminResponse.status, 200);
  const admin = await adminResponse.json();assert.deepEqual(admin.attendants[0].business, { saleCount: 5, partnerFeeCents: 7000, gatewayCostCents: 4000, profitCents: 3000 });
  assert.equal(admin.attendants[0].finance.availableCents, 43000);
  assert.ok((await privateSales(store, account.id)).every(sale => sale.gatewayCostCents === 400));
  assert.equal((await call('/api/admin/dashboard', token)).status, 401);
});

test('backups preservam custo salvo e aceitam arquivos antigos sem a coluna de custo', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-cost-backup-')), destinationFile = join(directory, 'restored.sqlite');
  const source = await PortalStore.open(':memory:'), full = await PortalStore.open(':memory:');let old = await PortalStore.open(destinationFile);
  try {
    const account = await source.createPartner('Parceiro backup');await source.recordSales({ id: account.id }, batch(['100']), 'fixture_provider_backup');
    await source.sql.exec('UPDATE sales SET gateway_cost_cents=777');
    const bytes = await createArchive(source);await restoreArchive(bytes, full);
    assert.equal((await privateSales(full, account.id))[0].gatewayCostCents, 777);
    const archive = JSON.parse(gunzipSync(bytes).toString());
    const sales = archive.tables.find((table: { name: string }) => table.name === 'sales'), column = sales.columns.indexOf('gateway_cost_cents');
    sales.columns.splice(column, 1);sales.rows.forEach((row: unknown[]) => row.splice(column, 1));
    const migrations = archive.tables.find((table: { name: string }) => table.name === 'schema_migrations');migrations.rows = migrations.rows.filter((row: unknown[]) => row[0] !== migration);
    await restoreArchive(gzipSync(JSON.stringify(archive)), old);
    assert.equal((await privateSales(old, account.id))[0].gatewayCostCents, null);
    old.close();old = await PortalStore.open(destinationFile);
    assert.equal((await privateSales(old, account.id))[0].gatewayCostCents, 400);
    assert.equal((await readAudit(old, new URLSearchParams({ action: 'partner.gateway_cost_recorded' }))).total, 1);
    assert.equal((await old.sales({ id: account.id }))[0].feeCents, 1400);
  } finally { source.close();full.close();await disposeTestStore(old, directory); }
});


test('importação Beehive conserva o custo confirmado do pedido, inclusive zero', async () => {
 const store=await PortalStore.open(':memory:');try {
  const partner=await store.createPartner('Custo Beehive');
  for(const cost of [798,0]) {
   await store.recordCheckoutSale({orderId:randomUUID(),accountId:partner.id,amountCents:10000,provider:'beehive',gatewayCostCents:cost,date:businessToday(),time:'12:00',receipt:{name:'confirmado.pdf',mime:'application/pdf',base64:pdfReceiptBytes().toString('base64')}});
  }
  const sales=await store.sql.prepare('SELECT gateway_cost_cents FROM sales ORDER BY gateway_cost_cents').all();
  assert.deepEqual(sales.map(s=>Number(s.gateway_cost_cents)),[0,798]);
 } finally {store.close();}
});


test('recálculo histórico aplica 5,99% + 1,99 só a PIX Beehive, sem mudar taxas, aprovações ou outros provedores', async () => {
 const store=await PortalStore.open(':memory:');try {
  const partner=await store.createPartner('Histórico Beehive');
  for(const provider of ['beehive','poseidon','beehive_card']) await store.recordCheckoutSale({orderId:randomUUID(),accountId:partner.id,amountCents:10000,provider,gatewayCostCents:400,date:businessToday(),time:'12:00',receipt:{name:'confirmado.pdf',mime:'application/pdf',base64:pdfReceiptBytes().toString('base64')}});
  const before=await store.sql.prepare('SELECT * FROM sales ORDER BY id').all();
  const bee=await store.sql.prepare("SELECT target_id FROM audit_events WHERE action='sale.approved' AND json_extract(after_json,'$.provider')='beehive'").get();
  const { recalculateBeehiveCosts, BEEHIVE_COST_MIGRATION }=await import('../server/beehive-cost-migration.ts');
  await store.sql.prepare('DELETE FROM schema_migrations WHERE id=?').run(BEEHIVE_COST_MIGRATION);
  await store.sql.transaction(db=>recalculateBeehiveCosts(db));
  const after=await store.sql.prepare('SELECT * FROM sales ORDER BY id').all();
  assert.deepEqual(after.map(s=>({...s})),before.map(s=>({...s,gateway_cost_cents:s.id===bee!.target_id?798:s.gateway_cost_cents})));
  const audit=await store.sql.prepare('SELECT count(*) AS n FROM audit_events').get();
  await store.sql.transaction(db=>recalculateBeehiveCosts(db));assert.deepEqual(await store.sql.prepare('SELECT count(*) AS n FROM audit_events').get(),audit);
 } finally {store.close();}
});
