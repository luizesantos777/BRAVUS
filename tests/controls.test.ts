import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { execFileSync, spawnSync } from 'node:child_process';
import { gzipSync, gunzipSync } from 'node:zlib';
import { PortalStore } from '../server/store.ts';
import { createPortalServer } from '../server/http.ts';
import { BackupService, createArchive, privateBlob, privateFolder, restoreArchive, verifyArchive } from '../server/backups.ts';
import type { BackupStorage } from '../server/backups.ts';
import { readAudit, readFinancialReport } from '../server/admin-controls.ts';
import { activateCommissionPolicy } from '../server/commission-policy.ts';
import { financialCsv, financialReport } from '../src/admin-domain.ts';
import type { FinancialReport } from '../src/admin-domain.ts';
import { businessToday, saleEarnings } from '../src/domain.ts';
import type { AdminPayout, AdminSale } from '../src/domain.ts';
import { loadDatabasePushKeys } from '../server/push.ts';
import { createClient } from '@libsql/client';
import { libsqlDatabase } from '../server/turso-database.ts';
import { disposeTestStore, disposeTestStores } from './test-cleanup.ts';

const adminKey = 'fixture_controls_admin_012345678901234567890123456789';
const token = 'fixture_controls_attendant_012345678901234567890123456789';
const actor = { id: 'fixture-owner-id', name: 'Administrador' };
const receipt = { name: 'print.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=' };
async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-controls-')), store = await PortalStore.open(':memory:');
  const account = await store.createAttendant('Ana', 5000, token), auth = { id: account.id };
  t.after(() => disposeTestStore(store, directory));
  async function sale(amount = '100', checkoutId = 'main', requestKey = 'fixture_controls_batch_01') {
    await store.recordSales(auth, { date: businessToday(), sales: [{ amount, checkoutId, time: '12:00', note: '', receipt }] }, requestKey);
    return (await store.sales(auth)).find(sale => sale.status === 'pending')!;
  }
  return { store, auth, directory, sale };
}

test('histórico guarda valores anteriores e novos na mesma transação; não duplica ações nem expõe tokens', async t => {
  const { store, auth, sale } = await fixture(t);
  await store.adminSetCosts(auth.id, { date: businessToday(), ads: '10', withdrawalFee: '1' }, actor);
  await store.adminSetCosts(auth.id, { date: businessToday(), ads: '20', withdrawalFee: '2' }, actor);
  await store.adminSetCosts(auth.id, { date: businessToday(), ads: '20', withdrawalFee: '2' }, actor);
  const item = await sale();
  await store.reviewSale(item.id, { status: 'approved', note: 'Conferido' }, actor);
  await assert.rejects(() => store.reviewSale(item.id, { status: 'rejected', note: 'Duplicado' }, actor));
  const invite = await store.rotateToken(auth.id, actor);
  const history = await readAudit(store, new URLSearchParams());
  const costs = history.entries.filter(entry => entry.action === 'costs.updated');
  assert.equal(costs.length, 2);
  const changed = costs.find(entry => entry.before?.adsCents === 1000)!;
  assert.equal(changed.after?.adsCents, 2000); assert.equal(changed.after?.withdrawalFeeCents, 200);
  assert.equal(changed.actorName, 'Administrador');
  assert.equal(history.entries.filter(entry => entry.action.startsWith('sale.')).length, 1);
  for (const secret of [token, invite.token, adminKey, 'token_hash', 'actor_id']) assert.equal(JSON.stringify(history).includes(secret), false);
  await assert.rejects(() => store.sql.prepare('DELETE FROM audit_events').run());
  await assert.rejects(() => store.sql.prepare("UPDATE audit_events SET actor_name = 'Outra pessoa'").run());
  await store.sql.exec("CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;");
  await assert.rejects(() => store.adminSetCosts(auth.id, { date: businessToday(), ads: '99', withdrawalFee: '0' }, actor));
  assert.equal((await store.adminCosts(auth.id, businessToday())).adsCents, 2000);
});

