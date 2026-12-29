import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient } from '@libsql/client';
import { PortalStore } from '../server/store.ts';
import { createVercelHandler } from '../server/vercel.ts';
import { libsqlDatabase } from '../server/turso-database.ts';
import type { VerifiedCheckoutSale } from '../server/checkout-sales.ts';
import { businessToday } from '../src/domain.ts';
import type { ReferralAdminView, ReferralApproval, ReferralMyView, ReferralPublicInvite } from '../src/referral-domain.ts';
import { referralPayoutsCsv } from '../src/admin-domain.ts';

const adminKey = 'fixture_referrals_admin_012345678901234567890123456789';
const anaToken = 'fixture_referrals_ana_012345678901234567890123456789';
const otherToken = 'fixture_referrals_outro_012345678901234567890123456789';
const env = { TURSO_DATABASE_URL: 'libsql://fixture.invalid', TURSO_AUTH_TOKEN: 'fixture_private_database_token', BRAVUS_ADMIN_KEY: adminKey };
type Call = (path: string, key?: string, init?: RequestInit) => Promise<Response>;

async function serve(t: TestContext, handler: ReturnType<typeof createVercelHandler>): Promise<Call> {
  const server = createServer(handler); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (path, key = '', init = {}) => fetch(base + path, { ...init, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json', ...init.headers } });
}
async function sqliteFixture(t: TestContext) {
  const store = await PortalStore.open(':memory:');
  t.after(() => { store.close(); });
  const ana = await store.createAttendant('Ana Indicadora', 5000, anaToken);
  const call = await serve(t, createVercelHandler({ environment: () => env, openStore: async () => store }));
  return { store, call, ana };
}
async function enablePilot(call: Call, ...accountIds: string[]) {
  const response = await call('/api/admin/referrals/pilot', adminKey, { method: 'POST', body: JSON.stringify({ enabled: true, accounts: accountIds.map(accountId => ({ accountId, enabled: true })) }) });
  assert.equal(response.status, 200, await response.clone().text());
}
async function createInvite(call: Call, token = anaToken) {
  const response = await call('/api/referrals/invites', token, { method: 'POST' });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json() as Promise<{ id: string; token: string; expiresAt: string }>;
}
function applyInvite(call: Call, inviteToken: string, body: unknown) {
  return call(`/api/referrals/invite/${inviteToken}`, '', { method: 'POST', body: JSON.stringify(body) });
}
async function adminView(call: Call, query = ''): Promise<ReferralAdminView> {
  return await (await call('/api/admin/referrals' + (query ? '?' + query : ''), adminKey)).json() as ReferralAdminView;
}

test('fluxo completo: Ana convida, Bruno cadastra, a administração aprova e a grade mostra o vínculo', async t => {
  const { call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  assert.match(invite.token, /^[A-Za-z0-9_-]{43}$/);
  const publicView = await (await call(`/api/referrals/invite/${invite.token}`)).json() as ReferralPublicInvite;
  assert.equal(publicView.state, 'active');
  assert.equal(publicView.referrerName, 'Ana Indicadora');
  const submitted = await applyInvite(call, invite.token, { name: 'Bruno Indicado', contact: 'bruno@example.com', policyAccepted: true });
  assert.equal(submitted.status, 201, await submitted.clone().text());
  const view = await adminView(call);
  const application = view.applications.find(item => item.candidateName === 'Bruno Indicado');
  assert.ok(application); assert.equal(application.state, 'pending'); assert.equal(application.referrerName, 'Ana Indicadora');
  const approved = await call(`/api/admin/referrals/applications/${application.id}/approve`, adminKey, { method: 'POST', body: JSON.stringify({ accountKind: 'attendant' }) });
  assert.equal(approved.status, 200, await approved.clone().text());
  const approval = await approved.json() as ReferralApproval;
  assert.equal(approval.duplicate, false); assert.ok(approval.token); assert.equal(approval.accountName, 'Bruno Indicado');
  const grid = await adminView(call);
  assert.equal(grid.grid.length, 1);
  assert.equal(grid.grid[0].referrerName, 'Ana Indicadora');
  assert.equal(grid.grid[0].inviteeName, 'Bruno Indicado');
  assert.equal(grid.applications[0].state, 'approved');
  const repeated = await call(`/api/admin/referrals/applications/${application.id}/approve`, adminKey, { method: 'POST', body: '{}' });
  assert.equal(repeated.status, 200);
  const repeat = await repeated.json() as ReferralApproval;
  assert.equal(repeat.duplicate, true); assert.equal(repeat.accountId, approval.accountId); assert.equal(repeat.token, null);
  const after = await adminView(call);
  assert.equal(after.grid.length, 1);
  const portal = await call('/api/portal', approval.token!);
  assert.equal(portal.status, 200);
});

test('duas aprovações simultâneas criam uma conta e um vínculo', async t => {
  const { call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno', contact: 'bruno2@example.com', policyAccepted: true });
  const view = await adminView(call);
  const id = view.applications[0].id;
  const results = await Promise.all([
    call(`/api/admin/referrals/applications/${id}/approve`, adminKey, { method: 'POST', body: '{}' }),
    call(`/api/admin/referrals/applications/${id}/approve`, adminKey, { method: 'POST', body: '{}' }),
  ]);
  assert.deepEqual(results.map(response => response.status), [200, 200]);
  const approvals = (await Promise.all(results.map(response => response.json()))) as ReferralApproval[];
  assert.deepEqual(approvals.map(item => item.duplicate).sort(), [false, true]);
  assert.equal(approvals[0].accountId, approvals[1].accountId);
  const dashboard = await (await call('/api/admin/dashboard', adminKey)).json() as { attendants: Array<{ name: string }> };
  assert.equal(dashboard.attendants.filter(item => item.name === 'Bruno').length, 1);
  const grid = await adminView(call);
  assert.equal(grid.grid.length, 1);
});

test('convite vencido, revogado e repetido recebem a resposta prevista', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const expired = await createInvite(call);
  await store.sql.prepare('UPDATE referral_invites SET expires_at = ? WHERE id = ?').run('2026-12-01T00:00:00.000Z', expired.id);
  assert.equal(((await (await call(`/api/referrals/invite/${expired.token}`)).json()) as ReferralPublicInvite).state, 'expired');
  assert.equal((await applyInvite(call, expired.token, { name: 'X', contact: 'x@example.com', policyAccepted: true })).status, 410);
  const revoked = await createInvite(call);
  assert.equal((await call(`/api/referrals/invites/${revoked.id}/revoke`, anaToken, { method: 'POST' })).status, 200);
  assert.equal(((await (await call(`/api/referrals/invite/${revoked.token}`)).json()) as ReferralPublicInvite).state, 'revoked');
  assert.equal((await applyInvite(call, revoked.token, { name: 'Y', contact: 'y@example.com', policyAccepted: true })).status, 409);
  const used = await createInvite(call);
  await applyInvite(call, used.token, { name: 'Z', contact: 'z@example.com', policyAccepted: true });
  assert.equal(((await (await call(`/api/referrals/invite/${used.token}`)).json()) as ReferralPublicInvite).state, 'used');
  assert.equal((await applyInvite(call, used.token, { name: 'W', contact: 'w@example.com', policyAccepted: true })).status, 409);
});

test('aprovação com indicador suspenso devolve conflito', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno', contact: 'bruno3@example.com', policyAccepted: true });
  await store.setAttendantActive(ana.id, { active: false });
  const view = await adminView(call);
  const approved = await call(`/api/admin/referrals/applications/${view.applications[0].id}/approve`, adminKey, { method: 'POST', body: '{}' });
  assert.equal(approved.status, 409);
});

test('contato duplicado bloqueia a aprovação até a resolução', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  const existente = await store.createAttendant('Bruno Existente', 5000, 'fixture_referrals_bruno_existente_01234567890123456789');
  await store.sql.prepare('UPDATE attendants SET email = ? WHERE id = ?').run('bruno@example.com', existente.id);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno Novo', contact: 'BRUNO@example.com', policyAccepted: true });
  const view = await adminView(call);
  const approved = await call(`/api/admin/referrals/applications/${view.applications[0].id}/approve`, adminKey, { method: 'POST', body: '{}' });
  assert.equal(approved.status, 409);
  assert.match(((await approved.json()) as { error: string }).error, /Contato já cadastrado/);
});

test('autoindicação é bloqueada no envio da solicitação', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await store.sql.prepare('UPDATE attendants SET email = ? WHERE id = ?').run('ana@example.com', ana.id);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  const response = await applyInvite(call, invite.token, { name: 'Ana Indicadora', contact: 'ANA@example.com', policyAccepted: true });
  assert.equal(response.status, 409);
  assert.match(((await response.json()) as { error: string }).error, /Autoindicação/);
});

