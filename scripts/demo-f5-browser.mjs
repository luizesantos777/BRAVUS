import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Demo de navegador do fluxo completo F5 (Sistema de Indicação BRAVUS):
// piloto → convite → solicitação pública → aprovação → grade → venda R$ 500 (R$ 25)
// → estorno R$ 100 (R$ 20) → reserva → confirmação com responsável/destino/lote →
// CSV → Minhas indicações → auditoria. Roda contra API :3002 + Vite :5174
// (banco .bravus/preview-f5.sqlite), preservando o preview F4 (:3001/:5173).
const localUrl = new URL(process.env.BRAVUS_DEMO_URL ?? 'http://127.0.0.1:5174');
if (localUrl.protocol !== 'http:' || localUrl.hostname !== '127.0.0.1') throw new Error('Use um preview local de teste.');
const BASE = localUrl.origin;
const ADMIN_URL = `${BASE}/?aba=indicacoes#/admin`;
const ANA_URL = `${BASE}/?aba=indicacoes#/atendente/preview_ana_indicacao_2026_0123456789abcdef`;
const KEY = 'fixture_preview_admin_012345678901234567890123456789';
const REF = 'EXT-F5-0001';
const OUT = process.env.BRAVUS_DEMO_OUTPUT ?? '.bravus/f5-browser';

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on('response', r => { if (r.url().includes('/api/admin/referrals')) console.log(`[resp] ${r.status()} ${r.url().slice(-30)}`); });
const log = (m) => console.log(`[f5] ${m}`);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
async function gotoAdmin() {
  await page.goto(ADMIN_URL, { waitUntil: 'domcontentloaded' });
  // goto para a mesma URL (e mesmo hash) não navega: o reload garante montagem nova
  // e um load() fresco da vista administrativa.
  await page.reload({ waitUntil: 'domcontentloaded' });
  const pwd = page.locator('input[type="password"]');
  const needLogin = await pwd.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false);
  if (needLogin) {
    await pwd.fill(KEY);
    await page.getByRole('button', { name: /Entrar na administração/ }).click();
  }
  await page.getByRole('heading', { name: 'Fila de cadastros' }).waitFor({ timeout: 30_000 });
}

// ---- 1. Administração: piloto e configurações ----
log('goto admin');
await gotoAdmin();
await page.getByText('Configurações do programa', { exact: true }).click();
await page.getByRole('heading', { name: 'Piloto de indicação' }).waitFor({ timeout: 30_000 });
await page.waitForTimeout(600);
await shot('01-admin-piloto');

// ---- 2. Ana cria o convite ----
log('ana cria convite');
await page.goto(ANA_URL, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'MINHAS INDICAÇÕES' }).waitFor({ timeout: 30_000 });
await page.getByRole('button', { name: /Criar convite/ }).click();
await page.locator('#referral-link').waitFor({ timeout: 20_000 });
const link = await page.locator('#referral-link').inputValue();
const token = /#\/indicacao\/([A-Za-z0-9_-]+)/.exec(link)?.[1] ?? '';
log(`convite criado: ${token.slice(0, 12)}…`);
await shot('02-ana-convite');

// ---- 3. Bruno envia a solicitação na página pública ----
log('bruno envia solicitação');
await page.goto(`${BASE}/#/indicacao/${token}`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'Indicação BRAVUS' }).waitFor({ timeout: 30_000 });
await page.getByLabel('Nome completo').fill('Bruno Indicado');
await page.getByLabel('E-mail ou telefone').fill('bruno.indicado.f5@example.com');
await page.getByLabel(/Li e aceito as condições/).check();
await page.getByRole('button', { name: /Enviar solicitação/ }).click();
await page.getByText('Solicitação enviada!', { exact: false }).waitFor({ timeout: 20_000 });
await shot('03-convite-publico');

// ---- 4. Administração aprova e a grade mostra o vínculo ----
log('admin aprova');
await gotoAdmin();
const row = page.locator('tr').filter({ hasText: 'Bruno Indicado' }).first();
await row.getByRole('button', { name: /Aprovar/ }).click();
await page.getByRole('heading', { name: 'Conta criada' }).waitFor({ timeout: 20_000 });
await page.getByRole('heading', { name: 'Grade de indicações' }).waitFor({ timeout: 20_000 });
const gridRow = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Grade de indicações' }) }).locator('tr').filter({ hasText: 'Bruno Indicado' }).first();
log('grade: ' + (await gridRow.innerText()).replace(/\s+/g, ' ').trim());
await shot('04-grade');

