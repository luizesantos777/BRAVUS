import type { SqlDatabase } from './database.ts';
import { appendAudit } from './controls-schema.ts';

const marker = 'attendant-net-ads-v1:';

export async function commissionPolicyStart(db: SqlDatabase): Promise<string | null> {
  const row = await db.prepare('SELECT id FROM schema_migrations WHERE id GLOB ? ORDER BY id LIMIT 1').get(marker + '*');
  return row ? String(row.id).slice(marker.length) : null;
}

export async function activateCommissionPolicy(db: SqlDatabase, actor: { id: string; name: string }) {
  return db.transaction(async connection => {
    const active = await commissionPolicyStart(connection);
    if (active) return { effectiveAt: active, activated: false };
    const effectiveAt = new Date().toISOString();
    await connection.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run(marker + effectiveAt);
    await appendAudit(connection, actor, 'attendant.commission_policy_activated', 'all-attendants', 'Atendentes', null, { effectiveAt });
    return { effectiveAt, activated: true };
  });
}
