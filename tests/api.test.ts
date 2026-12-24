import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PortalStore } from '../server/store.ts';
import { readFinancialReport } from '../server/admin-controls.ts';
import { createPortalServer } from '../server/http.ts';
import type { GatewayConfigSnapshot } from '../server/gateway-sync.ts';
import { businessToday } from '../src/domain.ts';
import { attendantCheckoutUrl } from '../src/checkout-link.ts';
import { loadAdminKey } from '../server/admin-key.ts';
import webpush from 'web-push';
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { PushService, loadPushKeys } from '../server/push.ts';
import { exclusiveCheckoutId, PARTNER_GATEWAY_SEED } from '../server/partner-checkouts.ts';
import { pdfReceiptBytes } from './pdf-fixture.ts';
import type { CheckoutSaleVerifier, VerifiedCheckoutSale } from '../server/checkout-sales.ts';
import { verifyCheckoutSale } from '../server/checkout-sales.ts';
import { GatewayWithdrawals } from '../server/gateway-withdrawals.ts';

const tokenA = 'fixture_attendant_a_012345678901234567890';
const tokenB = 'fixture_attendant_b_012345678901234567890';
const adminKey = 'fixture_admin_012345678901234567890123456789';
const beehiveBridgeToken = 'fixture_checkout_beehive_0123456789012345';
const image = { name: 'comprovante.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=' };
const batch = () => ({ date: businessToday(), sales: [{ amount: '300,00', checkoutId: 'main', time: '12:30', note: 'Venda de teste', receipt: { ...image } }] });
// Only historical-reservation regression scenarios use this seed helper. The public
// attendant endpoint is retired; current payments are tested through the admin API.
async function legacyRequest(store: PortalStore, token: string, input: unknown) {
  try { return new Response(JSON.stringify(await store.requestPayout(await store.authenticate(token), input)), { status: 201 }); }
  catch (error) { return new Response(JSON.stringify({ error: (error as Error).message }), { status: (error as { status?: number }).status ?? 500 }); }
}
async function fixture(t: TestContext, { defaultCheckoutRates = false, approveSales = true, verifyCheckoutSale, withdrawalTransport }: { defaultCheckoutRates?: boolean; approveSales?: boolean; verifyCheckoutSale?: CheckoutSaleVerifier; withdrawalTransport?: typeof fetch } = {}) {
  const store = await PortalStore.open(':memory:');
  // General authorization and payout scenarios use an explicit fee-free checkout.
  if (!defaultCheckoutRates) (await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null }));
  const a = (await store.createAttendant('Ana Teste', 1000, tokenA)), b = (await store.createAttendant('Bruno Teste', 1000, tokenB));
  const deliveries: { endpoint: string; payload: string }[] = [];
  const push = new PushService(store, webpush.generateVAPIDKeys(), async (subscription, payload, options) => {
    const request = webpush.generateRequestDetails(subscription, String(payload), options);
    assert.equal(request.method, 'POST'); assert.ok(request.body instanceof Buffer); assert.equal(request.body.includes(Buffer.from(String(payload))), false);
    deliveries.push({ endpoint: subscription.endpoint, payload: String(payload).replace('Lucro Certo Pay', 'Lucro Certo') });
    return { statusCode: 201, body: '', headers: {} };
  });
  const gatewayWithdrawals = withdrawalTransport && new GatewayWithdrawals(store.sql, {
    CHECKOUT_BEEHIVE_TOKEN: beehiveBridgeToken,
  }, withdrawalTransport);
  const server = createPortalServer(store, { allowedOrigins: ['https://portal.example'], adminKey, push, verifyCheckoutSale, gatewayWithdrawals, manualSalesEnabled: true });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>(resolve => { server.close(() => { store.close(); resolve(); }); server.closeAllConnections(); }));
  const call = (path: string, token = tokenA, init: RequestInit = {}) => fetch(base + path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers } });
  const submit = async (payload: unknown = batch(), key = 'fixture_request_key_01', token = tokenA) => {
    const response = await call('/api/sales', token, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(payload) });
    if (response.ok && approveSales) for (const sale of (await store.sales((await store.authenticate(token))))) if (sale.status === 'pending') (await store.reviewSale(sale.id, { status: 'approved', note: 'Aprovação explícita do cenário de teste.' }));
    return response;
  };
  return { store, a, b, call, submit, push, deliveries };
}
test('saque Beehive exige acesso administrativo, confirma a tarifa e concilia um envio incerto sem duplicar', async t => {
  const document = '12345678901';
  const account = { id: 38, bankCode: '260', agencyNumber: '0001', accountNumber: '12345678', accountDigit: '9', type: 'conta_corrente', legalName: 'Empresa de teste', documentNumber: document, documentType: 'cpf', isActive: true };
  const permissions = { transferEnabled: true, transferWithSecretEnabled: false, transferPriceCents: 999, transferPricePercent: 0, maxTransferAmount: 50000 };
  let submitted: { amount: number; externalRef: string; bankAccount: unknown } | undefined;
  let sends = 0;
  let revision = 'a'.repeat(64);
  let rotateBeforeTransfer = false;
  let savedPair;
  const newPair = { publicKey: 'pk_fixture_public', secretKey: 'sk_fixture_secret' };
  const transport: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'https://pagamento.bravuspix.shop/api/integrations/omega-beehive');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + beehiveBridgeToken);
    const body = JSON.parse(String(init?.body));
    if (body.action === 'save') {
      if (body.secretKey !== newPair.secretKey)
        return Response.json({ code: 'BEEHIVE_KEY_REJECTED', error: 'A Beehive recusou a chave secreta.' }, { status: 422 });
      savedPair = { publicKey: body.publicKey, secretKey: body.secretKey };
      revision = 'c'.repeat(64);
      return Response.json({ configured: true });
    }
    if (body.action === 'account') return Response.json({
      revision,
      company: { id: 1, defaultRecipient: { id: 2, document: { number: document } }, permissions },
      balance: { recipientId: 2, amount: 30000 },
      banks: [account, { ...account, id: 39, documentNumber: '11111111111' }],
    });
    if (body.action === 'transfer') {
      if (rotateBeforeTransfer) {
        revision = 'b'.repeat(64);
        rotateBeforeTransfer = false;
      }
      if (body.revision !== revision) return Response.json({ code: 'BEEHIVE_ROTATED' }, { status: 409 });
      sends++;
      submitted = body.transfer;
      throw new TypeError('simulated connection loss after sending');
    }
    if (body.action === 'transferStatus' && body.id === '621' && submitted)
      return Response.json({ id: 621, status: 'success', amount: submitted.amount, externalRef: submitted.externalRef, fee: 1000 });
    return Response.json({ error: 'Unknown transfer' }, { status: 404 });
  };
  const { call, store } = await fixture(t, { withdrawalTransport: transport });
  const base = '/api/admin/gateway-withdrawals';
  const post = (path: string, body?: unknown) => call(path, adminKey, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
  const proposal = { provider: 'beehive', bankId: '38', amount: '100,25' };
  assert.equal((await call(base)).status, 401);
  assert.equal((await call(base, '', { method: 'POST', body: JSON.stringify(proposal) })).status, 401);
  const before = await (await call(base, adminKey)).json();
  assert.equal(before.accounts.beehive.available, false);
  assert.equal(before.accounts.beehive.balanceCents, 30000);
  assert.deepEqual(before.accounts.beehive.banks.map((bank: { id: string }) => bank.id), ['38']);
  assert.doesNotMatch(JSON.stringify(before), /12345678|12345678901|fixture-secret/);
  assert.equal((await post(base, proposal)).status, 409);
  permissions.transferWithSecretEnabled = true;
  assert.equal((await post(base, { ...proposal, bankId: '39' })).status, 409);
  assert.equal((await post(base, { ...proposal, amount: '298,00' })).status, 400);
  const quote = await post(base, proposal);
  assert.equal(quote.status, 201);
  let item = await quote.json();
  assert.equal(item.amountCents, 10025);
  assert.equal(item.feeCents, 999);
  assert.equal(sends, 0);
  let confirmPath = `${base}/${item.id}/confirm`;
  permissions.transferPriceCents = 1000;
  assert.equal((await post(confirmPath)).status, 409);
  permissions.transferPriceCents = 999;
  assert.equal(sends, 0);
  rotateBeforeTransfer = true;
  assert.equal((await post(confirmPath)).status, 409);
  assert.equal(sends, 0);
  assert.equal((await store.sql.prepare('SELECT status FROM gateway_withdrawals WHERE id=?').get(item.id))?.status, 'draft');
  item = await (await post(base, proposal)).json();
  confirmPath = `${base}/${item.id}/confirm`;
  const results = await Promise.all([post(confirmPath), post(confirmPath)]);
  assert.ok(results.every(response => response.status === 200));
  assert.equal(sends, 1);
  assert.equal(submitted?.externalRef, item.id);
  assert.deepEqual(submitted?.bankAccount, {
    bankCode: '260', agencyNumber: '0001', accountNumber: '12345678', accountDigit: '9', type: 'conta_corrente', legalName: 'Empresa de teste', documentNumber: document, documentType: 'cpf',
  });
  assert.equal((await (await post(confirmPath)).json()).status, 'unknown');
  const duplicate = await (await post(base, proposal)).json();
  assert.equal((await post(`${base}/${duplicate.id}/confirm`)).status, 409);
  const reconciled = await (await post(`${base}/${item.id}/refresh`, { providerId: '621' })).json();
  assert.equal(reconciled.status, 'paid');
  assert.equal(reconciled.providerId, '621');
  assert.equal(reconciled.feeCents, 1000);
  assert.equal(sends, 1);
  assert.equal(Number((await store.sql.prepare('SELECT COUNT(*) AS count FROM payouts').get())?.count), 0);
  const saveKeys = (payload: typeof newPair, token = adminKey) =>
    call(`${base}/beehive-credentials`, token, { method: 'POST', body: JSON.stringify(payload) });
  assert.equal((await saveKeys(newPair, tokenA)).status, 401);
  const refused = await saveKeys({ ...newPair, secretKey: 'sk_fixture_invalid' });
  assert.equal(refused.status, 422);
  assert.deepEqual(await refused.json(), { code: 'BEEHIVE_KEY_REJECTED', error: 'A Beehive recusou a chave secreta.' });
  assert.equal(savedPair, undefined);
  assert.deepEqual(await (await saveKeys(newPair)).json(), { configured: true });
  assert.deepEqual(savedPair, newPair);
  assert.equal((await saveKeys({ ...newPair, secretKey: 'sk_fixture_invalid' })).status, 422);
  assert.deepEqual(savedPair, newPair);
  const updated = await (await call(base, adminKey)).json();
  assert.equal(updated.accounts.beehive.balanceCents, 30000);
  assert.equal(updated.accounts.beehive.available, true);
  assert.doesNotMatch(JSON.stringify(updated), /pk_fixture_public|sk_fixture_secret/);
});
async function reconciliationFixture(t: TestContext) {
  const date = '2025-01-10';
  const actions: string[] = [];
  const records = new Map<string, Record<string, unknown>>();
  const transport: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    actions.push(body.action);
    assert.equal(String(url), 'https://pagamento.bravuspix.shop/api/integrations/omega-beehive');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + beehiveBridgeToken);
    if (body.action === 'account') return Response.json({
      revision: 'a'.repeat(64),
      company: { id: 1, defaultRecipient: { id: 2, document: { number: '12345678901' } },
        permissions: { transferEnabled: true, transferWithSecretEnabled: false, transferPriceCents: 999, transferPricePercent: 0, maxTransferAmount: 50000 } },
      balance: { recipientId: 2, amount: 0 }, banks: [],
    });
    assert.equal(body.action, 'transferStatus');
    const record = records.get(body.id);
    if (!record) return Response.json({ error: 'Unknown transfer' }, { status: 404 });
    return Response.json({ id: Number(body.id), recipientId: 2, createdAt: '2025-01-11T02:59:59Z', externalRef: null,
      amount: 10000, fee: 125, status: 'success', ...record });
  };
  const { call, store } = await fixture(t, { withdrawalTransport: transport });
  const post = (body: unknown, key = adminKey) => call('/api/admin/gateway-withdrawals/reconcile', key,
    { method: 'POST', body: JSON.stringify(body) });
  const reconcile = async (providerId: string, debitCents = 10125) => {
    const response = await post({ providerId, date, debitCents });
    assert.equal(response.status, 200);
    return response.json();
  };
  t.after(() => assert.ok(actions.every(action => ['account', 'transferStatus'].includes(action))));
  return { store, records, actions, post, reconcile, date };
}

test('conciliação da Beehive exige administrador e só contabiliza uma vez a tarifa histórica confirmada', async t => {
  const { store, records, actions, post, reconcile, date } = await reconciliationFixture(t);
  const input = { providerId: '621', debitCents: 10125, date };
  assert.equal((await post(input, tokenA)).status, 401);
  assert.equal((await post(input, '')).status, 401);
  for (const invalid of [{ providerId: 'abc' }, { debitCents: -5 }, { debitCents: 1.2 }, { date: '2025-02-30' }]) {
    assert.equal((await post({ ...input, ...invalid })).status, 400);
  }
  assert.deepEqual(actions, []);
  records.set('621', {});
  records.set('622', { status: 'transferred', fee: 200 });
  assert.equal((await reconcile('621')).outcome, 'imported');
  assert.equal((await reconcile('621')).outcome, 'existing');
  assert.equal((await reconcile('622', 10000)).outcome, 'imported');
  const report = await readFinancialReport(store, date, date);
  assert.deepEqual(report.gatewayWithdrawals, { count: 2, amountCents: 20000, feeCents: 325, missingFees: 0 });
  assert.equal(report.totals.businessProfitCents, -325);
  assert.equal(report.totals.cashMovementCents, -325);
  assert.equal(report.totals.paidPayoutCents, 0);
  assert.equal((await readFinancialReport(store, '2025-01-11', '2025-01-11')).gatewayWithdrawals?.count, 0);
});

test('conciliação da Beehive não registra tarifas ausentes, estados incertos ou transferências divergentes', async t => {
  const { store, records, reconcile } = await reconciliationFixture(t);
  assert.equal((await reconcile('620')).outcome, 'notFound');
  const cases: [Record<string, unknown>, string][] = [
    [{ status: 'pending' }, 'pending'],
    [{ status: 'bank_processing' }, 'pending'],
    [{ status: 'failed' }, 'failed'],
    [{ fee: undefined }, 'missingFee'],
    [{ recipientId: 9 }, 'unverified'],
    [{ id: 900 }, 'unverified'],
    [{ createdAt: '2025-01-11T03:00:00Z' }, 'unverified'],
    [{ amount: 9999 }, 'unverified'],
  ];
  for (const [index, [record, outcome]] of cases.entries()) {
    const id = String(621 + index);
    records.set(id, record);
    assert.equal((await reconcile(id)).outcome, outcome, JSON.stringify(record));
  }
  assert.equal(Number((await store.sql.prepare('SELECT COUNT(*) AS count FROM gateway_withdrawals').get())?.count), 0);
});