test('acesso indevido: participante não lê a vista administrativa e só vê as próprias indicações', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  const outro = await store.createAttendant('Outro Vendedor', 5000, otherToken);
  await enablePilot(call, ana.id, outro.id);
  await createInvite(call);
  assert.equal((await call('/api/admin/referrals')).status, 401);
  const otherView = await (await call('/api/referrals/me', otherToken)).json() as ReferralMyView;
  assert.deepEqual(otherView.invites, []);
  assert.equal(otherView.pilotEnabled, true);
  const anaView = await (await call('/api/referrals/me', anaToken)).json() as ReferralMyView;
  assert.equal(anaView.invites.length, 1);
  assert.equal(anaView.pilotEnabled, true);
});

test('piloto desligado por padrão bloqueia a criação de convites', async t => {
  const { call } = await sqliteFixture(t);
  const response = await call('/api/referrals/invites', anaToken, { method: 'POST' });
  assert.equal(response.status, 403);
  const me = await (await call('/api/referrals/me', anaToken)).json() as ReferralMyView;
  assert.equal(me.pilotEnabled, false);
});

test('recusa encerra a solicitação e uma nova aprovação devolve conflito', async t => {
  const { call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno', contact: 'bruno-recusa@example.com', policyAccepted: true });
  const view = await adminView(call);
  const id = view.applications[0].id;
  assert.equal((await call(`/api/admin/referrals/applications/${id}/reject`, adminKey, { method: 'POST', body: JSON.stringify({ reason: 'Contato incompleto' }) })).status, 200);
  const after = await adminView(call);
  assert.equal(after.applications[0].state, 'rejected');
  assert.equal(after.applications[0].reason, 'Contato incompleto');
  assert.equal((await call(`/api/admin/referrals/applications/${id}/approve`, adminKey, { method: 'POST', body: '{}' })).status, 409);
});

test('pesquisa na grade filtra pelo nome do indicador ou do indicado', async t => {
  const { call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno Pesquisa', contact: 'bruno-pesquisa@example.com', policyAccepted: true });
  const view = await adminView(call);
  await call(`/api/admin/referrals/applications/${view.applications[0].id}/approve`, adminKey, { method: 'POST', body: '{}' });
  assert.equal((await adminView(call, 'q=ana')).grid.length, 1);
  assert.equal((await adminView(call, 'q=bruno pesquisa')).grid.length, 1);
  assert.equal((await adminView(call, 'q=nao-existe')).grid.length, 0);
});

test('conta com indicações não pode ser excluída (histórico preservado)', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno', contact: 'bruno-del@example.com', policyAccepted: true });
  const view = await adminView(call);
  await call(`/api/admin/referrals/applications/${view.applications[0].id}/approve`, adminKey, { method: 'POST', body: '{}' });
  await store.setAttendantActive(ana.id, { active: false });
  await assert.rejects(() => store.deleteRevokedAccount(ana.id), /indicações/);
});

test('migração repetível preserva banco com dados anteriores', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-referrals-')), file = join(directory, 'portal.sqlite');
  const first = await PortalStore.open(file);
  const ana = await first.createAttendant('Ana Antiga', 5000, anaToken);
  first.close();
  const second = await PortalStore.open(file);
  const third = await PortalStore.open(file);
  t.after(() => { second.close(); third.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal((await second.profile({ id: ana.id })).name, 'Ana Antiga');
  assert.equal((await second.referralPilotState()).enabled, false);
  assert.equal((await third.referralPilotState()).enabled, false);
});

test('fluxo completo em libSQL persistente entre instâncias', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bravus-referrals-libsql-')), file = join(directory, 'database.sqlite');
  const stores: PortalStore[] = [];
  const openStore = async () => {
    const client = createClient({ url: `file:${file}`, intMode: 'number', timeout: 0 });
    await client.execute('PRAGMA journal_mode = WAL');
    const store = await PortalStore.open(libsqlDatabase(client)); stores.push(store); return store;
  };
  t.after(async () => {
    for (const store of stores) { try { await store.sql.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ } store.close(); }
    // Windows may keep the file locked briefly after libsql closes; retry, then tolerate.
    try { rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (error) { if (process.platform !== 'win32') throw error; }
  });
  const call = await serve(t, createVercelHandler({ environment: () => env, openStore }));
  const created = await call('/api/admin/attendants', adminKey, { method: 'POST', body: JSON.stringify({ name: 'Ana LibSQL', token: anaToken }) });
  assert.equal(created.status, 201, await created.clone().text());
  const ana = await created.json() as { attendantId: string };
  await enablePilot(call, ana.attendantId);
  const invite = await createInvite(call);
  await applyInvite(call, invite.token, { name: 'Bruno LibSQL', contact: 'bruno-libsql@example.com', policyAccepted: true });
  const view = await adminView(call);
  const approved = await call(`/api/admin/referrals/applications/${view.applications[0].id}/approve`, adminKey, { method: 'POST', body: '{}' });
  assert.equal(approved.status, 200, await approved.clone().text());
  const approval = await approved.json() as ReferralApproval;
  const second = await serve(t, createVercelHandler({ environment: () => env, openStore }));
  const grid = await (await second('/api/admin/referrals', adminKey)).json() as ReferralAdminView;
  assert.equal(grid.grid.length, 1);
  assert.equal(grid.grid[0].inviteeName, 'Bruno LibSQL');
  assert.equal((await second('/api/portal', approval.token!)).status, 200);
});
// ---- F3 — comissão, estorno e repasse (escopo §5-§6) ----
const f3Actor = { id: 'admin-f3', name: 'Administração F3' };
const pngReceipt = { name: 'comprovante.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };

/** Liga o piloto, convida Bruno e o aprova (vínculo Ana → Bruno) e.zera a taxa do checkout 'main'. */
async function linkBruno(t: TestContext) {
  const fixture = await sqliteFixture(t);
  await enablePilot(fixture.call, fixture.ana.id);
  const invite = await createInvite(fixture.call);
  await applyInvite(fixture.call, invite.token, { name: 'Bruno Indicado', contact: 'bruno-f3@example.com', policyAccepted: true });
  const view = await adminView(fixture.call);
  const application = view.applications.find(item => item.candidateName === 'Bruno Indicado');
  assert.ok(application);
  const approved = await fixture.call(`/api/admin/referrals/applications/${application.id}/approve`, adminKey, { method: 'POST', body: JSON.stringify({ accountKind: 'attendant' }) });
  assert.equal(approved.status, 200, await approved.clone().text());
  const approval = await approved.json() as ReferralApproval;
  await fixture.store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null });
  await fixture.store.sql.prepare('UPDATE referrals SET activated_at = ? WHERE invitee_id = ?').run('2026-10-01T12:00:00.000Z', approval.accountId);
  return { ...fixture, brunoId: approval.accountId };
}

function recordSale(store: PortalStore, args: { accountId: string; amountCents: number; confirmedAt?: string; orderId?: string; checkoutOrigin?: string; provider?: string }) {
  const sale: VerifiedCheckoutSale & { accountId: string } = {
    orderId: args.orderId ?? randomUUID(), accountId: args.accountId, amountCents: args.amountCents,
    provider: args.provider ?? 'beehive', checkoutOrigin: args.checkoutOrigin, date: businessToday(), time: '12:00', receipt: pngReceipt,
    ...(args.confirmedAt === undefined ? {} : { confirmedAt: args.confirmedAt }),
  };
  return store.recordCheckoutSale(sale);
}

test('a regra de indicação aplica base, origem e estorno de um pagamento Horizon', async t => {
  const { call, store, ana, brunoId } = await linkBruno(t);
  await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '10', fixedFee: '0', higherTier: null });
  const checkoutOrigin = 'https://biotwoconfeccoes.online';
  const rule = { rate: '5', validFrom: '2026-12-01', calculationBase: 'after_checkout_fee', checkoutOrigins: [checkoutOrigin] };
  const saved = await call('/api/admin/referrals/rules', adminKey, { method: 'POST', body: JSON.stringify(rule) });
  assert.equal(saved.status, 200, await saved.clone().text());
  const view = await adminView(call);
  assert.equal(view.ruleState.rules[0].calculationBase, rule.calculationBase);
  assert.deepEqual(view.ruleState.rules[0].checkoutOrigins, [checkoutOrigin]);

  const input = { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z', provider: 'horizon' };
  const eligible = await recordSale(store, { ...input, checkoutOrigin });
  await recordSale(store, { ...input, checkoutOrigin: 'https://pagamento.bravuspix.shop' });
  await recordSale(store, input);
  await store.refundSale(eligible.saleId, { amount: '100,00' }, f3Actor);
  const statement = await store.myReferrals({ id: ana.id });
  assert.equal(statement.balanceCents, 1750);
  assert.equal(statement.earnings.find(entry => entry.saleId === eligible.saleId && entry.kind === 'credit')?.baseCents, 45000);
  assert.equal(statement.earnings.filter(entry => entry.status === 'review').length, 2);
});