// ---- 5. Venda fictícia de R$ 500 e estorno de R$ 100 ----
log('registra venda e estorno');
const sales = JSON.parse(execFileSync('node', ['scripts/f5-sales.ts'], { encoding: 'utf8' }).trim().split('\n').pop());
log(`venda ${sales.saleId} duplicate=${sales.duplicate} saldo=${sales.balanceCents}¢`);
// ---- 6. Financeiro reserva e confirma o repasse ----
log('reserva e confirma repasse');
await gotoAdmin();
await page.getByRole('heading', { name: 'Repasse de indicação' }).waitFor({ timeout: 30_000 });
await page.waitForTimeout(600);
const beneficiaryRow = page.locator('tr').filter({ has: page.getByLabel('Valor da reserva para Ana Indicadora') }).first();
const available = (await beneficiaryRow.locator('td').nth(2).innerText()).trim();
log(`Ana disponível (tela): ${available}`);
const reserveInput = page.getByLabel('Valor da reserva para Ana Indicadora');
console.log('reserve inputs na tela:', await page.getByLabel(/Valor da reserva/).count());
console.log('diag:', JSON.stringify({
  trsAna: await page.locator('tr').filter({ hasText: 'Ana Indicadora' }).count(),
  loadError: (await page.locator('.admin-alert').allTextContents())[0] ?? 'sem alert',
  atualizarVisible: await page.getByRole('button', { name: 'Atualizar' }).first().isVisible().catch(() => false),
}));
try {
  await reserveInput.fill('20,00');
} catch (cause) {
  console.log('SECTION DUMP:', (await page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Repasse de indicação' }) }).first().innerText()).replace(/\s+/g, ' ').slice(0, 700));
  throw cause;
}
await beneficiaryRow.getByRole('button', { name: 'Reservar' }).click();
await page.getByRole('button', { name: 'Confirmar', exact: true }).first().waitFor({ timeout: 20_000 });
await page.getByRole('button', { name: 'Confirmar', exact: true }).first().click();
await page.getByLabel('Referência externa do repasse').fill(REF);
await page.getByLabel('Comprovante do repasse').fill('PIX fictício R$ 20,00');
await page.getByLabel('Responsável pelo repasse').fill('Financeiro BRAVUS');
await page.getByLabel('Destino do repasse').fill('PIX conta BRAVUS');
await page.getByLabel('Lote do repasse').fill('2026-12');
await page.getByRole('button', { name: 'Confirmar repasse' }).click();
await page.locator('#confirm-payout-title').waitFor({ state: 'detached', timeout: 20_000 });
await page.waitForTimeout(800);
const paid = (await page.locator('tr').filter({ hasText: 'Ana Indicadora' }).filter({ hasText: 'Sem saldo disponível.' }).first().locator('td').nth(4).innerText()).trim();
const payoutLine = (await page.locator('tr').filter({ hasText: REF }).first().innerText()).replace(/\s+/g, ' ').trim();
log(`linha do repasse (tela): ${payoutLine}`);
log(`Ana pago (tela): ${paid}`);
await shot('05-admin-repasse');
await page.getByText('Ver conciliação por lote', { exact: true }).click();
await page.getByRole('heading', { name: 'Conciliação por lote' }).scrollIntoViewIfNeeded();
await page.waitForTimeout(400);
await shot('06-admin-conciliacao');

// ---- 7. CSV ----
log('exporta CSV');
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 20_000 }),
  page.getByRole('button', { name: 'Exportar CSV' }).click(),
]);
const csvPath = `${OUT}/bravus-repasses-f5.csv`;
await download.saveAs(csvPath);
const csv = readFileSync(csvPath, 'utf8');
log(`CSV (${csv.length} bytes): ${JSON.stringify(csv.replace(/^/, '').split('\r\n').filter(Boolean))}`);

// ---- 8. Portal da Ana ----
log('ana confere no portal');
await page.goto(ANA_URL, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'MINHAS INDICAÇÕES' }).waitFor({ timeout: 30_000 });
await page.getByText('Histórico de comissões e pagamentos', { exact: true }).click();
await page.getByRole('heading', { name: 'Meus repasses' }).waitFor({ timeout: 20_000 });
await page.waitForTimeout(800);
const anaPaidCard = await page.locator('.referral-balance-card').filter({ hasText: 'Pago' }).locator('strong').innerText();
const anaPayoutRow = (await page.locator('tr').filter({ hasText: REF }).first().innerText()).replace(/\s+/g, ' ').trim();
const funderLine = (await page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'MINHAS INDICAÇÕES' }) }).locator('text=/Financiamento do incentivo/').first().innerText()).trim();
log(`Ana (portal) Pago: ${anaPaidCard.trim()}`);
log(`Ana (portal) repasse: ${anaPayoutRow}`);
log(`Ana (portal) financiamento: ${funderLine}`);
await shot('07-ana-portal');

// ---- 9. Auditoria ----
log('auditoria');
await gotoAdmin();
await page.getByRole('button', { name: 'Histórico' }).click();
await page.getByText(/registro\(s\) encontrado/).waitFor({ timeout: 30_000 });
await page.waitForTimeout(600);
await shot('08-admin-auditoria');

await browser.close();
log('done');
