import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createClient } from '@libsql/client';
import { PortalStore } from '../server/store.ts';
import { libsqlDatabase } from '../server/turso-database.ts';
import { createPortalServer } from '../server/http.ts';
import { createArchive, restoreArchive } from '../server/backups.ts';
import { teamSaleMarginAfterRefund } from '../server/team-margins.ts';
import { readFinancialReport } from '../server/admin-controls.ts';
import { financialCsv } from '../src/admin-domain.ts';
import { businessToday, saleEarnings } from '../src/domain.ts';
import type { AdminSalesPage, Portal } from '../src/domain.ts';
import { partnerAdminCsv } from '../src/partner-admin-domain.ts';
import type { PartnerAdminDashboard, PartnerAdminReport } from '../src/partner-admin-domain.ts';
const today = businessToday(), date = new Date(today + 'T12:00:00Z');date.setUTCDate(date.getUTCDate() - 1);const yesterday = date.toISOString().slice(0, 10);
const receipt = { name: 'financeiro.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=' };
const key = 'fixture_admin_partner_profit_01234567890123456789';
const token = 'fixture_partner_profit_01234567890123456789';
function batch(amount: string, day = today) { return { date: day, sales: [{ amount, time: '12:00', note: '', receipt }] }; }

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: 25% da equipe prevalecem após a confirmação de um pedido criado no dia anterior`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-29T14:00:00.000Z') });
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  try {
    const partner = await store.createPartner('Parceiro teste dos 25%');
    const auth = { id: partner.id };
    const { member } = await store.createPartnerTeamMember(auth, { name: 'Atendente de teste', fee: '25%' }, 'fixture-team-rate-effective');
    assert.deepEqual(member.tariff, { feeBps: 2500, fixedFeeCents: 200 });
    const order = (confirmedAt?: string, date = '2026-12-28') => ({
      orderId: randomUUID(), accountId: member.id, amountCents: 10000, provider: 'beehive', date, time: '22:00', confirmedAt, receipt,
    });
    const previous = await store.recordCheckoutSale(order('2026-12-29T13:59:00.000Z'));
    const legacy = await store.recordCheckoutSale(order());
    t.mock.timers.setTime(Date.parse('2026-12-29T14:10:00.000Z'));
    const input = order('2026-12-29T14:05:00.000Z');
    const settled = await store.recordCheckoutSale(input);
    const { sales } = await store.adminSales('all', member.id, '1', auth);
    for (const result of [previous, legacy]) assert.equal(sales.find(item => item.id === result.saleId)?.feeCents, 1700);
    const charged = sales.find(item => item.id === settled.saleId)!;
    assert.equal(charged.feeCents, 2700);
    assert.equal(charged.teamFeeBps, 2500);
    assert.equal(charged.teamFixedFeeCents, 200);
    assert.equal(saleEarnings(charged), 3150);
    assert.equal((await store.portal(auth, 'all')).finance.availableCents, 1000);

    await store.setPartnerTeamMemberRate(auth, member.id, { fee: '30%' });
    t.mock.timers.setTime(Date.parse('2026-12-29T14:20:00.000Z'));
    const delayed = await store.recordCheckoutSale(order('2026-12-29T14:09:00.000Z'));
    const newRate = await store.recordCheckoutSale(order('2026-12-29T14:11:00.000Z'));
    const updated = await store.adminSales('all', member.id, '1', auth);
    assert.equal(updated.sales.find(item => item.id === delayed.saleId)?.teamFeeBps, 2500);
    assert.equal(updated.sales.find(item => item.id === newRate.saleId)?.teamFeeBps, 3000);
    assert.deepEqual(updated.sales.find(item => item.id === settled.saleId), charged);
    assert.deepEqual(await store.recordCheckoutSale(input), { ...settled, duplicate: true });
    assert.equal((await store.portal(auth, 'all')).finance.availableCents, 3500);
  } finally {
    store.close();
  }
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: equipe cobra só 25% do atendente e separa a base de 15% mais R$ 2,00`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-29T14:00:00.000Z') });
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  try {
    const partner = await store.createPartner('Parceiro de teste');
    const auth = { id: partner.id };
    const { member } = await store.createPartnerTeamMember(auth, { name: 'Atendente com taxa percentual', fee: '24', commission: '100' }, 'fixture-full-tariff-member');
    const other = (await store.createPartnerTeamMember(auth, { name: 'Outro atendente', fee: '24', commission: '100' }, 'fixture-other-tariff-member')).member;
    const record = (amountCents: number, accountId = member.id) => store.recordCheckoutSale({
      orderId: randomUUID(), accountId, amountCents, provider: 'beehive', date: '2026-12-29', time: '11:00', confirmedAt: new Date().toISOString(), receipt,
    });
    const historical = await record(42960);
    const saved = await store.sql.prepare('SELECT partner_fee_rules FROM attendants WHERE id=?').get(member.id);
    const rules = JSON.parse(String(saved?.partner_fee_rules));
    t.mock.timers.setTime(Date.parse('2026-12-29T14:10:00.000Z'));
    const teamPercentage = { partnerTariff: { feeBps: 1500, fixedFeeCents: 200 } };
    rules.push({ effectiveFrom: '2026-12-29', effectiveAt: new Date().toISOString(), feeBps: 2500, fixedFeeCents: 0, teamPercentage });
    await store.sql.prepare('UPDATE attendants SET partner_fee_rules=? WHERE id=?').run(JSON.stringify(rules), member.id);
    assert.equal((await store.checkoutAttendant(member.id))?.minAmountCents, 2000);
    assert.equal((await store.checkoutAttendant(other.id))?.minAmountCents, undefined);

    const confirmed = await record(42960);
    const atMinimum = await record(2000);
    const previouslyAccepted = await record(1999);
    const unmodified = await record(42960, other.id);
    const { sales } = await store.adminSales('all', '', '1', auth);
    const get = (id: string) => sales.find(row => row.id === id)!;
    const sale = get(confirmed.saleId);
    assert.deepEqual([sale.feeCents, sale.attendantFeeCents, saleEarnings(sale)], [10740, 10740, 32220]);
    assert.deepEqual([sale.teamFeeBps, sale.teamFixedFeeCents, sale.teamBaseFeeBps, sale.teamBaseFixedFeeCents, sale.teamMarginCents, sale.teamPaysFullTariff],
      [2500, 0, 1500, 200, 4096, 1]);
    assert.deepEqual([get(atMinimum.saleId).feeCents, get(atMinimum.saleId).teamMarginCents], [500, 0]);
    assert.equal(get(previouslyAccepted.saleId).teamPaysFullTariff, 0);
    assert.equal(get(historical.saleId).feeCents, 10510);
    assert.equal(get(unmodified.saleId).feeCents, 10510);
    const expectedMargin = sales.reduce((total, item) => total + Number(item.teamMarginCents), 0);
    assert.equal((await store.portal(auth, 'all')).finance.availableCents, expectedMargin);

    await assert.rejects(store.setPartnerTeamMemberRate(auth, member.id, { fee: '15%' }), /cobrir a taxa fixa/);
    const updated = await store.setPartnerTeamMemberRate(auth, member.id, { fee: '26%', fixedFee: '8' });
    assert.deepEqual(updated.tariff, { feeBps: 2600, fixedFeeCents: 0 });
    assert.deepEqual(updated.teamPercentage, teamPercentage);
    assert.equal((await store.checkoutAttendant(member.id))?.minAmountCents, 1819);
    const restored = await PortalStore.open(':memory:');
    try {
      await restoreArchive(await createArchive(store), restored);
      assert.equal((await restored.adminSales('all', member.id)).sales.find(item => item.id === sale.id)?.teamMarginCents, 4096);
      assert.equal((await restored.checkoutAttendant(member.id))?.minAmountCents, 1819);
    } finally { restored.close(); }
  } finally {
    store.close();
  }
});