test('cancelamento mantém a aprovação em falha de auditoria e preserva motivo, saldo e comprovante após restaurar backup', async t => {
  const { store, auth, sale } = await fixture(t), item = await sale();
  await store.reviewSale(item.id, { status: 'approved', note: 'Aprovação original' }, actor);
  await store.sql.exec("CREATE TRIGGER fixture_cancel_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'sale.cancelled' BEGIN SELECT RAISE(ABORT, 'Fixture audit unavailable'); END");
  await assert.rejects(() => store.cancelSale(item.id, { note: 'Erro na aprovação' }, actor));
  assert.equal((await store.sales(auth))[0].status, 'approved'); assert.equal((await store.portal(auth)).finance.availableCents, 4150);
  assert.equal((await readAudit(store, new URLSearchParams('action=sale.cancelled'))).total, 0);
  await store.sql.exec('DROP TRIGGER fixture_cancel_audit');
  await store.cancelSale(item.id, { note: 'Erro na aprovação' }, actor);
  assert.equal((await store.portal(auth)).finance.availableCents, 0);
  assert.equal((await readFinancialReport(store, businessToday(), businessToday())).totals.grossCents, 0);
  const bytes = await createArchive(store), restored = await PortalStore.open(':memory:');
  try {
    await restoreArchive(bytes, restored);
    assert.deepEqual(await restored.sales(auth), await store.sales(auth)); assert.ok((await restored.sales(auth))[0].cancelledAt);
    assert.deepEqual(await restored.receipt(auth, item.receiptId), await store.receipt(auth, item.receiptId));
    assert.equal((await readAudit(restored, new URLSearchParams('action=sale.cancelled'))).entries[0].before!.note, 'Aprovação original');
  } finally { restored.close(); }
});
test('fechamento conta só aprovadas, preserva divisão histórica e separa lucro de repasse e caixa', async t => {
  const { store, auth, sale } = await fixture(t), today = businessToday();
  const checkout = await sale(); await store.reviewSale(checkout.id, { status: 'approved', note: '' }, actor);
  const pix = await sale('100', 'pix', 'fixture_controls_batch_02'); await store.reviewSale(pix.id, { status: 'approved', note: '' }, actor);
  await sale('400', 'main', 'fixture_controls_batch_03');
  await store.setCosts(auth.id, today, 1000, 100, actor);
  await store.saveProfile(auth, { name: 'Ana', email: '', phone: '', pixType: 'email', pixKey: 'ana@example.com', pixOwner: 'Ana' });
  const paid = await store.requestPayout(auth, { amount: '20' }); await store.markPayout(paid.id, 'paid', 'PIX conferido', actor);
  const cancelled = await store.requestPayout(auth, { amount: '10' }); await store.markPayout(cancelled.id, 'cancelled', 'Cancelado', actor);
  const report = await readFinancialReport(store, today, today);
  assert.equal(report.totals.count, 2); assert.equal(report.totals.pendingCount, 1);
  assert.equal(report.totals.grossCents, 20000); assert.equal(report.totals.gatewayFeeCents, 2567);
  assert.equal(report.totals.commissionCents, 8716); assert.equal(report.totals.netCommissionCents, 7616);
  assert.equal(report.totals.paidPayoutCents, 2000); assert.equal(report.totals.paidPayoutNetCents, 2000);
  assert.equal(report.totals.withdrawalGatewayFeeCents, 0); assert.equal(report.totals.businessWithdrawalFeeCents, 0);
  assert.equal(report.totals.gatewayCostCents, 1600);
  assert.equal(report.totals.businessProfitCents, 9684); assert.equal(report.totals.cashMovementCents, 15300);
  const filtered = await readFinancialReport(store, today, today, auth.id); assert.deepEqual(filtered.totals, report.totals);
  await assert.rejects(() => readFinancialReport(store, today, 'invalid'));
  await assert.rejects(() => readFinancialReport(store, today, today, 'unknown'));
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: comissão individual usa o valor após as taxas antes de descontar ADS`, async t => {
  const day = '2026-12-30', enabledAt = day + 'T14:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-29T14:00:00.000Z') });
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  try {
    const { id } = await store.createAttendant('Atendente com comissão após taxas', 5000);
    const other = await store.createAttendant('Outro atendente', 5000);
    for (const account of [id, other.id]) await store.adminSetRate(account, { commission: '50', fee: '20', fixedFee: '3' }, actor);
    const profile = await store.profile({ id });
    t.mock.timers.setTime(Date.parse(enabledAt));
    const individual = { effectiveFrom: day, effectiveAt: enabledAt, feeBps: 2000, fixedFeeCents: 300, commissionAfterFees: true };
    await store.sql.prepare('UPDATE attendants SET partner_fee_rules = ? WHERE id = ?').run(JSON.stringify([...(profile.partnerFeeRules ?? []), individual]), id);

    await store.recordSales({ id }, { date: day, sales: [{ amount: '395,80', checkoutId: 'main', time: '11:00', note: '', receipt }] }, 'fixture_net_commission_report');
    const manual = (await store.sales({ id }))[0];
    assert.deepEqual([manual.feeCents, manual.commissionMode, manual.attendantFeeCents, saleEarnings(manual)], [8216, 'net-share', 4108, 15682]);
    await store.reviewSale(manual.id, { status: 'approved', note: '' }, actor);
    await store.setCosts(id, day, 5300, 0, actor);
    const report = await readFinancialReport(store, day, day, id);
    assert.deepEqual([report.totals.grossCents, report.totals.gatewayFeeCents, report.totals.commissionCents, report.totals.adsCents, report.totals.netCommissionCents], [39580, 8216, 15682, 5300, 10382]);
    assert.equal((await store.portal({ id }, 'all')).finance.availableCents, 10382);
    const sharedAds = { effectiveFrom: day, shareBps: 5000 };
    await store.sql.prepare('UPDATE attendants SET partner_fee_rules = ? WHERE id = ?')
      .run(JSON.stringify([...(profile.partnerFeeRules ?? []), { ...individual, sharedAds }]), id);
    const revised = await readFinancialReport(store, day, day, id);
    assert.deepEqual([revised.totals.gatewayFeeCents, revised.totals.adsDebitedCents, revised.totals.netCommissionCents, revised.totals.businessProfitCents], [8216, 2650, 13032, 18673]);
    const finance = (await store.portal({ id }, 'all')).finance;
    assert.deepEqual([finance.adsCents, finance.adsDebitedCents, finance.availableCents], [5300, 2650, 13032]);

    t.mock.timers.setTime(Date.parse(day + 'T14:10:00.000Z'));
    const record = (accountId: string, orderId: string, confirmedAt: string, date = day) => store.recordCheckoutSale({
      orderId, accountId, amountCents: 10003, provider: 'beehive', date, time: '11:00', confirmedAt, receipt,
    });
    const previous = await record(id, 'fixture_checkout_before_net_commission', day + 'T13:59:00.000Z');
    const current = await record(id, 'fixture_checkout_after_net_commission', day + 'T11:01:00-03:00', '2026-12-29');
    const unchanged = await record(other.id, 'fixture_checkout_other_commission', day + 'T14:01:00.000Z');
    for (const [accountId, saleId, mode, earnings] of [
      [id, previous.saleId, 'gross-share-less-fees', 3850],
      [id, current.saleId, 'net-share', 3851],
      [other.id, unchanged.saleId, 'gross-share-less-fees', 3850],
    ] as const) {
      const sale = (await store.sales({ id: accountId })).find(item => item.id === saleId)!;
      assert.equal(sale.feeCents, 2301);
      assert.equal(sale.commissionMode, mode);
      assert.equal(saleEarnings(sale), earnings);
    }
    await store.adminSetRate(id, { commission: '50', fee: '21', fixedFee: '3' }, actor);
    assert.equal((await store.profile({ id })).partnerFeeRules?.at(-1)?.commissionAfterFees, true);
    assert.deepEqual((await store.profile({ id })).partnerFeeRules?.at(-1)?.sharedAds, sharedAds);
    assert.equal((await store.sales({ id })).find(item => item.id === manual.id)?.feeCents, 8216);
  } finally {
    store.close();
  }
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: regra geral usa comissão e taxa da conta, preservando vendas anteriores e a margem da equipe`, async t => {
  const date = '2026-12-30', previousDate = '2026-12-29';
  const cutover = date + 'T14:00:00.000Z', later = date + 'T15:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(previousDate + 'T14:00:00.000Z') });
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  try {
    const attendant = await store.createAttendant('Atendente com tarifa própria', 6000);
    const partner = await store.createPartner('Parceiro de teste');
    const partnerAuth = { id: partner.id };
    const { member } = await store.createPartnerTeamMember(partnerAuth, { name: 'Atendente do parceiro', fee: '24', commission: '40' }, 'fixture-net-commission-team');
    await store.adminSetRate(attendant.id, { fee: '18', fixedFee: '2,50' }, actor);
    const lateApproval = {
      orderId: 'checkout-pre-policy', accountId: attendant.id, amountCents: 10000, provider: 'beehive',
      date: previousDate, time: '12:00', confirmedAt: date + 'T13:59:59.000Z', receipt,
    };
    t.mock.timers.setTime(Date.parse(cutover));
    assert.deepEqual(await activateCommissionPolicy(store.sql, actor), { activated: true, effectiveAt: cutover });
    t.mock.timers.setTime(Date.parse(later));
    assert.deepEqual(await activateCommissionPolicy(store.sql, actor), { activated: false, effectiveAt: cutover });
    const before = await store.recordCheckoutSale(lateApproval);
    const now = await store.recordCheckoutSale({ ...lateApproval, orderId: 'checkout-after-policy', date, confirmedAt: date + 'T14:05:00Z' });
    assert.deepEqual(await store.recordCheckoutSale(lateApproval), { ...before, duplicate: true });
    await store.setCosts(attendant.id, date, 1000, 0, actor);
    const attendantSales = await store.sales({ id: attendant.id });
    const snapshots = [before, now].map(item => attendantSales.find(sale => sale.id === item.saleId)!);
    assert.deepEqual(snapshots.map(({ feeCents, commissionBps, commissionAfterAds }) => [feeCents, commissionBps, commissionAfterAds]), [[2050, 6000, 0], [2050, 6000, 1]]);
    const old = await readFinancialReport(store, previousDate, previousDate, attendant.id);
    assert.equal(old.totals.netCommissionCents, 4975);
    const current = await readFinancialReport(store, date, date, attendant.id);
    assert.equal(current.totals.netCommissionCents, 4170);
    assert.equal(current.totals.adsDebitedCents, 600);
    const finance = (await store.portal({ id: attendant.id }, 'all')).finance;
    assert.equal(finance.availableCents, 9145);

    await store.recordSales({ id: member.id }, { date, sales: [{ amount: '100', checkoutId: 'main', time: '11:15', note: '', receipt }] }, 'fixture-new-team-settlement');
    const teamSale = (await store.sales({ id: member.id }))[0];
    assert.equal(teamSale.commissionAfterAds, 1);
    await store.reviewSale(teamSale.id, { status: 'approved', note: '' }, actor);
    await store.setCosts(member.id, date, 1000, 0, actor);
    const team = await store.partnerAdminReport(partnerAuth, date, date, member.id);
    const admin = await readFinancialReport(store, date, date, member.id);
    assert.equal(team.totals.netCommissionCents, admin.totals.netCommissionCents);
    assert.equal(team.totals.netCommissionCents, Math.round((10000 - teamSale.feeCents - 1000) * 0.4));
    assert.equal((await store.portal(partnerAuth, 'all')).finance.teamMarginCents, 1200);

    const noSalesDate = '2026-12-31';
    t.mock.timers.setTime(Date.parse(noSalesDate + 'T15:00:00.000Z'));
    await store.setCosts(attendant.id, noSalesDate, 500, 0, actor);
    await store.adminSetRate(attendant.id, { commission: '50' }, actor);
    const noSales = await readFinancialReport(store, noSalesDate, noSalesDate, attendant.id);
    assert.equal(noSales.totals.netCommissionCents, -300);
  } finally {
    store.close();
  }
});

test('fechamento usa o dia de Brasília para pagamentos e CSV protege fórmulas em nomes', () => {
  const sale = { attendantId: 'a', date: '2026-01-10', status: 'approved', amountCents: 10000, feeCents: 1000, commissionBps: 2500, commissionMode: 'net-share' } as AdminSale;
  const payout = { attendantId: 'a', status: 'paid', amountCents: 1000, withdrawalFeeCents: 250, gatewayFeeCents: 500, requestedAt: '2026-01-10T12:00:00Z', paidAt: '2026-01-11T01:59:00Z' } as AdminPayout;
  const input = { attendants: [{ id: 'a', name: '=HYPERLINK("bad")' }], sales: [sale], costs: [], payouts: [payout] };
  const report = financialReport(input, '2026-01-10', '2026-01-10');
  assert.equal(report.totals.commissionCents, 2250); assert.equal(report.totals.businessProfitCents, 6700);
  assert.equal(report.totals.paidPayoutNetCents, 750);
  assert.equal(financialReport(input, '2026-01-11', '2026-01-11').totals.paidPayoutCents, 0);
  const csv = financialCsv(report); assert.ok(csv.startsWith('\uFEFF')); assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.includes('67,00')); assert.equal(csv.includes('ana@example.com'), false);
});

