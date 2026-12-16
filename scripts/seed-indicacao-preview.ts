/**
 * Seed do preview local do Sistema de Indicação BRAVUS (F2+F3).
 * Monta: Ana (indicadora habilitada) → convite → Bruno (aprovado, vínculo na grade) →
 * taxa fictícia de 5% → venda confirmada de R$ 500 (crédito R$ 25) → estorno de R$ 100
 * (ajuste −R$ 5, saldo R$ 20). O piloto real permanece desligado; percentual e grupo são dados de teste.
 *
 * Rodar a partir da raiz do worktree (recria o banco do preview):
 *   node --env-file-if-exists=.env scripts/seed-indicacao-preview.ts
 */
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { PortalStore } from '../server/store.ts';
import { businessToday } from '../src/domain.ts';

const dbPath = process.env.BRAVUS_DB_PATH ?? '.bravus/portal.sqlite';
for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
const store = await PortalStore.open(dbPath);
const actor = { id: 'preview-admin', name: 'Administração Preview' };
const anaToken = 'preview_ana_indicacao_2026_0123456789abcdef';
const receipt = { name: 'comprovante-demo.png', mime: 'image/png' as const, base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };

const ana = await store.createAttendant('Ana Indicadora', 5000, anaToken);
await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true }] }, actor);
const invite = await store.createReferralInvite({ id: ana.id });
const application = await store.submitReferralApplication(invite.token, { name: 'Bruno Indicado', contact: 'bruno.preview@example.com', policyAccepted: true });
const approval = await store.approveReferralApplication(application.applicationId, { accountKind: 'attendant' }, actor);
await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, actor);
await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null }, actor);
const sale = await store.recordCheckoutSale({ orderId: randomUUID(), accountId: approval.accountId, amountCents: 50000, provider: 'beehive', date: businessToday(), time: '12:00', receipt, confirmedAt: '2026-12-16T12:00:00.000Z' });
await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno de demonstração' }, actor);

const my = await store.myReferrals({ id: ana.id });
console.log(JSON.stringify({
  dbPath,
  anaId: ana.id,
  anaToken,
  brunoId: approval.accountId,
  brunoToken: approval.token,
  balanceCents: my.balanceCents,
  currentRateBps: my.currentRateBps,
  earnings: my.earnings.map(item => ({ kind: item.kind, status: item.status, amountCents: item.amountCents, rateBps: item.rateBps })),
}, null, 2));
store.close();