test('checkout individual identifica atendentes e parceiros ativos sem expor o acesso privado', async t => {
  const { store, a, b, call } = await fixture(t);
  const partner = await store.createPartner('Parceiro Teste');
  const anotherPartner = await store.createPartner('Outro Parceiro Teste');
  const lookup = (id: string) => call(`/api/public/checkout-attendants/${id}`, '');
  assert.equal(attendantCheckoutUrl(a.id, 'attendant'), `https://pagamento.bravuspix.shop/a/${a.id}`);
  assert.notEqual(attendantCheckoutUrl(a.id, 'attendant'), attendantCheckoutUrl(b.id, 'attendant'));
assert.equal(attendantCheckoutUrl(partner.id, 'partner'), `https://raizbruta.shop/a/${partner.id}`);
assert.equal(attendantCheckoutUrl(anotherPartner.id, 'partner'), `https://raizbruta.shop/a/${anotherPartner.id}`);
  assert.notEqual(attendantCheckoutUrl(partner.id, 'partner'), attendantCheckoutUrl(anotherPartner.id, 'partner'));
  const first = await lookup(a.id);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await first.json(), { name: 'Ana Teste', kind: 'attendant', checkoutDomain: 'bravus', gatewayProvider: null });
  assert.deepEqual(await (await lookup(b.id)).json(), { name: 'Bruno Teste', kind: 'attendant', checkoutDomain: 'bravus', gatewayProvider: null });
  assert.deepEqual(await (await lookup(partner.id)).json(), { name: 'Parceiro Teste', kind: 'partner', checkoutDomain: 'raizbruta', gatewayProvider: null });
  assert.equal((await call(`/api/admin/attendants/${a.id}/routing`, adminKey, { method: 'PATCH', body: JSON.stringify({ checkoutDomain: 'invalid', gatewayProvider: 'unknown' }) })).status, 400);
  assert.equal((await call(`/api/admin/attendants/${a.id}/routing`, adminKey, { method: 'PATCH', body: JSON.stringify({ checkoutDomain: 'biotwo', gatewayProvider: 'poseidon' }) })).status, 200);
  assert.deepEqual(await (await lookup(a.id)).json(), { name: 'Ana Teste', kind: 'attendant', checkoutDomain: 'biotwo', gatewayProvider: 'poseidon' });
  const beehive = await call(`/api/admin/attendants/${a.id}/routing`, adminKey, { method: 'PATCH', body: JSON.stringify({ checkoutDomain: 'biotwo', gatewayProvider: 'beehive' }) });
  assert.equal(beehive.status, 200);
  assert.deepEqual(await beehive.json(), { saved: true, checkoutDomain: 'biotwo', gatewayProvider: 'beehive' });
  assert.deepEqual(await (await lookup(a.id)).json(), { name: 'Ana Teste', kind: 'attendant', checkoutDomain: 'biotwo', gatewayProvider: 'beehive' });
  assert.equal(attendantCheckoutUrl(a.id, 'attendant', 'biotwo'), `https://biotwoconfeccoes.online/a/${a.id}`);
  const dashboard = await (await call('/api/admin/dashboard', adminKey)).json();
  assert.equal(dashboard.attendants.find((item: { id: string }) => item.id === a.id).checkoutDomain, 'biotwo');
  assert.equal(dashboard.attendants.find((item: { id: string }) => item.id === a.id).gatewayProvider, 'beehive');
  assert.equal(Number((await store.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'attendant.routing_updated' AND target_id = ?").get(a.id))!.count), 2);
  await store.rotateToken(a.id);
  assert.deepEqual(await (await lookup(a.id)).json(), { name: 'Ana Teste', kind: 'attendant', checkoutDomain: 'biotwo', gatewayProvider: 'beehive' });
  await store.setAttendantActive(a.id, { active: false });
  await store.setAttendantActive(partner.id, { active: false });
  for (const id of [a.id, partner.id, '11111111-2222-4333-8444-555555555555', 'invalid-id', tokenA, '']) {
    assert.equal((await lookup(id)).status, 404);
  }
});
test('checkout confirmado é aprovado uma única vez para a conta verificada e com transação atômica', async t => {
  const proof = 'a'.repeat(64), confirmed = new Map<string, VerifiedCheckoutSale>();
  const { store, a, b, call } = await fixture(t, { verifyCheckoutSale: async claim => claim.proof === proof ? confirmed.get(claim.orderId) ?? null : null });
  const partner = await store.createPartner('Parceiro de checkout');
  const receipt = { name: 'comprovante.pdf', mime: 'application/pdf', base64: pdfReceiptBytes().toString('base64') };
  const register = (accountId: string, provider: string, amountCents: number) => {
    const sale = { orderId: randomUUID(), accountId, amountCents, provider, date: businessToday(), time: '10:23', receipt };
    confirmed.set(sale.orderId, sale);
    return sale.orderId;
  };
  const submit = (orderId: string, extra = {}, suppliedProof = proof, credential = '') => call('/api/integrations/checkout-sales', credential, { method: 'POST', body: JSON.stringify({ orderId, proof: suppliedProof, ...extra }) });

  const orderId = register(a.id, 'buckpay', 350_000);
  assert.equal((await submit(orderId, { accountId: b.id, amountCents: 1000 })).status, 400);
  assert.equal((await submit(orderId, {}, 'b'.repeat(64))).status, 404);
  assert.equal((await submit(randomUUID())).status, 404);
  assert.equal((await call('/api/cron/checkout-sales', '')).status, 401);
  const attempts = await Promise.all([submit(orderId), submit(orderId)]);
  assert.deepEqual(attempts.map(response => response.status), [200, 200]);
  const outcomes = await Promise.all(attempts.map(response => response.json()));
  assert.deepEqual(outcomes.map(result => result.duplicate).sort(), [false, true]);
  assert.ok(outcomes.every(result => result.processed && result.saleId === outcomes[0].saleId));
  const attendantSale = (await store.sales({ id: a.id }))[0];
  assert.equal(attendantSale.status, 'approved');
  assert.match(attendantSale.reviewNote, /automaticamente/);
  assert.ok(attendantSale.reviewedAt);
  assert.equal(attendantSale.checkoutId, 'buckpay');
  assert.equal(attendantSale.amountCents, 350_000);
  assert.equal(attendantSale.feeCents, 24_634);
  assert.equal((await store.sales({ id: b.id })).length, 0);
  assert.deepEqual(Buffer.from((await store.receipt({ id: a.id }, attendantSale.receiptId)).bytes), pdfReceiptBytes());

  const today = businessToday(), accountlessOrder = randomUUID();
  confirmed.set(accountlessOrder, { orderId: accountlessOrder, amountCents: 12_500, provider: 'poseidon', date: today, time: '11:15', receipt });
  assert.equal((await submit(accountlessOrder)).status, 401);
  assert.equal((await submit(accountlessOrder, {}, proof, tokenB)).status, 200);
  const legacyOrder = randomUUID();
  await store.recordSales({ id: b.id }, { date: today, sales: [{ amount: '75', checkoutId: 'main', time: '10:23', note: 'Pedido ' + legacyOrder, receipt }] }, legacyOrder);
  confirmed.set(legacyOrder, { orderId: legacyOrder, amountCents: 7500, provider: 'poseidon', date: today, time: '10:23', receipt });
  const recovered = await submit(legacyOrder, {}, proof, tokenB);
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).duplicate, true);
  const recoveredSale = (await store.sales({ id: b.id })).find(sale => sale.amountCents === 7500)!;
  assert.equal(recoveredSale.status, 'approved');
  const closeout = await readFinancialReport(store, today, today, b.id);
  assert.equal(closeout.totals.count, 2);
  assert.equal(closeout.totals.grossCents, 20_000);

  const original = confirmed.get(orderId)!;
  confirmed.set(orderId, { ...original, accountId: b.id });
  assert.equal((await submit(orderId)).status, 409);
  confirmed.set(orderId, original);
  await store.cancelSale(attendantSale.id, { note: 'Pagamento estornado no cenário de teste.' });
  assert.equal((await (await submit(orderId)).json()).duplicate, true);
  assert.equal((await store.sales({ id: a.id }))[0].status, 'rejected');

  const partnerOrder = register(partner.id, 'beehive_card', 2_147_483_647);
  await store.setAttendantActive(partner.id, { active: false });
  assert.equal((await submit(partnerOrder)).status, 200);
  const partnerSale = (await store.sales({ id: partner.id }))[0];
  assert.equal(partnerSale.status, 'approved');
  assert.equal(partnerSale.checkoutId, 'partner');
  assert.equal(partnerSale.amountCents, 2_147_483_647);
  assert.equal(partnerSale.feeCents, 322_122_747);
  assert.equal(partnerSale.attendantFeeCents, 322_122_747);
  assert.equal((await submit(register(b.id, 'poseidon', 2_147_483_648))).status, 503);
  assert.equal((await submit(register(b.id, 'poseidon', 0))).status, 503);

  const beforeFailure = Object.fromEntries(await Promise.all(['batches', 'sales', 'receipts'].map(async table => [table, Number((await store.sql.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE attendant_id = ?`).get(b.id))?.count)])));
  const failureOrder = register(b.id, 'poseidon', 100_00);
  await store.sql.exec("CREATE TEMP TRIGGER fail_approval BEFORE INSERT ON audit_events WHEN NEW.action = 'sale.approved' BEGIN SELECT RAISE(ABORT, 'synthetic approval failure'); END;");
  assert.equal((await submit(failureOrder)).status, 500);
  for (const table of ['batches', 'sales', 'receipts']) {
    assert.equal(Number((await store.sql.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE attendant_id = ?`).get(b.id))?.count), beforeFailure[table]);
  }
  await store.sql.exec('DROP TRIGGER fail_approval');
  assert.equal((await submit(failureOrder)).status, 200);
  assert.equal((await store.sales({ id: b.id }))[0].status, 'approved');
  assert.equal((await submit(register(b.id, 'poseidon', 1))).status, 200);
  assert.ok((await store.sales({ id: b.id })).some(sale => sale.amountCents === 1 && sale.status === 'approved'));
});

test('vendas Beehive respeitam tarifas individuais e preservam o padrão sem configuração', async t => {
  const proof = 'a'.repeat(64), confirmed = new Map<string, VerifiedCheckoutSale>();
  const { store, a, b, call } = await fixture(t, { verifyCheckoutSale: async claim => confirmed.get(claim.orderId) ?? null });
  const partner = await store.createPartner('Parceiro com tarifa padrão');
  const partner12 = await store.createPartner('Parceiro com 12 por cento');
  const partner17 = await store.createPartner('Parceiro com 17 por cento');
  await store.adminSetRate(a.id, { fee: '11', fixedFee: '1,50' });
  await store.adminSetRate(partner12.id, { fee: '12', fixedFee: '2' });
  await store.adminSetRate(partner17.id, { fee: '17', fixedFee: '2' });
  await store.adminSetRate(b.id, { fee: '17', fixedFee: '2' });
  await store.adminSetRouting(partner.id, { checkoutDomain: 'raizbruta', gatewayProvider: 'beehive' });
  await store.adminSetRouting(a.id, { checkoutDomain: 'bravus', gatewayProvider: 'poseidon' });
  const date = businessToday(), time = '10:23';
  const receipt = { name: 'comprovante.pdf', mime: 'application/pdf', base64: pdfReceiptBytes().toString('base64') };
  const submit = (orderId: string) => call('/api/integrations/checkout-sales', '', { method: 'POST', body: JSON.stringify({ orderId, proof }) });
  let defaultPartnerOrder = '';
  for (const [accountId, provider, expectedFee, expectedShare] of [
    [partner.id, 'beehive', 1700, 1700],
    [partner12.id, 'beehive', 1400, 1400],
    [a.id, 'beehive', 1250, 625],
    [partner17.id, 'beehive', 1900, 1900],
    [b.id, 'beehive_card', 1900, 950],
    [partner.id, 'poseidon', 1400, 1400],
    [a.id, 'poseidon', 1250, 625],
  ] as const) {
    const orderId = randomUUID();
    confirmed.set(orderId, { orderId, accountId, amountCents: 10000, provider, date, time, receipt });
    const response = await submit(orderId);
    assert.equal(response.status, 200);
    const { saleId } = await response.json();
    const recorded = (await store.sales({ id: accountId })).find(sale => sale.id === saleId);
    assert.equal(recorded?.amountCents, 10000);
    assert.equal(recorded?.feeCents, expectedFee);
    assert.equal(recorded?.attendantFeeCents, expectedShare);
    if (accountId === partner.id && provider === 'beehive') defaultPartnerOrder = orderId;
  }
  await store.adminSetRate(partner.id, { fee: '17', fixedFee: '2' });
  const replay = await (await submit(defaultPartnerOrder)).json();
  assert.equal(replay.duplicate, true);
  assert.equal((await store.sales({ id: partner.id })).find(sale => sale.id === replay.saleId)?.feeCents, 1700);
});
test('checkout aprovado automaticamente notifica o admin uma vez e não repete no resgate', async t => {
  const proof = 'c'.repeat(64), confirmed = new Map<string, VerifiedCheckoutSale>();
  const { call, a, deliveries } = await fixture(t, { verifyCheckoutSale: async claim => claim.proof === proof ? confirmed.get(claim.orderId) ?? null : null });
  await call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify(pushFixtureSubscription('fixture-auto-admin')) });
  const orderId = randomUUID();
  confirmed.set(orderId, { orderId, accountId: a.id, amountCents: 49000, provider: 'poseidon', date: businessToday(), time: '14:10', receipt: { name: 'comprovante.pdf', mime: 'application/pdf', base64: pdfReceiptBytes().toString('base64') } });
  const submit = () => call('/api/integrations/checkout-sales', '', { method: 'POST', body: JSON.stringify({ orderId, proof }) });
  assert.equal((await submit()).status, 200);
  assert.equal(deliveries.length, 1);
  const alert = JSON.parse(deliveries[0].payload);
  assert.equal(alert.target, 'admin'); assert.equal(alert.title, 'Lucro Certo · Nova venda aprovada'); assert.match(alert.body, /^Você recebeu R\$\s490,00$/);
  assert.equal((await submit()).status, 200); assert.equal(deliveries.length, 1);
});
test('verificação em transição consulta as origens oficiais fixas e segue para a próxima após 404', async t => {
  const proof = 'b'.repeat(64), orderId = randomUUID();
  const payload: VerifiedCheckoutSale = { orderId, amountCents: 49000, provider: 'poseidon', date: businessToday(), time: '10:00', receipt: { name: 'comprovante.pdf', mime: 'application/pdf', base64: pdfReceiptBytes().toString('base64') } };
  const seen: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seen.push(new URL(url).hostname);
    return url.includes('pagamento.bravuspix.shop') ? Response.json({ error: 'Pagamento confirmado não encontrado.' }, { status: 404 }) : Response.json(payload);
  }) as unknown as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  assert.deepEqual(await verifyCheckoutSale({ orderId, proof }), payload);
  assert.deepEqual(seen, ['pagamento.bravuspix.shop', 'biotwoconfeccoes.online']);
});
test('verificação em transição só devolve ausência após 404 em todas as origens', async t => {
  const proof = 'c'.repeat(64), orderId = randomUUID();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async () => Response.json({ error: 'nao encontrado' }, { status: 404 })) as unknown as typeof fetch;
  assert.equal(await verifyCheckoutSale({ orderId, proof }), null);
  let attempt = 0;
  globalThis.fetch = (async () => {
    attempt++;
    return attempt === 2 ? Response.json({ error: 'temporariamente indisponível' }, { status: 503 }) : Response.json({ error: 'nao encontrado' }, { status: 404 });
  }) as unknown as typeof fetch;
  await assert.rejects(() => verifyCheckoutSale({ orderId, proof }), /consultar o pagamento/);
  attempt = 0;
  globalThis.fetch = (async () => {
    attempt++;
    return attempt === 2 ? Response.json({ error: 'limite excedido' }, { status: 429 }) : Response.json({ error: 'nao encontrado' }, { status: 404 });
  }) as unknown as typeof fetch;
  await assert.rejects(() => verifyCheckoutSale({ orderId, proof }), /consultar o pagamento/);
  globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await assert.rejects(() => verifyCheckoutSale({ orderId, proof }), /consultar o pagamento/);
});
test('venda de checkout notifica administrador e atendente uma vez e não repete no resgate', async t => {
  const proof = 'e'.repeat(64), confirmed = new Map<string, VerifiedCheckoutSale>();
  const { store, call, a, b, deliveries } = await fixture(t, { verifyCheckoutSale: async claim => claim.proof === proof ? confirmed.get(claim.orderId) ?? null : null });
  await call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify(pushFixtureSubscription('fixture-r13-admin')) });
  await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify(pushFixtureSubscription('fixture-r13-atendente')) });
  const register = (accountId: string) => {
    const saleOrderId = randomUUID();
    confirmed.set(saleOrderId, { orderId: saleOrderId, accountId, amountCents: 49000, provider: 'poseidon', date: businessToday(), time: '14:10', receipt: { name: 'comprovante.pdf', mime: 'application/pdf', base64: pdfReceiptBytes().toString('base64') } });
    return saleOrderId;
  };
  const submit = (saleOrderId: string) => call('/api/integrations/checkout-sales', '', { method: 'POST', body: JSON.stringify({ orderId: saleOrderId, proof }) });
  const parse = (item: { payload: string }) => JSON.parse(item.payload);
  const adminCount = () => deliveries.filter(item => parse(item).target === 'admin').length;
  const attendantCount = () => deliveries.filter(item => parse(item).target !== 'admin' && /Venda de R\$\s490,00/.test(String(parse(item).body))).length;
  const first = register(a.id);
  assert.equal((await submit(first)).status, 200);
  assert.equal(deliveries.length, 2); assert.equal(adminCount(), 1); assert.equal(attendantCount(), 1);
  assert.equal((await submit(first)).status, 200);
  assert.equal(deliveries.length, 2); assert.equal(adminCount(), 1); assert.equal(attendantCount(), 1);
  assert.equal((await submit(register(b.id))).status, 200);
  assert.equal(adminCount(), 2); assert.equal(attendantCount(), 1);
  await store.sql.prepare('UPDATE attendants SET active = 0 WHERE id = ?').run(b.id);
  assert.equal((await submit(register(b.id))).status, 200);
  assert.equal(adminCount(), 3); assert.equal(attendantCount(), 1);
});
test('token inválido não abre dados; dados e comprovantes são isolados por atendente', async t => {
  const { call, submit, store } = await fixture(t);
  assert.equal((await call('/api/portal', 'invalid_token_123456')).status, 401);
  assert.equal((await submit()).status, 200);
  const own = await (await call('/api/portal')).json();
  const other = await (await call('/api/portal', tokenB)).json();
  assert.equal(own.sales.length, 1); assert.equal(other.sales.length, 0);
  assert.equal(own.finance.availableCents, 3000); assert.equal(other.finance.availableCents, 0);
  assert.equal((await call('/api/receipts/' + own.sales[0].receiptId)).status, 200);
  assert.equal((await call('/api/receipts/' + own.sales[0].receiptId, tokenB)).status, 404);
  assert.equal(JSON.stringify(own).includes(tokenA), false);
});
test('envio repetido não duplica vendas e alterações no mesmo envio são rejeitadas', async t => {
  const { call, submit } = await fixture(t);
  assert.equal((await submit()).status, 200);
  const repeated = await (await submit()).json(); assert.equal(repeated.duplicate, true);
  const changed = batch(); changed.sales[0].amount = '400,00'; assert.equal((await submit(changed)).status, 409);
  assert.equal((await (await call('/api/portal')).json()).sales.length, 1);
});
test('sincronização aplica mínimo e teto da gateway ativa a todos os checkouts legados', async () => {
  const store = await PortalStore.open(':memory:');
  try {
    await store.adminSetCheckout('main', { name: 'Principal antigo', fee: '15', fixedFee: '1.99', minimum: '1' });
    await store.adminSetCheckout('pix', { name: 'PIX antigo', fee: '6.99', fixedFee: '1.69', minimum: '1' });
    const config: GatewayConfigSnapshot = {
      schema: 1,
      generatedAt: Date.now(),
      revision: 'fixture-sync-all-checkouts',
      active: { provider: 'poseidon', suspended: false, configured: true, excluded: false, cost: null, amountLimits: { pix: { minCents: 600, maxCents: 300000 }, credit_card: null } },
      providers: [],
      fallback: { enabled: false, autoSwitch: true, order: [], ticketRouting: { enabled: false, rules: [] } },
    };
    await store.setGatewayConfig(config);
    assert.ok((await store.checkouts()).every(checkout => checkout.minAmountCents === 600 && checkout.maxAmountCents === 300000));
  } finally { store.close(); }
});
test('gateway exclusivo restringe só o parceiro, rejeita outras opções na API e preserva a confirmação de envios anteriores', async t => {
  const { call, submit, store } = await fixture(t, { defaultCheckoutRates: true, approveSales: false });
  const token = 'fixture_restricted_partner_01234567890123456789';
  const partner = await store.createAttendant('Parceiro exclusivo', 5000, token), checkoutId = exclusiveCheckoutId(partner.id);
  const old = batch(); old.sales[0].amount = '100';
  assert.equal((await submit(old, 'fixture_before_restriction', token)).status, 200);
  await store.sql.prepare('INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(checkoutId, 'Gateway exclusivo', 1200, 0, 1, 300000);
  let portal = await (await call('/api/portal?period=all', token)).json();
  assert.equal(portal.checkouts.length, 1); assert.equal(portal.checkouts[0].id, checkoutId); assert.equal(portal.checkouts[0].feeBps, 1200); assert.equal(portal.checkouts[0].fixedFeeCents, 0);
  assert.deepEqual((await (await call('/api/portal', tokenB)).json()).checkouts.map((checkout: { id: string }) => checkout.id).sort(), ['buckpay', 'main', 'pix']);
  for (const id of ['main', 'pix', 'buckpay']) {
    const forbidden = batch(); forbidden.sales[0].checkoutId = id;
    assert.equal((await submit(forbidden, 'fixture_forbidden_' + id, token)).status, 400);
  }
  const input = batch(); input.sales = input.sales.map(row => ({ ...row, amount: '100', checkoutId, feeCents: 0, attendantFeeCents: 0 }));
  assert.equal((await submit(input, 'fixture_other_partner_forbidden', tokenB)).status, 400);
  const mixed = { ...input, sales: [...input.sales, { ...input.sales[0], checkoutId: 'pix' }] };
  assert.equal((await submit(mixed, 'fixture_exclusive_mixed', token)).status, 400);
  const retry = await submit(old, 'fixture_before_restriction', token); assert.equal(retry.status, 200); assert.equal((await retry.json()).duplicate, true);
  assert.equal((await submit(input, 'fixture_exclusive_allowed', token)).status, 200);
  portal = await (await call('/api/portal?period=all', token)).json(); assert.equal(portal.sales.length, 2);
  const sale = portal.sales.find((sale: { checkoutId: string }) => sale.checkoutId === checkoutId);
  assert.equal(sale.feeCents, 1200); assert.equal(sale.attendantFeeCents, 600);
  assert.equal(portal.sales.find((sale: { checkoutId: string }) => sale.checkoutId === 'main').feeCents, 1699);
  await store.reviewSale(sale.id, { status: 'approved', note: 'Conferida' });
  assert.equal((await (await call('/api/portal', token)).json()).finance.availableCents, 4400);
  const rotated = await store.rotateToken(partner.id);
  assert.equal((await call('/api/portal', token)).status, 401);
  assert.equal((await (await call('/api/portal', rotated.token)).json()).checkouts[0].id, checkoutId);
  const maximum = batch(); maximum.sales[0] = { ...maximum.sales[0], amount: '3000', checkoutId };
  assert.equal((await submit(maximum, 'fixture_exclusive_3000', rotated.token)).status, 200);
  const above = structuredClone(maximum); above.sales[0].amount = '3000.01';
  assert.equal((await submit(above, 'fixture_exclusive_above_3000', rotated.token)).status, 400);
  const ordinary = batch(); ordinary.sales[0].amount = '3000.01';
  assert.equal((await submit(ordinary, 'fixture_ordinary_above_3000', tokenB)).status, 400);
  portal = await (await call('/api/portal?period=all', rotated.token)).json();
  const largest = portal.sales.find((sale: { amountCents: number }) => sale.amountCents === 300000);
  assert.equal(largest.feeCents, 36000); assert.equal(largest.attendantFeeCents, 18000);
  assert.equal(portal.profile.commissionBps, 5000); assert.equal(portal.profile.accountKind, 'attendant');
});
test('migração do parceiro configura 12% uma vez, registra auditoria e conserva as outras contas e vendas antigas', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-exclusive-partner-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file);
    const partner = await store.createAttendant('Parceiro configurado', 5000, tokenA), other = await store.createAttendant('Outro parceiro', 5000, tokenB);
    const auth = { id: partner.id }, checkoutId = exclusiveCheckoutId(partner.id);
    await store.recordSales(auth, batch(), 'fixture_legacy_partner_sale');
    const previousSales = await store.sales(auth), globals = await store.checkoutsFor({ id: other.id });
    // Only a digest is used; the production access link is never a test credential.
    await store.sql.prepare('UPDATE attendants SET token_hash = ? WHERE id = ?').run(PARTNER_GATEWAY_SEED.tokenHash, partner.id);
    store.close(); store = undefined; store = await PortalStore.open(file);
    const checkouts = await store.checkoutsFor(auth);
    assert.equal(checkouts.length, 1); assert.equal(checkouts[0].id, checkoutId); assert.equal(checkouts[0].feeBps, 1200); assert.equal(checkouts[0].fixedFeeCents, 0); assert.equal(checkouts[0].maxAmountCents, 300000);
    assert.deepEqual(await store.checkoutsFor({ id: other.id }), globals); assert.deepEqual(await store.sales(auth), previousSales);
    assert.equal(Number((await store.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'checkout.updated' AND target_id = ?").get(checkoutId))!.count), 1);
    await assert.rejects(store.adminSetCheckout(checkoutId, { name: 'Gateway exclusivo', fee: '13', fixedFee: '0' }), /padrão de 12%/);
    store.close(); store = undefined; store = await PortalStore.open(file);
    assert.equal((await store.checkoutsFor(auth))[0].feeBps, 1200);
    assert.equal(Number((await store.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'checkout.updated' AND target_id = ?").get(checkoutId))!.count), 1);
    const renewed = await store.rotateToken(partner.id); store.close(); store = undefined; store = await PortalStore.open(file);
    assert.equal((await store.authenticate(renewed.token)).id, partner.id); assert.equal((await store.checkoutsFor(auth))[0].id, checkoutId);
    assert.deepEqual(await store.sales(auth), previousSales);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('gateway do parceiro já configurado com teto de R$ 1.000 migra para R$ 3.000 e regra de parceiro sem alterar o histórico', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-partner-limit-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file);
    const partner = await store.createAttendant('Parceiro existente', 5000, tokenA), other = await store.createAttendant('Outro atendente', 5000, tokenB);
    const auth = { id: partner.id }, checkoutId = exclusiveCheckoutId(partner.id);
    await store.recordSales(auth, batch(), 'fixture_before_limit_upgrade');
    const previousSales = await store.sales(auth), globals = await store.checkoutsFor({ id: other.id }), profile = await store.profile(auth);
    await store.sql.prepare('INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(checkoutId, 'Gateway exclusivo', 1000, 0, 1, 100000);
    await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(PARTNER_GATEWAY_SEED.migration);
    await store.sql.prepare('UPDATE attendants SET token_hash = ? WHERE id = ?').run(PARTNER_GATEWAY_SEED.tokenHash, partner.id);
    store.close(); store = undefined; store = await PortalStore.open(file);
    const checkout = (await store.checkoutsFor(auth))[0];
    assert.equal(checkout.maxAmountCents, 300000); assert.equal(checkout.feeBps, 1200); assert.equal(checkout.fixedFeeCents, 0);
    assert.deepEqual(await store.profile(auth), { ...profile, accountKind: 'partner', checkoutDomain: 'raizbruta', commissionBps: 10000 }); assert.deepEqual(await store.sales(auth), previousSales); assert.deepEqual(await store.checkoutsFor({ id: other.id }), globals);
    const auditCount = async () => Number((await store!.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'checkout.updated' AND target_id = ?").get(checkoutId))!.count);
    assert.equal(await auditCount(), 2);
    const renewed = await store.rotateToken(partner.id);
    store.close(); store = undefined; store = await PortalStore.open(file);
    assert.equal((await store.authenticate(renewed.token)).id, partner.id); assert.equal((await store.checkoutsFor(auth))[0].maxAmountCents, 300000); assert.equal(await auditCount(), 2);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('tarifa de 12% atualiza o gateway de 3 mil já existente sem recalcular vendas ou duplicar envios antigos', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-partner-fee-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file);
    const partner = await store.createAttendant('Parceiro existente', 5000, tokenA), other = await store.createAttendant('Outro atendente', 5000, tokenB);
    const auth = { id: partner.id }, checkoutId = exclusiveCheckoutId(partner.id), input = batch();
    input.sales[0] = { ...input.sales[0], amount: '100', checkoutId };
    await store.sql.prepare('INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(checkoutId, 'Gateway exclusivo', 1000, 0, 1, 300000);
    await store.recordSales(auth, input, 'fixture_private_before_fee_change');
    const oldSales = await store.sales(auth), globals = await store.checkoutsFor({ id: other.id });
    for (const migration of [PARTNER_GATEWAY_SEED.migration, PARTNER_GATEWAY_SEED.limitMigration]) await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(migration);
    await store.sql.prepare('UPDATE attendants SET token_hash = ? WHERE id = ?').run(PARTNER_GATEWAY_SEED.tokenHash, partner.id);
    store.close(); store = undefined; store = await PortalStore.open(file);
    const checkout = (await store.checkoutsFor(auth))[0];
    assert.equal(checkout.feeBps, 1200); assert.equal(checkout.fixedFeeCents, 0); assert.equal(checkout.maxAmountCents, 300000);
    assert.deepEqual(await store.sales(auth), oldSales); assert.deepEqual(await store.checkoutsFor({ id: other.id }), globals);
    assert.equal((await store.recordSales(auth, input, 'fixture_private_before_fee_change')).duplicate, true);
    await store.recordSales(auth, input, 'fixture_private_after_fee_change');
    const sales = await store.sales(auth), current = sales.find(sale => sale.id !== oldSales[0].id)!;
    assert.equal(sales.length, 2); assert.equal(oldSales[0].feeCents, 1000); assert.equal(current.feeCents, 1400); assert.equal(current.attendantFeeCents, 1400);
    store.close(); store = undefined; store = await PortalStore.open(file);
    assert.equal((await store.checkoutsFor(auth))[0].feeBps, 1200);
    assert.equal(Number((await store.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'checkout.updated' AND target_id = ?").get(checkoutId))!.count), 1);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('cadastro exclusivo já existente passa a receber R$ 86 em R$ 100, preservando snapshots, token e demais atendentes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-partner-settlement-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file);
    const partner = await store.createAttendant('Parceiro configurado', 5000, tokenA), other = await store.createAttendant('Outro atendente', 5000, tokenB);
    const auth = { id: partner.id }, checkoutId = exclusiveCheckoutId(partner.id), payload = batch();
    payload.sales[0] = { ...payload.sales[0], amount: '100', checkoutId };
    await store.sql.prepare('INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(checkoutId, 'Gateway exclusivo', 1200, 0, 1, 300000);
    await store.recordSales(auth, payload, 'fixture_before_settlement_change');
    const old = (await store.sales(auth))[0]; await store.reviewSale(old.id, { status: 'approved', note: '' });
    const oldSales = await store.sales(auth), otherProfile = await store.profile({ id: other.id });
    for (const migration of [PARTNER_GATEWAY_SEED.migration, PARTNER_GATEWAY_SEED.limitMigration, PARTNER_GATEWAY_SEED.feeMigration]) await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(migration);
    await store.sql.prepare('UPDATE attendants SET token_hash = ? WHERE id = ?').run(PARTNER_GATEWAY_SEED.tokenHash, partner.id);
    store.close(); store = undefined; store = await PortalStore.open(file);
    const profile = await store.profile(auth), portal = await store.portal(auth);
    assert.equal(profile.accountKind, 'partner'); assert.equal(profile.commissionBps, 10000); assert.equal(portal.checkouts.length, 1); assert.equal(portal.checkouts[0].feeBps, 1200); assert.equal(portal.checkouts[0].maxAmountCents, 300000);
    assert.deepEqual(await store.sales(auth), oldSales); assert.deepEqual(await store.profile({ id: other.id }), otherProfile);
    assert.equal((await store.recordSales(auth, payload, 'fixture_before_settlement_change')).duplicate, true);
    await store.recordSales(auth, payload, 'fixture_after_settlement_change');
    const current = (await store.sales(auth)).find(sale => sale.id !== old.id)!;
    assert.equal(current.feeCents, 1400); assert.equal(current.attendantFeeCents, 1400); assert.equal(current.commissionBps, 10000);
    await store.reviewSale(current.id, { status: 'approved', note: '' });
    assert.equal((await store.portal(auth)).finance.commissionCents, 13000);
    await store.savePartnerAds(auth, { date: businessToday(), ads: '50' });
    assert.equal((await store.portal(auth)).finance.availableCents, 13000);
    const renewed = await store.rotateToken(partner.id); store.close(); store = undefined; store = await PortalStore.open(file);
    assert.equal((await store.authenticate(renewed.token)).id, partner.id); assert.equal((await store.profile(auth)).accountKind, 'partner');
    assert.equal(Number((await store.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'attendant.rule_updated' AND target_id = ?").get(partner.id))!.count), 1);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('parceiro com gateway exclusivo mantém sua regra de recebimento e não expõe a opção a outros parceiros', async t => {
  const { call, submit, store } = await fixture(t, { defaultCheckoutRates: true, approveSales: false });
  const token = 'fixture_exclusive_partner_kind_01234567890123456789';
  const partner = await store.createPartner('Parceiro com gateway próprio', token), checkoutId = exclusiveCheckoutId(partner.id);
  const otherToken = 'fixture_other_partner_kind_01234567890123456789';
  await store.createPartner('Outro parceiro', otherToken);
  await store.sql.prepare('INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(checkoutId, 'Gateway exclusivo', 1200, 0, 1, 100000);
  const portal = await (await call('/api/portal', token)).json();
  assert.equal(portal.profile.accountKind, 'partner'); assert.equal(portal.checkouts.length, 1); assert.equal(portal.checkouts[0].id, checkoutId); assert.equal(portal.checkouts[0].feeBps, 1200);
  assert.deepEqual((await (await call('/api/portal', otherToken)).json()).checkouts.map((checkout: { id: string }) => checkout.id).sort(), ['partner']);
  assert.equal((await submit(batch(), 'fixture_partner_main_denied', token)).status, 200);
  const input = batch(); input.sales[0].checkoutId = checkoutId; input.sales[0].amount = '100';
  assert.equal((await submit(input, 'fixture_partner_kind_exclusive', otherToken)).status, 200);
  assert.equal((await submit(input, 'fixture_partner_kind_exclusive', token)).status, 200);
  const sale = (await (await call('/api/portal', token)).json()).sales[0];
  assert.equal(sale.feeCents, 1400); assert.equal(sale.attendantFeeCents, 1400); assert.equal(sale.commissionBps, 10000);
  await store.reviewSale(sale.id, { status: 'approved', note: 'Conferida' });
  assert.equal((await (await call('/api/portal', token)).json()).finance.availableCents, 8600);
});
test('comprovante repetido alerta só o administrador, inclusive entre vendedores e situações diferentes', async t => {
  const { call, submit } = await fixture(t, { approveSales: false });
  assert.equal((await submit()).status, 200);
  const other = batch(); other.sales[0].amount = '150'; other.sales[0].receipt.name = 'outro-nome.png';
  assert.equal((await submit(other, 'fixture_duplicate_receipt_other', tokenB)).status, 200);
  const a = await (await call('/api/portal')).json(), b = await (await call('/api/portal', tokenB)).json();
  assert.equal(JSON.stringify(a).includes('receiptDuplicates'), false); assert.equal(JSON.stringify(a).includes('Bruno Teste'), false);
  assert.equal(JSON.stringify(b).includes('Ana Teste'), false);
  assert.equal((await call('/api/admin/sales', tokenA)).status, 401);
  await call('/api/admin/sales/' + b.sales[0].id, adminKey, { method: 'PATCH', body: JSON.stringify({ status: 'approved', note: 'Conferida' }) });
  const page = await (await call('/api/admin/sales?attendantId=' + a.profile.id, adminKey)).json();
  assert.equal(page.sales.length, 1); assert.equal(page.sales[0].status, 'pending');
  assert.equal(page.sales[0].receiptDuplicates.total, 1);
  assert.equal(page.sales[0].receiptDuplicates.matches[0].id, b.sales[0].id);
  assert.equal(page.sales[0].receiptDuplicates.matches[0].attendantName, 'Bruno Teste');
  assert.equal(page.sales[0].receiptDuplicates.matches[0].status, 'approved');
  assert.equal(page.sales[0].receiptDuplicates.matches[0].amountCents, 15000);
  assert.equal(JSON.stringify(page).includes(image.base64), false);
});
test('alerta de comprovante confere os bytes completos e encontra histórico fora da página atual', async t => {
  const { call, submit, store, a } = await fixture(t, { approveSales: false });
  const payload = batch(); payload.sales = Array.from({ length: 10 }, () => ({ ...payload.sales[0] }));
  for (let index = 0; index < 6; index++) assert.equal((await submit(payload, 'fixture_duplicate_page_' + index)).status, 200);
  const page = await (await call('/api/admin/sales?attendantId=' + a.id + '&page=2', adminKey)).json();
  assert.equal(page.total, 60); assert.equal(page.sales.length, 10);
  for (const sale of page.sales) { assert.equal(sale.receiptDuplicates.total, 59); assert.equal(sale.receiptDuplicates.matches.length, 5); }
  // Same length, first/last 64 bytes and filename: only the complete content can distinguish these proofs.
  const prefix = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(128, 0)]), suffix = Buffer.alloc(128, 0);
  for (const middle of [1, 2]) {
    const different = batch(); different.sales[0].receipt.base64 = Buffer.concat([prefix, Buffer.from([middle]), suffix]).toString('base64');
    assert.equal((await submit(different, 'fixture_same_prefix_' + middle, tokenB)).status, 200);
  }
  const b = await (await call('/api/portal', tokenB)).json();
  const different = await (await call('/api/admin/sales?attendantId=' + b.profile.id, adminKey)).json();
  assert.equal(different.sales.length, 2); assert.ok(different.sales.every((sale: { receiptDuplicates?: unknown }) => !sale.receiptDuplicates));
  const plan = await store.sql.prepare('EXPLAIN QUERY PLAN SELECT id FROM receipts WHERE length(bytes) = ? AND substr(bytes, 1, 64) = ? AND substr(bytes, -64) = ? AND bytes = ?').all(prefix.length + suffix.length + 1, prefix.subarray(0, 64), suffix.subarray(-64), prefix);
  assert.match(JSON.stringify(plan), /receipts_content_match/);
});
test('retomar envio já recebido preserva a idempotência mesmo após mudar a tarifa e o mínimo do checkout', async t => {
  const { call, submit, store } = await fixture(t, { defaultCheckoutRates: true, approveSales: false });
  const payload = batch(); payload.sales[0].amount = '100';
  const key = 'fixture_resume_after_tariff_change';
  assert.equal((await submit(payload, key)).status, 200);
  await store.adminSetCheckout('main', { name: 'Principal', fee: '20', fixedFee: '3', minimum: '500' });
  const retry = await submit(payload, key); assert.equal(retry.status, 200); assert.deepEqual(await retry.json(), { duplicate: true, count: 1 });
  assert.equal((await submit(payload, key + '_new')).status, 400);
  payload.sales[0].amount = '600'; assert.equal((await submit(payload, key)).status, 409);
  const portal = await (await call('/api/portal')).json(); assert.equal(portal.sales.length, 1); assert.equal(portal.sales[0].feeCents, 1699);
});
test('venda abaixo de R$ 200 libera comissão e repasse mesmo com meta antiga no banco', async t => {
  const { call, submit, store, a } = await fixture(t);
  store.db.prepare('UPDATE attendants SET daily_goal_cents = 20000 WHERE id = ?').run(a.id);
  const small = batch(); small.sales[0].amount = '197,00';
  assert.equal((await submit(small)).status, 200);
  store.db.prepare('UPDATE sales SET goal_cents = 20000 WHERE attendant_id = ?').run(a.id);
  const portal = await (await call('/api/portal')).json();
  assert.equal(portal.finance.availableCents, 1970); assert.equal(portal.finance.commissionCents, 1970);
  assert.equal(Object.hasOwn(portal.profile, 'dailyGoalCents'), false);
  assert.equal(Object.hasOwn(portal.finance, 'pendingGoalCents'), false);
  await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ name: 'Ana', email: '', phone: '', pixType: 'email', pixKey: 'ana@example.com', pixOwner: 'Ana' }) });
  assert.equal((await legacyRequest(store, tokenA, { amount: '19,70' })).status, 201);
  assert.equal((await (await call('/api/portal')).json()).finance.availableCents, 0);
});
test('Buckpay tem tarifa independente, calcula por venda e preserva a taxa gravada após ajustes do administrador', async t => {
  const { call, submit, store } = await fixture(t, { defaultCheckoutRates: true, approveSales: false });
  const token = 'fixture_buckpay_account_01234567890123456789';
  await store.createAttendant('Vendedor Buckpay', 5000, token);
  const view = async () => (await call('/api/portal?period=all', token)).json();
  let portal = await view();
  const originalCheckouts = portal.checkouts.filter((checkout: { id: string }) => checkout.id !== 'buckpay');
  const input = batch(); input.sales = ['100', '100'].map(amount => ({ ...input.sales[0], amount, checkoutId: 'buckpay', feeCents: 0, attendantFeeCents: 0 }));
  assert.equal((await submit(input, 'fixture_buckpay_batch_001', token)).status, 200);
  portal = await view(); assert.equal(portal.finance.availableCents, 0); assert.equal(portal.finance.pendingSalesCount, 2);
  for (const sale of portal.sales) {
    assert.equal(sale.checkoutId, 'buckpay'); assert.equal(sale.checkoutName, 'Checkout Buckpay');
    assert.equal(sale.feeCents, 868); assert.equal(sale.attendantFeeCents, 434);
    assert.equal((await call('/api/admin/sales/' + sale.id, adminKey, { method: 'PATCH', body: JSON.stringify({ status: 'approved', note: 'Conferida' }) })).status, 200);
  }
  portal = await view(); assert.equal(portal.finance.commissionCents, 9132); assert.equal(portal.finance.gatewayFeeCents, 1736);
  assert.equal(portal.finance.transactionFeeCents, 868); assert.equal(portal.finance.availableCents, 9132);
  const adjust = (credential: string) => call('/api/admin/checkouts/buckpay', credential, { method: 'PATCH', body: JSON.stringify({ name: 'Checkout Buckpay', fee: '8', fixedFee: '2' }) });
  assert.equal((await adjust(token)).status, 401); assert.equal((await adjust(adminKey)).status, 200);
  input.sales = [input.sales[0]];
  assert.equal((await submit(input, 'fixture_buckpay_batch_002', token)).status, 200);
  portal = await view();
  assert.deepEqual(portal.sales.map((sale: { feeCents: number }) => sale.feeCents).sort((a: number, b: number) => a - b), [868, 868, 1000]);
  assert.deepEqual(portal.checkouts.filter((checkout: { id: string }) => checkout.id !== 'buckpay'), originalCheckouts);
  input.sales[0].amount = '3000.01';
  assert.equal((await submit(input, 'fixture_buckpay_over_limit', token)).status, 400);
  assert.equal((await view()).sales.length, 3);
});
test('Buckpay é cadastrado uma vez em banco existente sem alterar tarifas personalizadas ou vendas anteriores', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-buckpay-upgrade-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file);
    const account = await store.createAttendant('Histórico Buckpay', 5000, tokenA), auth = { id: account.id };
    await store.recordSales(auth, batch(), 'fixture_buckpay_before_upgrade');
    await store.adminSetCheckout('main', { name: 'Principal personalizado', fee: '16', fixedFee: '2' });
    await store.adminSetCheckout('pix', { name: 'PIX personalizado', fee: '7', fixedFee: '2' });
    const existing = (await store.checkouts()).filter(checkout => checkout.id !== 'buckpay'), sales = await store.sales(auth);
    await store.sql.prepare('DELETE FROM checkouts WHERE id = ?').run('buckpay');
    await store.sql.prepare('DELETE FROM schema_migrations WHERE id = ?').run('checkout-buckpay-v1');
    store.close(); store = undefined; store = await PortalStore.open(file);
    assert.deepEqual((await store.checkouts()).filter(checkout => checkout.id !== 'buckpay'), existing);
    assert.deepEqual(await store.sales(auth), sales);
    assert.deepEqual((await store.checkouts()).find(checkout => checkout.id === 'buckpay'), { id: 'buckpay', name: 'Checkout Buckpay', feeBps: 699, fixedFeeCents: 169, minAmountCents: 1, higherTier: null, maxAmountCents: 100000 });
    await store.adminSetCheckout('buckpay', { name: 'Checkout Buckpay', fee: '8', fixedFee: '2' });
    store.close(); store = undefined; store = await PortalStore.open(file);
    const buckpay = (await store.checkouts()).filter(checkout => checkout.id === 'buckpay');
    assert.equal(buckpay.length, 1); assert.equal(buckpay[0].feeBps, 800); assert.equal(buckpay[0].fixedFeeCents, 200);
    assert.deepEqual(await store.sales(auth), sales);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('API calcula a tarifa PIX por venda e ignora taxas enviadas pelo navegador', async t => {
  const { call, submit, store } = await fixture(t);
  const payload = batch();
  payload.sales = [10, 10].map(amount => ({ ...payload.sales[0], amount: String(amount), checkoutId: 'pix', feeCents: 0, feeBps: 0, fixedFeeCents: 0 }));
  assert.equal((await submit(payload)).status, 200);
  const portal = await (await call('/api/portal')).json();
  assert.deepEqual(portal.sales.map((sale: { feeCents: number }) => sale.feeCents), [239, 239]);
  assert.equal(portal.finance.feeCents, 240); assert.equal(portal.finance.availableCents, -40);
  assert.equal((await submit(payload)).status, 200);
  assert.equal((await (await call('/api/portal')).json()).finance.feeCents, 240);
  await store.adminSetCheckout('pix', { name: 'PIX manual', fee: '6.99', fixedFee: '1.69', minimum: '5' });
  const invalid = batch(); invalid.sales[0].checkoutId = 'pix'; invalid.sales[0].amount = '4,99';
  assert.equal((await submit(invalid, 'fixture_pix_below_minimum')).status, 400);
  assert.equal((await (await call('/api/portal')).json()).sales.length, 2);
});
test('API limita o checkout a R$ 1.000, recalcula a taxa e rejeita o lote inteiro acima do limite', async t => {
  const { call, submit } = await fixture(t, { defaultCheckoutRates: true });
  const payload = batch(); payload.sales = ['1000,01', '1000,02'].map(amount => ({ ...payload.sales[0], amount, feeCents: 0, maxAmountCents: null }));
  assert.equal((await submit(payload)).status, 400);
  assert.equal((await (await call('/api/portal')).json()).sales.length, 0);
  payload.sales = [payload.sales[0]];
  payload.sales[0].amount = '1000';
  assert.equal((await submit(payload)).status, 200);
  const portal = await (await call('/api/portal')).json(), checkout = portal.checkouts.find((item: { id: string }) => item.id === 'main');
  assert.equal(portal.sales[0].feeCents, 15199); assert.equal(portal.finance.availableCents, 2400);
  assert.equal(checkout.feeBps, 1500); assert.equal(checkout.fixedFeeCents, 199); assert.equal(checkout.maxAmountCents, 100000); assert.equal(checkout.higherTier, null);
  const update = (body: unknown) => call('/api/admin/checkouts/main', adminKey, { method: 'PATCH', body: JSON.stringify(body) });
  assert.equal((await update({ name: 'Principal', fee: '15', higherTier: { aboveAmount: '400', fee: '20', fixedFee: '1.99' } })).status, 200);
  assert.equal((await update({ name: 'Principal', fee: '16' })).status, 200);
  const next = await (await call('/api/portal')).json();
  assert.deepEqual(next.checkouts.find((item: { id: string }) => item.id === 'main').higherTier, { aboveAmountCents: 40000, feeBps: 2000, fixedFeeCents: 199 });
  assert.equal(next.sales[0].feeCents, 15199);
  for (const higherTier of [{ aboveAmount: '350', fee: '101', fixedFee: '1.99' }, { aboveAmount: '0', fee: '25', fixedFee: '1.99' }, { aboveAmount: '350', fee: '25', fixedFee: '-1' }, { aboveAmount: '3000', fee: '25', fixedFee: '1.99' }, []]) assert.equal((await update({ name: 'Principal', fee: '15', higherTier })).status, 400);
});
test('lote inválido é rejeitado inteiro; imagem falsa e data futura não são salvas', async t => {
  const { call, submit } = await fixture(t);
  const invalid = batch(); invalid.sales.push({ ...invalid.sales[0], amount: '-10' });
  assert.equal((await submit(invalid)).status, 400);
  const fake = batch(); fake.sales[0].receipt.base64 = Buffer.from('<script>alert(1)</script>').toString('base64');
  assert.equal((await submit(fake)).status, 400);
  const future = batch(); future.date = '2999-01-01'; assert.equal((await submit(future)).status, 400);
  assert.equal((await (await call('/api/portal')).json()).sales.length, 0);
});
test('alterar perfil não muda comissão ou token e ranking não expõe PIX ou tokens', async t => {
  const { call, submit } = await fixture(t);
  const fields = { name: 'Ana Atualizada', email: 'ana@example.com', phone: '', pixType: 'email', pixKey: 'pix@example.com', pixOwner: 'Ana', commissionBps: 10000, token: 'fixture_unauthorized_token_01234567890123456789' };
  const result = await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify(fields) });
  assert.equal(result.status, 200); assert.equal((await result.json()).commissionBps, 1000);
  assert.equal((await call('/api/portal', fields.token)).status, 401);
  assert.equal((await call('/api/portal', tokenA)).status, 200);
  await submit();
  const ranking = await (await call('/api/ranking', tokenB)).json();
  assert.equal(ranking[0].name, 'Ana Atualizada');
  assert.equal(JSON.stringify(ranking).includes('pix@example.com'), false);
  assert.deepEqual(Object.keys(ranking[0]).sort(), ['count', 'grossCents', 'id', 'mine', 'name', 'photoUrl']);
});
test('somente administrador registra repasse manual e uma repetição não debita nem cobra a taxa duas vezes', async t => {
  const { call, submit, a } = await fixture(t); await submit();
  const key = 'fixture_manual_payment_0123456789';
  const pay = (amount = '20', credential = adminKey, requestKey = key) => call('/api/admin/payouts', credential, { method: 'POST', headers: { 'Idempotency-Key': requestKey }, body: JSON.stringify({ attendantId: a.id, amount, note: 'PIX conferido', withdrawalFeeCents: 0, gatewayFeeCents: 0 }) });
  for (const credential of ['', tokenA, tokenB]) assert.equal((await pay('20', credential)).status, 401);
  assert.equal((await call('/api/payouts', tokenA, { method: 'POST', body: JSON.stringify({ amount: '20' }) })).status, 410);
  assert.equal((await pay()).status, 400);
  await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ name: 'Ana', email: '', phone: '', pixType: 'email', pixKey: 'manual@example.com', pixOwner: 'Ana' }) });
  for (const amount of ['2.50', '31', '-1']) assert.equal((await pay(amount)).status, 400);
  assert.equal((await pay('20', adminKey, '')).status, 400);
  const responses = await Promise.all([pay(), pay()]); assert.deepEqual(responses.map(response => response.status), [201, 201]);
  assert.deepEqual((await Promise.all(responses.map(response => response.json()))).map(value => value.duplicate).sort(), [false, true]);
  const portal = await (await call('/api/portal')).json();
  assert.equal(portal.payouts.length, 1); assert.equal(portal.payouts[0].status, 'paid'); assert.equal(portal.payouts[0].amountCents, 2000);
  assert.equal(portal.payouts[0].withdrawalFeeCents, 250); assert.equal(portal.payouts[0].gatewayFeeCents, 500);
  assert.equal(portal.finance.availableCents, 1000); assert.equal(portal.finance.paidPayoutNetCents, 1750); assert.equal(portal.finance.pendingPayoutCents, 0);
  assert.equal((await pay('21')).status, 409);
  assert.equal((await pay('20', adminKey, 'fixture_other_manual_0123456789')).status, 400);
  const audit = await (await call('/api/admin/audit?action=payout.paid', adminKey)).json(); assert.equal(audit.total, 1);
});
test('repasse histórico exige PIX e saldo; reserva é mantida quando o repasse é pago', async t => {
  const { call, submit, store } = await fixture(t); await submit();
  const payout = (amount: string) => legacyRequest(store, tokenA, { amount });
  assert.equal((await payout('10')).status, 400);
  await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ name: 'Ana', email: '', phone: '', pixType: 'email', pixKey: 'ana@example.com', pixOwner: 'Ana' }) });
  assert.equal((await payout('31')).status, 400);
  const response = await payout('20'); assert.equal(response.status, 201);
  const registered = await response.json();
  assert.equal((await (await call('/api/portal')).json()).finance.availableCents, 1000);
  (await store.markPayout(registered.id, 'paid', 'Pagamento confirmado'));
  const summary = await (await call('/api/portal')).json();
  assert.equal(summary.finance.availableCents, 1000); assert.equal(summary.finance.paidPayoutCents, 2000);
  assert.equal((await payout('11')).status, 400);
});
test('origens não autorizadas e requisições sem token são recusadas', async t => {
  const { call } = await fixture(t);
  assert.equal((await call('/api/portal', tokenA, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('/api/portal', '')).status, 401);
  const allowed = await call('/api/portal', tokenA, { headers: { Origin: 'https://portal.example' } });
  assert.equal(allowed.status, 200); assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://portal.example');
});
test('banco persistente mantém dados no reinício e guarda somente hash do token', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-sqlite-')), file = join(directory, 'portal.sqlite');
  try {
    let store = await PortalStore.open(file); const account = (await store.createAttendant('Persistente', 1000, tokenA));
    (await store.recordSales({ id: account.id }, batch(), 'fixture_persistent_request'));
    (await store.saveProfile({ id: account.id }, { name: 'Persistente', email: '', phone: '', pixType: '', pixKey: '', pixOwner: '', photoUrl: `data:image/png;base64,${image.base64}`, saleAlertTemplate: '{nome}: {valor}' }));
    store.close();
    store = await PortalStore.open(file);
    assert.equal((await store.portal((await store.authenticate(tokenA)))).sales.length, 1);
    assert.equal((await store.profile((await store.authenticate(tokenA)))).saleAlertTemplate, '{nome}: {valor}');
    assert.equal((await store.profile((await store.authenticate(tokenA)))).photoUrl, `data:image/png;base64,${image.base64}`); store.close();
    assert.equal(readFileSync(file).includes(Buffer.from(tokenA)), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('atualização do banco configura PIX uma vez e preserva taxas já registradas nas vendas', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-pix-upgrade-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Histórico', 1000, tokenA));
    (await store.adminSetCheckout('pix', { name: 'PIX manual', fee: '0', fixedFee: '0' }));
    const payload = batch(); payload.sales[0].checkoutId = 'pix';
    (await store.recordSales({ id: account.id }, payload, 'fixture_before_pix_upgrade'));
    store.db.exec('ALTER TABLE checkouts DROP COLUMN fixed_fee_cents; ALTER TABLE checkouts DROP COLUMN min_amount_cents; DROP TABLE schema_migrations;');
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.sales({ id: account.id }))[0].feeCents, 0);
    const pix = (await store.checkouts()).find(checkout => checkout.id === 'pix')!;
    assert.equal(pix.feeBps, 699); assert.equal(pix.fixedFeeCents, 169); assert.equal(pix.minAmountCents, 1);
    (await store.recordSales({ id: account.id }, payload, 'fixture_after_pix_upgrade'));
    assert.deepEqual((await store.sales({ id: account.id })).map(sale => sale.feeCents).sort((a, b) => a - b), [0, 2266]);
    (await store.adminSetCheckout('pix', { name: 'PIX manual', fee: '7', fixedFee: '2' }));
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.checkouts()).find(checkout => checkout.id === 'pix')!.fixedFeeCents, 200);
    assert.equal((await store.checkouts()).find(checkout => checkout.id === 'pix')!.feeBps, 700);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('atualização do checkout preserva vendas antigas e mantém faixas ajustadas após reiniciar', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-checkout-upgrade-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Histórico checkout', 1000, tokenA));
    (await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null }));
    (await store.recordSales({ id: account.id }, batch(), 'fixture_before_checkout_upgrade'));
    store.db.exec("ALTER TABLE checkouts DROP COLUMN tier_above_cents; ALTER TABLE checkouts DROP COLUMN tier_fee_bps; ALTER TABLE checkouts DROP COLUMN tier_fixed_fee_cents; DELETE FROM schema_migrations WHERE id = 'checkout-pix-tiered-tariff-v1';");
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.sales({ id: account.id }))[0].feeCents, 0);
    const payload = batch(); payload.sales = ['100', '1000'].map(amount => ({ ...payload.sales[0], amount }));
    (await store.recordSales({ id: account.id }, payload, 'fixture_after_checkout_upgrade'));
    assert.deepEqual((await store.sales({ id: account.id })).map(sale => sale.feeCents).sort((a, b) => a - b), [0, 1699, 15199]);
    (await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '16', fixedFee: '2', higherTier: { aboveAmount: '400', fee: '28', fixedFee: '3' } }));
    store.close(); store = await PortalStore.open(file);
    const checkout = (await store.checkouts()).find(item => item.id === 'main')!;
    assert.equal(checkout.feeBps, 1600); assert.equal(checkout.fixedFeeCents, 200);
    assert.deepEqual(checkout.higherTier, { aboveAmountCents: 40000, feeBps: 2800, fixedFeeCents: 300 });
    assert.equal((await store.checkouts()).find(item => item.id === 'pix')!.feeBps, 699);
    const logs = execFileSync(process.execPath, ['server/manage.ts', 'set-checkout', '--id', 'main', '--name', 'Checkout principal', '--fee', '15', '--fixed-fee', '1.99', '--above', '400', '--above-fee', '25', '--above-fixed-fee', '1.99'], { encoding: 'utf8', env: { ...process.env, BRAVUS_DB_PATH: file } });
    assert.equal(logs.includes(tokenA), false);
    assert.deepEqual((await store.checkouts()).find(item => item.id === 'main')!.higherTier, { aboveAmountCents: 40000, feeBps: 2500, fixedFeeCents: 199 });
    assert.deepEqual((await store.sales({ id: account.id })).map(sale => sale.feeCents).sort((a, b) => a - b), [0, 1699, 15199]);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('operador cria token e convite privados pelo comando de administração', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-invite-')), database = join(directory, 'portal.sqlite'), output = join(directory, 'invite.json');
  try {
    const logs = execFileSync(process.execPath, ['server/manage.ts', 'create-attendant', '--name', 'Atendente de teste', '--commission', '29.99', '--base-url', 'https://portal.example', '--output', output], { encoding: 'utf8', env: { ...process.env, BRAVUS_DB_PATH: database } });
    const invitation = JSON.parse(readFileSync(output, 'utf8'));
    const token = new URL(invitation.url).hash.split('/').at(-1)!;
    assert.ok(token.length >= 43); assert.equal(logs.includes(token), false);
    if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o600);
    const store = await PortalStore.open(database);
    const auth = (await store.authenticate(token));
    assert.equal((await store.profile(auth)).commissionBps, 2999);
    assert.equal(auth.id, invitation.attendantId); store.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('administração exige chave própria; criação, rotação e revogação preservam histórico', async t => {
  const { call, submit, a } = await fixture(t);
  assert.equal((await call('/api/admin/dashboard')).status, 401);
  assert.equal((await call('/api/admin/attendants', tokenB, { method: 'POST', body: JSON.stringify({ name: 'Intruso', commission: '100' }) })).status, 401);
  const created = await call('/api/admin/attendants', adminKey, { method: 'POST', body: JSON.stringify({ name: 'Nova pessoa', commission: '29.99' }) });
  assert.equal(created.status, 201);
  const invitation = await created.json();
  const portal = await (await call('/api/portal', invitation.token)).json();
  assert.equal(portal.profile.commissionBps, 2999);
  await submit();
  const rotated = await (await call(`/api/admin/attendants/${a.id}/token`, adminKey, { method: 'POST' })).json();
  assert.equal((await call('/api/portal', tokenA)).status, 401);
  assert.equal((await (await call('/api/portal', rotated.token)).json()).sales.length, 1);
  assert.equal((await call(`/api/admin/attendants/${a.id}`, adminKey, { method: 'PATCH', body: JSON.stringify({ active: false }) })).status, 200);
  assert.equal((await call('/api/portal', rotated.token)).status, 401);
  assert.equal((await call(`/api/admin/attendants/${a.id}/token`, adminKey, { method: 'POST' })).status, 400);
  await call(`/api/admin/attendants/${a.id}`, adminKey, { method: 'PATCH', body: JSON.stringify({ active: true }) });
  assert.equal((await call('/api/portal', rotated.token)).status, 200);
  const dashboardResponse = await call('/api/admin/dashboard', adminKey);
  assert.equal(dashboardResponse.headers.get('cache-control'), 'no-store');
  const dashboard = await dashboardResponse.json();
  assert.equal(dashboard.attendants.length, 3);
  assert.equal(JSON.stringify(dashboard).includes(rotated.token), false);
  assert.equal(JSON.stringify(dashboard).includes('token_hash'), false);
});

test('administração valida custos e taxas; alterações não reescrevem vendas anteriores', async t => {
  const { call, submit, a } = await fixture(t); await submit();
  const update = (path: string, body: unknown, method = 'POST') => call(path, adminKey, { method, body: JSON.stringify(body) });
  assert.equal((await update(`/api/admin/attendants/${a.id}/costs`, { date: businessToday(), ads: '5,00', withdrawalFee: '2' })).status, 200);
  assert.deepEqual(await (await call(`/api/admin/attendants/${a.id}/costs?date=${businessToday()}`, adminKey)).json(), { date: businessToday(), adsCents: 500, withdrawalFeeCents: 200 });
  assert.equal((await update(`/api/admin/attendants/${a.id}/costs`, { date: 'bad', ads: '-1', withdrawalFee: '0' })).status, 400);
  assert.equal((await update('/api/admin/attendants', { name: 'Pessoa', commission: '101' })).status, 400);
  assert.equal((await update('/api/admin/checkouts/main', { name: 'Principal', fee: '3.5' }, 'PATCH')).status, 200);
  const data = await (await call('/api/portal')).json();
  assert.equal(data.finance.availableCents, 2300); assert.equal(data.sales[0].feeCents, 0);
  assert.equal(data.checkouts.find((item: { id: string }) => item.id === 'main').feeBps, 350);
  assert.equal((await update('/api/admin/checkouts/main', { name: 'Principal', fee: '-1' }, 'PATCH')).status, 400);
});

test('somente a administração define o token; tokens escolhidos exigem formato válido e são exclusivos', async t => {
  const { call } = await fixture(t);
  const chosen = 'fixture_owner_selected_012345678901234567890';
  const create = (token: string, credential = adminKey) => call('/api/admin/attendants', credential, { method: 'POST', body: JSON.stringify({ name: 'Cadastro pelo responsável', commission: '10', token }) });
  assert.equal((await create(chosen, tokenA)).status, 401);
  assert.equal((await create('short_token')).status, 400);
  const created = await create(chosen); assert.equal(created.status, 201);
  const invitation = await created.json(); assert.equal(invitation.token, chosen);
  assert.equal((await call('/api/portal', chosen)).status, 200);
  assert.equal((await create(chosen)).status, 409);
  const dashboard = await (await call('/api/admin/dashboard', adminKey)).json();
  assert.equal(JSON.stringify(dashboard).includes(chosen), false);
});

test('administração confere destino PIX e confirma ou cancela repasse uma única vez', async t => {
  const { call, submit, store } = await fixture(t); await submit();
  await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ name: 'Ana', email: '', phone: '', pixType: 'email', pixKey: 'pix@example.com', pixOwner: 'Ana' }) });
  const requested = await (await legacyRequest(store, tokenA, { amount: '20' })).json();
  const dashboard = await (await call('/api/admin/dashboard', adminKey)).json();
  assert.equal(dashboard.payouts[0].pixKey, 'pix@example.com');
  const finish = (status: string) => call('/api/admin/payouts/' + requested.id, adminKey, { method: 'PATCH', body: JSON.stringify({ status, note: 'Conferido' }) });
  assert.equal((await finish('cancelled')).status, 200);
  assert.equal((await (await call('/api/portal')).json()).finance.availableCents, 3000);
  assert.equal((await finish('paid')).status, 400);
  const next = await (await legacyRequest(store, tokenA, { amount: '20' })).json();
  assert.equal((await call('/api/admin/payouts/' + next.id, adminKey, { method: 'PATCH', body: JSON.stringify({ status: 'paid', note: 'Pagamento conferido' }) })).status, 200);
  assert.equal((await (await call('/api/portal')).json()).finance.availableCents, 1000);
});

