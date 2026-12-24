import { expect, test } from '@playwright/test';

test('fechamento separa a prévia do extrato das tarifas confirmadas e permite retomar a conciliação', async ({ page }) => {
  const day = '2025-02-10';
  const transfers = [1,2].map(id => ({ providerId: String(id), date: day, debitCents: 5000 }));
  const summary = { days: { [day]: [2,10000,1,300,0,0] }, transfers };
  const calls: unknown[] = [];
  await page.route('**/api/admin/gateway-withdrawals/**', async route => {
    const request = route.request();
    expect(request.url()).toMatch(/\/reconcile$/);
    calls.push(request.postDataJSON());
    if (calls.length === 2) return route.fulfill({ status: 503, json: { error: 'Falha temporária' } });
    await route.fulfill({ json: calls.length === 1 ? { outcome: 'imported', feeCents: 125 } : { outcome: 'missingFee' } });
  });
  await page.goto('/#/admin');
  await page.getByLabel('Chave administrativa').fill('fixture_browser_admin_012345678901234567890123456789');
  await page.getByRole('button', { name: 'Entrar na administração' }).click();
  await page.getByRole('button', { name: 'Fechamento', exact: true }).click();
  await page.locator('.beehive-statement summary').click();
  await page.getByLabel('Extrato da Beehive').setInputFiles({ name:'anonimo.json', mimeType:'application/json', buffer: Buffer.from(JSON.stringify(summary)) });
  const panel = page.locator('.beehive-statement');
  await expect(panel).toContainText('Saques manuais sem ID (1)');
  expect(calls).toEqual([]);
  await panel.getByRole('button', { name: 'Consultar e conciliar na Beehive' }).click();
  await expect(panel.getByRole('alert')).toContainText('Falha temporária');
  await panel.getByRole('button', { name: 'Retomar conferência' }).click();
  await expect(panel).toContainText('Sem tarifa informada');
  await expect(panel.getByRole('status')).toContainText('1,25');
  await expect(page.getByLabel('Início do período')).toHaveValue(day);
  expect(calls).toEqual([transfers[0], transfers[1], transfers[1]]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
