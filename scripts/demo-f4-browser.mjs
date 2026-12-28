import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';

const BASE = 'http://127.0.0.1:5173';
const ADMIN_URL = `${BASE}/?aba=indicacoes#/admin`;
const ANA_TOKEN = 'preview_ana_indicacao_2026_0123456789abcdef';
const KEY = 'fixture_preview_admin_012345678901234567890123456789';
const REF = 'EXT-DEMO-0001';
const RECEIPT = 'PIX fictício R$ 20,00';
const OUT = '.bravus/f4-browser';

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const log = (m) => console.log(`[demo] ${m}`);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });

// ---- 1. Login + aba Indicações ----
log('goto admin');
await page.goto(ADMIN_URL, { waitUntil: 'domcontentloaded' });
await page.fill('input[type="password"]', KEY);
await page.getByRole('button', { name: /Entrar na administração/ }).click();
await page.getByRole('heading', { name: 'Repasse de indicação' }).waitFor({ timeout: 30_000 });
await page.waitForTimeout(600);
const payoutPanel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Repasse de indicação', exact: true }) });
const anaRow = payoutPanel.getByRole('row', { name: /Ana Indicadora/ }).first();
const avail = (await anaRow.locator('td').nth(2).innerText()).trim();
log(`Ana disponível (tela): ${avail}`);
await shot('01-admin-inicial');

// ---- 2. Reservar R$ 20 (ou conferir o existente) ----
const reserveInput = page.getByLabel('Valor da reserva para Ana Indicadora');
const hasReserveInput = await reserveInput.isVisible().catch(() => false);
if (hasReserveInput) {
  log('reserve 20,00');
  await reserveInput.fill('20,00');
  await page.waitForTimeout(300);
  const reserveBtn = anaRow.getByRole('button', { name: 'Reservar' });
  await reserveBtn.click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(600);
  log('reserved: ' + (await anaRow.locator('td').nth(3).innerText()).trim());
  await shot('02-admin-reservado');
  // confirmar
  log('confirm EXT-DEMO-0001');
  await page.getByRole('button', { name: 'Confirmar', exact: true }).first().click();
  await page.getByLabel('Referência externa do repasse').fill(REF);
  await page.getByLabel('Comprovante do repasse').fill(RECEIPT);
  await page.getByRole('button', { name: 'Confirmar repasse' }).click();
  await page.locator('#confirm-payout-title').waitFor({ state: 'detached', timeout: 20_000 });
  await page.waitForTimeout(800);
} else {
  log('repasse já existe — conferindo registro existente');
}
const paid = (await anaRow.locator('td').nth(4).innerText()).trim();
const payoutRow = page.locator('tr').filter({ hasText: REF }).first();
const payoutState = (await payoutRow.innerText()).replace(/\s+/g, ' ').trim();
log(`Ana pago (tela): ${paid}`);
log(`linha do repasse: ${payoutState}`);
await shot('03-admin-confirmado');

// ---- 4. Exportar CSV ----
log('export CSV');
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 20_000 }),
  page.getByRole('button', { name: 'Exportar CSV' }).click(),
]);
const csvPath = `${OUT}/bravus-repasses-indicacao.csv`;
await download.saveAs(csvPath);
const csv = readFileSync(csvPath, 'utf8');
log(`CSV (${csv.length} bytes): ${JSON.stringify(csv.replace(/^/, '').split('\n').filter(Boolean))}`);

// ---- 5. Confere saldo e referência no extrato da participante pela API ----
const response = await ctx.request.get(`${BASE}/api/referrals/me`, { headers: { Authorization: `Bearer ${ANA_TOKEN}` } });
assert.equal(response.status(), 200);
const ana = await response.json();
assert.equal(ana.balances.paidCents, 2000);
assert.ok(ana.payouts.some(item => item.externalReference === REF && item.state === 'confirmed'));
log(`Ana (API) Pago: ${ana.balances.paidCents}¢`);

await browser.close();
log('done');