test('administração mostra faturamento e saldo acumulados por atendente antes de solicitar repasse, sem truncar custos', async t => {
  const { store, call, submit } = await fixture(t, { defaultCheckoutRates: true, approveSales: false });
  const token = 'fixture_raposo_balance_012345678901234567890';
  const account = await store.createAttendant('Raposo de teste', 5000, token);
  for (const [amount, date, status] of [['300', '2025-01-10', 'approved'], ['100', businessToday(), 'approved'], ['200', businessToday(), 'pending'], ['50', businessToday(), 'rejected']]) {
    const input = batch(); input.date = date; input.sales[0].amount = amount;
    assert.equal((await submit(input, `fixture_balance_${amount}`, token)).status, 200);
    if (status !== 'pending') {
      const sale = (await store.sales({ id: account.id })).find(item => item.amountCents === Number(amount) * 100)!;
      await store.reviewSale(sale.id, { status, note: 'Conferência de teste' });
    }
  }
  for (let index = 0; index < 101; index++) {
    const date = new Date('2025-01-01T12:00:00Z'); date.setUTCDate(date.getUTCDate() + index);
    await store.setCosts(account.id, date.toISOString().slice(0, 10), 10, 2);
  }
  const dashboard = async () => {
    const response = await call('/api/admin/dashboard?refresh=1', adminKey); assert.equal(response.status, 200); return response.json();
  };
  let view = await dashboard(), own = view.attendants.find((item: { id: string }) => item.id === account.id);
  assert.equal(view.costs.length, 100); assert.equal(view.payouts.length, 0);
  assert.equal(own.finance.count, 2); assert.equal(own.finance.grossCents, 40000); assert.equal(own.finance.commissionCents, 16800);
  assert.equal(own.finance.adsCents, 1010); assert.equal(own.finance.withdrawalFeeCents, 202); assert.equal(own.finance.availableCents, 15588);
  assert.equal(own.finance.pendingSalesCount, 1); assert.equal(own.finance.rejectedSalesCount, 1);
  assert.equal(view.attendants.find((item: { name: string }) => item.name === 'Bruno Teste').finance.grossCents, 0);
  await store.saveProfile({ id: account.id }, { name: 'Raposo de teste', email: '', phone: '', pixType: 'email', pixKey: 'raposo-fixture@example.com', pixOwner: 'Pessoa de teste' });
  for (const [amount, status] of [['10', 'paid'], ['20', 'pending'], ['30', 'cancelled']]) {
    const response = await legacyRequest(store, token, { amount }); assert.equal(response.status, 201);
    const payout = await response.json();
    if (status !== 'pending') assert.equal((await call('/api/admin/payouts/' + payout.id, adminKey, { method: 'PATCH', body: JSON.stringify({ status, note: 'Repasse sintético' }) })).status, 200);
  }
  const portal = await (await call('/api/portal?period=all', token)).json();
  view = await dashboard(); own = view.attendants.find((item: { id: string }) => item.id === account.id);
  assert.deepEqual(own.finance, portal.finance); assert.equal(own.finance.availableCents, 12588);
  assert.equal(own.finance.pendingPayoutCents, 2000); assert.equal(own.finance.paidPayoutNetCents, 750); assert.equal(own.finance.withdrawalFeeCents, 452);
  await store.setAttendantActive(account.id, { active: false });
  own = (await dashboard()).attendants.find((item: { id: string }) => item.id === account.id);
  assert.equal(own.active, false); assert.deepEqual(own.finance, portal.finance);
});