test('cancelar venda com crédito em revisão preserva o saldo de uma venda elegível', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  await store.setReferralCostSettings({ capCents: 3000, periodDays: 30, fundedBy: 'Teste' }, f3Actor);
  const sale = { accountId: brunoId, amountCents: 50000, confirmedAt: new Date().toISOString() };
  await recordSale(store, sale);
  const reviewed = await recordSale(store, sale);
  await store.cancelSale(reviewed.saleId, { note: 'Cancelamento de venda em revisão' }, f3Actor);
  const statement = await store.myReferrals({ id: ana.id });
  assert.equal(statement.balanceCents, 2500);
  assert.equal(statement.earnings.filter(entry => entry.saleId === reviewed.saleId && entry.kind === 'cancellation').length, 0);
});

test('venda confirmada antes da aprovação do vínculo não gera crédito', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  await store.sql.prepare('UPDATE referrals SET activated_at = ? WHERE invitee_id = ?').run('2026-12-16T12:00:00.000Z', brunoId);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  assert.equal((await store.myReferrals({ id: ana.id })).balanceCents, 0);
});

test('F3: venda confirmada de R$ 500 a 5% credita R$ 25 para Ana; estorno de R$ 100 ajusta −R$ 5 e saldo R$ 20', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  assert.equal(sale.duplicate, false);
  let my = await store.myReferrals({ id: ana.id });
  assert.equal(my.currentRateBps, 500);
  assert.equal(my.balanceCents, 2500);
  const credit = my.earnings.find(item => item.kind === 'credit');
  assert.ok(credit); assert.equal(credit.status, 'credited'); assert.equal(credit.amountCents, 2500); assert.equal(credit.rateBps, 500);
  const refund = await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno parcial' }, f3Actor);
  assert.equal(refund.duplicate, false);
  my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balanceCents, 2000);
  const adjustment = my.earnings.find(item => item.kind === 'refund');
  assert.ok(adjustment); assert.equal(adjustment.amountCents, -500);
});