test('um estorno parcial nunca aumenta a margem por arredondamento', () => {
  assert.equal(teamSaleMarginAfterRefund(5, 1, { feeBps: 1200, fixedFeeCents: 200 }, { feeBps: 2000, fixedFeeCents: 200 }), 0);
});

test('estorno de venda histórica preserva a parcela fixa já registrada', () => {
  const base = { feeBps: 1200, fixedFeeCents: 200 };
  const historical = { feeBps: 2000, fixedFeeCents: 300 };
  assert.equal(teamSaleMarginAfterRefund(10000, 5000, base, historical), 500);
  assert.equal(teamSaleMarginAfterRefund(10000, 10000, base, historical), 0);
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: admin confere a taxa única e lucro dos parceiros com todos os ADS, períodos e repasses`, async () => {
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  try {
    const partner = await store.createPartner('Parceiro relatório', token), auth = { id: partner.id };
    const normal = await store.createAttendant('Atendente sem lucro de parceiro', 5000);
    const second = await store.createPartner('Parceiro com prejuízo');
    const add = async (amount: string, request: string, status: 'approved' | 'pending' | 'rejected' | 'cancelled', day = today) => {
      await store.recordSales(auth, batch(amount, day), request);
      const sale = (await store.sales(auth)).find(sale => sale.amountCents === Math.round(Number(amount) * 100))!;
      if (status !== 'pending') await store.reviewSale(sale.id, { status: status === 'rejected' ? 'rejected' : 'approved', note: 'Conferência' });
      if (status === 'cancelled') await store.cancelSale(sale.id, { note: 'Cancelamento conferido' });
      return sale.id;
    };
    const saleId = await add('219', 'fixture_report_approved_219', 'approved');await add('100', 'fixture_report_yesterday_100', 'approved', yesterday);
    await add('1000', 'fixture_report_pending_1000', 'pending');await add('50', 'fixture_report_rejected_50', 'rejected');await add('70', 'fixture_report_cancelled_70', 'cancelled');
    await store.setCosts(partner.id, today, 1000, 0);await store.setCosts(partner.id, yesterday, 500, 0);
    await store.savePartnerAds(auth, { date: today, ads: '50' });await store.savePartnerAds(auth, { date: yesterday, ads: '20' });
    await store.savePartnerAds({ id: second.id }, { date: today, ads: '10' });
    await store.saveProfile(auth, { name: 'Parceiro relatório', email: '', phone: '', pixType: 'email', pixKey: 'test@example.test', pixOwner: 'Parceiro' });
    const before = await store.portal(auth, 'all');assert.equal(before.marketing!.profitCents, 19172);
    const pending = await store.adminSales('all', partner.id);
    const sale = pending.sales.find(item => item.id === saleId)!;assert.equal(sale.accountKind, 'partner');assert.equal(sale.amountCents, 21900);assert.equal(sale.feeCents, 2828);assert.equal(sale.attendantFeeCents, 2828);
    const dashboard = await store.adminDashboard(), account = dashboard.attendants.find(item => item.id === partner.id)!;
    assert.deepEqual(account.marketing, before.marketing);assert.equal(account.finance.commissionCents, 27672);
    assert.equal(dashboard.attendants.find(item => item.id === normal.id)!.marketing, undefined);
    assert.equal(dashboard.attendants.find(item => item.id === second.id)!.marketing!.profitCents, -1000);
    const report = await readFinancialReport(store, today, today, partner.id);
    assert.equal(report.totals.count, 1);assert.equal(report.totals.pendingCount, 1);assert.equal(report.totals.rejectedCount, 2);assert.equal(report.totals.commissionCents, 19072);
    const { roiPercent, ...summary } = report.marketing!;assert.deepEqual(summary, { earningsCents: 19072, chargedAdsCents: 1000, ownAdsCents: 5000, totalAdsCents: 6000, profitCents: 13072 });assert.ok(Math.abs(roiPercent! - 217.86666666666667) < 1e-8);
    assert.deepEqual(report.attendants[0].marketing, report.marketing);assert.equal(report.attendants[0].accountKind, 'partner');
    const csv = financialCsv(report);assert.match(csv, /Lucro do parceiro após ADS/);assert.match(csv, /130,72;217,87/);assert.ok(!csv.includes('test@example.test'));
    await store.recordManualPayout({ attendantId: partner.id, amount: '100', note: 'PIX de teste' }, 'fixture_report_manual_payout');
    const settled = await store.adminDashboard();assert.equal(settled.attendants.find(item => item.id === partner.id)!.marketing!.profitCents, 19172);assert.equal(settled.attendants.find(item => item.id === partner.id)!.finance.availableCents, 17672);
    const paidReport = await readFinancialReport(store, today, today, partner.id);assert.equal(paidReport.marketing!.profitCents, 13072);assert.equal(paidReport.totals.paidPayoutNetCents, 10000);assert.equal(paidReport.totals.netCommissionCents, 19072);assert.equal(paidReport.totals.gatewayCostCents, 1514);assert.equal(paidReport.totals.businessProfitCents, 1314);assert.equal(paidReport.totals.cashMovementCents, 10386);
    const old = await readFinancialReport(store, yesterday, yesterday, partner.id);assert.equal(old.marketing!.profitCents, 6100);assert.equal(old.marketing!.roiPercent, 244);
    const all = await readFinancialReport(store, yesterday, today);assert.equal(all.marketing!.profitCents, 18172);assert.equal(all.marketing!.ownAdsCents, 8000);assert.equal(all.marketing!.totalAdsCents, 9500);
    const regular = await readFinancialReport(store, today, today, normal.id);assert.equal(regular.attendants[0].marketing, undefined);assert.equal(regular.marketing!.profitCents, 0);
    const preserved = await store.sales(auth);await store.savePartnerAds(auth, { date: today, ads: '70' });
    const updated = (await store.adminDashboard()).attendants.find(item => item.id === partner.id)!;assert.equal(updated.marketing!.profitCents, 17172);assert.equal(updated.finance.availableCents, 17672);assert.deepEqual(await store.sales(auth), preserved);
    await store.setCosts(partner.id, today, 50000, 0);
    const loss = (await store.adminDashboard()).attendants.find(item => item.id === partner.id)!;
    assert.equal(loss.finance.availableCents, 17672);assert.equal(loss.finance.debtCents, 0);assert.equal(loss.marketing!.profitCents, -31828);
    await store.recordManualPayout({ attendantId: partner.id, amount: '176.72', note: 'Repasse integral sem desconto de ADS' }, 'fixture_ads_control_full_payout');
    assert.equal((await store.portal(auth, 'all')).finance.availableCents, 0);
    assert.equal((await store.adminSales('all', partner.id)).sales.length, 5);
  } finally { store.close(); }
});

test('lucro inclui ADS antigos além da paginação; a conta do parceiro não acessa o admin', async t => {
  const store = await PortalStore.open(':memory:'), partner = await store.createPartner('Parceiro histórico', token), auth = { id: partner.id };
  const server = createPortalServer(store, { adminKey: key, manualSalesEnabled: true });server.listen(0, '127.0.0.1');await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => { store.close();resolve(); });server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, credential: string) => fetch(base + path, { headers: { Authorization: `Bearer ${credential}` } });
  for (let i = 0; i < 125; i++) {
    const day = new Date(today + 'T12:00:00Z');day.setUTCDate(day.getUTCDate() - i);
    await store.savePartnerAds(auth, { date: day.toISOString().slice(0, 10), ads: '1' });
  }
  const dashboard = await (await call('/api/admin/dashboard', key)).json();assert.equal(dashboard.attendants[0].marketing.profitCents, -12500);assert.equal(dashboard.attendants[0].marketing.history.length, 100);
  assert.deepEqual(dashboard.attendants[0].marketing, (await store.portal(auth, 'all')).marketing);
  for (const path of ['/api/admin/dashboard', '/api/admin/sales?status=all', `/api/admin/reports/financial?start=${today}&end=${today}`]) assert.equal((await call(path, token)).status, 401);
  assert.ok(!JSON.stringify(dashboard).includes(token));
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: parceiro cadastra e configura somente sua equipe, preservando vendas e vínculos`, async t => {
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  const server = createPortalServer(store, { adminKey: key });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const partner = await store.createPartner('Parceiro da equipe');
  const otherPartner = await store.createPartner('Outro parceiro');
  const attendant = await store.createAttendant('Atendente sem equipe', 5000);
  await store.adminSetRate(partner.id, { fee: '12', fixedFee: '3' });
  const partnerAuth = { id: partner.id };
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const path = '/api/partner/team';
  const requestKey = 'team-registration-fixture-01';
  const call = (credential: string, route: string, payload?: Record<string, unknown>, method = payload ? 'POST' : 'GET') => fetch(base + route, {
    method,
    headers: { Authorization: `Bearer ${credential}`, ...(payload ? { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  assert.equal((await call(attendant.token, path)).status, 403);
  assert.equal((await call(attendant.token, path, { name: 'Sem permissão' })).status, 403);
  assert.equal((await call(partner.token, '/api/admin/dashboard')).status, 401);

  const payload = { name: 'Ana da equipe', partnerId: otherPartner.id, accountKind: 'partner', commission: '60', fee: '20', fixedFee: '99' };
  assert.equal((await call(partner.token, path, { ...payload, fee: '11' })).status, 400);
  const attempts = await Promise.all([call(partner.token, path, payload), call(partner.token, path, payload)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 201]);
  const first = await attempts.find(response => response.status === 201)!.json();
  assert.deepEqual(await attempts.find(response => response.status === 200)!.json(), { member: first.member, token: null });
  assert.equal(first.member.name, payload.name);
  assert.equal(first.member.commissionBps, 6000);
  assert.deepEqual(first.member.tariff, { feeBps: 2000, fixedFeeCents: 300 });
  assert.deepEqual(await (await call(partner.token, path)).json(), [first.member]);
  assert.deepEqual(await (await call(otherPartner.token, path)).json(), []);
  assert.equal((await call(partner.token, path, { name: 'Nome diferente' })).status, 409);
  const unchanged = await call(otherPartner.token, path, { name: 'Próprio atendente' });
  assert.equal(unchanged.status, 201);
  const otherMember = (await unchanged.json()).member;
  assert.equal(otherMember.commissionBps, 5000);
  assert.deepEqual(await (await call(partner.token, path)).json(), [first.member]);

  const portal = await (await call(first.token, '/api/portal')).json();
  assert.equal(portal.profile.id, first.member.id);
  assert.equal(portal.profile.accountKind, 'attendant');
  assert.equal(portal.profile.commissionBps, 6000);
  assert.equal((await call(first.token, path)).status, 403);
  const dashboard = await store.adminDashboard();
  assert.equal(dashboard.attendants.filter(row => row.id === first.member.id).length, 1);
  assert.deepEqual(dashboard.attendants.find(row => row.id === first.member.id)?.teamRateMinimum, { feeBps: 1200, fixedFeeCents: 300 });
  assert.equal((await store.sql.prepare("SELECT actor_id FROM audit_events WHERE target_id = ? AND action = 'attendant.created'").get(first.member.id))?.actor_id, partner.id);

  const memberId = first.member.id;
  const memberAuth = { id: memberId };
  const ratePath = `${path}/${memberId}/rate`;
  const newRates = { commission: '45', fee: '18' };
  assert.equal((await call(otherPartner.token, ratePath, newRates, 'PATCH')).status, 404);
  assert.equal((await call(first.token, ratePath, newRates, 'PATCH')).status, 403);
  assert.equal((await call(partner.token, `${path}/${attendant.id}/rate`, newRates, 'PATCH')).status, 404);
  assert.equal((await call(partner.token, ratePath, { commission: '101' }, 'PATCH')).status, 400);
  assert.equal((await call(partner.token, ratePath, { fixedFee: '99' }, 'PATCH')).status, 400);
  await assert.rejects(store.adminSetRate(memberId, { fee: '11', fixedFee: '3' }), /pelo menos/);

  const legacy = JSON.stringify([{ effectiveFrom: today, feeBps: 2000, fixedFeeCents: 900 }]);
  await store.sql.prepare('UPDATE attendants SET partner_fee_rules = ? WHERE id = ?').run(legacy, memberId);
  assert.deepEqual(await (await call(partner.token, path)).json(), [first.member]);

  async function recordConfirmedSale(date = today, accountId = memberId, orderId = randomUUID()) {
    const sale = await store.recordCheckoutSale({ orderId, accountId, amountCents: 10000, provider: 'beehive', date, time: '12:00', receipt });
    return (await store.sales({ id: accountId })).find(row => row.id === sale.saleId)!;
  }
  const firstOrder = randomUUID();
  const oldSale = await recordConfirmedSale(today, memberId, firstOrder);
  assert.equal(oldSale.feeCents, 2300);
  assert.equal(saleEarnings(oldSale), 4450);
  assert.equal((await recordConfirmedSale(today, memberId, firstOrder)).id, oldSale.id);
  assert.equal((await store.portal(partnerAuth)).finance.availableCents, 800);
  assert.equal((await readFinancialReport(store, today, today, memberId)).totals.businessProfitCents, 3950);
  assert.equal((await readFinancialReport(store, today, today, partner.id)).totals.businessProfitCents, 0);
  const rateResponse = await call(partner.token, ratePath, { ...newRates, fixedFee: '1,99' }, 'PATCH');
  assert.equal(rateResponse.status, 200);
  const updated = await rateResponse.json();
  assert.equal(updated.commissionBps, 4500);
  assert.deepEqual(updated.tariff, { feeBps: 1800, fixedFeeCents: 300 });
  assert.deepEqual(await (await call(partner.token, path)).json(), [updated]);
  const newSale = await recordConfirmedSale();
  assert.equal(newSale.feeCents, 2100);
  assert.equal(saleEarnings(newSale), 3150);
  assert.deepEqual((await store.sales(memberAuth)).find(row => row.id === oldSale.id), oldSale);
  assert.equal((await recordConfirmedSale(yesterday)).feeCents, 1700);
  const defaultBeehiveSale = await recordConfirmedSale(today, otherMember.id);
  assert.equal(defaultBeehiveSale.feeCents, 1700);
  assert.equal((await store.portal({ id: otherPartner.id })).finance.availableCents, 0);
  assert.equal((await store.sql.prepare("SELECT actor_id FROM audit_events WHERE target_id = ? AND action = 'attendant.rule_updated' ORDER BY created_at DESC LIMIT 1").get(memberId))?.actor_id, partner.id);

  const teamView = await (await call(partner.token, path + '?summary=1')).json();
  assert.deepEqual(teamView.minimum, { feeBps: 1200, fixedFeeCents: 300 });
  assert.deepEqual(teamView.members, [{ ...updated, marginCents: 1400 }]);
  assert.equal((await store.adminDashboard()).attendants.find(row => row.id === partner.id)?.finance.availableCents, 1400);
  assert.equal((await readFinancialReport(store, today, today, partner.id)).totals.netCommissionCents, 1400);

  const teamAdmin = path + '/admin';
  const reports = `${teamAdmin}/reports?start=${today}&end=${today}`;
  const teamSales = `${teamAdmin}/sales`;
  const teamDashboard = `${teamAdmin}/dashboard`;
  const get = async <T>(route: string, credential = partner.token): Promise<T> => {
    const response = await call(credential, route);
    assert.equal(response.status, 200, route);
    return response.json();
  };
  await recordConfirmedSale(today, attendant.id);
  await store.setCosts(memberId, today, 100, 0);
  await store.setCosts(otherMember.id, today, 500, 0);
  await store.saveProfile(memberAuth, { name: first.member.name, email: '', phone: '', pixType: 'email', pixKey: 'staff-private@example.test', pixOwner: 'Staff private' });
  const paid = await store.recordManualPayout({ attendantId: memberId, amount: '10', note: 'Private payment note' }, 'team-admin-staff-payment');
  const teamData = await get<PartnerAdminDashboard>(teamDashboard);
  assert.deepEqual(teamData.attendants.map(row => row.id), [memberId]);
  assert.deepEqual((await get<PartnerAdminDashboard>(teamDashboard, otherPartner.token)).attendants.map(row => row.id), [otherMember.id]);
  assert.equal(teamData.attendants[0].finance.grossCents, 30000);
  assert.equal(teamData.attendants[0].finance.availableCents, (await store.portal(memberAuth, 'all')).finance.availableCents);
  assert.ok(!('businessShareCents' in teamData.attendants[0].finance));
  assert.equal(teamData.todayAdsCents, 100);
  assert.deepEqual(teamData.costs.map(row => row.attendantId), [memberId]);
  assert.deepEqual(teamData.payouts.map(row => row.id), [paid.id]);
  assert.ok(!('pixKey' in teamData.payouts[0]) && !('note' in teamData.payouts[0]));
  assert.ok(!JSON.stringify(teamData).includes('staff-private@example.test'));

  const scopedSales = await get<AdminSalesPage>(teamSales);
  assert.equal(scopedSales.total, 3);
  assert.equal(scopedSales.teamMarginTotalCents, 1400);
  assert.ok(scopedSales.sales.every(row => row.attendantId === memberId && !('receiptDuplicates' in row) && !('gatewayCostCents' in row)));
  const filtered = await get<AdminSalesPage>(`${teamSales}?status=approved&attendantId=${memberId}`);
  assert.equal(filtered.total, 3);
  assert.equal(filtered.teamMarginTotalCents, 1400);
  const nextPage = await get<AdminSalesPage>(`${teamSales}?attendantId=${memberId}&page=2`);
  assert.deepEqual(nextPage.sales, []);
  assert.equal(nextPage.teamMarginTotalCents, 1400);
  assert.equal((await get<AdminSalesPage>(teamSales, otherPartner.token)).teamMarginTotalCents, 0);
  const teamReport = await get<PartnerAdminReport>(reports);
  assert.deepEqual(teamReport.attendants.map(row => row.attendantId), [memberId]);
  assert.equal(teamReport.totals.count, 2);
  assert.equal(teamReport.totals.grossCents, 20000);
  assert.equal(teamReport.totals.paidPayoutNetCents, 1000);
  assert.ok(!('gatewayCostCents' in teamReport.totals));
  assert.match(partnerAdminCsv(teamReport), /Ana da equipe/);
  assert.equal((await get<PartnerAdminReport>(`${reports}&attendantId=${memberId}`)).totals.count, 2);
  assert.equal((await get<PartnerAdminReport>(`${teamAdmin}/reports?start=${yesterday}&end=${yesterday}`)).totals.count, 1);
  for (const id of [otherMember.id, attendant.id, partner.id]) {
    assert.equal((await call(partner.token, `${teamSales}?attendantId=${id}`)).status, 404);
    assert.equal((await call(partner.token, `${reports}&attendantId=${id}`)).status, 404);
  }
  const ownReceipt = await call(partner.token, `${teamAdmin}/receipts/${oldSale.receiptId}`);
  assert.equal(ownReceipt.status, 200);
  assert.equal(ownReceipt.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await ownReceipt.arrayBuffer()), Buffer.from(receipt.base64, 'base64'));
  assert.equal((await call(partner.token, `${teamAdmin}/receipts/${defaultBeehiveSale.receiptId}`)).status, 404);
  assert.equal((await call(first.token, teamDashboard)).status, 403);
  assert.equal((await fetch(base + teamDashboard)).status, 401);
  assert.equal((await call(partner.token, `${teamAdmin}/sales/${newSale.id}/refund`, { amount: '5' })).status, 404);
  assert.equal((await call(partner.token, `${teamAdmin}/payouts/manual`, { attendantId: memberId, amount: '5' })).status, 404);

  await store.adminSetRate(partner.id, { fee: '22', fixedFee: '4' });
  assert.equal((await recordConfirmedSale()).feeCents, 2600);
  assert.equal((await store.portal(partnerAuth)).finance.availableCents, 1400);
  const refund = { amount: '50', note: 'Estorno parcial', requestKey: 'team-refund-first' };
  assert.equal((await store.refundSale(oldSale.id, refund)).duplicate, false);
  assert.equal((await store.refundSale(oldSale.id, refund)).duplicate, true);
  await assert.rejects(store.refundSale(oldSale.id, { amount: '60', note: 'Acima da venda' }), /ultrapassar/);
  assert.equal((await store.portal(partnerAuth)).finance.availableCents, 1000);
  await store.cancelSale(newSale.id, { note: 'Venda da equipe cancelada' });
  assert.equal((await store.portal(partnerAuth)).finance.availableCents, 400);
  assert.equal((await get<AdminSalesPage>(teamSales)).teamMarginTotalCents, 400);
  assert.equal((await get<AdminSalesPage>(`${teamSales}?status=rejected`)).teamMarginTotalCents, 0);
  await store.saveProfile(partnerAuth, { name: 'Parceiro da equipe', email: '', phone: '', pixType: 'email', pixKey: 'partner@example.test', pixOwner: 'Parceiro da equipe' });
  await assert.rejects(store.recordManualPayout({ attendantId: partner.id, amount: '5', note: 'Acima da margem' }, 'team-payout-too-high'), /saldo disponível/);
  await store.recordManualPayout({ attendantId: partner.id, amount: '4', note: 'Repasse da margem' }, 'team-payout-earned');
  await store.refundSale(oldSale.id, { amount: '50', note: 'Estorno restante' });
  assert.equal((await store.portal(partnerAuth)).finance.availableCents, -400);

  const recovered = await PortalStore.open(':memory:');
  try {
    await restoreArchive(await createArchive(store), recovered);
    assert.deepEqual(await recovered.partnerTeam({ id: partner.id }), [{ ...updated, tariff: { feeBps: 1800, fixedFeeCents: 400 } }]);
    assert.equal((await recovered.portal(partnerAuth)).finance.availableCents, -400);
    assert.equal((await recovered.authenticate(first.token)).id, first.member.id);
  } finally {
    recovered.close();
  }

  const access = `${teamAdmin}/members/${memberId}/access`;
  const renew = `${teamAdmin}/members/${memberId}/token`;
  assert.equal((await call(otherPartner.token, access, { active: false }, 'PATCH')).status, 404);
  assert.equal((await call(otherPartner.token, renew, {})).status, 404);
  assert.equal((await call(partner.token, access, { active: false }, 'PATCH')).status, 200);
  assert.equal((await call(first.token, '/api/portal')).status, 401);
  assert.equal((await get<PartnerAdminDashboard>(teamDashboard)).attendants[0].active, false);
  assert.equal((await call(partner.token, access, { active: true }, 'PATCH')).status, 200);
  const renewed = await (await call(partner.token, renew, {})).json();
  assert.equal(renewed.attendantId, memberId);
  assert.equal((await call(first.token, '/api/portal')).status, 401);
  assert.equal((await get<Portal>('/api/portal', renewed.token)).profile.id, memberId);
  await store.setAttendantActive(memberId, { active: false });
  assert.equal((await call(partner.token, access, { active: false }, 'PATCH')).status, 200);
  assert.equal((await call(partner.token, access, { active: true }, 'PATCH')).status, 403);

  await store.setAttendantActive(partner.id, { active: false });
  assert.equal((await call(partner.token, path)).status, 401);
  assert.equal((await call(partner.token, teamDashboard)).status, 401);
  assert.equal((await store.adminDashboard()).attendants.find(row => row.id === partner.id)?.canDelete, false);
  await assert.rejects(store.deleteRevokedAccount(partner.id), /atendentes vinculados/);
});

for (const driver of ['sqlite', 'libsql'] as const) test(`${driver}: PIX e baixa de repasse ficam limitados à equipe e debitam o valor exato uma vez`, async t => {
  const store = await (driver === 'sqlite' ? PortalStore.open(':memory:') : PortalStore.open(libsqlDatabase(createClient({ url: 'file::memory:', intMode: 'number' }))));
  const server = createPortalServer(store, { adminKey: key });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const partner = await store.createPartner('Parceiro repasses');
  const other = await store.createPartner('Parceiro de outra equipe');
  const registered = await store.createPartnerTeamMember({ id: partner.id }, { name: 'Atendente PIX' }, 'fixture-team-pix-registration');
  const outside = await store.createPartnerTeamMember({ id: other.id }, { name: 'Atendente de outra equipe' }, 'fixture-outside-registration');
  const attendant = { id: registered.member.id };
  const memberToken = registered.token!;
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/partner/team/admin`;
  const pixPath = `/members/${attendant.id}/pix`;
  const headers = (credential = partner.token) => ({ Authorization: `Bearer ${credential}` });
  const getPix = (route = pixPath, credential = partner.token) => fetch(base + route, { headers: headers(credential) });
  const submit = (input: { attendantId: string; amount: string; note: string; destinationVersion: string }, requestKey: string, credential = partner.token) =>
    fetch(base + '/payouts', { method: 'POST', headers: { ...headers(credential), 'Content-Type': 'application/json', 'Idempotency-Key': requestKey }, body: JSON.stringify(input) });

  assert.equal(await (await getPix()).json(), null);
  assert.equal((await fetch(base + pixPath)).status, 401);
  assert.equal((await getPix(pixPath, memberToken)).status, 403);
  assert.equal((await getPix(pixPath, other.token)).status, 404);
  assert.equal((await getPix(`/members/${outside.member.id}/pix`)).status, 404);
  const savePix = (pixKey: string) => store.saveProfile(attendant, { name: registered.member.name, email: '', phone: '', pixType: 'email', pixKey, pixOwner: 'Titular de teste' });
  await savePix('old-team-pix@example.test');
  const firstResponse = await getPix();
  assert.equal(firstResponse.headers.get('cache-control'), 'no-store');
  const first = await firstResponse.json();
  assert.deepEqual({ pixKey: first.pixKey, pixType: first.pixType, pixOwner: first.pixOwner },
    { pixKey: 'old-team-pix@example.test', pixType: 'email', pixOwner: 'Titular de teste' });

  await store.recordCheckoutSale({ orderId: randomUUID(), accountId: attendant.id, amountCents: 10000, provider: 'beehive', date: today, time: '12:00', receipt });
  const original = (await store.portal(attendant, 'all')).finance.availableCents;
  assert.equal(original, 4150);
  await savePix('new-team-pix@example.test');
  const current = await (await getPix()).json();
  assert.notEqual(current.version, first.version);
  const payout = { attendantId: attendant.id, amount: '20', note: 'PIX confirmado no banco', destinationVersion: current.version };
  assert.equal((await submit({ ...payout, destinationVersion: first.version }, 'fixture-stale-pix-rejected')).status, 409);
  assert.equal((await submit({ ...payout, attendantId: outside.member.id }, 'fixture-foreign-pix-rejected')).status, 404);
  assert.equal((await submit(payout, 'fixture-other-partner-rejected', other.token)).status, 404);
  assert.equal((await submit(payout, 'fixture-attendant-pix-rejected', memberToken)).status, 403);
  assert.equal((await submit({ ...payout, amount: '42' }, 'fixture-balance-rejected')).status, 400);
  assert.equal((await store.portal(attendant, 'all')).finance.availableCents, original);

  const requestKey = 'fixture-team-pix-confirmation';
  const responses = await Promise.all([submit(payout, requestKey), submit(payout, requestKey)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(results[0].id, results[1].id);
  assert.equal((await submit({ ...payout, amount: '10' }, requestKey)).status, 409);
  assert.equal((await submit({ ...payout, amount: '22' }, 'fixture-concurrent-balance')).status, 400);
  const portal = await store.portal(attendant, 'all');
  assert.equal(portal.finance.availableCents, 2150);
  assert.equal(portal.finance.paidPayoutNetCents, 2000);
  const [payment] = (await store.adminDashboard()).payouts;
  assert.equal(payment.status, 'paid');
  assert.equal(payment.pixKey, current.pixKey);
  assert.equal(payment.withdrawalFeeCents, 0);
  assert.equal(payment.gatewayFeeCents, 0);
  assert.equal((await store.sql.prepare("SELECT actor_id FROM audit_events WHERE action = 'payout.paid' AND target_id = ?").get(payment.id))?.actor_id, partner.id);
  const team = await (await fetch(base + '/dashboard', { headers: headers() })).json() as PartnerAdminDashboard;
  assert.equal(team.payouts[0].teamNote, payout.note);
  assert.ok(!JSON.stringify(team).includes(current.pixKey));
  assert.equal((await submit({ ...payout, amount: '0,01' }, 'fixture-one-cent-direct-repasse')).status, 201);
  assert.equal((await store.portal(attendant, 'all')).finance.availableCents, 2149);
  const competing = await Promise.all([
    submit({ ...payout, amount: '12,50' }, 'fixture-competition-first'),
    submit({ ...payout, amount: '12,50' }, 'fixture-competition-second'),
  ]);
  assert.deepEqual(competing.map(response => response.status).sort(), [201, 400]);
  assert.equal((await store.portal(attendant, 'all')).finance.availableCents, 899);
  await savePix('changed-again@example.test');
  assert.equal((await submit(payout, requestKey)).status, 200);
  assert.equal((await store.portal(attendant, 'all')).finance.availableCents, 899);
  await store.setAttendantActive(partner.id, { active: false });
  assert.equal((await getPix()).status, 401);
  assert.equal((await submit(payout, requestKey)).status, 401);
});
