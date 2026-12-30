import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const image = { name: 'print.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=', 'base64') };
const iPhoneAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
// Headless Chromium in the CI image denies notification permission even when
// Playwright grants it. Keep browser-only notification flows deterministic
// without changing production permission checks.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (typeof Notification !== 'undefined') Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
  });
});
test('administrador cancela venda aprovada com motivo e atendente vê o cancelamento', async ({ page }, info) => {
  const key = 'fixture_browser_admin_012345678901234567890123456789', admin = { Authorization: `Bearer ${key}` };
  const token = `fixture_${info.project.name}_cancel_sale_01234567890123456789`, name = `Cancelamento ${info.project.name}`, personal = { Authorization: `Bearer ${token}` };
  const account = await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token } }); const id = (await account.json()).attendantId;
  await page.request.patch('/api/profile', { headers: personal, data: { name, email: '', phone: '', pixType: 'email', pixKey: 'cancel-fixture@example.com', pixOwner: 'Pessoa de teste' } });
  const initial = await (await page.request.get('/api/portal', { headers: personal })).json();
  await page.request.post('/api/sales', { headers: { ...personal, 'Idempotency-Key': `fixture_cancel_${info.project.name}` }, data: { date: initial.today, sales: [{ amount: '100', checkoutId: 'main', time: '12:00', note: '', receipt: { name: image.name, mime: image.mimeType, base64: image.buffer.toString('base64') } }] } });
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(key); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByLabel('Filtrar por atendente').selectOption(id);
  await page.getByRole('button', { name: 'Aprovar pendência histórica', exact: true }).click(); await page.getByLabel('Observação da aprovação (opcional)').fill('Aprovada sem querer');
  await page.getByRole('button', { name: 'Confirmar aprovação histórica' }).click();
  await page.getByLabel('Situação da venda').selectOption('approved'); await expect(page.locator('.review-sale')).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancelar venda aprovada', exact: true }).click();
  const reason = page.getByLabel('Motivo do cancelamento', { exact: true });
  await page.getByRole('button', { name: 'Confirmar cancelamento da venda' }).click(); expect(await reason.evaluate((field: HTMLTextAreaElement) => field.validity.valueMissing)).toBe(true);
  await reason.fill('Comprovante não corresponde à venda');
  await page.getByRole('button', { name: 'Voltar', exact: true }).click();
  await expect(page.locator('.review-sale .sale-status')).toHaveText('Aprovada');
  await page.getByRole('button', { name: 'Cancelar venda aprovada', exact: true }).click(); await reason.fill('Comprovante não corresponde à venda');
  await page.getByRole('button', { name: 'Confirmar cancelamento da venda' }).click(); await expect(page.getByRole('status')).toContainText('Venda cancelada');
  await expect(page.locator('.review-sale')).toHaveCount(0); await page.getByLabel('Situação da venda').selectOption('rejected');
  await expect(page.locator('.review-sale .sale-status')).toHaveText('Cancelada'); await expect(page.locator('.review-sale')).toContainText('Motivo do cancelamento:');
  await expect(page.getByRole('button', { name: 'Cancelar venda aprovada', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Repasses', exact: true }).click(); await page.getByLabel('Atendente dos saldos').selectOption(id);
  await expect(page.locator('.attendant-balance .balance-available')).toContainText('0,00');
  await page.getByRole('button', { name: 'Histórico', exact: true }).click(); await page.getByLabel('Tipo de alteração').selectOption('sale.cancelled'); await page.getByRole('button', { name: 'Consultar histórico' }).click();
  const history = page.locator('.audit-entry').filter({ hasText: name }); await expect(history).toHaveCount(1); await history.locator('summary').click(); await expect(history).toContainText('Aprovada sem querer');
  await page.goto(`/#/atendente/${token}`); await expect(page.locator('.financial-grid .metric').first()).toContainText('0,00');
  await expect(page.locator('.history-panel .sale-status')).toHaveText('Cancelada'); await expect(page.locator('.history-panel')).toContainText('Comprovante não corresponde à venda');
  await page.getByRole('button', { name: /Ver comprovante da venda de/ }).click(); await expect(page.getByRole('img', { name: 'Print do comprovante da venda' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('venda-aprovada-cancelada.png'), fullPage: true });
});
test('admin encontra faturamento e saldo de Raposo, acompanha repasses e atualiza o fechamento aprovado', async ({ page }, info) => {
  const key = 'fixture_browser_admin_012345678901234567890123456789', admin = { Authorization: `Bearer ${key}` };
  const token = `fixture_${info.project.name}_raposo_balance_01234567890123456789`, name = `Raposo teste ${info.project.name}`, personal = { Authorization: `Bearer ${token}` };
  const created = await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token } }); expect(created.status()).toBe(201);
  const id = (await created.json()).attendantId;
  await page.request.patch('/api/profile', { headers: personal, data: { name, email: '', phone: '', pixType: 'email', pixKey: 'raposo-test@example.com', pixOwner: 'Pessoa de teste' } });
  const initial = await (await page.request.get('/api/portal', { headers: personal })).json();
  for (const [amount, date] of [['100', '2025-01-10'], ['50', initial.today]]) {
    const result = await page.request.post('/api/sales', { headers: { ...personal, 'Idempotency-Key': `fixture_raposo_${info.project.name}_${amount}` }, data: { date, sales: [{ amount, checkoutId: 'main', time: '12:00', note: 'Teste do saldo administrativo', receipt: { name: image.name, mime: image.mimeType, base64: image.buffer.toString('base64') } }] } }); expect(result.ok()).toBe(true);
  }
  const sales = (await (await page.request.get('/api/portal?period=all', { headers: personal })).json()).sales;
  await page.request.patch('/api/admin/sales/' + sales.find((sale: { amountCents: number }) => sale.amountCents === 10000).id, { headers: admin, data: { status: 'approved', note: 'Conferida' } });
  await page.clock.install();
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(key); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Atendentes', exact: true }).click();
  const account = page.locator('.admin-attendants tbody tr').filter({ hasText: name }); await expect(account).toContainText('100,00');
  await account.getByRole('button', { name: 'Ver faturamento e repasses' }).click();
  await expect(page.getByLabel('Atendente dos saldos')).toHaveValue(id);
  const balance = page.locator('.attendant-balance');
  const value = (label: string) => balance.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) });
  await expect(balance).toHaveCount(1); await expect(value('Faturamento aprovado')).toContainText('100,00');
  await expect(value('Saldo disponível para repasse')).toContainText('41,50');
  await expect(balance).toContainText('1 pendência(s) histórica(s):'); await expect(balance).toContainText('repasse manual da administração');
  await page.getByLabel('Atendente do repasse').selectOption(id);
  await page.getByLabel('Valor total a debitar do saldo (R$)').fill('20'); await page.getByLabel('Observação do repasse manual').fill('PIX sintético conferido');
  await page.getByRole('button', { name: 'Registrar pagamento realizado' }).click();
  await expect(page.getByRole('dialog')).toContainText('20,00');
  await page.getByRole('button', { name: 'Confirmar PIX já realizado' }).click();
  await expect(value('PIX já pagos')).toContainText('20,00'); await expect(value('Taxas de saque já debitadas')).toContainText('0,00');
  await expect(value('Saldo disponível para repasse')).toContainText('21,50');
  await page.getByRole('button', { name: 'Fechamento', exact: true }).click();
  await page.getByLabel('Início do período').fill('2025-01-01'); await page.getByLabel('Atendente do relatório').selectOption(id); await page.getByRole('button', { name: 'Consultar fechamento' }).click();
  const row = page.locator('.financial-table tbody tr'); await expect(row).toHaveCount(1); await expect(row.locator('td').nth(2)).toHaveText(/100,00/);
  await page.request.patch('/api/admin/sales/' + sales.find((sale: { amountCents: number }) => sale.amountCents === 5000).id, { headers: admin, data: { status: 'approved', note: 'Segunda conferida' } });
  await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
  await expect(row.locator('td').nth(2)).toHaveText(/150,00/); await expect(page.getByLabel('Atendente do relatório')).toHaveValue(id); await expect(page.getByLabel('Início do período')).toHaveValue('2025-01-01');
  await page.getByRole('button', { name: 'Repasses', exact: true }).click();
  await expect(value('Faturamento aprovado')).toContainText('150,00'); await expect(value('Saldo disponível para repasse')).toContainText('41,75');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('raposo-faturamento-repasses.png'), fullPage: true });
});
test('prints grandes da galeria são reduzidos e chegam com imagem ao administrador', async ({ page }, info) => {
  const admin = { Authorization: 'Bearer fixture_browser_admin_012345678901234567890123456789' };
  const token = `fixture_${info.project.name}_large_receipt_01234567890123456789`, name = `Print grande ${info.project.name}`;
  expect((await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token } })).ok()).toBe(true);
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'createImageBitmap'); });
  await page.goto(`/#/atendente/${token}`);
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 1800;
    const context = canvas.getContext('2d')!, pixels = context.createImageData(canvas.width, canvas.height);
    let seed = 123456789;
    for (let i = 0; i < pixels.data.length; i += 4) {
      for (let channel = 0; channel < 3; channel++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; pixels.data[i + channel] = seed >>> 24; }
      pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0); context.fillStyle = '#fff'; context.fillRect(250, 300, 700, 1200);
    context.fillStyle = '#111'; context.font = '48px sans-serif'; context.fillText('COMPROVANTE DE TESTE', 280, 420, 640); context.fillText('R$ 100,00', 280, 550);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const original = Buffer.from(base64, 'base64'); expect(original.length).toBeGreaterThan(2 * 1024 * 1024);
  for (let number = 1; number <= 2; number++) {
    if (number === 2) await page.getByRole('button', { name: 'Adicionar Outra Venda' }).click();
    await page.getByLabel(`Valor bruto venda ${number}`, { exact: true }).fill('100');
    await page.getByLabel(`Checkout venda ${number}`, { exact: true }).selectOption('main');
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: `Anexar print venda ${number}`, exact: true }).click();
    await (await chooserPromise).setFiles({ name: `galeria-${number}.png`, mimeType: 'image/png', buffer: original });
    await expect(page.locator('.attachment-detail').nth(number - 1)).toContainText(`galeria-${number}.jpg`);
  }
  await page.getByRole('button', { name: 'galeria-1.jpg', exact: true }).click();
  const preview = page.getByRole('img', { name: 'Print do comprovante da venda' });
  await expect(preview).toBeVisible(); expect(await preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThanOrEqual(768);
  await page.getByRole('button', { name: 'Fechar janela', exact: true }).click();
  const sent = page.waitForRequest(request => request.url().endsWith('/api/sales') && request.method() === 'POST');
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  const request = await sent, payload = request.postDataJSON(); expect(Buffer.byteLength(request.postData()!)).toBeLessThan(4 * 1024 * 1024);
  for (const sale of payload.sales) { expect(sale.receipt.mime).toBe('image/jpeg'); expect(Buffer.from(sale.receipt.base64, 'base64').length).toBeLessThanOrEqual(2 * 1024 * 1024); }
  await expect(page.locator('.pending-sales-notice')).toContainText('2 pendência(s) histórica(s)');
  const portal = await (await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${token}` } })).json();
  expect(portal.sales).toHaveLength(2);
  for (const sale of portal.sales) {
    const receipt = await page.request.get(`/api/admin/receipts/${sale.receiptId}`, { headers: admin });
    expect(receipt.ok()).toBe(true); expect(receipt.headers()['content-type']).toBe('image/jpeg');
    expect(await receipt.body()).toEqual(Buffer.from(payload.sales[0].receipt.base64, 'base64'));
  }
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789');
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByLabel('Filtrar por atendente').selectOption({ label: name });
  await expect(page.locator('.review-sale')).toHaveCount(2);
  await page.locator('.review-sale').first().getByRole('button', { name: 'Ver comprovante' }).click();
  const received = page.getByRole('img', { name: 'Comprovante da venda' }); await expect(received).toBeVisible();
  expect(await received.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThanOrEqual(768);
  await page.screenshot({ path: info.outputPath('comprovante-reduzido-admin.png'), fullPage: true });
});
test('galeria sem MIME aceita o print, erros de anexo ficam na venda e substituição inválida não reaproveita o anterior', async ({ page }) => {
  await page.goto('/');
  const input = page.getByLabel('Print da venda 1', { exact: true });
  await expect(input).toBeEnabled();
  for (const mimeType of ['', 'application/octet-stream']) {
    await input.setInputFiles({ ...image, name: 'galeria.jpg', mimeType });
    await expect(page.locator('.attachment-detail')).toContainText('galeria.jpg');
    await page.getByRole('button', { name: 'galeria.jpg', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Print do comprovante da venda' })).toHaveAttribute('src', /^data:image\/png;base64,/);
    await page.getByRole('button', { name: 'Fechar janela', exact: true }).click();
  }
  await input.setInputFiles({ name: 'falso.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') });
  await expect(page.locator('.attachment-error')).toContainText('Escolha um print PNG, JPG ou WEBP'); await expect(page.locator('.attachment-detail')).toHaveCount(0);
  await input.setInputFiles({ name: 'quebrado.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]) });
  await expect(page.locator('.attachment-error')).toContainText('Não foi possível abrir essa imagem');
  await input.setInputFiles({ name: 'vazio.png', mimeType: 'image/png', buffer: Buffer.alloc(0) });
  await expect(page.locator('.attachment-error')).toContainText('imagem está vazia');
  await input.setInputFiles({ name: 'grande.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
  await expect(page.locator('.attachment-error')).toContainText('até 20 MB');
  await input.setInputFiles({ name: 'foto.heic', mimeType: 'image/heic', buffer: Buffer.from('0000ftypheic0000mif1') });
  await expect(page.locator('.attachment-error')).toContainText('captura de tela');
  await input.setInputFiles(image); await expect(page.locator('.attachment-detail')).toContainText('print.png');
  await expect(page.locator('.attachment-error')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('venda aguarda o processamento do print e a última seleção prevalece', async ({ page }) => {
  await page.addInitScript(() => {
    const original = FileReader.prototype.readAsDataURL;
    let reads = 0;
    FileReader.prototype.readAsDataURL = function (blob: Blob) { setTimeout(() => original.call(this, blob), ++reads === 1 ? 700 : 100); };
  });
  await page.goto('/');
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('100'); await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('main');
  const input = page.getByLabel('Print da venda 1', { exact: true });
  await input.setInputFiles({ ...image, name: 'antigo.png' });
  await expect(page.getByRole('button', { name: 'Preparando comprovantes...' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Anexar print venda 1', exact: true })).toHaveText('Preparando arquivo...');
  await input.setInputFiles({ ...image, name: 'atual.png' });
  await expect(page.locator('.attachment-detail')).toContainText('atual.png'); await expect(page.locator('.attachment-detail')).not.toContainText('antigo.png');
  await page.waitForTimeout(800); // Let the slower, older selection finish after the replacement.
  await expect(page.locator('.attachment-detail')).toContainText('atual.png');
  await expect(page.getByRole('button', { name: 'Salvar e Enviar Vendas' })).toBeEnabled();
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click(); await expect(page.getByRole('status')).toContainText('100,00');
});
test('venda de outro aparelho aparece na fila administrativa aberta sem atualizar manualmente', async ({ page, browser }, info) => {
  const token = `fixture_${info.project.name}_live_01234567890123456789`, name = `Vendas ao vivo ${info.project.name}`;
  await page.clock.install();
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789');
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByLabel('Filtrar por atendente').selectOption({ label: name });
  await expect(page.getByText('Nenhuma venda nesta lista')).toBeVisible();
  const personal = await browser.newContext({ locale: 'pt-BR' });
  try {
    const attendant = await personal.newPage(); await attendant.goto(`http://127.0.0.1:4173/#/atendente/${token}`);
    await attendant.getByLabel('Valor bruto venda 1', { exact: true }).fill('100'); await attendant.getByLabel('Checkout venda 1', { exact: true }).selectOption('main');
    await attendant.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
    await attendant.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
    await expect(attendant.locator('.pending-sales-notice')).toContainText('1 pendência(s) histórica(s)');
    await page.bringToFront(); await page.clock.runFor(10_100);
    const received = page.locator('.review-sale').filter({ hasText: name });
    await expect(received).toHaveCount(1); await expect(received).toContainText('100,00'); await expect(received).toContainText(/pendência histórica/i);
    await received.getByRole('button', { name: 'Ver comprovante' }).click(); await expect(page.getByRole('img', { name: 'Comprovante da venda' })).toBeVisible();
  } finally { await personal.close(); }
});
test('atualizar com filtro de aprovadas mostra aviso das pendentes e permite encontrar a venda enviada', async ({ page }, info) => {
  const admin = { Authorization: 'Bearer fixture_browser_admin_012345678901234567890123456789' }, token = `fixture_${info.project.name}_filters_01234567890123456789`, name = `Fila com filtros ${info.project.name}`;
  await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token } });
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789'); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByLabel('Situação da venda').selectOption('approved'); await page.getByLabel('Filtrar por atendente').selectOption({ label: name });
  await expect(page.getByText('Nenhuma venda nesta lista')).toBeVisible();
  const headers = { Authorization: `Bearer ${token}` }, portal = await (await page.request.get('/api/portal', { headers })).json();
  const sent = await page.request.post('/api/sales', { headers: { ...headers, 'Idempotency-Key': `fixture_filtered_${info.project.name}` }, data: { date: portal.today, sales: [{ amount: '147', checkoutId: 'main', time: '12:00', note: 'Recebimento com filtro ativo', receipt: { name: image.name, mime: image.mimeType, base64: image.buffer.toString('base64') } }] } });
  expect(sent.status()).toBe(200);
  await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
  await expect(page.locator('.review-hidden-pending')).toContainText('filtros atuais podem ocultar');
  await page.locator('.review-hidden-pending').getByRole('button', { name: 'Ver pendências históricas', exact: true }).click();
  await expect(page.getByLabel('Situação da venda')).toHaveValue('pending'); await expect(page.getByLabel('Filtrar por atendente')).toHaveValue('');
  await expect(page.locator('.review-sale').filter({ hasText: name })).toContainText('147,00');
  await page.locator('.review-sale').filter({ hasText: name }).getByRole('button', { name: 'Aprovar pendência histórica', exact: true }).click();
  await page.getByLabel('Observação da aprovação (opcional)').fill('Conferindo o comprovante');
  await page.clock.install(); await page.clock.runFor(10_100);
  await expect(page.getByLabel('Observação da aprovação (opcional)')).toHaveValue('Conferindo o comprovante');
  await page.getByRole('button', { name: 'Fechar janela', exact: true }).click();
  await page.getByRole('button', { name: 'Ver todas as vendas recebidas', exact: true }).click();
  await expect(page.getByLabel('Situação da venda')).toHaveValue('all'); await expect(page.getByLabel('Filtrar por atendente')).toHaveValue('');
  await expect(page.locator('.review-sale').filter({ hasText: name })).toContainText('147,00');
});
test('falha ao consultar a fila não é mostrada como lista vazia e a atualização automática recupera', async ({ page }) => {
  let fail = true;
  await page.clock.install();
  await page.route('**/api/admin/sales?*', route => fail ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Falha temporária ao consultar as vendas.' }) }) : route.continue());
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789'); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await expect(page.getByRole('alert')).toContainText('Falha temporária'); await expect(page.getByText('Nenhuma venda nesta lista')).toHaveCount(0);
  fail = false; await page.clock.runFor(10_100);
  await expect(page.getByText('Falha temporária ao consultar as vendas.')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Vendas recebidas e pendências históricas' })).toBeVisible();
  let refreshes = 0; page.on('request', request => { if (request.url().includes('/admin/dashboard?refresh=1')) refreshes++; });
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }));
  await page.clock.runFor(30_000); expect(refreshes).toBe(0);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect.poll(() => refreshes).toBeGreaterThan(0);
});
test('link individual com barra final mantém o atendente; link malformado não vira demonstração', async ({ page }, info) => {
  const token = `fixture_${info.project.name}_other_01234567890123456789`;
  await page.goto(`/#/atendente/${token}/`);
  await expect(page.locator('.access-status')).toHaveText('Acesso individual');
  await expect(page.getByRole('button', { name: 'Salvar e Enviar Vendas' })).toBeEnabled();
  await page.goto(`/#/atendente/${token}/invalid`);
  await expect(page.getByRole('alert')).toContainText('Atendente não encontrado');
  await expect(page.getByRole('button', { name: 'Salvar e Enviar Vendas' })).toBeDisabled();
  await expect(page.getByText('Você está na demonstração.')).toHaveCount(0);
});
test('admin consulta fechamento, exporta CSV, confere alterações e baixa backup privado', async ({ page }, info) => {
  const adminKey = 'fixture_browser_admin_012345678901234567890123456789', token = `fixture_${info.project.name}_controls_01234567890123456789`;
  const headers = { Authorization: `Bearer ${adminKey}` }, personal = { Authorization: `Bearer ${token}` };
  const portal = await (await page.request.get('/api/portal', { headers: personal })).json(), id = portal.profile.id;
  await page.request.post('/api/sales', { headers: { ...personal, 'Idempotency-Key': `fixture_controls_${info.project.name}` }, data: { date: portal.today, sales: [{ amount: '100', checkoutId: 'main', time: '12:00', note: '', receipt: { name: image.name, mime: image.mimeType, base64: image.buffer.toString('base64') } }] } });
  const sale = (await (await page.request.get('/api/portal', { headers: personal })).json()).sales[0];
  await page.request.patch('/api/admin/sales/' + sale.id, { headers, data: { status: 'approved', note: 'Conferido' } });
  await page.request.patch('/api/profile', { headers: personal, data: { name: `Gestão ${info.project.name}`, email: '', phone: '', pixType: 'email', pixKey: `${info.project.name}@example.com`, pixOwner: 'Pessoa de teste' } });
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(adminKey); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Custos ADS', exact: true }).click();
  await page.getByLabel('Atendente', { exact: true }).selectOption(id);
  await expect(page.getByLabel('Custo ADS (R$)')).toBeEnabled(); await page.getByLabel('Custo ADS (R$)').fill('10');
  await page.getByRole('button', { name: 'Salvar custos do dia' }).click(); await expect(page.getByText('Custos diários salvos.')).toBeVisible();
  expect((await page.request.post('/api/admin/payouts', { headers: { ...headers, 'Idempotency-Key': `fixture_controls_payout_${info.project.name}` }, data: { attendantId: id, amount: '20', note: 'Pagamento conferido' } })).status()).toBe(201);
  await page.getByRole('button', { name: 'Fechamento', exact: true }).click();
  await page.getByLabel('Atendente do relatório').selectOption(id); await page.getByRole('button', { name: 'Consultar fechamento' }).click();
  await expect(page.locator('.financial-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.financial-metrics .profit')).toContainText('50,50');
  await expect(page.locator('.financial-explanation')).toContainText('62,00');
  await expect(page.locator('.financial-metrics > div').filter({ hasText: 'Vendas após as taxas' })).toContainText('83,01');
  await expect(page.locator('.financial-metrics > div').filter({ hasText: 'Comissão antes de ADS' })).toContainText('41,50');
  await expect(page.locator('.financial-metrics > div').filter({ hasText: 'Custo calculado dos gateways' })).toContainText('8,00');
  await expect(page.locator('.financial-metrics > div').filter({ hasText: 'Valor gerado para repasse' })).toContainText('31,50');
  const csvPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'Exportar CSV' }).click();
  const csvDownload = await csvPromise, csvPath = info.outputPath('fechamento.csv'); await csvDownload.saveAs(csvPath);
  const csv = readFileSync(csvPath, 'utf8'); expect(csv).toContain(`Gestão ${info.project.name}`); expect(csv).toContain('50,50'); expect(csv).not.toContain(token); expect(csv).not.toContain(adminKey); expect(csv).not.toContain('@example.com');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('fechamento-financeiro.png'), fullPage: true });
  await page.getByRole('button', { name: 'Histórico', exact: true }).click();
  await page.getByLabel('Tipo de alteração').selectOption('costs.updated'); await page.getByRole('button', { name: 'Consultar histórico' }).click();
  const entry = page.locator('.audit-entry').filter({ hasText: `Gestão ${info.project.name}` }); await expect(entry).toHaveCount(1); await entry.locator('summary').click();
  await expect(entry).toContainText('Administrador'); await expect(entry).toContainText('10,00'); await expect(entry).not.toContainText(token);
  await page.screenshot({ path: info.outputPath('historico-alteracoes.png'), fullPage: true });
  await page.getByRole('button', { name: 'Backups', exact: true }).click(); await expect(page.getByText('Armazenamento privado conectado')).toBeVisible();
  if (info.project.name === 'desktop') { await page.getByRole('button', { name: 'Criar cópia agora' }).click(); await expect(page.getByText('Cópia criada e recuperação verificada.')).toBeVisible(); }
  await expect(page.locator('.backup-entry').first()).toContainText('Verificada');
  const backupPromise = page.waitForEvent('download'); await page.locator('.backup-entry').first().getByRole('button', { name: /^Baixar backup/ }).click();
  const backup = await backupPromise, backupPath = info.outputPath('backup.json.gz'); await backup.saveAs(backupPath);
  expect(JSON.parse(gunzipSync(readFileSync(backupPath)).toString()).format).toBe('bravus-backup');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('backups-privados.png'), fullPage: true });
});
test('backups ainda sem Blob mostram a configuração pendente e impedem criar uma cópia inexistente', async ({ page }) => {
  await page.route('**/api/admin/backups', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ configured: false, destination: 'unconfigured', scheduled: false, automatic: 'Aguardando armazenamento privado', retentionDays: 30, records: [] }) }));
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789'); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Backups', exact: true }).click();
  await expect(page.getByText('Conectar armazenamento privado')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Criar cópia agora' })).toBeDisabled(); await expect(page.locator('.backup-status')).toContainText('Private');
  await expect(page.getByText('Nenhuma cópia criada ainda.')).toBeVisible();
});
test('falha no backup exibe o erro e atualiza a lista preservando a cópia válida', async ({ page }) => {
  let failed = false;
  await page.route('**/api/admin/backups', route => {
    if (route.request().method() === 'POST') { failed = true; return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Não foi possível criar e verificar esta cópia.' }) }); }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ configured: true, destination: 'private-blob', scheduled: false, automatic: 'Uma cópia por dia ao abrir o painel', retentionDays: 30, records: [
      ...(failed ? [{ id: 'manual-failed', kind: 'manual', status: 'failed', startedAt: new Date().toISOString(), verifiedAt: null, sizeBytes: 0, error: 'A cópia não passou na verificação.' }] : []),
      { id: 'daily-2026-01-10', kind: 'daily', status: 'verified', startedAt: '2026-01-10T12:00:00Z', verifiedAt: '2026-01-10T12:00:01Z', sizeBytes: 1024, error: '' },
    ] }) });
  });
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789'); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Backups', exact: true }).click(); await page.getByRole('button', { name: 'Criar cópia agora' }).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível criar e verificar');
  await expect(page.locator('.backup-entry')).toHaveCount(2); await expect(page.locator('.backup-entry').first()).toContainText('Falha'); await expect(page.locator('.backup-entry').last()).toContainText('Verificada');
});
test('iPhone no navegador recebe instruções e instalação abre o painel administrativo sem expor a chave', async ({ page }, info) => {
  const adminKey = 'fixture_browser_admin_012345678901234567890123456789', token = `fixture_${info.project.name}_ios_notify_01234567890123456789`;
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(agent => {
    Object.defineProperty(navigator, 'userAgent', { get: () => agent });
    Object.defineProperty(navigator, 'standalone', { value: false });
    Reflect.deleteProperty(window, 'Notification'); Reflect.deleteProperty(window, 'PushManager');
  }, iPhoneAgent);
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(adminKey);
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Instalar no iPhone');
  await expect(page.getByText('No iPhone, adicione o Lucro Certo à Tela de Início. Requer iOS 16.4 ou superior.')).toBeVisible();
  await page.getByRole('button', { name: 'Como ativar no iPhone' }).click();
  await expect(page.locator('.notification-install-guide')).toContainText('Safari');
  await expect(page.locator('.notification-install-guide')).toContainText('Adicionar à Tela de Início');
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(manifestHref).toContain('/admin.webmanifest');
  const response = await page.request.get(manifestHref!); expect(response.headers()['content-type']).toContain('application/manifest+json');
  expect(response.headers()['cache-control']).toContain('must-revalidate');
  const workerResponse = await page.request.get('/notifications-worker.js');
  expect(workerResponse.headers()['cache-control']).toContain('must-revalidate');
  const manifest = await response.json(); expect(new URL(manifest.start_url, manifestHref!).hash).toBe('#/admin'); expect(manifest.display).toBe('standalone');
  expect(manifest.id).toBe('./admin'); expect(manifest.scope).toBe('./');
  expect(manifest.name).toBe('Lucro Certo Pay'); expect(manifest.short_name).toBe('Lucro Certo Pay');
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Lucro Certo Pay');
  await expect(page.locator('meta[name="application-name"]')).toHaveAttribute('content', 'Lucro Certo Pay');
  await expect(page).toHaveTitle('Lucro Certo Pay — Gestão');
  expect(JSON.stringify(manifest)).not.toContain(adminKey);
  for (const icon of manifest.icons) {
    const result = await page.request.get(new URL(icon.src, manifestHref!).href), png = await result.body();
    expect(result.status()).toBe(200); expect(result.headers()['content-type']).toContain('image/png');
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
  }
  const appleHref = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect(appleHref).toContain('/lucro-certo-wolf-icon-192.png');
  const appleIcon = await (await page.request.get(appleHref!)).body(); expect(appleIcon.readUInt32BE(16)).toBe(192);
  await page.screenshot({ path: info.outputPath('iphone-instalar-alertas.png'), fullPage: true });
  await page.goto(`/?aba=perfil#/atendente/${token}`); await expect(page.locator('.notification-badge')).toHaveText('Instalar no iPhone');
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Lucro Certo Pay');
  await expect(page.locator('meta[name="application-name"]')).toHaveAttribute('content', 'Lucro Certo Pay');
  await expect(page).toHaveTitle('Lucro Certo Pay — Portal do Atendente Lucro Certo Pay');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /\/lucro-certo-wolf-icon-192\.png$/);
  const personalManifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(personalManifest.id).toBe('./'); expect(personalManifest.scope).toBe('./');
  expect(personalManifest.name).toBe('Lucro Certo Pay'); expect(personalManifest.short_name).toBe('Lucro Certo Pay');
  expect(personalManifest.icons).toEqual(manifest.icons);
  // Omitting start_url preserves the document's individual link rather than opening the public demo.
  expect(personalManifest.start_url).toBeUndefined(); expect(JSON.stringify(personalManifest)).not.toContain(token);
  expect(errors).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('modo instalado no iPhone permite ativar alertas e mantém a inscrição após recarregar', async ({ page, context }, info) => {
  const token = `fixture_${info.project.name}_ios_notify_01234567890123456789`;
  await context.grantPermissions(['notifications'], { origin: 'http://127.0.0.1:4173' });
  await page.addInitScript(agent => {
    Object.defineProperty(navigator, 'userAgent', { get: () => agent });
    Object.defineProperty(navigator, 'standalone', { value: true });
    Object.defineProperty(Notification, 'requestPermission', { value: () => { throw new Error('A permissão já concedida não deve ser solicitada de novo.'); } });
  }, iPhoneAgent);
  await mockBrowserSubscription(page, `ios-${info.project.name}`);
  await page.goto(`/?aba=perfil#/atendente/${token}`);
  await expect(page.getByRole('button', { name: 'Ativar Notificações no Celular' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Como ativar no iPhone' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ativar Notificações no Celular' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await page.reload(); await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await page.getByRole('button', { name: 'Desativar neste aparelho' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
});
test('iPhone instalado mostra os recursos indisponíveis sem pedir permissão ou expor credenciais', async ({ page }, info) => {
  const adminKey = 'fixture_browser_admin_012345678901234567890123456789', subscriptionWrites: string[] = [];
  page.on('request', request => { if (request.url().includes('/push/subscriptions') && request.method() !== 'GET') subscriptionWrites.push(request.method()); });
  await page.addInitScript(agent => {
    Object.defineProperty(navigator, 'userAgent', { get: () => agent });
    Object.defineProperty(navigator, 'standalone', { value: true });
    Reflect.deleteProperty(window, 'Notification'); Reflect.deleteProperty(window, 'PushManager');
  }, iPhoneAgent);
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(adminKey);
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Indisponível');
  await expect(page.getByRole('button', { name: 'Ativar alertas de vendas no meu celular' })).toBeDisabled();
  await expect(page.locator('.notification-note')).toContainText('Lucro Certo está aberto como app');
  await page.getByRole('button', { name: 'Verificar notificações' }).click();
  const diagnostic = page.getByRole('status', { name: 'Verificação das notificações' });
  await expect(diagnostic).toContainText('App da Tela de Início');
  await expect(diagnostic.locator('dl > div').filter({ has: page.getByText('Notificações do aparelho', { exact: true }) })).toContainText('Indisponíveis');
  await expect(diagnostic.locator('dl > div').filter({ has: page.getByText('Servidor BRAVUS', { exact: true }) })).toContainText('Disponível');
  await expect(diagnostic).not.toContainText(adminKey); await expect(diagnostic).not.toContainText('publicKey');
  expect(subscriptionWrites).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('iphone-verificar-notificacoes.png'), fullPage: true });
});
test('notificações verificam novamente ao retomar o app e distinguem uma falha do servidor', async ({ page }) => {
  const adminKey = 'fixture_browser_admin_012345678901234567890123456789';
  await page.addInitScript(agent => {
    Object.defineProperty(navigator, 'userAgent', { get: () => agent });
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: false });
    Object.defineProperty(Notification, 'permission', { get: () => 'default' });
    Object.defineProperty(Notification, 'requestPermission', { value: () => { throw new Error('A verificação não deve pedir permissão.'); } });
  }, iPhoneAgent);
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(adminKey);
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Instalar no iPhone');
  await page.evaluate(() => { Object.defineProperty(navigator, 'standalone', { value: true }); dispatchEvent(new Event('pageshow')); });
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
  await page.route('**/api/admin/push/config', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'As notificações push ainda não estão disponíveis neste servidor.' }) }));
  await page.getByRole('button', { name: 'Verificar notificações' }).click();
  const diagnostic = page.getByRole('status', { name: 'Verificação das notificações' });
  await expect(diagnostic).toContainText('não estão disponíveis neste servidor');
  await expect(diagnostic).toContainText('Falha na conexão');
  await expect(diagnostic).toContainText('Ainda não solicitada');
  await expect(diagnostic).toContainText('App da Tela de Início');
});
async function mockBrowserSubscription(page: Page, deviceId: string) {
  const curve = createECDH('prime256v1'); curve.generateKeys();
  const device = { endpoint: `https://fcm.googleapis.com/fcm/send/fixture-browser-${deviceId}`, keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
  // Keep the browser subscription handshake local; API authorization and persistence are real.
  await page.addInitScript(device => {
    const storageKey = 'bravus.test.push.subscription';
    function restored(value: { applicationServerKey: number[] }) {
      return { endpoint: device.endpoint, options: { applicationServerKey: Uint8Array.from(value.applicationServerKey).buffer }, toJSON: () => device, unsubscribe: async () => { localStorage.removeItem(storageKey); return true; } };
    }
    Object.defineProperty(PushManager.prototype, 'getSubscription', { configurable: true, value: async () => { const saved = localStorage.getItem(storageKey); return saved ? restored(JSON.parse(saved)) : null; } });
    Object.defineProperty(PushManager.prototype, 'subscribe', { configurable: true, value: async (options: PushSubscriptionOptionsInit) => {
      const saved = { applicationServerKey: Array.from(new Uint8Array(options.applicationServerKey as ArrayBuffer)) };
      localStorage.setItem(storageKey, JSON.stringify(saved)); return restored(saved);
    } });
  }, device);
}
test('notificações com permissão liberada ativam na API e continuam ativas após recarregar', async ({ page, context }, info) => {
  const token = `fixture_${info.project.name}_notify_01234567890123456789`;
  await context.grantPermissions(['notifications'], { origin: 'http://127.0.0.1:4173' });
  await mockBrowserSubscription(page, info.project.name);
  let failOnce = true;
  await page.route('**/api/push/config', route => {
    if (failOnce) { failOnce = false; return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'As notificações push ainda não estão disponíveis neste servidor.' }) }); }
    return route.continue();
  });
  await page.goto(`/?aba=perfil#/atendente/${token}`);
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
  await page.getByRole('button', { name: 'Ativar Notificações no Celular' }).click();
  await expect(page.locator('.notification-note')).toContainText('não estão disponíveis');
  expect(await page.evaluate(() => Notification.permission)).toBe('granted');
  await page.getByRole('button', { name: 'Ativar Notificações no Celular' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  const config = await (await page.request.get('/api/push/config', { headers: { Authorization: `Bearer ${token}` } })).json();
  expect(config.subscriptionIds).toHaveLength(1); expect(config.privateKey).toBeUndefined();
  await page.reload(); await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await page.getByRole('button', { name: 'Desativar neste aparelho' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
  expect((await (await page.request.get('/api/push/config', { headers: { Authorization: `Bearer ${token}` } })).json()).subscriptionIds).toEqual([]);
});
test('administrador ativa alertas no celular sem perder a inscrição ao desativar o portal pessoal', async ({ page, context }, info) => {
  const adminKey = 'fixture_browser_admin_012345678901234567890123456789', token = `fixture_${info.project.name}_owner_notify_01234567890123456789`;
  await page.addInitScript(() => {
    const update = ServiceWorkerRegistration.prototype.update;
    (window as any).fixtureWorkerUpdates = 0;
    ServiceWorkerRegistration.prototype.update = function () { (window as any).fixtureWorkerUpdates++; return update.call(this); };
    Object.defineProperty(Notification, 'requestPermission', { value: () => { throw new Error('Atualizar o alerta não deve pedir permissão novamente.'); } });
  });
  await context.grantPermissions(['notifications'], { origin: 'http://127.0.0.1:4173' }); await mockBrowserSubscription(page, `admin-${info.project.name}`);
  async function login() {
    await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(adminKey);
    await page.getByRole('button', { name: 'Entrar na administração' }).click();
    await expect(page.getByRole('heading', { name: 'Visão administrativa' })).toBeVisible();
  }
  await login();
  await page.getByRole('button', { name: 'Ativar alertas de vendas no meu celular' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await expect(page.getByText('O checkout confirma e aprova automaticamente', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('admin-notificacoes.png') });
  const headers = { Authorization: `Bearer ${adminKey}` };
  expect((await (await page.request.get('/api/admin/push/config', { headers })).json()).subscriptionIds).toHaveLength(1);
  expect(await page.evaluate(key => JSON.stringify({ ...localStorage }).includes(key), adminKey)).toBe(false);
  await page.goto(`/?aba=perfil#/atendente/${token}`);
  await page.getByRole('button', { name: 'Ativar Notificações no Celular' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await page.getByRole('button', { name: 'Desativar neste aparelho' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
  expect((await (await page.request.get('/api/admin/push/config', { headers })).json()).subscriptionIds).toHaveLength(1);
  await login(); await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await expect.poll(() => page.evaluate(() => (window as any).fixtureWorkerUpdates)).toBeGreaterThan(0);
  expect((await (await page.request.get('/api/admin/push/config', { headers })).json()).subscriptionIds).toHaveLength(1);
  await page.getByRole('button', { name: 'Desativar neste aparelho' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
  expect((await (await page.request.get('/api/admin/push/config', { headers })).json()).subscriptionIds).toHaveLength(0);
});
async function approveDemoSales(page: Page) {
  await page.goto('/#/admin');
  await page.getByRole('button', { name: 'Ver painel de demonstração' }).click();
  await expect(page.getByRole('heading', { name: 'Vendas recebidas e pendências históricas' })).toBeVisible();
  await expect(page.locator('.loading-state')).toHaveCount(0);
  let count = await page.locator('.review-sale').count();
  while (count > 0) {
    await page.getByRole('button', { name: 'Aprovar pendência histórica', exact: true }).first().click();
    await page.getByRole('button', { name: 'Confirmar aprovação histórica' }).click();
    await expect(page.locator('.review-sale')).toHaveCount(--count);
  }
  await page.getByRole('link', { name: 'Portal do Atendente', exact: true }).click();
}
test('token individual: vendas, comprovante, PIX, ranking e repasses', async ({ page, browser }, info) => {
  const token = `fixture_${info.project.name}_primary_01234567890123456789`;
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`/#/atendente/${token}`);
  await expect(page.getByRole('heading', { name: 'LANÇAMENTO DE VENDAS MANUAIS' })).toBeVisible();
  await expect(page.locator('.manual-pix-card')).toHaveCount(0);
  await expect(page.getByText('Você está na demonstração.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Salvar e Enviar Vendas' })).toBeEnabled();
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('47,00');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('main');
  await expect(page.getByLabel('Resumo da venda 1')).not.toContainText('9,04');
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.getByRole('alert')).toContainText('anexe o comprovante obrigatório (imagem ou PDF)');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Adicionar Outra Venda' }).click();
  await page.getByLabel('Valor bruto venda 2', { exact: true }).fill('53,00');
  await page.getByLabel('Checkout venda 2', { exact: true }).selectOption('pix');
  await expect(page.getByLabel('Resumo da venda 2')).not.toContainText('5,39');
  await expect(page.getByLabel('Resumo da venda 2')).toContainText('23,80');
  await page.getByLabel('Print da venda 2', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.getByRole('status')).toContainText('100,00');
  await expect(page.locator('.pending-sales-notice')).toContainText('2 pendência(s) histórica(s)');
  await expect(page.locator('.metric.balance')).toContainText('0,00');
  const submitted = await (await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${token}` } })).json();
  for (const sale of submitted.sales) expect((await page.request.patch('/api/admin/sales/' + sale.id, { headers: { Authorization: 'Bearer fixture_browser_admin_012345678901234567890123456789' }, data: { status: 'approved', note: 'Print conferido no teste' } })).status()).toBe(200);
  await page.getByRole('button', { name: 'Atualizar vendas' }).click();
  await expect(page.locator('.metric').first()).toContainText(/100,00/);
  await expect(page.locator('.financial-panel')).not.toContainText('TAXAS + SAQUES');
  await expect(page.locator('.metric.balance')).toContainText(/42,78/);
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await page.getByRole('button', { name: /Ver comprovante da venda de.*47,00/ }).click();
  await expect(page.getByRole('img', { name: 'Print do comprovante da venda' })).toBeVisible();
  expect(await page.getByRole('img', { name: 'Print do comprovante da venda' }).evaluate((image: HTMLImageElement) => image.naturalWidth > 0)).toBe(true);
  await page.getByRole('button', { name: 'Fechar janela' }).click();
  await page.reload();
  await expect(page.locator('.metric.balance')).toContainText(/42,78/);
  await page.getByRole('tab', { name: 'Meus Dados e PIX' }).click();
  await page.getByLabel('Seu Nome / Apelido no Painel').fill(`Atendente ${info.project.name}`);
  await page.getByLabel('Chave PIX para Pagamento').fill(`${info.project.name}@example.com`);
  await page.getByLabel('Nome Completo do Titular da Chave PIX').fill(`Atendente ${info.project.name}`);
  await page.getByRole('button', { name: 'Salvar Alterações' }).click();
  await expect(page.getByRole('status')).toContainText('Alterações salvas');
  await page.getByRole('tab', { name: 'Ranking', exact: true }).click();
  await expect(page.locator('.ranking-entry.mine')).toContainText(/100,00/);
  await page.getByRole('tab', { name: /^Repasses/ }).click();
  await expect(page.getByRole('button', { name: 'Solicitar Repasse', exact: true })).toHaveCount(0);
  const accountId = (await (await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${token}` } })).json()).profile.id;
  expect((await page.request.post('/api/admin/payouts', { headers: { Authorization: 'Bearer fixture_browser_admin_012345678901234567890123456789', 'Idempotency-Key': `fixture_token_manual_${info.project.name}` }, data: { attendantId: accountId, amount: '20', note: 'Pagamento manual de teste' } })).status()).toBe(201);
  await page.reload(); await page.getByRole('tab', { name: /^Repasses/ }).click();
  await expect(page.getByRole('cell', { name: 'Pago', exact: true })).toBeVisible();
  await expect(page.locator('.payouts-panel')).toContainText('20,00');
  await expect(page.locator('.metric.balance')).toContainText(/22,78/);
  const another = await browser.newContext(); const otherPage = await another.newPage();
  await otherPage.goto(`http://127.0.0.1:4173/#/atendente/fixture_${info.project.name}_other_01234567890123456789`);
  await expect(otherPage.locator('.metric').first()).toContainText('0 vendas');
  await expect(otherPage.locator('.metric.balance')).toContainText(/0,00/);
  await another.close();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
test('demonstração reproduz a interface e tokens inválidos impedem envio', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('.access-status')).toHaveText('Demonstração');
  await expect(page.getByRole('heading', { name: 'Portal do Atendente.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Meta Diária/i })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Vendas' })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: info.outputPath('portal-demonstracao.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('100,00');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('pix');
  await expect(page.getByLabel('Resumo da venda 1')).not.toContainText('8,68');
  await expect(page.getByLabel('Resumo da venda 1')).toContainText('45,66');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.locator('.pending-sales-notice')).toContainText('1 pendência(s) histórica(s)');
  await approveDemoSales(page);
  await expect(page.locator('.financial-panel')).not.toContainText('TAXAS + SAQUES');
  await expect(page.locator('.metric.balance')).toContainText('45,66');
  await page.reload();
  await expect(page.locator('.metric.balance')).toContainText('45,66');
  await page.goto('/#/admin');
  await page.getByRole('button', { name: 'Ver painel de demonstração' }).click();
  await page.getByRole('button', { name: 'Custos ADS', exact: true }).click();
  await page.getByLabel('Atendente', { exact: true }).selectOption('demo');
  await expect(page.getByLabel('Custo ADS (R$)')).toBeEnabled();
  await page.getByLabel('Custo ADS (R$)').fill('2');
  await page.getByRole('button', { name: 'Salvar custos do dia' }).click();
  await expect(page.getByRole('status')).toContainText('Custos diários salvos');
  await page.getByRole('link', { name: 'Portal do Atendente', exact: true }).click();
  await expect(page.locator('.metric.balance')).toContainText('43,66');
  await expect(page.getByRole('button', { name: /Como acessar/i })).toHaveCount(0);
  await expect(page.locator('.demo-banner')).toHaveCount(0);
  await expect(page.getByLabel('Seu token de acesso')).toHaveCount(0);
  await page.goto('/#/atendente/invalid_attendant_token_0123456789');
  await expect(page.getByRole('alert')).toContainText('Atendente não encontrado pelo token informado.');
  await expect(page.getByRole('alert')).toContainText('Peça um novo link ao responsável pelo Lucro Certo Pay.');
  await expect(page.getByRole('button', { name: 'Salvar e Enviar Vendas' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('portal-token-invalido.png'), fullPage: true });
});

test('administrador cria atendente, configura custos, troca e revoga o token', async ({ page }, info) => {
  await page.goto('/#/admin');
  await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789');
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await expect(page.getByRole('heading', { name: 'Visão administrativa' })).toBeVisible();
  await page.getByRole('button', { name: 'Atendentes', exact: true }).click();
  await page.getByRole('button', { name: 'Novo atendente', exact: true }).click();
  const name = `Nova pessoa ${info.project.name}`;
  await page.getByLabel('Nome do atendente', { exact: true }).fill(name);
  await page.getByLabel('Comissão (%)').fill('12,5');
  const chosenToken = `fixture_owner_${info.project.name}_token_01234567890123456789`;
  await page.getByLabel('Token do atendente (opcional)').fill(chosenToken);
  await page.getByRole('button', { name: 'Criar atendente e token' }).click();
  const invite = page.getByLabel('Link privado do atendente');
  await expect(invite).toBeVisible();
  const oldToken = new URL(await invite.inputValue()).hash.split('/').at(-1)!;
  expect(oldToken).toBe(chosenToken);
  await page.getByRole('button', { name: 'Fechar janela' }).click();
  const row = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row).toContainText('12.5%');
  const response = await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${oldToken}` } });
  expect(response.status()).toBe(200);
  const id = (await response.json()).profile.id;
  await page.getByRole('button', { name: 'Taxas', exact: true }).click();
  const checkoutForm = page.locator('.admin-checkout').first();
  await expect(checkoutForm.getByLabel('Faixa inicial até (R$)')).toHaveValue('');
  await checkoutForm.getByLabel('Taxa fixa (R$)', { exact: true }).fill('1,99');
  await checkoutForm.getByRole('button', { name: 'Salvar checkout', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Taxa do checkout atualizada');
  await page.getByRole('button', { name: 'Custos ADS', exact: true }).click();
  await page.getByLabel('Atendente', { exact: true }).selectOption(id);
  await expect(page.getByLabel('Custo ADS (R$)')).toBeEnabled();
  await page.getByLabel('Custo ADS (R$)').fill('5');
  await page.getByLabel('Ajustes adicionais de taxas (R$)').fill('2');
  await page.getByRole('button', { name: 'Salvar custos do dia' }).click();
  await expect(page.getByRole('status')).toContainText('Custos diários salvos');
  await page.getByRole('button', { name: 'Atendentes', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await row.getByRole('button', { name: 'Novo token' }).click();
  await expect(invite).toBeVisible();
  const nextToken = new URL(await invite.inputValue()).hash.split('/').at(-1)!;
  expect(nextToken).not.toBe(oldToken);
  expect((await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${oldToken}` } })).status()).toBe(401);
  const next = await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${nextToken}` } });
  expect((await next.json()).finance.availableCents).toBe(-700);
  await page.getByRole('button', { name: 'Fechar janela' }).click();
  page.once('dialog', dialog => dialog.accept());
  await row.getByRole('button', { name: 'Revogar', exact: true }).click();
  await expect(row).toContainText('Revogado');
  expect((await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${nextToken}` } })).status()).toBe(401);
  await page.screenshot({ path: info.outputPath('administracao.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => /admin|token/i.test(key)))).toEqual([]);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page.getByLabel('Chave administrativa')).toHaveValue('');
});

test('Checkout Buckpay fica separado nas taxas e calcula a venda sem criar outro link de pagamento', async ({ page }, info) => {
  const key = 'fixture_browser_admin_012345678901234567890123456789', admin = { Authorization: `Bearer ${key}` };
  const token = `fixture_${info.project.name}_buckpay_01234567890123456789`, name = `Buckpay ${info.project.name}`, personal = { Authorization: `Bearer ${token}` };
  const created = await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token } }); expect(created.status()).toBe(201);
  const id = (await created.json()).attendantId;
  const before = (await (await page.request.get('/api/portal', { headers: personal })).json()).checkouts.filter((checkout: { id: string }) => checkout.id !== 'buckpay');
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(key); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Taxas', exact: true }).click();
  const settings = page.getByRole('form', { name: 'Taxas: Checkout Buckpay', exact: true });
  await expect(settings.getByLabel('Nome do checkout')).toHaveValue('Checkout Buckpay');
  await expect(settings.getByLabel('Taxa variável (%)')).toHaveValue('6.99');
  await expect(settings.getByLabel('Taxa fixa (R$)', { exact: true })).toHaveValue('1.69');
  await settings.getByLabel('Taxa variável (%)').fill('6,99');
  await settings.getByRole('button', { name: 'Salvar checkout', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Taxa do checkout atualizada');
  const after = (await (await page.request.get('/api/portal', { headers: personal })).json()).checkouts.filter((checkout: { id: string }) => checkout.id !== 'buckpay');
  expect(after).toEqual(before);
  await page.goto(`/#/atendente/${token}`);
  const checkoutLink = `https://pagamento.bravuspix.shop/a/${id}`;
  await expect(page.getByLabel('Link do checkout Lucro Certo Pay')).toHaveValue(checkoutLink);
  await expect(page.getByRole('link', { name: 'Abrir checkout' })).toHaveAttribute('href', checkoutLink);
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('100');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption({ label: 'Checkout Buckpay' });
  const preview = page.getByLabel('Resumo da venda 1'); await expect(preview).not.toContainText('8,68'); await expect(preview).not.toContainText('4,34'); await expect(preview).toContainText('45,66');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click(); await expect(page.getByRole('status')).toContainText('Enviada à administração');
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill(key); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByLabel('Filtrar por atendente').selectOption(id);
  await expect(page.locator('.review-sale')).toContainText('Checkout Buckpay');
  await page.getByRole('button', { name: 'Aprovar pendência histórica', exact: true }).click(); await page.getByRole('button', { name: 'Confirmar aprovação histórica' }).click();
  await page.goto(`/#/atendente/${token}`); await expect(page.locator('.metric.balance')).toContainText('45,66');
  await expect(page.locator('.history-panel tbody tr')).toContainText('Checkout Buckpay'); await expect(page.locator('.history-panel .sale-status')).toHaveText('Aprovada');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('checkout-buckpay.png'), fullPage: true });
});
test('limites do lançamento manual não aparecem no cartão de checkout público', async ({ page }) => {
  await page.goto('/');
  const publicCheckout = page.getByRole('region', { name: 'Checkout Lucro Certo Pay' });
  await expect(publicCheckout.getByRole('link', { name: 'Abrir checkout' })).toBeVisible();
  await expect(publicCheckout.locator('.checkout-limit')).toBeHidden();
  await expect(page.locator('.manual-pix-limit')).toContainText('6,00');
  await expect(page.locator('.manual-pix-limit')).not.toContainText('%');
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('1000');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('main');
  await expect(page.getByLabel('Resumo da venda 1')).not.toContainText('151,99');
  await expect(page.getByLabel('Resumo da venda 1')).toContainText('424,00');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Adicionar Outra Venda' }).click();
  await page.getByLabel('Valor bruto venda 2', { exact: true }).fill('3000,01');
  await page.getByLabel('Checkout venda 2', { exact: true }).selectOption('main');
  await page.getByLabel('Print da venda 2', { exact: true }).setInputFiles(image);
  await expect(page.getByLabel('Resumo da venda 2')).toContainText('valor máximo');
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.getByRole('alert')).toContainText('valor máximo');
  await page.getByLabel('Valor bruto venda 2', { exact: true }).fill('999,99');
  await expect(page.getByLabel('Resumo da venda 2')).not.toContainText('151,99');
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await approveDemoSales(page);
  await expect(page.locator('.financial-panel')).not.toContainText('TAXAS + SAQUES');
  await expect(page.locator('.metric.balance')).toContainText('847,99');
  await page.reload();
  await expect(page.locator('.financial-panel')).not.toContainText('TAXAS + SAQUES');
});