test('chave administrativa persiste com permissão privada e backup contém vendas e comprovantes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-backup-')), database = join(directory, 'portal.sqlite'), output = join(directory, 'backup.sqlite'), keyPath = join(directory, 'admin.key');
  try {
    const key = loadAdminKey(keyPath);
    assert.equal(loadAdminKey(keyPath), key); if (process.platform !== 'win32') assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.throws(() => loadAdminKey(keyPath, 'short'));
    const store = await PortalStore.open(database); (await store.createAttendant('Ana', 1000, tokenA));
    (await store.recordSales((await store.authenticate(tokenA)), batch(), 'fixture_backup_request_key'));
    const logs = execFileSync(process.execPath, ['server/manage.ts', 'backup', '--output', output], { encoding: 'utf8', env: { ...process.env, BRAVUS_DB_PATH: database } });
    assert.equal(logs.includes(tokenA), false); if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o600);
    const copy = await PortalStore.open(output), auth = await copy.authenticate(tokenA), sale = (await copy.sales(auth))[0];
    assert.equal(sale.amountCents, 30000); assert.ok((await copy.receipt(auth, sale.receiptId)).bytes.length > 0);
    copy.close(); store.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('foto e alerta são salvos por atendente, persistem e a foto aparece no ranking', async t => {
  const { call, submit, store, a } = await fixture(t);
  const photoUrl = `data:image/png;base64,${image.base64}`;
  const fields = { name: 'Ana Foto', email: '', phone: '', pixType: 'email', pixKey: 'ana@example.com', pixOwner: 'Ana', photoUrl, saleAlertTemplate: '{nome}: {qtd} venda(s) de {valor}' };
  assert.equal((await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify(fields) })).status, 200);
  assert.equal((await store.profile({ id: a.id })).photoUrl, photoUrl);
  const other = await (await call('/api/portal', tokenB)).json();
  assert.equal(other.profile.photoUrl, '');
  assert.equal(other.profile.saleAlertTemplate.includes('✅'), true);
  await submit();
  const ranking = await (await call('/api/ranking', tokenB)).json();
  assert.equal(ranking[0].photoUrl, photoUrl); assert.equal(JSON.stringify(ranking).includes('ana@example.com'), false);
  assert.equal((await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ ...fields, photoUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }) })).status, 400);
  assert.equal((await store.profile({ id: a.id })).photoUrl, photoUrl);
});

