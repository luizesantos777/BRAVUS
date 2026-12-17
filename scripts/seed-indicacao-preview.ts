/**
 * Seed do preview local do Sistema de Indicação BRAVUS (F2+F3).
 * Monta: Ana (indicadora habilitada) → convite → Bruno (aprovado, vínculo na grade) →
 * taxa fictícia de 5% → venda confirmada de R$ 500 (crédito R$ 25) → estorno de R$ 100
 * (ajuste −R$ 5, saldo R$ 20). O piloto real permanece desligado; percentual e grupo são dados de teste.
 *
 * Por padrão o seed PARA ANTES do repasse: reserva e confirmação ficam para o aceite pelo dono
 * na interface (Admin → Indicações → Repasse de indicação). Para reproduzir a evidência F4
 * completa (reserva → confirmação com comprovante fictício), acrescente --with-repasse.
 *
 * Rodar a partir da raiz do worktree (recria o banco do preview):
 *   node --env-file-if-exists=.env scripts/seed-indicacao-preview.ts
 *   node --env-file-if-exists=.env scripts/seed-indicacao-preview.ts --with-repasse
 */
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { PortalStore } from '../server/store.ts';
import { businessToday } from '../src/domain.ts';

const dbPath = process.env.BRAVUS_DB_PATH ?? '.bravus/portal.sqlite';
const withRepasse = process.argv.includes('--with-repasse') || process.env.SEED_WITH_REPASSE === '1';
for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
const store = await PortalStore.open(dbPath);
const actor = { id: 'preview-admin', name: 'Administração Preview' };
const anaToken = 'preview_ana_indicacao_2026_0123456789abcdef';
const receipt = { name: 'comprovante-demo.png', mime: 'image/png' as const, base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };

const ana = await store.createAttendant('Ana Indicadora', 5000, anaToken);
await store.setReferralPilot({ enabled: true, accounts: [{ accountId: ana.id, enabled: true }] }, actor);
// --f5: para antes do vínculo (convite, aprovação, venda e estorno acontecem na demo
// de navegador), mantendo piloto, taxa e checkout prontos para o fluxo completo.
const f5Only = process.argv.includes('--f5');
let approval: Awaited<ReturnType<typeof store.approveReferralApplication>> | null = null;
if (f5Only) {
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, actor);
  await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null }, actor);
} else {
  const invite = await store.createReferralInvite({ id: ana.id });
  const application = await store.submitReferralApplication(invite.token, { name: 'Bruno Indicado', contact: 'bruno.preview@example.com', policyAccepted: true });
  approval = await store.approveReferralApplication(application.applicationId, { accountKind: 'attendant' }, actor);
  await store.publishReferralRule({ rate: '5', validFrom: '2026-12-01' }, actor);
  await store.adminSetCheckout('main', { name: 'Checkout principal', fee: '0', fixedFee: '0', higherTier: null }, actor);
  const sale = await store.recordCheckoutSale({ orderId: randomUUID(), accountId: approval.accountId, amountCents: 50000, provider: 'beehive', date: businessToday(), time: '12:00', receipt, confirmedAt: '2026-12-16T12:00:00.000Z' });
  await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno de demonstração' }, actor);
}

// F4 — repasse: retenção 0 (liberação imediata). Sem --with-repasse o seed para aqui (saldo
// disponível) e a reserva/confirmação ficam para o dono fazer na interface; com --with-repasse
// executa reserva → confirmação com comprovante fictício (evidência F4).
await store.setReferralPayoutSettings({ retentionDays: 0, paused: false }, actor);
const disponivel = await store.referralBalances(ana.id);
let reservado: typeof disponivel | null = null;
let pago: typeof disponivel | null = null;
let confirm: Awaited<ReturnType<typeof store.confirmReferralPayout>> | null = null;
if (withRepasse) {
  const reserve = await store.reserveReferralPayout({ beneficiaryId: ana.id, amount: '20,00' }, 'seed-reserve-demo', actor);
  reservado = await store.referralBalances(ana.id);
  confirm = await store.confirmReferralPayout(reserve.payout.id, { externalReference: 'EXT-SEED-0001', receiptNote: 'PIX fictício R$ 20,00' }, actor);
  pago = await store.referralBalances(ana.id);
}

const my = await store.myReferrals({ id: ana.id });
console.log(JSON.stringify({
  dbPath,
  withRepasse,
  anaId: ana.id,
  anaToken,
  brunoId: approval ? approval.accountId : null,
  brunoToken: approval ? approval.token : null,
  balanceCents: my.balanceCents,
  currentRateBps: my.currentRateBps,
  earnings: my.earnings.map(item => ({ kind: item.kind, status: item.status, amountCents: item.amountCents, rateBps: item.rateBps })),
  saldo: { disponivel, reservado, pago },
  repasse: confirm
    ? { id: confirm.payout.id, state: confirm.payout.state, externalReference: confirm.payout.externalReference, receiptNote: confirm.payout.receiptNote, amountCents: confirm.payout.amountCents }
    : null,
}, null, 2));
store.close();