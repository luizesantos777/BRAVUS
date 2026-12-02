import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PortalStore } from '../server/store.ts';
import { createPortalServer } from '../server/http.ts';
import { loadDatabasePushKeys, PushService } from '../server/push.ts';
import { BackupService, privateFolder } from '../server/backups.ts';
import type { GatewayConfigSnapshot } from '../server/gateway-sync.ts';
import { exclusiveCheckoutId } from '../server/partner-checkouts.ts';

const directory = mkdtempSync(join(tmpdir(), 'bravus-browser-'));
const store = await PortalStore.open(join(directory, 'portal.sqlite'));
const gatewayConfig: GatewayConfigSnapshot = {
  schema: 1,
  generatedAt: Date.now(),
  revision: 'browser-fixture',
  active: { provider: 'poseidon', suspended: false, configured: true, excluded: false, cost: null, amountLimits: { pix: { minCents: 600, maxCents: 300000 }, credit_card: null } },
  providers: [],
  fallback: { enabled: false, autoSwitch: true, order: [], ticketRouting: { enabled: false, rules: [] } },
};
await store.setGatewayConfig(gatewayConfig);
for (const platform of ['desktop', 'mobile']) {
  const dated = await store.createPartner(`Parceiro tarifa por data ${platform}`, `fixture_${platform}_dated_tariff_01234567890123456789`);
  await store.sql.prepare('UPDATE attendants SET partner_fee_rules=? WHERE id=?').run(JSON.stringify([{ effectiveFrom: '2026-11-13', feeBps: 1400, fixedFeeCents: 200 }]), dated.id);
}
for (const platform of ['desktop', 'mobile']) {
  for (const scenario of ['exclusive', 'exclusive_resume', 'exclusive_ads']) {
    const partner = await store.createAttendant(`Parceiro ${scenario} ${platform}`, 10000, `fixture_${platform}_${scenario}_01234567890123456789`, undefined, 'partner');
    await store.sql.prepare('INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(exclusiveCheckoutId(partner.id), 'Gateway exclusivo', 1200, 0, 1, 300000);
  }
  (await store.createAttendant(`Atendente ${platform}`, 5000, `fixture_${platform}_primary_01234567890123456789`));
  (await store.createAttendant(`Revisão ${platform}`, 5000, `fixture_${platform}_review_01234567890123456789`));
  (await store.createAttendant(`Outro ${platform}`, 5000, `fixture_${platform}_other_01234567890123456789`));
  (await store.createAttendant(`Notificações ${platform}`, 5000, `fixture_${platform}_notify_01234567890123456789`));
  (await store.createAttendant(`Alertas do administrador ${platform}`, 5000, `fixture_${platform}_owner_notify_01234567890123456789`));
  (await store.createAttendant(`iPhone ${platform}`, 5000, `fixture_${platform}_ios_notify_01234567890123456789`));
  (await store.createAttendant(`Gestão ${platform}`, 5000, `fixture_${platform}_controls_01234567890123456789`));
  (await store.createAttendant(`Vendas ao vivo ${platform}`, 5000, `fixture_${platform}_live_01234567890123456789`));
}
const push = new PushService(store, await loadDatabasePushKeys(store, {}), async () => ({ statusCode: 201, body: '', headers: {} }));
const backups = new BackupService(store, privateFolder(join(directory, 'backups')));
const server = createPortalServer(store, { staticDir: resolve('dist'), adminKey: 'fixture_browser_admin_012345678901234567890123456789', push, backups, manualSalesEnabled: true });
server.listen(4173, '127.0.0.1', () => console.log('Servidor temporário dos testes do portal disponível.'));
const close = () => server.close(() => { store.close(); rmSync(directory, { recursive: true, force: true }); process.exit(0); });
process.on('SIGTERM', close); process.on('SIGINT', close);