function pushFixtureSubscription(device = 'fixture-device') {
  const curve = createECDH('prime256v1'); curve.generateKeys();
  return { endpoint: `https://fcm.googleapis.com/fcm/send/${device}`, keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}
test('somente administrador cadastra seus alertas, com limite atômico e isolamento do atendente', async t => {
  const { call } = await fixture(t), device = pushFixtureSubscription('fixture-admin-device');
  for (const method of ['GET', 'POST', 'DELETE']) assert.equal((await call('/api/admin/push/' + (method === 'GET' ? 'config' : 'subscriptions'), tokenA, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(device) }) })).status, 401);
  const initial = await call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify(device) });
  const devices = Array.from({ length: 5 }, (_, index) => pushFixtureSubscription(`fixture-admin-${index}`));
  const registered = [initial, ...await Promise.all(devices.map(subscription => call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify(subscription) })))];
  assert.equal(registered.filter(response => response.status === 201).length, 5); assert.equal(registered.filter(response => response.status === 400).length, 1);
  const own = await (await call('/api/admin/push/config', adminKey)).json(); assert.equal(own.subscriptionIds.length, 5); assert.equal(Object.hasOwn(own, 'privateKey'), false);
  assert.deepEqual((await (await call('/api/push/config', tokenA)).json()).subscriptionIds, []);
  const first = await registered.find(response => response.status === 201)!.json();
  assert.equal((await call('/api/admin/push/subscriptions', tokenA, { method: 'DELETE', body: JSON.stringify({ id: first.id }) })).status, 401);
  assert.equal((await (await call('/api/admin/push/config', adminKey)).json()).subscriptionIds.length, 5);
  assert.equal((await call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify({ ...device, endpoint: 'https://example.com/private' }) })).status, 400);
  await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify(device) });
  await call('/api/admin/push/subscriptions', adminKey, { method: 'DELETE', body: JSON.stringify({ id: first.id }) });
  assert.equal((await (await call('/api/push/config', tokenA)).json()).subscriptionIds.length, 1);
});
test('administrador recebe novas vendas de todos os atendentes uma vez, ainda em análise, sem alerta na aprovação', async t => {
  const { call, submit, deliveries, store, a } = await fixture(t, { approveSales: false });
  await call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify(pushFixtureSubscription('fixture-owner')) });
  await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify(pushFixtureSubscription('fixture-attendant')) });
  assert.equal((await submit()).status, 200); assert.equal(deliveries.length, 2);
  const ownerAlerts = () => deliveries.map(item => JSON.parse(item.payload)).filter(item => item.target === 'admin');
  assert.equal(ownerAlerts().length, 1); assert.equal(ownerAlerts()[0].title, 'Lucro Certo · Nova venda aprovada');
  assert.match(ownerAlerts()[0].body, /^Você recebeu R\$\s300,00$/);
  for (const secret of [tokenA, tokenB, adminKey, image.base64]) assert.equal(JSON.stringify(ownerAlerts()).includes(secret), false);
  const portal = await (await call('/api/portal')).json(); assert.equal(portal.sales[0].status, 'pending'); assert.equal(portal.finance.availableCents, 0);
  await submit(); assert.equal(deliveries.length, 2);
  assert.equal((await call('/api/admin/sales/' + portal.sales[0].id, adminKey, { method: 'PATCH', body: JSON.stringify({ status: 'approved', note: 'Conferência sintética' }) })).status, 200);
  assert.equal(deliveries.length, 2);
  const invalid = batch(); invalid.sales[0].amount = '-10'; assert.equal((await submit(invalid, 'fixture_invalid_owner_sale')).status, 400); assert.equal(deliveries.length, 2);
  const another = batch(); another.sales[0].amount = '200,00';
  assert.equal((await submit(another, 'fixture_other_owner_sale', tokenB)).status, 200);
  assert.equal(deliveries.length, 3); assert.equal(ownerAlerts().length, 2); assert.match(ownerAlerts()[1].body, /^Você recebeu R\$\s200,00$/);
  assert.notEqual(ownerAlerts()[0].tag, ownerAlerts()[1].tag);
  const example = batch(); example.sales[0].amount = '149,90';
  await submit(example, 'fixture_notification_example');
  assert.match(ownerAlerts()[2].body, /^Você recebeu R\$\s149,90$/);
  const multiple = batch(); multiple.sales = [{ ...multiple.sales[0], amount: '100' }, { ...multiple.sales[0], amount: '49,90' }];
  await submit(multiple, 'fixture_notification_batch');
  assert.match(ownerAlerts()[3].body, /^Você recebeu R\$\s149,90$/);
  const currentScope = createHash('sha256').update(adminKey).digest('hex'), differentScope = createHash('sha256').update('fixture_rotated_admin_012345678901234567890123456789').digest('hex');
  assert.equal((await store.sql.prepare('SELECT COUNT(*) AS count FROM admin_push_subscriptions WHERE admin_scope = ?').get(currentScope))!.count, 1);
  let outdatedDeliveries = 0;
  const push = new PushService(store, webpush.generateVAPIDKeys(), async () => { outdatedDeliveries++; return { statusCode: 201, body: '', headers: {} }; });
  assert.deepEqual((await push.adminConfig(differentScope)).subscriptionIds, []);
  await push.notifyAdminSale(differentScope, { id: a.id }, batch()); assert.equal(outdatedDeliveries, 0);
});
test('falha de entrega administrativa preserva a venda e remove somente inscrições expiradas', async t => {
  const { call, submit, push, store, a } = await fixture(t, { approveSales: false });
  await call('/api/admin/push/subscriptions', adminKey, { method: 'POST', body: JSON.stringify(pushFixtureSubscription('fixture-owner-expired')) });
  push.sender = async () => { throw Object.assign(new Error('fixture unavailable'), { statusCode: 500 }); };
  assert.equal((await submit()).status, 200); assert.equal((await (await call('/api/admin/push/config', adminKey)).json()).subscriptionIds.length, 1);
  push.sender = async () => { throw Object.assign(new Error('fixture expired'), { statusCode: 410 }); };
  assert.equal((await submit(batch(), 'fixture_expired_owner_sale')).status, 200);
  assert.equal((await store.sales({ id: a.id })).length, 2); assert.deepEqual((await (await call('/api/admin/push/config', adminKey)).json()).subscriptionIds, []);
});
test('notificação administrativa abre o painel e mantém os alertas pessoais no portal do atendente', async () => {
  const handlers: Record<string, (event: any) => void> = {}, shown: { title: string; options: any }[] = [], opened: string[] = [], messages: any[] = [];
  let focused = 0, pending: Promise<unknown> = Promise.resolve();
  const personal = { url: 'https://portal.example/#/atendente/fixture-token', focus: async () => { focused++; }, postMessage: (message: any) => { messages.push(message); } };
  runInNewContext(readFileSync('public/notifications-worker.js', 'utf8'), { URL, self: { addEventListener: (name: string, handler: (event: any) => void) => { handlers[name] = handler; }, registration: { scope: 'https://portal.example/', showNotification: async (title: string, options: any) => { const normalized = { ...options, icon: options.icon?.replace('lucro-certo-wolf-icon-192.png', 'firebot-icon-192.png'), badge: options.badge?.replace('lucro-certo-wolf-icon-192.png', 'firebot-icon-192.png') }; shown.push({ title: title.replace('Lucro Certo Pay', 'Lucro Certo'), options: normalized }); } }, clients: { matchAll: async () => [personal], openWindow: async (url: string) => { opened.push(url); } } } });
  handlers.push({ data: { json: () => ({ target: 'admin', body: 'Você recebeu R$ 149,90', tag: 'bravus-admin-venda-fixture' }) }, waitUntil: (promise: Promise<unknown>) => { pending = promise; } }); await pending;
  assert.equal(shown[0].title, 'Lucro Certo · Nova venda aprovada'); assert.equal(shown[0].options.body, 'Você recebeu R$ 149,90'); assert.equal(shown[0].options.data.target, 'admin');
  assert.equal(shown[0].options.silent, false); assert.equal(shown[0].options.renotify, true); assert.equal(messages[0].type, 'lucro-certo-money-drop'); assert.equal(messages[0].target, 'admin');
  assert.equal(shown[0].options.icon, 'https://portal.example/firebot-icon-192.png'); assert.equal(shown[0].options.badge, 'https://portal.example/firebot-icon-192.png');
  handlers.notificationclick({ notification: { ...shown[0].options, close() {} }, waitUntil: (promise: Promise<unknown>) => { pending = promise; } }); await pending;
  assert.deepEqual(opened, ['https://portal.example/#/admin']); assert.equal(focused, 0);
  handlers.notificationclick({ notification: { data: { target: 'attendant' }, close() {} }, waitUntil: (promise: Promise<unknown>) => { pending = promise; } }); await pending;
  assert.equal(focused, 1);
  handlers.push({ data: { json: () => ({ title: 'BRAVUS Brasil · Venda registrada', body: 'Venda do atendente registrada' }) }, waitUntil: (promise: Promise<unknown>) => { pending = promise; } }); await pending;
  assert.equal(shown[1].title, 'Lucro Certo · Nova venda aprovada'); assert.equal(shown[1].options.body, 'Venda do atendente registrada');
  assert.equal(messages[1].type, 'lucro-certo-money-drop'); assert.equal(messages[1].target, 'attendant');
  assert.equal(shown[1].options.icon, shown[0].options.icon); assert.equal(shown[1].options.badge, shown[0].options.badge);
});
test('push é autenticado e isolado, criptografa o alerta e não repete envio idempotente', async t => {
  const { call, submit, deliveries, store, a, b } = await fixture(t), subscription = pushFixtureSubscription();
  const registered = await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify(subscription) });
  assert.equal(registered.status, 201); const { id } = await registered.json();
  const own = await (await call('/api/push/config')).json(), other = await (await call('/api/push/config', tokenB)).json();
  assert.deepEqual(own.subscriptionIds, [id]); assert.deepEqual(other.subscriptionIds, []);
  assert.equal(Object.hasOwn(own, 'privateKey'), false);
  await call('/api/push/subscriptions', tokenB, { method: 'DELETE', body: JSON.stringify({ id }) });
  assert.equal((await submit()).status, 200); assert.equal(deliveries.length, 1);
  assert.equal(JSON.parse(deliveries[0].payload).title, 'Lucro Certo · Nova venda aprovada');
  assert.ok(JSON.parse(deliveries[0].payload).body.includes('300,00'));
  await submit(); assert.equal(deliveries.length, 1);
  await call('/api/push/subscriptions', tokenA, { method: 'DELETE', body: JSON.stringify({ id }) });
  assert.deepEqual((await (await call('/api/push/config')).json()).subscriptionIds, []);
  for (const endpoint of ['https://127.0.0.1/private', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x', [subscription.endpoint], null]) assert.equal((await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify({ ...subscription, endpoint }) })).status, 400);
  assert.equal((await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify({ ...subscription, keys: { auth: [subscription.keys.auth], p256dh: subscription.keys.p256dh } }) })).status, 400);
  assert.equal((await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify(subscription) })).status, 201);
  (await store.rotateToken(a.id));
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE attendant_id = ?').get(a.id)?.count, 0);
  assert.equal((await call('/api/push/config', tokenA)).status, 401);
  assert.equal((await call('/api/push/subscriptions', tokenB, { method: 'POST', body: JSON.stringify(subscription) })).status, 201);
  (await store.setAttendantActive(b.id, { active: false }));
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE attendant_id = ?').get(b.id)?.count, 0);
});
test('push expirado é removido sem desfazer a venda; credenciais VAPID persistem de forma privada', async t => {
  const { call, submit, push } = await fixture(t);
  await call('/api/push/subscriptions', tokenA, { method: 'POST', body: JSON.stringify(pushFixtureSubscription()) });
  push.sender = async () => { throw Object.assign(new Error('expired fixture'), { statusCode: 410 }); };
  assert.equal((await submit()).status, 200);
  assert.equal((await (await call('/api/portal')).json()).sales.length, 1);
  assert.deepEqual((await (await call('/api/push/config')).json()).subscriptionIds, []);
  const directory = mkdtempSync(join(tmpdir(), 'bravus-push-keys-')), file = join(directory, 'keys.json');
  try {
    const keys = loadPushKeys(file, {});
    assert.deepEqual(loadPushKeys(file, {}), keys); if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(loadPushKeys(file, { BRAVUS_PUSH_PUBLIC_KEY: keys.publicKey, BRAVUS_PUSH_PRIVATE_KEY: keys.privateKey }), keys);
    assert.throws(() => loadPushKeys(file, { BRAVUS_PUSH_PUBLIC_KEY: keys.publicKey }));
    assert.throws(() => loadPushKeys(file, { BRAVUS_PUSH_PUBLIC_KEY: keys.publicKey, BRAVUS_PUSH_PRIVATE_KEY: webpush.generateVAPIDKeys().privateKey }));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('só o administrador aprova ou recusa vendas; saldo e ranking usam apenas as aprovadas', async t => {
  const { call, submit, a, store } = await fixture(t, { approveSales: false });
  const forged = batch(); Object.assign(forged.sales[0], { status: 'approved', reviewNote: 'aprovada pelo navegador' });
  assert.equal((await submit(forged)).status, 200);
  let portal = await (await call('/api/portal')).json(); const sale = portal.sales[0];
  assert.equal(sale.status, 'pending'); assert.equal(sale.reviewNote, ''); assert.equal(portal.finance.availableCents, 0);
  assert.equal(portal.finance.pendingSalesCount, 1); assert.equal((await (await call('/api/ranking')).json()).length, 0);
  await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ name: 'Ana', email: '', phone: '', pixType: 'email', pixKey: 'ana@example.com', pixOwner: 'Ana' }) });
  assert.equal((await legacyRequest(store, tokenA, { amount: '1' })).status, 400);
  const review = (status: string, note = '', credential = adminKey) => call('/api/admin/sales/' + sale.id, credential, { method: 'PATCH', body: JSON.stringify({ status, note }) });
  assert.equal((await review('approved', '', tokenA)).status, 401);
  assert.equal((await call('/api/admin/receipts/' + sale.receiptId, tokenB)).status, 401);
  const receipt = await call('/api/admin/receipts/' + sale.receiptId, adminKey);
  assert.equal(receipt.status, 200); assert.equal(receipt.headers.get('content-type'), 'image/png'); assert.match(receipt.headers.get('cache-control')!, /no-store/);
  assert.equal((await review('rejected', '   ')).status, 400);
  assert.equal((await review('pending')).status, 400);
  const concurrent = await Promise.all([review('approved', 'Print conferido'), review('approved', 'Outra tentativa')]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  portal = await (await call('/api/portal')).json();
  assert.equal(portal.finance.availableCents, 3000); assert.equal(portal.finance.pendingSalesCount, 0); assert.ok(portal.sales[0].reviewedAt);
  assert.equal((await (await call('/api/ranking')).json())[0].grossCents, 30000);
  assert.equal((await review('rejected', 'Não pode desfazer uma aprovação')).status, 409);
  await submit(batch(), 'fixture_rejected_sale_02');
  const pending = await (await call('/api/admin/sales?status=pending', adminKey)).json();
  assert.equal(pending.total, 1); assert.equal(pending.sales[0].attendantId, a.id);
  assert.equal((await call('/api/admin/sales/' + pending.sales[0].id, adminKey, { method: 'PATCH', body: JSON.stringify({ status: 'rejected', note: 'Comprovante não confere' }) })).status, 200);
  await call(`/api/admin/attendants/${a.id}/costs`, adminKey, { method: 'POST', body: JSON.stringify({ date: businessToday(), ads: '5', withdrawalFee: '0' }) });
  portal = await (await call('/api/portal')).json();
  assert.equal(portal.finance.availableCents, 2500); assert.equal(portal.finance.count, 1); assert.equal(portal.finance.rejectedSalesCount, 1);
  assert.ok(portal.sales.some((item: { reviewNote: string }) => item.reviewNote === 'Comprovante não confere'));
  const dashboard = await (await call('/api/admin/dashboard', adminKey)).json();
  assert.equal(dashboard.costs[0].adsCents, 500); assert.equal(dashboard.pendingSalesCount, 0);
});
test('cancelar aprovação exige administrador e motivo, preserva a venda e retira saldo e faturamento uma única vez', async t => {
  const { call, submit, store } = await fixture(t, { approveSales: false });
  await submit(); const pending = (await (await call('/api/portal')).json()).sales[0];
  const cancel = (note: unknown, token = adminKey, id = pending.id) => call(`/api/admin/sales/${id}/cancel`, token, { method: 'POST', body: JSON.stringify({ note }) });
  for (const token of ['', tokenA, tokenB]) assert.equal((await cancel('Motivo', token)).status, 401);
  assert.equal((await cancel('Ainda em análise')).status, 409);
  await store.reviewSale(pending.id, { status: 'approved', note: 'Aprovação original' });
  for (const note of [undefined, null, 42, '', '   ', 'x'.repeat(501)]) assert.equal((await cancel(note)).status, 400);
  assert.equal((await cancel('Não existe', adminKey, 'missing')).status, 404);
  const before = (await (await call('/api/portal')).json()).sales[0];
  const repeated = await Promise.all([cancel('Aprovada por engano'), cancel('Aprovada por engano')]);
  assert.deepEqual(repeated.map(response => response.status).sort(), [200, 409]);
  const portal = await (await call('/api/portal')).json(), sale = portal.sales[0];
  assert.equal(sale.status, 'rejected'); assert.ok(sale.cancelledAt); assert.equal(sale.reviewNote, 'Aprovada por engano');
  for (const key of ['id', 'amountCents', 'feeCents', 'attendantFeeCents', 'commissionMode', 'commissionBps', 'receiptId', 'date', 'time', 'createdAt']) assert.equal(sale[key], before[key]);
  assert.equal(portal.finance.grossCents, 0); assert.equal(portal.finance.availableCents, 0); assert.equal(portal.finance.count, 0);
  assert.deepEqual(await (await call('/api/ranking')).json(), []);
  assert.equal((await call('/api/receipts/' + sale.receiptId)).status, 200);
  assert.equal((await (await call('/api/admin/sales?status=rejected', adminKey)).json()).sales[0].cancelledAt, sale.cancelledAt);
  const dashboard = await (await call('/api/admin/dashboard?refresh=1', adminKey)).json(); assert.equal(dashboard.attendants.find((item: { id: string }) => item.id === portal.profile.id).finance.grossCents, 0);
  const audit = await (await call(`/api/admin/audit?action=sale.cancelled`, adminKey)).json();
  assert.equal(audit.total, 1); assert.equal(audit.entries[0].actorName, 'Administrador'); assert.equal(audit.entries[0].before.note, 'Aprovação original');
  assert.equal(audit.entries[0].before.commissionCents, 3000); assert.equal(audit.entries[0].after.commissionCents, 0);
  assert.equal((await (await submit()).json()).duplicate, true); assert.equal((await (await call('/api/portal')).json()).sales[0].cancelledAt, sale.cancelledAt);
  assert.equal((await cancel('Repetido')).status, 409);
});
test('cancelamento bloqueia repasse sem cobertura e mantém pagamentos já feitos sem cobrar novamente', async t => {
  for (const paid of [false, true]) await t.test(paid ? 'repasse já pago' : 'pedido em análise', async t => {
    const { call, submit, store } = await fixture(t); await submit();
    await call('/api/profile', tokenA, { method: 'PATCH', body: JSON.stringify({ name: 'Teste', email: '', phone: '', pixType: 'email', pixKey: 'fixture@example.com', pixOwner: 'Pessoa de teste' }) });
    const initial = await (await call('/api/portal')).json();
    const request = await (await legacyRequest(store, tokenA, { amount: '20' })).json();
    const finish = (status: string) => call('/api/admin/payouts/' + request.id, adminKey, { method: 'PATCH', body: JSON.stringify({ status, note: 'Conferência de teste' }) });
    if (paid) assert.equal((await finish('paid')).status, 200);
    assert.equal((await call('/api/admin/sales/' + initial.sales[0].id + '/cancel', adminKey, { method: 'POST', body: JSON.stringify({ note: 'Aprovação incorreta' }) })).status, 200);
    let portal = await (await call('/api/portal')).json();
    assert.equal(portal.finance.availableCents, -2000); assert.equal(portal.finance.grossCents, 0);
    if (paid) {
      assert.equal(portal.payouts[0].status, 'paid'); assert.equal(portal.payouts[0].withdrawalFeeCents, 250); assert.equal(portal.payouts[0].gatewayFeeCents, 500);
      assert.equal(portal.finance.paidPayoutNetCents, 1750);
    } else {
      const blocked = await finish('paid'); assert.equal(blocked.status, 400); assert.match((await blocked.json()).error, /Saldo insuficiente/);
      portal = await (await call('/api/portal')).json(); assert.equal(portal.payouts[0].status, 'pending'); assert.equal(portal.payouts[0].withdrawalFeeCents, 0);
      assert.equal((await finish('cancelled')).status, 200);
      assert.equal((await (await call('/api/portal')).json()).finance.availableCents, 0);
    }
  });
});
test('fila administrativa pagina, filtra por atendente e não expõe tokens', async t => {
  const { call, submit, a } = await fixture(t, { approveSales: false });
  const payload = batch(); payload.sales = Array.from({ length: 10 }, () => ({ ...payload.sales[0] }));
  for (let index = 0; index < 6; index++) assert.equal((await submit(payload, `fixture_pagination_${index}`)).status, 200);
  const page = await (await call(`/api/admin/sales?status=pending&attendantId=${a.id}&page=2`, adminKey)).json();
  assert.equal(page.total, 60); assert.equal(page.sales.length, 10); assert.equal(page.page, 2);
  assert.equal(JSON.stringify(page).includes(tokenA), false);
  assert.equal((await call('/api/admin/sales?status=invalid', adminKey)).status, 400);
  assert.equal((await call('/api/admin/sales?page=0', adminKey)).status, 400);
});
test('migração mantém vendas anteriores aprovadas e persiste decisões e novos lançamentos pendentes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-sale-review-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Histórico revisão', 1000, tokenA));
    (await store.recordSales({ id: account.id }, batch(), 'fixture_legacy_sale_before_review'));
    store.db.exec('DROP INDEX sales_status_created; ALTER TABLE sales DROP COLUMN status; ALTER TABLE sales DROP COLUMN review_note; ALTER TABLE sales DROP COLUMN reviewed_at;');
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.sales({ id: account.id }))[0].status, 'approved');
    (await store.recordSales({ id: account.id }, batch(), 'fixture_sale_after_review_migration'));
    const pending = (await store.sales({ id: account.id })).find(sale => sale.status === 'pending')!;
    (await store.reviewSale(pending.id, { status: 'rejected', note: 'Print ilegível' }));
    store.close(); store = await PortalStore.open(file);
    const reviewed = (await store.sales({ id: account.id })).find(sale => sale.id === pending.id)!;
    assert.equal(reviewed.status, 'rejected'); assert.equal(reviewed.reviewNote, 'Print ilegível'); assert.ok(reviewed.reviewedAt);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('limite novo do checkout preserva taxas de vendas antigas acima de R$ 3.000', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-checkout-limit-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Histórico limite', 1000, tokenA));
    store.db.exec("UPDATE checkouts SET max_amount_cents = NULL, tier_above_cents = 100000, tier_fee_bps = 2500, tier_fixed_fee_cents = 199 WHERE id = 'main'; DELETE FROM schema_migrations WHERE id = 'checkout-maximum-3000-v2';");
    const payload = batch(); payload.sales[0].amount = '3000,01';
    (await store.recordSales({ id: account.id }, payload, 'fixture_sale_before_maximum'));
    const sale = (await store.sales({ id: account.id }))[0]; (await store.reviewSale(sale.id, { status: 'approved', note: 'Histórico' }));
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.sales({ id: account.id }))[0].feeCents, 75199);
    assert.equal((await store.sales({ id: account.id }))[0].status, 'approved');
    assert.equal((await store.checkouts()).find(item => item.id === 'main')!.higherTier, null);
    await assert.rejects(async () => (await store!.recordSales({ id: account.id }, payload, 'fixture_sale_after_maximum')), /valor máximo/);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('padrão de 50% divide taxas do gateway e do saque em 50% para cada parte sem aceitar valores manipulados', async t => {
  const { call, submit, store } = await fixture(t, { defaultCheckoutRates: true });
  const token = 'fixture_fifty_percent_attendant_01234567890123456789';
  const created = await call('/api/admin/attendants', adminKey, { method: 'POST', body: JSON.stringify({ name: 'Regra de 50%', token }) });
  assert.equal(created.status, 201);
  const account = await created.json();
  assert.equal((await (await call('/api/portal', token)).json()).profile.commissionBps, 5000);
  const payload = batch(); payload.sales = ['main', 'pix'].map(checkoutId => ({ ...payload.sales[0], amount: '100', checkoutId, commissionBps: 10000, commissionMode: 'net-share', feeCents: 0, attendantFeeCents: 0 }));
  assert.equal((await submit(payload, 'fixture_fifty_percent_sale', token)).status, 200);
  let portal = await (await call('/api/portal', token)).json();
  assert.equal(portal.finance.availableCents, 8716); assert.equal(portal.finance.businessShareCents, 8717); assert.equal(portal.finance.transactionFeeCents, 1284); assert.equal(portal.finance.gatewayFeeCents, 2567); assert.equal(portal.finance.businessGatewayFeeCents, 1283);
  assert.deepEqual(portal.sales.map((sale: { attendantFeeCents: number }) => sale.attendantFeeCents).sort((a: number, b: number) => a - b), [434, 850]);
  assert.ok(portal.sales.every((sale: { commissionBps: number; commissionMode: string }) => sale.commissionBps === 5000 && sale.commissionMode === 'gross-share-less-fees'));
  await call(`/api/admin/attendants/${account.attendantId}/costs`, adminKey, { method: 'POST', body: JSON.stringify({ date: businessToday(), ads: '2', withdrawalFee: '0' }) });
  await call('/api/profile', token, { method: 'PATCH', body: JSON.stringify({ name: 'Regra 50', email: '', phone: '', pixType: 'email', pixKey: 'fifty@example.com', pixOwner: 'Regra 50' }) });
  const request = (amount: string) => legacyRequest(store, token, { amount, withdrawalFeeCents: 0, status: 'paid' });
  assert.equal((await request('2,50')).status, 400);
  assert.equal((await request('85,17')).status, 400);
  const concurrent = await Promise.all([request('85,16'), request('85,16')]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 400]);
  const payout = await concurrent.find(response => response.status === 201)!.json();
  assert.equal(payout.withdrawalFeeCents, 0); assert.equal(payout.amountCents, 8516); assert.equal(payout.status, 'pending');
  portal = await (await call('/api/portal', token)).json();
  assert.equal(portal.finance.availableCents, 0); assert.equal(portal.finance.withdrawalFeeCents, 0);
  const finish = (id: string, status: string) => call('/api/admin/payouts/' + id, adminKey, { method: 'PATCH', body: JSON.stringify({ status, note: 'Teste sintético', withdrawalFeeCents: 0 }) });
  assert.equal((await finish(payout.id, 'cancelled')).status, 200);
  portal = await (await call('/api/portal', token)).json();
  assert.equal(portal.finance.availableCents, 8516); assert.equal(portal.finance.withdrawalFeeCents, 0);
  const second = await (await request('85,16')).json();
  const paidTwice = await Promise.all([finish(second.id, 'paid'), finish(second.id, 'paid')]);
  assert.deepEqual(paidTwice.map(response => response.status).sort(), [200, 400]);
  portal = await (await call('/api/portal', token)).json();
  assert.equal(portal.finance.withdrawalFeeCents, 250); assert.equal(portal.payouts.find((item: { id: string }) => item.id === second.id).withdrawalFeeCents, 250);
  assert.equal(portal.finance.availableCents, 0); assert.equal(portal.finance.paidPayoutNetCents, 8266); assert.equal(portal.finance.feeCents, 1534);
  assert.equal(portal.payouts.find((item: { id: string }) => item.id === second.id).gatewayFeeCents, 500);
  assert.equal((await finish(second.id, 'paid')).status, 400);
});