test('F3: segundo estorno usa o valor acumulado e lança apenas a nova diferença', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.refundSale(sale.saleId, { amount: '100,00', note: 'Primeiro estorno' }, f3Actor);
  await store.refundSale(sale.saleId, { amount: '50,00', note: 'Segundo estorno' }, f3Actor);
  const my = await store.myReferrals({ id: ana.id });
  // Base acumulada 35000 × 5% = 1750; saldo = 2500 − 500 − 250.
  assert.equal(my.balanceCents, 1750);
  const refunds = my.earnings.filter(item => item.kind === 'refund');
  assert.equal(refunds.length, 2);
  assert.deepEqual(refunds.map(item => item.amountCents).sort((a, b) => a - b), [-500, -250]);
});

test('F3: cancelamento da venda aprovada reverte o crédito até zero', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.cancelSale(sale.saleId, { note: 'Cancelamento total' }, f3Actor);
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balanceCents, 0);
  assert.ok(my.earnings.some(item => item.kind === 'cancellation' && item.amountCents === -2500));
});

test('F3: reentregar a mesma prova preserva um único crédito', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  const orderId = randomUUID();
  const first = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z', orderId });
  const second = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z', orderId });
  assert.equal(second.duplicate, true);
  assert.equal(second.saleId, first.saleId);
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.earnings.filter(item => item.kind === 'credit').length, 1);
  assert.equal(my.balanceCents, 2500);
});

test('F3: prova sem confirmedAt registra a venda e encaminha a elegibilidade para revisão', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  const orderId = randomUUID();
  await recordSale(store, { accountId: brunoId, amountCents: 50000, orderId });
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balanceCents, 0);
  assert.ok(my.earnings.some(item => item.kind === 'credit' && item.status === 'review'));
  // Reentregar a prova sem confirmedAt mantém um único lançamento em revisão.
  await recordSale(store, { accountId: brunoId, amountCents: 50000, orderId });
  const again = await store.myReferrals({ id: ana.id });
  assert.equal(again.earnings.filter(item => item.status === 'review').length, 1);
});

test('F3: venda com confirmedAt anterior à primeira regra fica fora do crédito automático', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-11-01T12:00:00.000Z' });
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balanceCents, 0);
  assert.ok(my.earnings.some(item => item.status === 'review'));
});

test('F3: alteração de vigência faz cada venda usar a regra do seu instante de confirmação', async t => {
  const { store, ana, brunoId } = await linkBruno(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-10T12:00:00.000Z' });
  await store.publishReferralRule({ rate: '8', validFrom: '2026-12-12' }, f3Actor);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-13T12:00:00.000Z' });
  const my = await store.myReferrals({ id: ana.id });
  const credits = my.earnings.filter(item => item.kind === 'credit' && item.status === 'credited');
  assert.equal(credits.length, 2);
  assert.equal(credits.find(item => item.confirmedAt === '2026-12-10T12:00:00.000Z')?.rateBps, 500);
  assert.equal(credits.find(item => item.confirmedAt === '2026-12-13T12:00:00.000Z')?.rateBps, 800);
  assert.equal(my.balanceCents, 6500);
});

test('F3: venda sem vínculo de indicação não gera crédito', async t => {
  const { store, ana } = await sqliteFixture(t);
  await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null });
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f3Actor);
  const outro = await store.createAttendant('Outro Vendedor', 5000, otherToken);
  await recordSale(store, { accountId: outro.id, amountCents: 50000, confirmedAt: '2026-12-15T12:00:00.000Z' });
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balanceCents, 0);
  assert.equal(my.earnings.length, 0);
});

test('F3: publica a taxa e preserva ajustes históricos após a remoção do estorno pela API', async t => {
  const { store, call, ana, brunoId } = await linkBruno(t);
  const published = await call('/api/admin/referrals/rules', adminKey, { method: 'POST', body: JSON.stringify({ rate: '5', validFrom: '2026-12-01' }) });
  assert.equal(published.status, 200, await published.clone().text());
  assert.equal(((await published.json()) as { currentRateBps: number | null }).currentRateBps, 500);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T12:00:00.000Z' });
  await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno histórico' }, f3Actor);
  const removedRoute = await call(`/api/admin/sales/${sale.saleId}/refund`, adminKey, { method: 'POST', body: JSON.stringify({ amount: '100,00' }) });
  assert.equal(removedRoute.status, 404, await removedRoute.clone().text());
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balanceCents, 2000);
});
// ---- F4 — repasse, reserva e conciliação (escopo §6) ----
const f4Actor = { id: 'admin-f4', name: 'Administração F4' };

/** Piloto ligado + vínculo Ana→Bruno + taxa 5% vigente; retorna o fixture com brunoId. */
async function f4Setup(t: TestContext) {
  const fixture = await linkBruno(t);
  await fixture.store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, f4Actor);
  return fixture;
}