test('backup privado faz recuperação real e preserva vendas, comprovantes, tokens e chaves push', async t => {
  const { store, auth, directory, sale } = await fixture(t);
  const item = await sale(); await store.reviewSale(item.id, { status: 'approved', note: 'Conferido' }, actor);
  await store.setCosts(auth.id, businessToday(), 1000, 0, actor);
  const keys = await loadDatabasePushKeys(store, {}), folder = join(directory, 'backups'), service = new BackupService(store, privateFolder(folder));
  const record = await service.run('daily'); assert.equal(record.status, 'verified'); assert.ok(record.verifiedAt); assert.ok(record.sizeBytes > 0);
  if (process.platform !== 'win32') { assert.equal(statSync(join(folder, record.id + '.json.gz')).mode & 0o777, 0o600); assert.equal(statSync(folder).mode & 0o777, 0o700); }
  assert.deepEqual(await service.run('daily'), record); assert.equal((await service.status()).records.length, 1);
  const bytes = await service.download(record.id), restored = await PortalStore.open(':memory:');
  try {
    await restoreArchive(bytes, restored);
    assert.deepEqual(await restored.authenticate(token), auth);
    assert.deepEqual((await restored.portal(auth, 'all')).finance, (await store.portal(auth, 'all')).finance);
    assert.deepEqual(await restored.receipt(auth, item.receiptId), await store.receipt(auth, item.receiptId));
    assert.deepEqual(await loadDatabasePushKeys(restored, {}), keys);
    assert.deepEqual(await readAudit(restored, new URLSearchParams()), await readAudit(store, new URLSearchParams()));
    assert.equal((await new BackupService(restored, privateFolder(folder)).status()).records.find(copy => copy.id === record.id)?.status, 'verified');
    await assert.rejects(() => restoreArchive(bytes, restored));
  } finally { restored.close(); }
  const input = join(directory, 'download.json.gz'), output = join(directory, 'recovered.sqlite'); writeFileSync(input, bytes, { mode: 0o600 });
  execFileSync(process.execPath, ['server/manage.ts', 'restore-backup', '--input', input, '--output', output]);
  if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o600);
  const before = readFileSync(output);
  assert.notEqual(spawnSync(process.execPath, ['server/manage.ts', 'restore-backup', '--input', input, '--output', output]).status, 0);
  assert.deepEqual(readFileSync(output), before);
});

