import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { PortalStore } from '../server/store.ts';
import { createVercelHandler } from '../server/vercel.ts';
import { libsqlDatabase } from '../server/turso-database.ts';
import type { ReferralAdminView, ReferralApproval, ReferralMyView, ReferralPublicInvite } from '../src/referral-domain.ts';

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