test('F4: repasse do saldo passa de disponível para reservado e pago com comprovante', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno' }, f4Actor);
  let balances = await store.referralBalances(ana.id);
  assert.equal(balances.netCreditedCents, 2000);
  assert.equal(balances.availableCents, 2000);
  assert.equal(balances.retainedCents, 0);
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '20,00' }, 'f4-reserve-1', f4Actor);
  assert.equal(reserved.duplicate, false);
  assert.equal(reserved.payout.state, 'reserved');
  balances = await store.referralBalances(ana.id);
  assert.equal(balances.reservedCents, 2000);
  assert.equal(balances.availableCents, 0);
  const confirmed = await store.confirmReferralPayout(reserved.payout.id, { externalReference: 'EXT-F4-0001', receiptNote: 'PIX fictício R$ 20,00' }, f4Actor);
  assert.equal(confirmed.duplicate, false);
  assert.equal(confirmed.payout.state, 'confirmed');
  assert.equal(confirmed.payout.externalReference, 'EXT-F4-0001');
  balances = await store.referralBalances(ana.id);
  assert.equal(balances.paidCents, 2000);
  assert.equal(balances.availableCents, 0);
  const myView = await store.myReferrals({ id: ana.id });
  assert.equal(myView.payouts.length, 1);
  assert.equal(myView.payouts[0].state, 'confirmed');
});

test('F4: retenção mantém o crédito em reserva até o prazo e libera depois', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.setReferralPayoutSettings({ retentionDays: 30 }, f4Actor);
  let balances = await store.referralBalances(ana.id);
  assert.equal(balances.retainedCents, 2500);
  assert.equal(balances.availableCents, 0);
  await store.setReferralPayoutSettings({ retentionDays: 0 }, f4Actor);
  balances = await store.referralBalances(ana.id);
  assert.equal(balances.retainedCents, 0);
  assert.equal(balances.availableCents, 2500);
});

test('F4: duas reservas simultâneas com a mesma chave criam uma única reserva', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const results = await Promise.all([
    store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '20,00' }, 'f4-concurrent', f4Actor),
    store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '20,00' }, 'f4-concurrent', f4Actor),
  ]);
  assert.deepEqual(results.map(item => item.duplicate).sort(), [false, true]);
  assert.equal(results[0].payout.id, results[1].payout.id);
  assert.equal((await store.referralBalances(ana.id)).reservedCents, 2000);
});

test('F4: reserva acima do disponível cria conflito e não consome o saldo', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await assert.rejects(() => store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '50,00' }, 'f4-too-big', f4Actor), /Saldo disponível/);
  const balances = await store.referralBalances(ana.id);
  assert.equal(balances.reservedCents, 0);
  assert.equal(balances.availableCents, 2500);
});

test('F4: confirmar duas vezes devolve o mesmo resultado e a referência externa é única', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const first = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f4-confirm-1', f4Actor);
  const confirmed = await store.confirmReferralPayout(first.payout.id, { externalReference: 'EXT-F4-0002', receiptNote: 'Comprovante' }, f4Actor);
  assert.equal(confirmed.duplicate, false);
  const again = await store.confirmReferralPayout(first.payout.id, { externalReference: 'EXT-F4-0002', receiptNote: 'Comprovante' }, f4Actor);
  assert.equal(again.duplicate, true);
  assert.equal(again.payout.id, confirmed.payout.id);
  await assert.rejects(() => store.confirmReferralPayout(first.payout.id, { externalReference: 'EXT-F4-OUTRO' }, f4Actor), /outra referência externa/);
});

test('F4: cancelar reserva libera o saldo uma única vez', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f4-cancel-1', f4Actor);
  assert.equal((await store.referralBalances(ana.id)).reservedCents, 2500);
  const cancelled = await store.cancelReferralPayout(reserved.payout.id, f4Actor);
  assert.equal(cancelled.duplicate, false);
  assert.equal(cancelled.payout.state, 'cancelled');
  let balances = await store.referralBalances(ana.id);
  assert.equal(balances.reservedCents, 0);
  assert.equal(balances.availableCents, 2500);
  const again = await store.cancelReferralPayout(reserved.payout.id, f4Actor);
  assert.equal(again.duplicate, true);
  balances = await store.referralBalances(ana.id);
  assert.equal(balances.availableCents, 2500);
});

test('F4: estorno antes da confirmação devolve a reserva à revisão', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f4-review-1', f4Actor);
  await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno antes da confirmação' }, f4Actor);
  assert.equal((await store.referralBalances(ana.id)).reservedCents, 2500);
  assert.equal((await store.myReferrals({ id: ana.id })).payouts[0].state, 'review');
  const confirmed = await store.confirmReferralPayout(reserved.payout.id, { externalReference: 'EXT-F4-0003' }, f4Actor);
  assert.equal(confirmed.payout.state, 'confirmed');
});

test('F4: estorno após o repasse registra ajuste a compensar', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  const sale = await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f4-comp-1', f4Actor);
  await store.confirmReferralPayout(reserved.payout.id, { externalReference: 'EXT-F4-0004', receiptNote: 'PIX fictício' }, f4Actor);
  await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno após o repasse' }, f4Actor);
  const balances = await store.referralBalances(ana.id);
  assert.equal(balances.paidCents, 2500);
  assert.equal(balances.compensateCents, 500);
  assert.equal(balances.netCreditedCents, 2000);
  assert.equal(balances.availableCents, 0);
});

test('F4: pausa bloqueia convites e novos créditos mantendo repasses abertos e o histórico', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f4-pause-1', f4Actor);
  await store.setReferralPayoutSettings({ paused: true }, f4Actor);
  await assert.rejects(() => store.createReferralInvite({ id: ana.id }), /pausado/);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T16:00:00.000Z', orderId: randomUUID() });
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balances.netCreditedCents, 2500);
  assert.ok(my.earnings.some(item => item.kind === 'credit' && item.status === 'review'));
  const confirmed = await store.confirmReferralPayout(reserved.payout.id, { externalReference: 'EXT-F4-0005' }, f4Actor);
  assert.equal(confirmed.payout.state, 'confirmed');
});