test('recuperar um catálogo antigo não sobrescreve cópias mais recentes do mesmo dia', async t => {
  const { store, directory } = await fixture(t), oldArchive = await createArchive(store), storage = privateFolder(join(directory, 'durable'));
  const original = new BackupService(store, storage), first = await original.run('daily'), firstBytes = await original.download(first.id);
  const restored = await PortalStore.open(':memory:');
  try {
    await restoreArchive(oldArchive, restored);
    const second = await new BackupService(restored, storage).run('daily');
    assert.notEqual(second.id, first.id); assert.deepEqual(await storage.read(first.id), firstBytes);
    await assert.rejects(() => storage.write(first.id, Buffer.from('replacement')));
    assert.deepEqual(await storage.read(first.id), firstBytes);
  } finally { restored.close(); }
});

test('cópia corrompida falha sem apagar a última válida; retenção só roda após recuperação verificada', async t => {
  const { store } = await fixture(t), files = new Map<string, Buffer>(); let corrupt = false;
  const storage: BackupStorage = { destination: 'private-blob', async write(id, bytes) { files.set(id, bytes); }, async read(id) { const bytes = files.get(id)!; return corrupt && id.includes('manual') ? Buffer.from('corrupt') : bytes; }, async remove(id) { files.delete(id); } };
  const service = new BackupService(store, storage), old = await service.run('daily', new Date(Date.now() - 35 * 86400000));
  corrupt = true; await assert.rejects(() => service.run('manual'));
  assert.ok(files.has(old.id)); assert.equal((await service.status()).records.find(record => record.id === old.id)?.status, 'verified');
  assert.ok((await service.download(old.id)).length > 0);
  corrupt = false; await service.run('daily'); assert.equal(files.has(old.id), false);
  const current = (await service.status()).records.find(record => record.status === 'verified')!;
  files.set(current.id, Buffer.from('tampered')); await assert.rejects(() => service.download(current.id));
});