test('migração para repasses manuais libera a reserva antiga do MG, preserva PIX pagos e não repete a liberação', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-manual-migration-')), path = join(directory, 'portal.sqlite');
  let store = await PortalStore.open(path);
  try {
    const account = await store.createAttendant('MG de teste', 5000, tokenA), auth = { id: account.id };
    const input = batch(); input.sales = ['73.10', '73.10', '73.10', '150'].map(amount => ({ ...input.sales[0], amount }));
    await store.recordSales(auth, input, 'fixture_mg_manual_migration');
    for (const sale of await store.sales(auth)) await store.reviewSale(sale.id, { status: 'approved', note: 'Conferida' });
    await store.saveProfile(auth, { name: 'MG de teste', email: '', phone: '', pixType: 'email', pixKey: 'mg-fixture@example.com', pixOwner: 'Pessoa de teste' });
    await store.setCosts(account.id, businessToday(), 7074, 0);
    const request = await store.requestPayout(auth, { amount: '65.79' });
    const cancelledSale = (await store.sales(auth)).find(sale => sale.amountCents === 15000)!; await store.cancelSale(cancelledSale.id, { note: 'Aprovação incorreta' });
    assert.equal((await store.portal(auth)).finance.availableCents, -4632);
    const paidAccount = await store.createAttendant('Pagamento preservado', 5000, tokenB), paidAuth = { id: paidAccount.id };
    await store.recordSales(paidAuth, batch(), 'fixture_migration_paid_sale'); await store.reviewSale((await store.sales(paidAuth))[0].id, { status: 'approved', note: '' });
    await store.saveProfile(paidAuth, { name: 'Pagamento preservado', email: '', phone: '', pixType: 'email', pixKey: 'paid-fixture@example.com', pixOwner: 'Pessoa de teste' });
    await store.recordManualPayout({ attendantId: paidAccount.id, amount: '10', note: 'PIX já realizado' }, 'fixture_paid_preserved_0123456789');
    const paid = (await store.payouts(paidAuth))[0];
    await store.sql.prepare('DELETE FROM schema_migrations WHERE id = ?').run('admin-manual-payouts-v1');
    store.close(); store = await PortalStore.open(path);
    const portal = await store.portal(auth); assert.equal(portal.finance.grossCents, 21930); assert.equal(portal.finance.commissionCents, 9021);
    assert.equal(portal.finance.adsCents, 7074); assert.equal(portal.finance.availableCents, 1947); assert.equal(portal.finance.pendingPayoutCents, 0);
    assert.equal(portal.payouts[0].id, request.id); assert.equal(portal.payouts[0].status, 'cancelled'); assert.equal(portal.payouts[0].withdrawalFeeCents, 0);
    assert.deepEqual((await store.payouts(paidAuth))[0], paid);
    const events = async () => Number((await store.sql.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action = 'payout.cancelled' AND target_id = ?").get(request.id))!.count);
    assert.equal(await events(), 1); store.close(); store = await PortalStore.open(path); assert.equal(await events(), 1); assert.equal((await store.portal(auth)).finance.availableCents, 1947);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
test('migração mantém regras e saques históricos e aplica 50% apenas aos próximos lançamentos', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-earnings-upgrade-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Histórico financeiro', 1000, tokenA)), auth = { id: account.id };
    const payload = batch(); payload.sales[0].amount = '100';
    (await store.recordSales(auth, payload, 'fixture_legacy_earnings_sale'));
    const sale = (await store.sales(auth))[0]; (await store.reviewSale(sale.id, { status: 'approved', note: '' }));
    (await store.saveProfile(auth, { name: 'Histórico', email: '', phone: '', pixType: 'email', pixKey: 'legacy@example.com', pixOwner: 'Histórico' }));
    store.db.exec("UPDATE sales SET commission_mode = 'net-share'");
    const historical = (await store.requestPayout(auth, { amount: '8' }));
    store.db.exec('ALTER TABLE sales DROP COLUMN commission_mode; ALTER TABLE sales DROP COLUMN attendant_fee_cents; ALTER TABLE payouts DROP COLUMN withdrawal_fee_cents;');
    store.db.prepare('DELETE FROM schema_migrations WHERE id = ?').run('attendant-gross-share-50-v1');
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.profile(auth)).commissionBps, 5000);
    assert.equal((await store.sales(auth))[0].commissionBps, 1000); assert.equal((await store.sales(auth))[0].commissionMode, 'net-share');
    assert.equal((await store.payouts(auth))[0].id, historical.id); assert.equal((await store.payouts(auth))[0].withdrawalFeeCents, 0);
    assert.equal((await store.portal(auth)).finance.availableCents, 30);
    (await store.recordSales(auth, payload, 'fixture_new_earnings_sale'));
    const next = (await store.sales(auth)).find(item => item.id !== sale.id)!; (await store.reviewSale(next.id, { status: 'approved', note: '' }));
    assert.equal((await store.portal(auth)).finance.availableCents, 4180);
    // Restarting never resets a later administrative override or changes stored sale snapshots.
    store.db.prepare('UPDATE attendants SET commission_bps = 6000 WHERE id = ?').run(account.id);
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.profile(auth)).commissionBps, 6000); assert.equal((await store.portal(auth)).finance.availableCents, 4180);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('migração remove tarifas antecipadas de pedidos em análise sem alterar repasses já pagos', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-payout-fee-upgrade-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Repasse de teste', 5000, tokenA)), auth = { id: account.id };
    (await store.recordSales(auth, batch(), 'fixture_payout_fee_migration'));
    (await store.reviewSale((await store.sales(auth))[0].id, { status: 'approved', note: '' }));
    (await store.saveProfile(auth, { name: 'Repasse de teste', email: '', phone: '', pixType: 'email', pixKey: 'payout@example.com', pixOwner: 'Teste' }));
    const paid = (await store.requestPayout(auth, { amount: '10' })); (await store.markPayout(paid.id, 'paid', 'Pagamento sintético'));
    store.db.prepare('UPDATE payouts SET withdrawal_fee_cents = 500 WHERE id = ?').run(paid.id);
    const pending = (await store.requestPayout(auth, { amount: '10' }));
    const cancelled = (await store.requestPayout(auth, { amount: '10' })); (await store.markPayout(cancelled.id, 'cancelled', 'Cancelamento sintético'));
    store.db.prepare('UPDATE payouts SET withdrawal_fee_cents = 500 WHERE id IN (?, ?)').run(pending.id, cancelled.id);
    store.db.prepare('DELETE FROM schema_migrations WHERE id = ?').run('payout-fee-on-payment-v1');
    const paidAt = (await store.payouts(auth)).find(item => item.id === paid.id)!.paidAt, balance = (await store.portal(auth)).finance.availableCents;
    store.close(); store = await PortalStore.open(file);
    const payouts = (await store.payouts(auth));
    assert.equal(payouts.find(item => item.id === pending.id)!.withdrawalFeeCents, 0);
    assert.equal(payouts.find(item => item.id === cancelled.id)!.withdrawalFeeCents, 0);
    assert.equal(payouts.find(item => item.id === paid.id)!.withdrawalFeeCents, 500);
    assert.equal(payouts.find(item => item.id === paid.id)!.paidAt, paidAt);
    assert.equal((await store.portal(auth)).finance.availableCents, balance);
    assert.equal((await store.portal(auth)).finance.withdrawalFeeCents, 500);
    (await store.markPayout(pending.id, 'paid', 'Pagamento posterior'));
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.portal(auth)).finance.withdrawalFeeCents, 750);
    assert.equal((await store.portal(auth)).finance.availableCents, balance);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('migração mantém taxas inteiras históricas e salva o rateio das próximas vendas e repasses', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-gateway-share-')), file = join(directory, 'portal.sqlite');
  let store: PortalStore | undefined;
  try {
    store = await PortalStore.open(file); const account = (await store.createAttendant('Rateio gateway', 5000, tokenA)), auth = { id: account.id };
    const payload = batch(); payload.sales[0].amount = '100';
    (await store.recordSales(auth, payload, 'fixture_gateway_before_share'));
    const historical = (await store.sales(auth))[0]; (await store.reviewSale(historical.id, { status: 'approved', note: '' }));
    store.db.exec('UPDATE sales SET attendant_fee_cents = fee_cents');
    (await store.saveProfile(auth, { name: 'Rateio gateway', email: '', phone: '', pixType: 'email', pixKey: 'share@example.com', pixOwner: 'Teste' }));
    const payout = (await store.requestPayout(auth, { amount: '30' })); (await store.markPayout(payout.id, 'paid', 'Repasse histórico sintético'));
    store.db.prepare('UPDATE payouts SET withdrawal_fee_cents = 500 WHERE id = ?').run(payout.id);
    store.db.exec('ALTER TABLE sales DROP COLUMN attendant_fee_cents; ALTER TABLE payouts DROP COLUMN gateway_fee_cents;');
    store.close(); store = await PortalStore.open(file);
    assert.equal((await store.sales(auth))[0].attendantFeeCents, null); assert.equal((await store.portal(auth)).finance.availableCents, 301);
    assert.equal((await store.payouts(auth))[0].withdrawalFeeCents, 500); assert.equal((await store.payouts(auth))[0].gatewayFeeCents, 500);
    (await store.recordSales(auth, payload, 'fixture_gateway_after_share'));
    const next = (await store.sales(auth)).find(item => item.id !== historical.id)!;
    assert.equal(next.attendantFeeCents, 850); (await store.reviewSale(next.id, { status: 'approved', note: '' }));
    assert.equal((await store.portal(auth)).finance.availableCents, 4451);
    (await store.adminSetCheckout('main', { name: 'Nova tarifa', fee: '20' }));
    store.close(); store = await PortalStore.open(file);
    const saved = (await store.sales(auth)).find(item => item.id === next.id)!;
    assert.equal(saved.feeCents, 1699); assert.equal(saved.attendantFeeCents, 850);
    assert.equal((await store.portal(auth)).finance.availableCents, 4451);
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('conciliação da Beehive resolve um envio incerto, preserva o destino e não duplica uma taxa zero', async t => {
  const { store, records, reconcile } = await reconciliationFixture(t);
  const reference = randomUUID();
  await store.sql.prepare(`INSERT INTO gateway_withdrawals
    (id,provider,amount_cents,fee_cents,bank_summary,destination_hash,created_at,status)
    VALUES (?,'beehive',10000,333,'{}','destino','2025-01-10T22:45:00Z','unknown')`).run(reference);
  records.set('654', { externalRef: reference, fee: 0 });
  const results = await Promise.all([reconcile('654', 10000), reconcile('654', 10000)]);
  assert.deepEqual(results.map(r => r.outcome).sort(), ['existing', 'imported']);
  const rows = await store.sql.prepare('SELECT * FROM gateway_withdrawals').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, reference);
  assert.equal(rows[0].status, 'paid');
  assert.equal(rows[0].fee_cents, 0);
  assert.equal(rows[0].destination_hash, 'destino');
  assert.equal((await store.sql.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='gateway.reconciled'").get())?.n, 1);
  records.set('655', { externalRef: reference });
  assert.equal((await reconcile('655')).outcome, 'unverified');
});