test('F4: extrato de outra conta não expõe saldo nem repasse de Ana', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f4-perm-1', f4Actor);
  const anaView = await store.myReferrals({ id: ana.id });
  const brunoView = await store.myReferrals({ id: brunoId });
  assert.equal(anaView.balances.netCreditedCents, 2500);
  assert.equal(anaView.payouts.length, 1);
  assert.equal(brunoView.balances.netCreditedCents, 0);
  assert.equal(brunoView.balances.availableCents, 0);
  assert.deepEqual(brunoView.payouts, []);
  assert.deepEqual(brunoView.earnings, []);
});

test('F4: rotas HTTP de reserva, confirmação, cancelamento e configuração', async t => {
  const { store, call, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const settings = await call('/api/admin/referrals/settings', adminKey, { method: 'POST', body: JSON.stringify({ retentionDays: 0 }) });
  assert.equal(settings.status, 200, await settings.clone().text());
  const first = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount: '25,00', requestKey: 'f4-http-1' }) });
  assert.equal(first.status, 201, await first.clone().text());
  const firstBody = await first.json() as { payout: { id: string } };
  const cancelled = await call(`/api/admin/referrals/payouts/${firstBody.payout.id}/cancel`, adminKey, { method: 'POST', body: '{}' });
  assert.equal(cancelled.status, 200, await cancelled.clone().text());
  const second = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount: '25,00', requestKey: 'f4-http-2' }) });
  assert.equal(second.status, 201, await second.clone().text());
  const secondBody = await second.json() as { payout: { id: string } };
  const confirmed = await call(`/api/admin/referrals/payouts/${secondBody.payout.id}/confirm`, adminKey, { method: 'POST', body: JSON.stringify({ externalReference: 'EXT-F4-HTTP', receiptNote: 'PIX fictício' }) });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const view = await adminView(call);
  assert.equal(view.payouts.length, 2);
  assert.equal(view.payouts.find(item => item.state === 'confirmed')?.externalReference, 'EXT-F4-HTTP');
  assert.equal(view.settings.retentionDays, 0);
  assert.equal(view.beneficiaryBalances.length, 1);
  assert.equal(view.beneficiaryBalances[0].balances.paidCents, 2500);
  const csv = await call('/api/admin/referrals/payouts.csv', adminKey);
  assert.equal(csv.status, 200, await csv.clone().text());
  assert.ok((csv.headers.get('content-type') ?? '').includes('text/csv'));
});
// ---- F5 — valor mínimo de repasse (configuração administrativa; escopo §6) ----
const f5Actor = { id: 'admin-f5', name: 'Administração F5' };

test('F5: reserva abaixo do valor mínimo é recusada e não consome saldo', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.setReferralPayoutSettings({ minimumCents: 2500 }, f5Actor);
  await assert.rejects(() => store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '20,00' }, 'f5-below-min', f5Actor), /valor mínimo/);
  const balances = await store.referralBalances(ana.id);
  assert.equal(balances.reservedCents, 0);
  assert.equal(balances.availableCents, 2500);
});

test('F5: reserva igual ao valor mínimo é aceita e reserva o saldo', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.setReferralPayoutSettings({ minimumCents: 2500 }, f5Actor);
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '25,00' }, 'f5-equal-min', f5Actor);
  assert.equal(reserved.duplicate, false);
  assert.equal(reserved.payout.state, 'reserved');
  const balances = await store.referralBalances(ana.id);
  assert.equal(balances.reservedCents, 2500);
  assert.equal(balances.availableCents, 0);
});

test('F5: reserva acima do saldo disponível mantém o conflito com o mínimo configurado', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.setReferralPayoutSettings({ minimumCents: 1000 }, f5Actor);
  await assert.rejects(() => store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '50,00' }, 'f5-above-available', f5Actor), /Saldo disponível/);
  const balances = await store.referralBalances(ana.id);
  assert.equal(balances.reservedCents, 0);
  assert.equal(balances.availableCents, 2500);
});

test('F5: mínimo desativado (0) preserva o comportamento atual da reserva', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  await store.setReferralPayoutSettings({ minimumCents: 2500 }, f5Actor);
  await store.setReferralPayoutSettings({ minimumCents: 0 }, f5Actor);
  assert.equal((await store.referralPayoutSettings()).minimumCents, 0);
  const reserved = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '20,00' }, 'f5-min-disabled', f5Actor);
  assert.equal(reserved.payout.state, 'reserved');
  assert.equal((await store.referralBalances(ana.id)).reservedCents, 2000);
});

test('F5: rota HTTP publica o mínimo e recusa a reserva abaixo dele', async t => {
  const { store, call, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const settings = await call('/api/admin/referrals/settings', adminKey, { method: 'POST', body: JSON.stringify({ minimumCents: 2500 }) });
  assert.equal(settings.status, 200, await settings.clone().text());
  assert.equal(((await settings.json()) as { minimumCents: number }).minimumCents, 2500);
  const below = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount: '20,00', requestKey: 'f5-http-below-min' }) });
  assert.equal(below.status, 400);
  assert.match(((await below.json()) as { error: string }).error, /valor mínimo/);
  const equal = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount: '25,00', requestKey: 'f5-http-equal-min' }) });
  assert.equal(equal.status, 201, await equal.clone().text());
});
// ---- F5 — janela do piloto e limite de vagas (item 1) ----

test('F5: janela do piloto bloqueia convite e aprovação fora das datas e reabre dentro delas', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true, validFrom: '2026-12-01', validTo: '2026-12-31' }] }, f5Actor);
  const invite = await createInvite(call);
  await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true, validFrom: '2027-01-01', validTo: '2027-12-31' }] }, f5Actor);
  assert.equal((await call('/api/referrals/invites', anaToken, { method: 'POST' })).status, 403);
  await applyInvite(call, invite.token, { name: 'Bruno Janela', contact: 'bruno-janela@example.com', policyAccepted: true });
  const view = await adminView(call);
  const application = view.applications.find(item => item.candidateName === 'Bruno Janela');
  assert.ok(application);
  assert.equal((await call(`/api/admin/referrals/applications/${application.id}/approve`, adminKey, { method: 'POST', body: '{}' })).status, 403);
  await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true, validFrom: '2026-12-01', validTo: '2026-12-31' }] }, f5Actor);
  assert.equal((await call(`/api/admin/referrals/applications/${application.id}/approve`, adminKey, { method: 'POST', body: '{}' })).status, 200);
  const state = await store.referralPilotState();
  assert.equal(state.accounts.find(item => item.accountId === ana.id)?.validFrom, '2026-12-01');
  assert.equal(state.accounts.find(item => item.accountId === ana.id)?.validTo, '2026-12-31');
});