test('recuperação recusa SQL injetado, referências quebradas, ZIP inválido e conteúdo alterado', async t => {
  const { store, sale } = await fixture(t); await sale();
  const bytes = await createArchive(store), archive = JSON.parse(gunzipSync(bytes).toString());
  archive.tables[0].columns[0] = 'id); DROP TABLE attendants; --';
  await assert.rejects(() => verifyArchive(gzipSync(JSON.stringify(archive))));
  const broken = JSON.parse(gunzipSync(bytes).toString()), sales = broken.tables.find((table: { name: string }) => table.name === 'sales');
  sales.rows[0][sales.columns.indexOf('attendant_id')] = 'missing';
  await assert.rejects(() => verifyArchive(gzipSync(JSON.stringify(broken))));
  await assert.rejects(() => verifyArchive(Buffer.from('invalid archive')));
  assert.equal((await store.sql.prepare('SELECT COUNT(*) AS count FROM attendants').get())!.count, 1);
});

test('Blob autoriza somente leitura da cópia exata por dois minutos e mantém o token privado no servidor', async () => {
  const token = 'fixture_private_blob_token', id = 'daily-2026-01-10', requested: unknown[] = [], started = Date.now();
  const storage = privateBlob(token, {
    async issue(options) { requested.push(options); return { clientSigningToken: 'fixture-scoped-key', delegationToken: 'fixture-delegation', validUntil: options!.validUntil! }; },
    async url(signed, options) { requested.push(options); assert.equal(signed.clientSigningToken, 'fixture-scoped-key'); return { presignedUrl: 'https://fixture.private.blob.vercel-storage.com/bravus-backups/' + id + '.json.gz?signature=fixture' }; },
  });
  const url = await storage.downloadUrl!(id), [issue, sign] = requested as [{ token: string; pathname: string; operations: string[]; validUntil: number }, { pathname: string; access: string; operation: string; useCache: boolean }];
  assert.equal(issue.token, token); assert.equal(issue.pathname, 'bravus-backups/' + id + '.json.gz'); assert.deepEqual(issue.operations, ['get']);
  assert.ok(issue.validUntil >= started + 119_000 && issue.validUntil <= Date.now() + 120_000);
  assert.equal(sign.access, 'private'); assert.equal(sign.operation, 'get'); assert.equal(sign.useCache, false); assert.equal(sign.pathname, issue.pathname);
  assert.equal(url.includes(token), false); await assert.rejects(() => storage.downloadUrl!('../other'));
});

