/**
 * Venda e estorno fictícios da demo F5 (Sistema de Indicação BRAVUS).
 * Registra no banco do preview f5 a venda de R$ 500 (crédito R$ 25) e o estorno de
 * R$ 100 (ajuste −R$ 5, saldo R$ 20) para o vínculo Ana → Bruno já aprovado pela demo.
 * Idempotente por F5_ORDER_ID (deduplicação do checkout) e pela chave do estorno.
 *
 *   node scripts/f5-sales.ts
 */
import { randomUUID } from 'node:crypto';
import { PortalStore } from '../server/store.ts';
import { businessToday } from '../src/domain.ts';

const dbPath = process.env.BRAVUS_DB_PATH ?? '.bravus/preview-f5.sqlite';
const orderId = process.env.F5_ORDER_ID ?? '00000000-0000-4000-8000-0000000000f5';
const receipt = { name: 'comprovante-f5.png', mime: 'image/png' as const, base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
const store = await PortalStore.open(dbPath);
const bruno = await store.sql.prepare("SELECT id FROM attendants WHERE name = 'Bruno Indicado'").get();
const ana = await store.sql.prepare("SELECT id FROM attendants WHERE name = 'Ana Indicadora'").get();
if (!bruno || !ana) throw new Error('Vínculo Ana → Bruno ainda não existe: conclua a aprovação na demo primeiro.');
const sale = await store.recordCheckoutSale({ orderId, accountId: String(bruno.id), amountCents: 50000, provider: 'beehive', date: businessToday(), time: '12:00', receipt, confirmedAt: new Date().toISOString() });
await store.refundSale(sale.saleId, { amount: '100,00', note: 'Estorno da demo F5' }, { id: 'preview-admin', name: 'Administração Preview' });
const my = await store.myReferrals({ id: String(ana.id) });
console.log(JSON.stringify({ dbPath, orderId, saleId: sale.saleId, duplicate: sale.duplicate, balanceCents: my.balanceCents }));
store.close();