test('F5: venda confirmada dentro da janela credita mesmo com a prova recebida depois do fim', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true, validFrom: '2026-12-01', validTo: '2026-12-15' }] }, f5Actor);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balances.netCreditedCents, 2500);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-16T15:00:00.000Z', orderId: randomUUID() });
  const after = await store.myReferrals({ id: ana.id });
  assert.equal(after.balances.netCreditedCents, 2500);
  const review = after.earnings.filter(item => item.kind === 'credit' && item.status === 'review');
  assert.equal(review.length, 1);
  assert.match(review[0].note, /fora da janela/);
});

test('F5: limite de vagas resolve a última vaga entre duas aprovações simultâneas', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true }], slotsPerReferrer: 1 }, f5Actor);
  const first = await createInvite(call);
  const second = await createInvite(call);
  await applyInvite(call, first.token, { name: 'Bruno Vaga A', contact: 'bruno-vaga-a@example.com', policyAccepted: true });
  await applyInvite(call, second.token, { name: 'Bruno Vaga B', contact: 'bruno-vaga-b@example.com', policyAccepted: true });
  const view = await adminView(call);
  const ids = view.applications.filter(item => item.state === 'pending').map(item => item.id);
  assert.equal(ids.length, 2);
  const results = await Promise.all(ids.map(id => call(`/api/admin/referrals/applications/${id}/approve`, adminKey, { method: 'POST', body: '{}' })));
  assert.deepEqual(results.map(item => item.status).sort(), [200, 409]);
  const grid = await adminView(call);
  assert.equal(grid.grid.length, 1);
  assert.equal((await store.referralPilotState()).slotsPerReferrer, 1);
});

test('F5: vagas ilimitadas (0) aprovam duas indicações e contas sem datas permanecem abertas', async t => {
  const { store, call, ana } = await sqliteFixture(t);
  await enablePilot(call, ana.id);
  assert.equal((await store.referralPilotState()).slotsPerReferrer, 0);
  assert.equal((await store.referralPilotState()).accounts.find(item => item.accountId === ana.id)?.validFrom, null);
  const first = await createInvite(call);
  const second = await createInvite(call);
  await applyInvite(call, first.token, { name: 'Bruno Livre A', contact: 'bruno-livre-a@example.com', policyAccepted: true });
  await applyInvite(call, second.token, { name: 'Bruno Livre B', contact: 'bruno-livre-b@example.com', policyAccepted: true });
  const view = await adminView(call);
  const ids = view.applications.filter(item => item.state === 'pending').map(item => item.id);
  const results = await Promise.all(ids.map(id => call(`/api/admin/referrals/applications/${id}/approve`, adminKey, { method: 'POST', body: '{}' })));
  assert.deepEqual(results.map(item => item.status), [200, 200]);
  const grid = await adminView(call);
  assert.equal(grid.grid.length, 2);
});

// ---- F5 — teto de custo e financiador (item 2) ----

test('F5: crédito que ultrapassa o teto do período entra em revisão com o motivo', async t => {
  const { call, store, ana, brunoId } = await f4Setup(t);
  await store.setReferralCostSettings({ capCents: 3000, periodDays: 30, fundedBy: 'BRAVUS — margem do produto' }, f5Actor);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  let my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balances.netCreditedCents, 2500);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-16T15:00:00.000Z', orderId: randomUUID() });
  my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balances.netCreditedCents, 2500);
  const review = my.earnings.filter(item => item.kind === 'credit' && item.status === 'review');
  assert.equal(review.length, 1);
  assert.match(review[0].note, /Teto de custo/);
  assert.equal(review[0].amountCents, 2500);
  assert.equal(review[0].rateBps, 500);
  const view = await adminView(call);
  assert.equal(view.costCap.capCents, 3000);
  assert.equal(view.costCap.periodDays, 30);
  assert.equal(view.costCap.fundedBy, 'BRAVUS — margem do produto');
  assert.equal(my.costFundedBy, 'BRAVUS — margem do produto');
});

test('F5: crédito antigo fora do período do teto não consome o limite', async t => {
  const { store, ana, brunoId } = await f4Setup(t);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-10-01' }, f5Actor);
  await store.setReferralCostSettings({ capCents: 3000, periodDays: 7, fundedBy: 'Financeiro BRAVUS' }, f5Actor);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-11-01T12:00:00.000Z' });
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-17T12:00:00.000Z', orderId: randomUUID() });
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balances.netCreditedCents, 5000);
  assert.equal(my.earnings.filter(item => item.kind === 'credit' && item.status === 'review').length, 0);
  assert.equal(my.costFundedBy, 'Financeiro BRAVUS');
});