test('libSQL mantém a visão do backup e os relatórios entre instâncias e impede cópias simultâneas', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-controls-libsql-')), file = join(directory, 'source.sqlite'), stores: PortalStore[] = [];
  t.after(() => disposeTestStores(stores, directory));
  for (let index = 0; index < 2; index++) {
    const client = createClient({ url: 'file:' + file, timeout: 0 }); await client.execute('PRAGMA journal_mode = WAL');
    stores.push(await PortalStore.open(libsqlDatabase(client)));
  }
  const created = await stores[0].createAttendant('LibSQL', 5000, token), today = businessToday();
  await stores[0].adminSetCosts(created.id, { date: today, ads: '10', withdrawalFee: '0' }, actor);
  assert.equal((await readFinancialReport(stores[1], today, today)).totals.adsCents, 1000);
  assert.equal((await readAudit(stores[1], new URLSearchParams({ action: 'costs.updated' }))).total, 1);
  let writes = 0; const folder = privateFolder(join(directory, 'copies')), storage: BackupStorage = { ...folder, async write(id, bytes) { writes++; await folder.write(id, bytes); } };
  const services = stores.map(store => new BackupService(store, storage));
  const results = await Promise.allSettled(services.map(service => service.run('daily')));
  assert.ok(results.some(result => result.status === 'fulfilled')); assert.equal(writes, 1);
  const record = (await services[0].status()).records[0]; assert.equal(record.status, 'verified');
  await verifyArchive(await services[1].download(record.id));
});

