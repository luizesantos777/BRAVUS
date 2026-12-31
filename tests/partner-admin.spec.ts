import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const adminKey = 'fixture_browser_admin_012345678901234567890123456789';
const admin = { Authorization: `Bearer ${adminKey}` };
const receipt = { name: 'venda219.png', mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=' };

test('parceiro administra somente seus atendentes no painel da equipe', async ({ page }, info) => {
  async function createPartner(name: string, label: string) {
    const token = `fixture_team_admin_${label}_${info.project.name}_01234567890123456789`;
    const result = await page.request.post('/api/admin/attendants', { headers: admin, data: { name, token, accountKind: 'partner' } });
    expect(result.status()).toBe(201);
    return token;
  }
  const owner = await createPartner('Parceiro gestor', 'owner');
  const other = await createPartner('Outro gestor', 'other');
  const personal = { Authorization: `Bearer ${other}`, 'Idempotency-Key': `fixture_team_other_${info.project.name}` };
  const outsider = await page.request.post('/api/partner/team', { headers: personal, data: { name: 'Atendente de outra equipe' } });
  expect(outsider.status()).toBe(201);

  await page.goto(`/#/atendente/${owner}`);
  await page.getByRole('tab', { name: 'Minha equipe', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Administração da equipe', exact: true })).toBeVisible();
  await expect(page.getByLabel('Taxa fixa por venda (R$)', { exact: true })).toHaveAttribute('readonly', '');
  await page.getByLabel('Nome do atendente', { exact: true }).fill('Atendente da minha equipe');
  await page.getByLabel('Taxa da venda (%)', { exact: true }).fill('25%');
  await page.getByRole('button', { name: 'Cadastrar atendente', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Atendente cadastrado', exact: true })).toBeVisible();
  await expect(page.getByText('Atendente de outra equipe', { exact: true })).toHaveCount(0);
  const link = await page.getByLabel('Link privado do atendente', { exact: true }).inputValue();
  const staff = { Authorization: `Bearer ${link.split('/').at(-1)}` };
  const { today } = await (await page.request.get('/api/portal', { headers: staff })).json();
  const sale = await page.request.post('/api/sales', { headers: { ...staff, 'Idempotency-Key': `fixture_team_admin_staff_sale_${info.project.name}` }, data: {
    date: today, sales: [{ amount: '219', time: '12:00', checkoutId: 'main', note: '', receipt }],
  } });
  expect(sale.status()).toBe(200);
  const portal = await (await page.request.get('/api/portal', { headers: staff })).json();
  expect((await page.request.patch('/api/profile', { headers: staff, data: { name: portal.profile.name, email: '', phone: '', pixType: 'email', pixKey: 'quipe-pix@example.test', pixOwner: 'Titular do atendente' } })).status()).toBe(200);
  expect((await page.request.patch(`/api/admin/sales/${portal.sales[0].id}`, { headers: admin, data: { status: 'approved', note: '' } })).status()).toBe(200);
  expect((await page.request.post(`/api/admin/attendants/${portal.profile.id}/costs`, { headers: admin, data: { date: today, ads: '10', withdrawalFee: '0' } })).status()).toBe(200);

  const navigation = page.getByRole('navigation', { name: 'Administração da equipe' });
  await navigation.getByRole('button', { name: 'Vendas', exact: true }).click();
  await expect(page.locator('.review-sale')).toHaveCount(1);
  await expect(page.locator('.review-sale')).toContainText(/Taxa aplicada ao atendente\s+25%\s*\+\s*R\$\s*2,00/);
  await expect(page.getByRole('combobox', { name: 'Filtrar por atendente' }).locator('option')).toHaveText(['Todos os atendentes', 'Atendente da minha equipe']);
  await page.getByRole('button', { name: 'Ver comprovante', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Comprovante da venda' });
  await expect(dialog.getByRole('img')).toBeVisible();
  await dialog.getByRole('button', { name: 'Fechar janela' }).click();
  await navigation.getByRole('button', { name: 'Custos ADS', exact: true }).click();
  await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
  await expect(page.getByRole('row', { name: /Atendente da minha equipe/ })).toContainText('10,00');
  await navigation.getByRole('button', { name: 'Repasses', exact: true }).click();
  await expect(page.locator('.attendant-balance')).toHaveCount(1);
  const transactions = page.getByRole('region', { name: 'Transações da equipe', exact: true });
  await expect(transactions.getByText('Ganho total do parceiro')).toBeVisible();
  await expect(transactions.locator('.team-transactions-total')).toContainText('28,47');
  const transaction = transactions.getByRole('row', { name: /Atendente da minha equipe/ });
  await expect(transaction).toContainText('219,00');
  await expect(transaction).toContainText('28,47');
  await expect(transaction).toContainText('Aprovada');
  await page.getByLabel('Atendente dos saldos').selectOption('');
  await expect(transactions.locator('.team-transactions-total')).toContainText('28,47');
  await page.getByLabel('Atendente dos saldos').selectOption(portal.profile.id);
  await expect(page.getByLabel('Chave PIX · E-mail')).toHaveValue('quipe-pix@example.test');
  await expect(page.getByRole('button', { name: 'Copiar chave PIX' })).toBeVisible();
  await expect(page.getByText('Titular do atendente', { exact: true })).toBeVisible();
  await page.getByLabel('Valor do PIX (R$)', { exact: true }).fill('20,00');
  await page.getByLabel('Observação ou referência do PIX').fill('PIX conferido');
  await page.getByRole('button', { name: 'Dar baixa no repasse' }).click();
  const payment = page.getByRole('dialog', { name: 'Confirmar baixa do repasse' });
  await expect(payment).toContainText(/20,00/);
  await payment.getByRole('button', { name: 'Confirmar PIX já pago' }).click();
  await expect(page.getByText('Repasse registrado.', { exact: true })).toBeVisible();
  const history = page.getByRole('row', { name: /Atendente da minha equipe.*Pago.*PIX conferido/ });
  await expect(history).toContainText('20,00');
  await navigation.getByRole('button', { name: 'Fechamento', exact: true }).click();
  await page.getByRole('button', { name: 'Gerar fechamento', exact: true }).click();
  await expect(page.getByRole('row', { name: /Atendente da minha equipe/ })).toContainText('219,00');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar CSV', exact: true }).click();
  const csv = await readFile((await (await download).path())!, 'utf8');
  expect(csv).toContain('Atendente da minha equipe');
  expect(csv).not.toContain('Atendente de outra equipe');

  await navigation.getByRole('button', { name: 'Atendentes', exact: true }).click();
  await page.getByRole('button', { name: 'Editar taxas', exact: true }).click();
  const editing = page.getByRole('form', { name: 'Editar taxas de Atendente da minha equipe' });
  await expect(editing.getByLabel('Taxa fixa por venda (R$)', { exact: true })).toHaveAttribute('readonly', '');
  await editing.getByLabel('Taxa da venda (%)', { exact: true }).fill('35');
  await editing.getByRole('button', { name: 'Salvar taxas', exact: true }).click();
  await expect(page.getByText('Taxa e comissão atualizadas.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.getByRole('button', { name: 'Voltar ao meu portal', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Minha equipe', exact: true })).toBeVisible();
  await page.goto(`/?aba=equipe#/atendente/${owner}`);
  await expect(page.getByRole('heading', { name: 'Administração da equipe', exact: true })).toBeVisible();
});

async function fixture(page: Page, info: TestInfo, scenario: string) {
  const name = `Parceiro ${scenario} ${info.project.name}`, token = `fixture_partner_admin_${scenario}_${info.project.name}_01234567890123456789`;
  const response = await page.request.post('/api/admin/attendants', { headers: admin, data: { name, accountKind: 'partner', token } });expect(response.status()).toBe(201);
  const created = await response.json(), personal = { Authorization: `Bearer ${token}` };
  const initial = await (await page.request.get('/api/portal', { headers: personal })).json();
  const sale = await page.request.post('/api/sales', { headers: { ...personal, 'Idempotency-Key': `fixture_partner_admin_sale_${scenario}_${info.project.name}` }, data: { date: initial.today, sales: [{ amount: '219', time: '12:00', note: '', receipt }] } });expect(sale.status()).toBe(200);
  const own = await (await page.request.get('/api/portal', { headers: personal })).json();
  await page.goto('/#/admin');await page.getByLabel('Chave administrativa').fill(adminKey);await page.getByRole('button', { name: 'Entrar na administração', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Visão administrativa', exact: true })).toBeVisible();
  return { name, token, id: created.attendantId as string, saleId: own.sales[0].id as string, today: initial.today as string, personal };
}

test('venda do parceiro mostra a taxa uma única vez e usa os rótulos corretos ao aprovar e cancelar', async ({ page }, info) => {
  const { name, id } = await fixture(page, info, 'rotulos');
  await page.getByRole('combobox', { name: 'Filtrar por atendente', exact: true }).selectOption(id);
  const card = page.locator('.review-sale').filter({ has: page.getByText(name, { exact: true }) });
  await expect(card.locator('.review-values dt')).toHaveText(['Valor da venda', 'Taxa da venda', 'Valor do parceiro a liberar', 'Custo do gateway Lucro Certo Pay', 'Lucro Lucro Certo Pay projetado']);
  await expect(card.locator('.review-values dd').nth(0)).toHaveText(/219,00/);await expect(card.locator('.review-values dd').nth(1)).toHaveText(/28,28/);await expect(card.locator('.review-values dd').nth(2)).toHaveText(/190,72/);
  for (const wrong of ['Taxa do atendente', 'Taxa da BRAVUS', 'BRAVUS após taxas', 'Comissão']) await expect(card).not.toContainText(wrong);
  await card.getByRole('button', { name: 'Aprovar pendência histórica', exact: true }).click();
  const approve = page.getByRole('dialog', { name: 'Aprovar pendência histórica', exact: true });await expect(approve).toContainText('saldo do parceiro');await expect(approve).not.toContainText('saldo do atendente');await approve.getByRole('button', { name: 'Confirmar aprovação histórica', exact: true }).click();
  await expect(card).toHaveCount(0);await page.getByRole('combobox', { name: 'Situação da venda', exact: true }).selectOption('approved');
  await expect(card.locator('.review-values dt').nth(2)).toHaveText('Valor do parceiro liberado');
  await expect(card.getByRole('button', { name: 'Estornar', exact: true })).toHaveCount(0);
  await card.getByRole('button', { name: 'Cancelar venda aprovada', exact: true }).click();
  const cancel = page.getByRole('dialog', { name: 'Cancelar venda aprovada', exact: true });await expect(cancel).toContainText('valor do parceiro');await cancel.getByLabel('Motivo do cancelamento', { exact: true }).fill('Cancelamento sintético');await cancel.getByRole('button', { name: 'Confirmar cancelamento da venda', exact: true }).click();
  await page.getByRole('combobox', { name: 'Situação da venda', exact: true }).selectOption('all');await expect(card.locator('.review-values dt').nth(2)).toHaveText('Valor do parceiro cancelado');await expect(card.locator('.sale-status')).toHaveText('Cancelada');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('admin vê lucro após ADS próprios, exporta o valor e mantém lucro após registrar repasse', async ({ page }, info) => {
  const { name, id, saleId, today, personal } = await fixture(page, info, 'lucro');
  expect((await page.request.patch(`/api/admin/sales/${saleId}`, { headers: admin, data: { status: 'approved', note: '' } })).status()).toBe(200);
  expect((await page.request.post('/api/partner/ads', { headers: personal, data: { date: today, ads: '50' } })).status()).toBe(200);
  expect((await page.request.post(`/api/admin/attendants/${id}/costs`, { headers: admin, data: { date: today, ads: '10', withdrawalFee: '0' } })).status()).toBe(200);
  const refresh = () => page.getByRole('button', { name: 'Atualizar', exact: true }).click();await refresh();
  await expect(page.locator('.admin-stats [aria-label="Lucro dos parceiros após ADS"]')).toBeVisible();
  await page.getByRole('button', { name: 'Atendentes', exact: true }).click();
  const accountRow = page.locator('.admin-attendants tbody tr').filter({ has: page.getByText(name, { exact: true }) });await expect(accountRow.locator('[data-label="Lucro do parceiro após ADS"]')).toContainText('130,72');
  await accountRow.getByRole('button', { name: 'Ver faturamento e repasses', exact: true }).click();
  const balance = page.locator('.attendant-balance').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const value = (label: string) => balance.locator('dl>div').filter({ has: page.getByText(label, { exact: true }) });
  await expect(value('Taxas das vendas (conforme a data)')).toContainText('28,28');await expect(value('Custo do gateway Lucro Certo Pay')).toContainText('15,14');await expect(value('Lucro Lucro Certo Pay nas taxas')).toContainText('13,14');await expect(balance.getByRole('note')).toContainText('ADS não são descontados dos repasses.');await expect(value('ADS próprios do parceiro')).toContainText('50,00');await expect(value('Lucro do parceiro após ADS')).toContainText('130,72');await expect(value('Saldo disponível para repasse')).toContainText('190,72');
  await expect(balance).not.toContainText('Comissão após taxas');
  await page.getByRole('button', { name: 'Fechamento', exact: true }).click();
  await page.getByLabel('Início do período', { exact: true }).fill(today);await page.getByLabel('Fim do período', { exact: true }).fill(today);await page.getByRole('combobox', { name: 'Atendente do relatório', exact: true }).selectOption(id);await page.getByRole('button', { name: 'Consultar fechamento', exact: true }).click();
  const row = page.locator('.financial-table tbody tr');await expect(row).toHaveCount(1);const profitColumn = (await page.locator('.financial-table thead th').allTextContents()).indexOf('Lucro do parceiro após ADS');expect(profitColumn).toBeGreaterThanOrEqual(0);await expect(row.locator('td').nth(profitColumn)).toHaveText(/130,72/);await expect(page.locator('.partner-report-metrics')).toContainText('130,72');
  const download = page.waitForEvent('download');await page.getByRole('button', { name: 'Exportar CSV', exact: true }).click();const csv = await readFile((await (await download).path())!, 'utf8');expect(csv).toContain('Lucro do parceiro após ADS');expect(csv).toContain('130,72;217,87;15,14');
  expect((await page.request.patch('/api/profile', { headers: personal, data: { name, email: '', phone: '', pixType: 'email', pixKey: 'partner-fixture@example.test', pixOwner: name } })).status()).toBe(200);
  expect((await page.request.post('/api/admin/payouts', { headers: { ...admin, 'Idempotency-Key': `fixture_partner_admin_paid_${info.project.name}` }, data: { attendantId: id, amount: '100', note: 'PIX sintético' } })).status()).toBe(201);
  await refresh();await expect(page.locator('.financial-table tbody tr td').nth(profitColumn)).toHaveText(/130,72/);
  await page.getByRole('button', { name: 'Repasses', exact: true }).click();await expect(value('Lucro do parceiro após ADS')).toContainText('130,72');await expect(value('Saldo disponível para repasse')).toContainText('90,72');
  await page.getByRole('button', { name: 'Custos ADS', exact: true }).click();
  await page.getByRole('combobox', { name: 'Atendente', exact: true }).selectOption(id);
  await expect(page.getByRole('note')).toContainText('ADS não são descontados dos repasses.');
  const adminAds = page.getByLabel('Custo ADS (R$)', { exact: true });await expect(adminAds).toBeEnabled();await expect(adminAds).toHaveValue('10.00');await adminAds.fill('500');
  await page.getByRole('button', { name: 'Salvar custos do dia', exact: true }).click();await expect(page.getByRole('status')).toContainText('Custos diários salvos');
  await page.getByRole('button', { name: 'Repasses', exact: true }).click();await expect(value('Saldo disponível para repasse')).toContainText('90,72');await expect(value('Lucro do parceiro após ADS').locator('dd')).toHaveText(/^-R\$\s*359,28$/);await expect(value('Lucro Lucro Certo Pay nas taxas')).toContainText('13,14');
  const ownPortal = await (await page.request.get('/api/portal?period=all', { headers: personal })).json();expect(ownPortal.finance.availableCents).toBe(9072);expect(ownPortal.marketing.profitCents).toBe(-35928);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);await page.screenshot({ path: info.outputPath('lucro-parceiro-admin.png'), fullPage: true });
});

test('admin não confirma alteração de gateway sem a API devolver o valor persistido', async ({ page }, info) => {
  const { name, id } = await fixture(page, info, 'gateway');
  await page.getByRole('button', { name: 'Atendentes', exact: true }).click();
  const accountRow = page.locator('.admin-attendants tbody tr').filter({ has: page.getByText(name, { exact: true }) });
  await accountRow.getByRole('button', { name: 'Checkout e gateway', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Checkout e gateway · ${name}`, exact: true });
  await dialog.getByRole('combobox', { name: 'Gateway de pagamento', exact: true }).selectOption('beehive');
  await page.route(`/api/admin/attendants/${id}/routing`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: true }) }));
  await dialog.getByRole('button', { name: 'Salvar checkout e gateway', exact: true }).click();
  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('A API não confirmou a gateway selecionada.');
  await expect(alert).toBeVisible();
  await expect(dialog).toBeVisible();
});