test('perfil BRAVUS: foto, PIX, alerta personalizado e notificações no aparelho', async ({ page, context }, info) => {
  await context.grantPermissions(['notifications'], { origin: 'http://127.0.0.1:4173' });
  await page.goto('/?aba=perfil');
  await expect(page.getByRole('heading', { name: 'Dados Pessoais, Chave PIX & Notificações Push' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'EXTRATO FINANCEIRO & COMISSÕES' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('perfil-bravus.png'), fullPage: true });
  const name = `Perfil ${info.project.name}`;
  await page.getByLabel('Seu Nome / Apelido no Painel').fill(name);
  await page.getByLabel('Texto do alerta de venda').fill('{nome}: {qtd} venda(s), total {valor}!');
  await expect(page.getByLabel('Prévia do alerta de venda')).toContainText(`${name}: 1 venda(s), total R$`);
  const avatar = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext('2d')!; context.fillStyle = '#086b3b'; context.fillRect(0, 0, 64, 64);
    context.fillStyle = '#e2b640'; context.fillRect(16, 16, 32, 32);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Foto de perfil', { exact: true }).setInputFiles({ name: 'perfil.png', mimeType: 'image/png', buffer: Buffer.from(avatar, 'base64') });
  await expect(page.getByRole('button', { name: 'Remover foto' })).toBeVisible();
  await page.getByLabel('Chave PIX para Pagamento').fill('perfil@example.com');
  await expect(page.getByLabel('Tipo da chave PIX')).toHaveValue('email');
  await page.getByLabel('Nome Completo do Titular da Chave PIX').fill(name);
  await page.getByRole('button', { name: 'Salvar Alterações' }).click();
  await expect(page.getByRole('status')).toContainText('Alterações salvas');
  await page.reload();
  await expect(page.getByLabel('Seu Nome / Apelido no Painel')).toHaveValue(name);
  await expect(page.getByLabel('Texto do alerta de venda')).toHaveValue('{nome}: {qtd} venda(s), total {valor}!');
  await expect(page.getByRole('img', { name: `Foto de ${name}`, exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Ativar Notificações no Celular' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Ativado');
  await page.getByRole('tab', { name: 'Vendas' }).click();
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('100');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('pix');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.getByRole('status')).toContainText(`${name}: 1 venda(s), total R$`);
  // Native notifications are denied by the headless Chromium image. When the
  // browser exposes them, keep the stronger body/title assertion; otherwise
  // the enabled badge still proves the subscription path completed.
  await page.waitForTimeout(250);
  const nativeNotifications = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(notification => ({ body: notification.body, title: notification.title })));
  if (nativeNotifications.length) {
    expect(nativeNotifications.map(notification => notification.body).join('\n')).toContain(`${name}: 1 venda(s), total R$`);
    expect(nativeNotifications.map(notification => notification.title).join('\n')).toContain('Lucro Certo · Nova venda aprovada · Demonstração');
  } else { await page.getByRole('tab', { name: 'Meus Dados e PIX' }).click(); await expect(page.locator('.notification-badge')).toHaveText('Ativado'); }
  await approveDemoSales(page);
  await page.getByRole('tab', { name: 'Ranking', exact: true }).click();
  await expect(page.locator('.ranking-entry.mine img')).toBeVisible();
  await page.getByRole('tab', { name: 'Meus Dados e PIX' }).click();
  await page.getByRole('button', { name: 'Desativar neste aparelho' }).click();
  await expect(page.locator('.notification-badge')).toHaveText('Desativado');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('admin confere prints, aprova, recusa e lança ADS com reflexo no portal do atendente', async ({ page }, info) => {
  const token = `fixture_${info.project.name}_review_01234567890123456789`;
  await page.goto(`/#/atendente/${token}`);
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('100');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('pix');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Adicionar Outra Venda' }).click();
  await page.getByLabel('Valor bruto venda 2', { exact: true }).fill('200');
  await page.getByLabel('Checkout venda 2', { exact: true }).selectOption('pix');
  await page.getByLabel('Print da venda 2', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.locator('.pending-sales-notice')).toContainText('2 pendência(s) histórica(s)');
  await expect(page.locator('.metric.balance')).toContainText('0,00');
  const own = await (await page.request.get('/api/portal', { headers: { Authorization: `Bearer ${token}` } })).json();
  await page.goto('/#/admin');
  await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789');
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByLabel('Filtrar por atendente').selectOption(own.profile.id);
  await expect(page.locator('.review-sale')).toHaveCount(2);
  const first = page.locator(`[data-sale-id="${own.sales.find((sale: { amountCents: number }) => sale.amountCents === 10000).id}"]`);
  await first.getByRole('button', { name: 'Ver comprovante' }).click();
  await expect(page.getByRole('img', { name: 'Comprovante da venda' })).toBeVisible();
  await page.getByRole('button', { name: 'Fechar janela' }).click();
  await page.screenshot({ path: info.outputPath('admin-aprovar-vendas.png'), fullPage: true });
  await first.getByRole('button', { name: 'Aprovar pendência histórica', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar aprovação histórica' }).click();
  await expect(page.locator('.review-sale')).toHaveCount(1);
  await page.getByRole('button', { name: 'Recusar venda', exact: true }).click();
  await page.getByLabel('Motivo da recusa').fill('Comprovante não confere');
  await page.getByRole('button', { name: 'Confirmar recusa' }).click();
  await expect(page.locator('.review-sale')).toHaveCount(0);
  await page.getByRole('button', { name: 'Custos ADS', exact: true }).click();
  await page.getByLabel('Atendente', { exact: true }).selectOption(own.profile.id);
  await expect(page.getByLabel('Custo ADS (R$)')).toBeEnabled();
  await page.getByLabel('Custo ADS (R$)').fill('2');
  await page.getByRole('button', { name: 'Salvar custos do dia' }).click();
  await expect(page.getByRole('status')).toContainText('Custos diários salvos');
  await page.screenshot({ path: info.outputPath('admin-custos-ads.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto(`/#/atendente/${token}`);
  await expect(page.locator('.metric.balance')).toContainText('43,66');
  await expect(page.getByRole('cell', { name: 'Aprovada', exact: true })).toBeVisible();
  await expect(page.getByText('Comprovante não confere', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('.metric.balance')).toContainText('43,66');
});

test('atendente confere seu valor e repasses sem exibir taxas de venda', async ({ page }, info) => {
  await page.goto('/');
  await page.getByLabel('Valor bruto venda 1', { exact: true }).fill('100,00');
  await page.getByLabel('Checkout venda 1', { exact: true }).selectOption('main');
  const preview = page.getByLabel('Resumo da venda 1');
  await expect(preview).not.toContainText('41,51'); await expect(preview).not.toContainText('16,99'); await expect(preview).toContainText('41,50');
  await page.getByLabel('Print da venda 1', { exact: true }).setInputFiles(image);
  await page.getByRole('button', { name: 'Salvar e Enviar Vendas' }).click();
  await expect(page.locator('.pending-sales-notice')).toContainText('1 pendência(s) histórica(s)');
  await expect(page.locator('.metric.balance')).toContainText('0,00');
  await approveDemoSales(page);
  await expect(page.locator('.metric.balance')).toContainText('41,50');
  await expect(page.locator('.finance-breakdown')).toContainText('41,50'); await expect(page.locator('.financial-panel')).not.toContainText(/taxas das vendas|rateio de 50%|TAXAS \+ SAQUES/i); await expect(page.locator('.history-panel thead')).not.toContainText(/taxa|gateway/i);
  await expect(page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Aprovada', exact: true }) })).toContainText('41,50');
  await page.screenshot({ path: info.outputPath('atendente-comissao-50.png'), fullPage: true });
  await page.getByRole('tab', { name: 'Meus Dados e PIX' }).click();
  await page.getByLabel('Chave PIX para Pagamento').fill('fifty@example.com');
  await page.getByLabel('Nome Completo do Titular da Chave PIX').fill('Atendente de teste');
  await page.getByRole('button', { name: 'Salvar Alterações' }).click();
  await expect(page.getByRole('status')).toContainText('Alterações salvas');
  await page.getByRole('tab', { name: /^Repasses/ }).click();
  await expect(page.getByRole('button', { name: 'Solicitar Repasse', exact: true })).toHaveCount(0);
  await expect(page.locator('.payouts-panel')).toContainText('registrados manualmente pela administração');
  await expect(page.locator('.metric.balance')).toContainText('41,50');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('administrador registra o saldo integral sem taxa de saque', async ({ page }, info) => {
  const admin = { Authorization: 'Bearer fixture_browser_admin_012345678901234567890123456789' };
  const token = `fixture_${info.project.name}_payout_timing_01234567890123456789`, name = `Repasse sem taxa antecipada ${info.project.name}`;
  const headers = { Authorization: `Bearer ${token}` };
  expect((await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token } })).status()).toBe(201);
  const ownPortal = async () => (await page.request.get('/api/portal', { headers })).json();
  const initial = await ownPortal();
  expect((await page.request.post('/api/sales', { headers: { ...headers, 'Idempotency-Key': `fixture_payment_timing_${info.project.name}` }, data: { date: initial.today, sales: [{ amount: '100', checkoutId: 'main', time: '12:00', note: 'Venda sintética', receipt: { name: image.name, mime: image.mimeType, base64: image.buffer.toString('base64') } }] } })).status()).toBe(200);
  const sale = (await ownPortal()).sales[0];
  expect((await page.request.patch('/api/admin/sales/' + sale.id, { headers: admin, data: { status: 'approved', note: 'Conferência sintética' } })).status()).toBe(200);
  await page.request.patch('/api/profile', { headers, data: { name, email: '', phone: '', pixType: 'email', pixKey: 'timing@example.com', pixOwner: 'Teste de repasse' } });
  await page.goto(`/#/atendente/${token}`);
  await expect(page.locator('.metric.balance')).toContainText('41,50');
  await page.getByRole('tab', { name: /^Repasses/ }).click();
  await expect(page.getByRole('button', { name: 'Solicitar Repasse', exact: true })).toHaveCount(0);
  expect((await ownPortal()).finance.withdrawalFeeCents).toBe(0);
  await page.goto('/#/admin'); await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789'); await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Repasses', exact: true }).click(); await page.getByLabel('Atendente dos saldos').selectOption(initial.profile.id);
  await page.getByRole('button', { name: 'Usar saldo total' }).click(); await page.getByLabel('Observação do repasse manual').fill('Pagamento sintético conferido');
  await page.getByRole('button', { name: 'Registrar pagamento realizado' }).click(); await expect(page.getByRole('dialog')).toContainText('41,50');
  await page.getByRole('button', { name: 'Voltar', exact: true }).click(); expect((await ownPortal()).finance.withdrawalFeeCents).toBe(0);
  await page.getByRole('button', { name: 'Registrar pagamento realizado' }).click(); await page.getByRole('button', { name: 'Confirmar PIX já realizado' }).click();
  const card = page.locator('.admin-payout').filter({ hasText: name }); await expect(card).toContainText('41,50 pagos no PIX');
  const portal = await ownPortal(); expect(portal.finance.withdrawalFeeCents).toBe(0); expect(portal.payouts[0].withdrawalFeeCents).toBe(0);
  expect(portal.finance.availableCents).toBe(0); expect(portal.finance.paidPayoutNetCents).toBe(4150);
  await page.screenshot({ path: info.outputPath('admin-repasse-integral.png'), fullPage: true });
  await page.goto(`/#/atendente/${token}`);
  await page.getByRole('tab', { name: /^Repasses/ }).click();
  await expect(page.getByRole('cell', { name: 'Pago', exact: true })).toBeVisible();
  const payoutCells = page.locator('.payouts-panel tbody tr').getByRole('cell');
  await expect(payoutCells.nth(1)).toContainText('41,50');
  await expect(payoutCells.nth(2)).toContainText('41,50');
  await expect(page.locator('.financial-panel')).not.toContainText('TAXAS + SAQUES');
  await page.reload();
  await expect(page.locator('.financial-panel')).not.toContainText('TAXAS + SAQUES');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('admin informa como conectar o banco quando a API da Vercel aguarda configuração', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ status: 'configuration_required' }) }));
  await page.goto('/#/admin');
  await expect(page.getByText('Conexão do banco pendente', { exact: true })).toBeVisible();
  await page.getByText('Configurar minha API na Vercel', { exact: true }).click();
  await expect(page.locator('.api-status')).toContainText('TURSO_DATABASE_URL');
  await expect(page.locator('.api-status')).toContainText('TURSO_AUTH_TOKEN');
  await expect(page.locator('.api-status')).toContainText('BRAVUS_ADMIN_KEY');
  await expect(page.getByLabel('Chave administrativa')).toHaveValue('');
  await expect(page.getByLabel('Chave administrativa')).toHaveAttribute('type', 'password');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