test('link temporário do Blob só é autorizado para administrador e cópia verificada', async t => {
  const { store, directory } = await fixture(t);
  let privateUrl = 'https://fixture.private.blob.vercel-storage.com/copy.json.gz?signature=fixture';
  const service = new BackupService(store, { ...privateFolder(join(directory, 'objects')), async downloadUrl() { return privateUrl; } });
  const record = await service.run('manual'), server = createPortalServer(store, { adminKey, backups: service, manualSalesEnabled: true });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/backups/`;
  for (const key of ['', token]) { const response = await fetch(base + record.id, { redirect: 'manual', headers: { Authorization: 'Bearer ' + key } }); assert.equal(response.status, 401); assert.equal(response.headers.has('location'), false); }
  const response = await fetch(base + record.id, { redirect: 'manual', headers: { Authorization: 'Bearer ' + adminKey } });
  assert.equal(response.status, 302); assert.equal(response.headers.get('location'), privateUrl); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal((await fetch(base + 'manual-00000000-0000-0000-0000-000000000000', { redirect: 'manual', headers: { Authorization: 'Bearer ' + adminKey } })).status, 404);
  privateUrl = 'https://untrusted.example/?secret=' + adminKey;
  const rejected = await fetch(base + record.id, { redirect: 'manual', headers: { Authorization: 'Bearer ' + adminKey } });
  assert.equal(rejected.status, 503); assert.equal(rejected.headers.has('location'), false); assert.equal((await rejected.text()).includes(adminKey), false);
});

test('relatórios, histórico e backups exigem administrador; cron exige segredo e cópia diária é idempotente', async t => {
  const { store, directory } = await fixture(t), cronSecret = 'fixture_cron_secret_012345678901234567890123456789';
  const backups = new BackupService(store, privateFolder(join(directory, 'private')), true);
  const server = createPortalServer(store, { adminKey, backups, cronSecret, manualSalesEnabled: true }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, today = businessToday();
  const call = (path: string, key = '', init: RequestInit = {}) => fetch(base + path, { ...init, headers: { Authorization: 'Bearer ' + key, ...init.headers } });
  for (const path of ['/api/admin/audit', `/api/admin/reports/financial?start=${today}&end=${today}`, `/api/admin/reports/financial.csv?start=${today}&end=${today}`, '/api/admin/backups']) for (const key of ['', token]) assert.equal((await call(path, key)).status, 401);
  assert.equal((await call('/api/admin/dashboard?refresh=1', adminKey)).status, 200);
  assert.equal((await backups.status()).records.length, 0);
  assert.equal((await call('/api/cron/backups')).status, 401); assert.equal((await call('/api/cron/backups', adminKey)).status, 401);
  assert.equal((await call('/api/cron/backups', cronSecret)).status, 200); assert.equal((await call('/api/cron/backups', cronSecret)).status, 200);
  const status = await (await call('/api/admin/backups', adminKey)).json(); assert.equal(status.records.length, 1);
  const download = await call('/api/admin/backups/' + status.records[0].id, adminKey); assert.equal(download.status, 200); assert.equal(download.headers.get('cache-control'), 'private, no-store'); await verifyArchive(Buffer.from(await download.arrayBuffer()));
  assert.equal((await call('/api/admin/backups/' + status.records[0].id, token)).status, 401);
  const csv = await call(`/api/admin/reports/financial.csv?start=${today}&end=${today}`, adminKey); assert.equal(csv.status, 200); assert.ok(csv.headers.get('content-type')!.includes('text/csv'));
  assert.equal((await call('/api/admin/audit?action=not-real', adminKey)).status, 400);
  const disabled = new BackupService(store, null); assert.equal((await disabled.status()).configured, false); await assert.rejects(() => disabled.run('daily'));
  assert.equal((await readFinancialReport(store, today, today) satisfies FinancialReport).totals.grossCents, 0);
});

test('histórico completo calcula 6% + R$ 2 em cada venda aprovada, sem limite de página ou alteração dos registros', () => {
  const attendants = [{ id: 'a', name: 'Ana', accountKind: 'attendant' as const }, { id: 'p', name: 'Paulo', accountKind: 'partner' as const }];
  const sales = Array.from({ length: 120 }, (_, i) => ({
    attendantId: i % 2 ? 'p' : 'a', date: i < 60 ? '2022-01-01' : '2024-12-31',
    amountCents: 10000, feeCents: 1400, gatewayCostCents: i % 3 ? 400 : null,
    status: 'approved', commissionBps: 5000, commissionMode: 'net-share'
  } as AdminSale));
  sales.push({ ...sales[0], status: 'pending' }, { ...sales[1], status: 'rejected' });
  const original = structuredClone(sales);
  const report = financialReport({ attendants, sales, payouts: [], costs: [] }, '2022-01-01', '2024-12-31');
  assert.equal(report.totals.gatewayCostCents, 120 * 800);
  assert.equal(report.totals.gatewayFeeCents, 120 * 1400);
  assert.deepEqual(report.attendants.map(row => row.gatewayCostCents), [48000, 48000]);
  assert.deepEqual(sales, original);
});

test('saques pagos entram uma vez no fechamento geral por data de Brasília, sem reduzir repasses', async t => {
  const { store, auth } = await fixture(t);
  const day = '2025-01-10';
  const add = (id: string, status: string, fee: number | null, time = '2025-01-11T02:59:00Z') =>
    store.sql.prepare("INSERT INTO gateway_withdrawals (id,provider,amount_cents,fee_cents,bank_summary,destination_hash,created_at,status) VALUES (?,'beehive',10000,?,'{}','fixture',?,?)").run(id, fee, time, status);
  for (const state of ['draft','sending','failed','unknown','pending']) await add(state, state, 999);
  await add('tomorrow','paid',500,'2025-01-11T03:00:00Z');
  await add('missing','paid',null);
  for (let i = 0; i < 26; i++) await add(String(i),'paid',i === 0 ? 0 : 100);
  const read = () => readFinancialReport(store, day, day);
  assert.deepEqual((await read()).gatewayWithdrawals, { count: 27, amountCents: 270000, feeCents: 2500, missingFees: 1 });
  await store.sql.prepare("UPDATE gateway_withdrawals SET status='paid',fee_cents=125 WHERE id='pending'").run();
  const report = await read();
  assert.equal(report.totals.businessProfitCents, -2625);
  assert.equal(report.totals.cashMovementCents, -2625);
  assert.equal(report.totals.netCommissionCents, 0);
  assert.deepEqual((await read()).gatewayWithdrawals, report.gatewayWithdrawals);
  assert.ok(financialCsv(report).includes(';28;2800,00;26,25;1'));
  const filtered = await readFinancialReport(store,day,day,auth.id);
  assert.equal(filtered.gatewayWithdrawals, undefined);
  assert.equal(filtered.totals.businessProfitCents, 0);
});

test('extrato Beehive separa débitos, saques manuais e créditos e não transmite dados bancários', async () => {
  const { readStatementRows, readSummary } = await import('../src/beehive-statement.ts');
  const header = ['Valor Final', 'Operação', 'Descrição', 'ID Transferência', 'Data', 'CNPJ'];
  const row = (amount: number, note: string) => [amount, 'Saldo manual', note, null, '10/01/2025 22:00', 'empresa-teste'];
  const debit = row(-101.25, 'Transferencia em processamento #1234');
  const extracted = readStatementRows([header, debit, debit, row(-5, 'Saque manual'), row(2, 'Verifique seus dados bancários'),
    [5, 'Pagamento recebido'], [-1, 'Reserva financeira']]);
  assert.deepEqual(extracted.days, { '2025-01-10': [1,10125,1,500,1,200] });
  assert.deepEqual(extracted.transfers, [{ date:'2025-01-10', debitCents:10125, providerId:'1234' }]);
  assert.deepEqual(readSummary(extracted.days).transfers, []);
  assert.throws(() => readStatementRows([header, debit, row(-50, 'Transferência em processamento #1234')]));
  assert.throws(() => readSummary({ days: extracted.days, transfers: [] }));
});