test('F5: teto 0 preserva o crédito automático e a rota HTTP publica o teto', async t => {
  const { store, call, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const published = await call('/api/admin/referrals/cost-cap', adminKey, { method: 'POST', body: JSON.stringify({ capCents: 0, periodDays: 30, fundedBy: 'BRAVUS' }) });
  assert.equal(published.status, 200, await published.clone().text());
  const body = await published.json() as { capCents: number; periodDays: number; fundedBy: string };
  assert.equal(body.capCents, 0);
  assert.equal(body.periodDays, 30);
  assert.equal(body.fundedBy, 'BRAVUS');
  const my = await store.myReferrals({ id: ana.id });
  assert.equal(my.balances.netCreditedCents, 2500);
  assert.equal(my.earnings.filter(item => item.kind === 'credit' && item.status === 'review').length, 0);
  const view = await adminView(call);
  assert.equal(view.costCap.capCents, 0);
  assert.equal(view.costCap.fundedBy, 'BRAVUS');
});

// ---- F5 — repasse: responsável, destino, lote e conciliação (item 3) ----

test('F5: confirmação registra responsável, destino e lote na vista e no CSV', async t => {
  const { store, call, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const reserved = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount: '25,00', requestKey: 'f5-resp-reserve' }) });
  assert.equal(reserved.status, 201, await reserved.clone().text());
  const payout = ((await reserved.json()) as { payout: { id: string } }).payout;
  const confirmed = await call(`/api/admin/referrals/payouts/${payout.id}/confirm`, adminKey, { method: 'POST', body: JSON.stringify({ externalReference: 'EXT-RESP-1', receiptNote: 'PIX fictício', responsible: 'Financeiro BRAVUS', destination: 'PIX conta BRAVUS', batchId: '2026-12' }) });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const view = ((await confirmed.json()) as { payout: Record<string, unknown> }).payout;
  assert.equal(view.responsible, 'Financeiro BRAVUS');
  assert.equal(view.destination, 'PIX conta BRAVUS');
  assert.equal(view.batchId, '2026-12');
  const csv = referralPayoutsCsv(await store.referralPayoutsForExport());
  assert.match(csv, /Financeiro BRAVUS/);
  assert.match(csv, /PIX conta BRAVUS/);
  assert.match(csv, /2026-12/);
});

test('F5: conciliação por lote agrupa confirmados e separa sem lote', async t => {
  const { store, call, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 200000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  for (const [amount, batch, ref] of [['25,00', '2026-12', 'EXT-CONC-1'], ['25,00', '2026-12', 'EXT-CONC-2'], ['25,00', '', 'EXT-CONC-3']] as const) {
    const reserved = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount, requestKey: `f5-conc-${ref}` }) });
    assert.equal(reserved.status, 201, await reserved.clone().text());
    const payout = ((await reserved.json()) as { payout: { id: string } }).payout;
    const confirmed = await call(`/api/admin/referrals/payouts/${payout.id}/confirm`, adminKey, { method: 'POST', body: JSON.stringify({ externalReference: ref, receiptNote: 'PIX fictício', batchId: batch }) });
    assert.equal(confirmed.status, 200, await confirmed.clone().text());
  }
  const view = await adminView(call);
  assert.equal(view.reconciliation.length, 2);
  const batched = view.reconciliation.find(row => row.batch === '2026-12');
  assert.ok(batched);
  assert.equal(batched.payoutCount, 2);
  assert.equal(batched.paidCents, 5000);
  const loose = view.reconciliation.find(row => row.batch === 'Sem lote');
  assert.ok(loose);
  assert.equal(loose.payoutCount, 1);
  assert.equal(loose.paidCents, 2500);
});

test('F5: periodicidade de repasse configura e a pausa mantém reservas e conciliação', async t => {
  const { store, call, ana, brunoId } = await f4Setup(t);
  await recordSale(store, { accountId: brunoId, amountCents: 50000, confirmedAt: '2026-12-15T15:00:00.000Z' });
  const published = await call('/api/admin/referrals/settings', adminKey, { method: 'POST', body: JSON.stringify({ periodDays: 30 }) });
  assert.equal(published.status, 200, await published.clone().text());
  assert.equal(((await published.json()) as { periodDays: number }).periodDays, 30);
  const bad = await call('/api/admin/referrals/settings', adminKey, { method: 'POST', body: JSON.stringify({ periodDays: 3651 }) });
  assert.equal(bad.status, 400);
  await call('/api/admin/referrals/settings', adminKey, { method: 'POST', body: JSON.stringify({ paused: true }) });
  const reserved = await call('/api/admin/referrals/payouts', adminKey, { method: 'POST', body: JSON.stringify({ beneficiaryId: ana.id, amount: '25,00', requestKey: 'f5-pause-reserve' }) });
  assert.equal(reserved.status, 201, await reserved.clone().text());
  const payout = ((await reserved.json()) as { payout: { id: string } }).payout;
  const confirmed = await call(`/api/admin/referrals/payouts/${payout.id}/confirm`, adminKey, { method: 'POST', body: JSON.stringify({ externalReference: 'EXT-PAUSE-1', receiptNote: 'PIX fictício', batchId: '2026-12' }) });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const view = await adminView(call);
  assert.equal(view.settings.periodDays, 30);
  assert.equal(view.settings.paused, true);
  assert.equal(view.reconciliation.find(row => row.batch === '2026-12')?.paidCents, 2500);
});

test('F5: migração aditiva preserva repasses anteriores ao reabrir o banco', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bravus-f5-mig-'));
  const path = join(dir, 'bravus-f5.sqlite');
  const first = await PortalStore.open(path);
  const ana = await first.createAttendant('Ana Indicadora', 5000, anaToken);
  await first.sql.prepare("INSERT INTO referral_payouts (id, beneficiary_id, amount_cents, state, external_reference, receipt_note, reserved_at, idempotency_key, note, created_at, updated_by) VALUES ('pay-legacy', ?, 2000, 'reserved', NULL, '', '2026-12-01T10:00:00.000Z', 'mig-legacy', '', '2026-12-01T10:00:00.000Z', 'admin')").run(ana.id);
  first.close();
  const second = await PortalStore.open(path);
  t.after(() => { second.close(); rmSync(dir, { recursive: true, force: true }); });
  const columns = new Set((await second.sql.prepare('PRAGMA table_info(referral_payouts)').all()).map(column => String(column.name)));
  assert.ok(columns.has('responsible'));
  assert.ok(columns.has('destination'));
  assert.ok(columns.has('batch_id'));
  const [legacy] = await second.referralPayoutsForExport();
  assert.equal(legacy.id, 'pay-legacy');
  assert.equal(legacy.responsible, '');
  assert.equal(legacy.destination, '');
  assert.equal(legacy.batchId, '');
  const confirmed = await second.confirmReferralPayout(legacy.id, { externalReference: 'EXT-LEGACY-1', receiptNote: 'comprovante', responsible: 'Financeiro', destination: 'PIX', batchId: '2026-11' }, f5Actor);
  assert.equal(confirmed.duplicate, false);
  assert.equal(confirmed.payout.responsible, 'Financeiro');
  assert.equal(confirmed.payout.destination, 'PIX');
  assert.equal(confirmed.payout.batchId, '2026-11');
});
