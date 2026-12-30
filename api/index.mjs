// Generated from server/vercel.ts by npm run build:api. Do not edit directly.
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// server/sqlite-database.ts
var sqlite_database_exports = {};
__export(sqlite_database_exports, {
  openSqliteDatabase: () => openSqliteDatabase
});
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
function openSqliteDatabase(filename) {
  if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true, mode: 448 });
  const native = new DatabaseSync(filename);
  if (filename !== ":memory:") chmodSync(filename, 384);
  native.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  let pending = Promise.resolve();
  function locked(work) {
    const next = pending.then(work);
    pending = next.catch(() => void 0);
    return next;
  }
  const direct = {
    native,
    prepare(sql) {
      return {
        async get(...args) {
          return native.prepare(sql).get(...args);
        },
        async all(...args) {
          return native.prepare(sql).all(...args);
        },
        async run(...args) {
          return { changes: Number(native.prepare(sql).run(...args).changes) };
        }
      };
    },
    async exec(sql) {
      native.exec(sql);
    },
    async transaction() {
      throw new Error("Transa\xE7\xF5es aninhadas n\xE3o s\xE3o permitidas.");
    },
    close() {
      native.close();
    }
  };
  return {
    native,
    prepare(sql) {
      const statement = direct.prepare(sql);
      return {
        get: (...args) => locked(() => statement.get(...args)),
        all: (...args) => locked(() => statement.all(...args)),
        run: (...args) => locked(() => statement.run(...args))
      };
    },
    exec: (sql) => locked(() => direct.exec(sql)),
    transaction: (work, mode = "write") => locked(async () => {
      native.exec(mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
      try {
        const result = await work(direct);
        native.exec("COMMIT");
        return result;
      } catch (error) {
        native.exec("ROLLBACK");
        throw error;
      }
    }),
    close() {
      native.close();
    }
  };
}
var init_sqlite_database = __esm({
  "server/sqlite-database.ts"() {
    "use strict";
  }
});

// server/turso-database.ts
var turso_database_exports = {};
__export(turso_database_exports, {
  libsqlDatabase: () => libsqlDatabase,
  openTursoDatabase: () => openTursoDatabase
});
import { createClient } from "@libsql/client/http";
function rows(result) {
  return result.rows.map((row) => Object.fromEntries(result.columns.map((name, index) => {
    const value = row[index];
    return [name, value instanceof ArrayBuffer ? new Uint8Array(value) : value];
  })));
}
function libsqlDatabase(client) {
  let pending = Promise.resolve();
  function locked(work) {
    const next = pending.then(work);
    pending = next.catch(() => void 0);
    return next;
  }
  async function begin(mode) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await client.transaction(mode);
      } catch (error) {
        const code = String(error.code ?? "");
        if (!code.startsWith("SQLITE_BUSY") || attempt >= 5) throw error;
        if (client.protocol === "file") await client.reconnect();
        await new Promise((resolve2) => setTimeout(resolve2, 20 * 2 ** attempt));
      }
    }
  }
  function connection(session) {
    const execute = (sql, args) => session.execute({ sql, args });
    return {
      prepare(sql) {
        return {
          async get(...args) {
            return rows(await execute(sql, args))[0];
          },
          async all(...args) {
            return rows(await execute(sql, args));
          },
          async run(...args) {
            return { changes: (await execute(sql, args)).rowsAffected };
          }
        };
      },
      exec: (sql) => session.executeMultiple(sql),
      async transaction(work, mode = "write") {
        if (session !== client) throw new Error("Transa\xE7\xF5es aninhadas n\xE3o s\xE3o permitidas.");
        return locked(async () => {
          const transaction = await begin(mode);
          try {
            const result = await work(connection(transaction));
            await transaction.commit();
            return result;
          } catch (error) {
            if (!transaction.closed) await transaction.rollback().catch(() => void 0);
            throw error;
          } finally {
            transaction.close();
          }
        });
      },
      close() {
        client.close();
      }
    };
  }
  return connection(client);
}
function openTursoDatabase(config) {
  const url = new URL(config.url);
  if (!["https:", "libsql:"].includes(url.protocol) || url.username || url.password || url.hash || url.search || !config.authToken.trim()) throw new Error("Configure uma conex\xE3o Turso segura e seu token privado.");
  return libsqlDatabase(createClient({ url: config.url, authToken: config.authToken, intMode: "number" }));
}
var init_turso_database = __esm({
  "server/turso-database.ts"() {
    "use strict";
  }
});

// server/http.ts
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { createHash as createHash2, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// server/controls-schema.ts
import { randomUUID } from "node:crypto";
async function appendAudit(db, actor, action, targetId, targetName, before, after) {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await db.prepare("INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(randomUUID(), (/* @__PURE__ */ new Date()).toISOString(), actor.id, actor.name, action, targetId, targetName, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after));
}
var controlsSchema = `
  CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY, created_at TEXT NOT NULL, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL,
    action TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT NOT NULL, before_json TEXT, after_json TEXT
  );
  CREATE INDEX IF NOT EXISTS audit_created ON audit_events(created_at DESC, id);
  CREATE INDEX IF NOT EXISTS audit_action_created ON audit_events(action, created_at DESC);
  CREATE INDEX IF NOT EXISTS audit_target_action ON audit_events(target_id, action);
  CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'Audit entries are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'Audit entries are immutable'); END;
  CREATE TABLE IF NOT EXISTS backup_runs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('daily','manual')),
    status TEXT NOT NULL CHECK(status IN ('running','verified','failed')), started_at TEXT NOT NULL,
    verified_at TEXT, size_bytes INTEGER NOT NULL DEFAULT 0, sha256 TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', day_key TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS backup_daily_active ON backup_runs(day_key) WHERE status IN ('running','verified');
  CREATE TABLE IF NOT EXISTS push_server_keys (id INTEGER PRIMARY KEY CHECK(id=1), public_key TEXT NOT NULL, private_key TEXT NOT NULL);
`;

// server/thays-history-tariff.ts
var THAYS_HISTORY_MIGRATION = "thays-all-history-15-percent-300-active-v3";
async function correctThaysHistory(db) {
  if (await db.prepare("SELECT id FROM schema_migrations WHERE id=?").get(THAYS_HISTORY_MIGRATION)) return;
  const accounts = await db.prepare("SELECT id,name FROM attendants WHERE account_kind='partner' AND active=1 AND lower(trim(name))='thays'").all();
  if (accounts.length !== 1) return;
  const account = accounts[0];
  const sales = await db.prepare("SELECT id,fee_cents,attendant_fee_cents,amount_cents,commission_bps,commission_mode FROM sales WHERE attendant_id=?").all(String(account.id));
  if (!sales.length) return;
  for (const sale of sales) {
    const fee = Math.floor((Number(sale.amount_cents) * 1500 + 5e3) / 1e4) + 300;
    if (Number(sale.fee_cents) === fee && sale.attendant_fee_cents != null && Number(sale.attendant_fee_cents) === fee && Number(sale.commission_bps) === 1e4 && sale.commission_mode === "gross-share-less-fees") continue;
    await appendAudit(
      db,
      { id: "system", name: "Sistema / corre\xE7\xE3o hist\xF3rica solicitada" },
      "partner.dated_sale_repriced",
      String(sale.id),
      String(account.name),
      { feeCents: Number(sale.fee_cents), attendantFeeCents: sale.attendant_fee_cents == null ? null : Number(sale.attendant_fee_cents), commissionBps: Number(sale.commission_bps), commissionMode: String(sale.commission_mode) },
      { feeCents: fee, attendantFeeCents: fee, commissionBps: 1e4, commissionMode: "gross-share-less-fees", scope: "all-history", feeBps: 1500, fixedFeeCents: 300 }
    );
    await db.prepare("UPDATE sales SET fee_cents=?,attendant_fee_cents=?,commission_bps=10000,commission_mode='gross-share-less-fees' WHERE id=?").run(fee, fee, String(sale.id));
  }
  await db.prepare("INSERT INTO schema_migrations VALUES (?)").run(THAYS_HISTORY_MIGRATION);
}
var THAYS_CURRENT_MIGRATION = "thays-20-percent-300-from-2026-12-13-v1";
async function applyThaysCurrentTariff(db) {
  if (await db.prepare("SELECT id FROM schema_migrations WHERE id=?").get(THAYS_CURRENT_MIGRATION)) return;
  const accounts = await db.prepare("SELECT id,name,partner_fee_rules FROM attendants WHERE account_kind='partner' AND active=1 AND lower(trim(name))='thays'").all();
  if (accounts.length !== 1) return;
  const account = accounts[0], actor = { id: "system", name: "Sistema / altera\xE7\xE3o solicitada" };
  const rules = JSON.stringify([{ effectiveFrom: "0001-01-01", feeBps: 1500, fixedFeeCents: 300 }, { effectiveFrom: "2026-12-13", feeBps: 2e3, fixedFeeCents: 300 }]);
  await db.prepare("UPDATE attendants SET partner_fee_rules=? WHERE id=?").run(rules, String(account.id));
  await appendAudit(db, actor, "partner.tariff_changed", String(account.id), String(account.name), { rules: String(account.partner_fee_rules) }, { rules, effectiveFrom: "2026-12-13", feeBps: 2e3, fixedFeeCents: 300 });
  const sales = await db.prepare("SELECT id,fee_cents,attendant_fee_cents,amount_cents,commission_bps,commission_mode FROM sales WHERE attendant_id=? AND date>='2026-12-13'").all(String(account.id));
  for (const sale of sales) {
    const fee = Math.floor((Number(sale.amount_cents) * 2e3 + 5e3) / 1e4) + 300;
    if (Number(sale.fee_cents) === fee && sale.attendant_fee_cents != null && Number(sale.attendant_fee_cents) === fee && Number(sale.commission_bps) === 1e4 && sale.commission_mode === "gross-share-less-fees") continue;
    await appendAudit(db, actor, "partner.dated_sale_repriced", String(sale.id), String(account.name), { feeCents: Number(sale.fee_cents), attendantFeeCents: sale.attendant_fee_cents == null ? null : Number(sale.attendant_fee_cents), commissionBps: Number(sale.commission_bps), commissionMode: String(sale.commission_mode) }, { feeCents: fee, attendantFeeCents: fee, commissionBps: 1e4, commissionMode: "gross-share-less-fees", effectiveFrom: "2026-12-13", feeBps: 2e3, fixedFeeCents: 300 });
    await db.prepare("UPDATE sales SET fee_cents=?,attendant_fee_cents=?,commission_bps=10000,commission_mode='gross-share-less-fees' WHERE id=?").run(fee, fee, String(sale.id));
  }
  await db.prepare("INSERT INTO schema_migrations VALUES (?)").run(THAYS_CURRENT_MIGRATION);
}

// server/beehive-cost-migration.ts
var BEEHIVE_COST_MIGRATION = "beehive-pix-history-599-plus-199-2026-12-07-v1";
async function recalculateBeehiveCosts(db) {
  if (await db.prepare("SELECT id FROM schema_migrations WHERE id=?").get(BEEHIVE_COST_MIGRATION)) return;
  const sales = await db.prepare(`SELECT s.id,s.amount_cents,s.gateway_cost_cents,a.name FROM sales s
    JOIN attendants a ON a.id=s.attendant_id
    WHERE EXISTS(SELECT 1 FROM audit_events e WHERE e.target_id=s.id AND e.action='sale.approved'
      AND e.actor_id='checkout-sites' AND json_valid(e.after_json)
      AND json_extract(e.after_json,'$.provider')='beehive')`).all();
  for (const sale of sales) {
    const fee = Math.floor((Number(sale.amount_cents) * 599 + 5e3) / 1e4) + 199;
    if (sale.gateway_cost_cents != null && Number(sale.gateway_cost_cents) === fee) continue;
    await appendAudit(
      db,
      { id: "system", name: "Sistema / custo Beehive confirmado" },
      "partner.gateway_cost_recorded",
      String(sale.id),
      String(sale.name),
      { gatewayCostCents: sale.gateway_cost_cents == null ? null : Number(sale.gateway_cost_cents) },
      { gatewayCostCents: fee, feeBps: 599, fixedFeeCents: 199, provider: "beehive", reason: "Rec\xE1lculo hist\xF3rico solicitado" }
    );
    await db.prepare("UPDATE sales SET gateway_cost_cents=? WHERE id=?").run(fee, String(sale.id));
  }
  await db.prepare("INSERT INTO schema_migrations VALUES (?)").run(BEEHIVE_COST_MIGRATION);
}

// src/domain.ts
var gatewayProviderIds = ["gestao", "poseidon", "beehive", "horizon"];
function isGatewayProviderId(value) {
  return typeof value === "string" && gatewayProviderIds.some((provider) => provider === value);
}
function defaultCheckoutDomain(accountKind) {
  return accountKind === "partner" ? "raizbruta" : "bravus";
}
var periodLabels = { today: "Hoje", yesterday: "Ontem", week: "\xDAltimos 7 dias", month: "Este m\xEAs", all: "Todo o per\xEDodo" };
var pixLabels = { "": "Selecione o tipo", email: "E-mail", cpf: "CPF", cnpj: "CNPJ", phone: "Telefone", random: "Chave aleat\xF3ria" };
var MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
var MAX_SALE_CENTS = 1e8;
var MAX_CONFIRMED_CHECKOUT_CENTS = 2147483647;
var DEFAULT_COMMISSION_BPS = 5e3;
var PARTNER_GATEWAY_FEE_BPS = 1200;
var PARTNER_FIXED_FEE_CENTS = 200;
var PARTNER_CHECKOUT = { id: "partner", name: "Gateway do parceiro", feeBps: PARTNER_GATEWAY_FEE_BPS, fixedFeeCents: PARTNER_FIXED_FEE_CENTS, minAmountCents: 1, maxAmountCents: 3e5, higherTier: null };
var GATEWAY_WITHDRAWAL_FEE_CENTS = 500;
var ATTENDANT_GATEWAY_FEE_BPS = 5e3;
var ATTENDANT_WITHDRAWAL_FEE_CENTS = 250;
var DEFAULT_SALE_ALERT = "\u2705 Venda de {valor} lan\xE7ada com sucesso!";
var MAX_AVATAR_BYTES = 256 * 1024;
function renderSaleAlert(template, amountCents, count, name) {
  const values = { valor: money(amountCents), qtd: String(count), nome: name };
  return template.replace(/\{(valor|qtd|nome)\}/g, (_match, key) => values[key]);
}
function validateAvatar(value) {
  if (!value) return "";
  const match = value.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || value.length > Math.ceil(MAX_AVATAR_BYTES / 3) * 4 + 40) throw new Error("Use uma foto PNG, JPG ou WEBP de at\xE9 256 KB ap\xF3s o ajuste.");
  let bytes;
  try {
    bytes = atob(match[2]);
  } catch {
    throw new Error("A foto de perfil \xE9 inv\xE1lida.");
  }
  const valid = match[1] === "png" && bytes.startsWith("\x89PNG\r\n\n") || match[1] === "jpeg" && bytes.startsWith("\xFF\xD8\xFF") || match[1] === "webp" && bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP";
  if (!valid || bytes.length > MAX_AVATAR_BYTES) throw new Error("A foto de perfil \xE9 inv\xE1lida.");
  return value;
}
var money = (cents2) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents2 / 100);
function splitGatewayFee(feeCents) {
  return Math.floor((feeCents * ATTENDANT_GATEWAY_FEE_BPS + 5e3) / 1e4);
}
function allocatedSaleFee(feeCents, accountKind) {
  return accountKind === "partner" ? feeCents : splitGatewayFee(feeCents);
}
function partnerTariffAt(rules = [], date = businessToday(), confirmedAt) {
  const rule = rules.filter((item) => item.effectiveFrom <= date && (!confirmedAt || !item.effectiveAt || item.effectiveAt <= confirmedAt)).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || (a.effectiveAt ?? "").localeCompare(b.effectiveAt ?? "")).at(-1);
  return {
    feeBps: rule?.feeBps ?? PARTNER_GATEWAY_FEE_BPS,
    fixedFeeCents: rule?.fixedFeeCents ?? PARTNER_FIXED_FEE_CENTS,
    effectiveFrom: rule?.effectiveFrom ?? null,
    ...rule?.teamPercentage && { teamPercentage: rule.teamPercentage }
  };
}
function accountCheckouts(checkouts, accountKind, rules = [], date = businessToday()) {
  const base = accountKind === "partner" ? [checkouts.find((item) => item.id.startsWith("exclusive_")) ?? checkouts.find((item) => item.id === PARTNER_CHECKOUT.id) ?? PARTNER_CHECKOUT] : checkouts.filter((checkout) => checkout.id !== PARTNER_CHECKOUT.id);
  if (accountKind !== "partner" && !rules.length) return base;
  const tariff = partnerTariffAt(rules, date);
  if (accountKind !== "partner" && !tariff.effectiveFrom) return base;
  return base.map((checkout) => ({ ...checkout, feeBps: tariff.feeBps, fixedFeeCents: tariff.fixedFeeCents, higherTier: null }));
}
function withdrawalFees(accountKind) {
  return accountKind === "partner" ? { withdrawalFeeCents: 0, gatewayFeeCents: 0 } : { withdrawalFeeCents: ATTENDANT_WITHDRAWAL_FEE_CENTS, gatewayFeeCents: GATEWAY_WITHDRAWAL_FEE_CENTS };
}
function attendantSaleFee(sale) {
  return sale.attendantFeeCents ?? sale.feeCents;
}
function saleEarnings(sale) {
  if (sale.commissionMode === "gross-share-less-fees") return sale.amountCents - Math.floor((sale.amountCents * (1e4 - sale.commissionBps) + 5e3) / 1e4) - attendantSaleFee(sale);
  return Math.round((sale.amountCents - sale.feeCents) * sale.commissionBps / 1e4);
}
function payoutNet(payout) {
  return payout.amountCents - (payout.withdrawalFeeCents ?? 0);
}
function validatePayoutAmount(amountCents, availableCents, accountKind, fee = withdrawalFees(accountKind).withdrawalFeeCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= fee) throw new Error(fee ? `O saque deve ser maior que sua parte da taxa: ${money(fee)}.` : "Informe um valor de repasse maior que zero.");
  if (amountCents > availableCents) throw new Error("O valor ultrapassa seu saldo dispon\xEDvel para repasse.");
}
function checkoutFee(amountCents, checkout) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_SALE_CENTS) throw new Error("Informe um valor de venda v\xE1lido.");
  if (amountCents < checkout.minAmountCents) throw new Error(`${checkout.name}: valor m\xEDnimo de ${money(checkout.minAmountCents)} por venda.`);
  if (checkout.maxAmountCents != null && amountCents > checkout.maxAmountCents) throw new Error(`${checkout.name}: valor m\xE1ximo de ${money(checkout.maxAmountCents)} por venda.`);
  return checkoutTariffFee(amountCents, checkout);
}
function checkoutTariffFee(amountCents, checkout, verifiedProvider, hasIndividualTariff = false) {
  const configured = checkout.higherTier && amountCents > checkout.higherTier.aboveAmountCents ? checkout.higherTier : checkout;
  return saleTariffAmount(amountCents, checkoutProviderTariff(configured, verifiedProvider, hasIndividualTariff));
}
function checkoutProviderTariff(configured, verifiedProvider, hasIndividualTariff = false) {
  const usesBeehive = verifiedProvider === "beehive" || verifiedProvider === "beehive_card";
  return usesBeehive && !hasIndividualTariff && configured.feeBps !== 1700 ? BEEHIVE_SALE_TARIFF : configured;
}
function saleTariffAmount(amountCents, tariff) {
  return Math.floor((amountCents * tariff.feeBps + 5e3) / 1e4) + tariff.fixedFeeCents;
}
function teamPercentageMinimum(feeBps, base) {
  if (feeBps < base.feeBps || feeBps === base.feeBps && base.fixedFeeCents > 0) return null;
  return base.fixedFeeCents === 0 ? 1 : Math.ceil(base.fixedFeeCents * 1e4 / (feeBps - base.feeBps));
}
var MANUAL_PIX_TARIFF = { feeBps: 699, fixedFeeCents: 169, minAmountCents: 500, higherTier: null, maxAmountCents: null };
var CHECKOUT_PIX_TARIFF = { feeBps: 1500, fixedFeeCents: 199, minAmountCents: 1, higherTier: null, maxAmountCents: 1e5 };
var BEEHIVE_SALE_TARIFF = { feeBps: 1500, fixedFeeCents: 200 };
var BUCKPAY_TARIFF = { ...CHECKOUT_PIX_TARIFF, feeBps: 699, fixedFeeCents: 169 };
function percentageToBps(value) {
  if (!/^\d{1,3}(?:[.,]\d{1,2})?$/.test(value.trim())) throw new Error("Informe um percentual entre 0 e 100, com at\xE9 duas casas decimais.");
  const [whole, fraction = ""] = value.trim().replace(",", ".").split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps > 1e4) throw new Error("O percentual n\xE3o pode ultrapassar 100%.");
  return bps;
}
function businessToday(date = /* @__PURE__ */ new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = /* @__PURE__ */ new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function amountToCents(value) {
  let normalized = value.trim();
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(normalized)) normalized = normalized.replaceAll(".", "");
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(normalized)) throw new Error("Informe um valor v\xE1lido, como 197,00.");
  const [whole, fraction = ""] = normalized.replace(",", ".").split(".");
  const cents2 = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents2) || cents2 <= 0 || cents2 > MAX_SALE_CENTS) throw new Error("O valor deve ser maior que zero e de at\xE9 R$ 1.000.000,00.");
  return cents2;
}
function inPeriod(date, period, today) {
  if (period === "all") return true;
  if (period === "today") return date === today;
  if (period === "month") return date.slice(0, 7) === today.slice(0, 7) && date <= today;
  const start = /* @__PURE__ */ new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (period === "yesterday" ? 1 : 6));
  const lower = start.toISOString().slice(0, 10);
  return period === "yesterday" ? date === lower : date >= lower && date <= today;
}
function calculateFinance(sales, costs, payouts, period, today, accountKind, teamMargins = []) {
  const pending = sales.filter((sale) => sale.status === "pending" && inPeriod(sale.date, period, today));
  const rejectedSalesCount = sales.filter((sale) => sale.status === "rejected" && inPeriod(sale.date, period, today)).length;
  sales = sales.filter((sale) => !sale.status || sale.status === "approved");
  const marginsByDate = new Map(teamMargins.map((margin) => [margin.date, margin.amountCents]));
  const dates = /* @__PURE__ */ new Set([...sales.map((sale) => sale.date), ...costs.map((cost2) => cost2.date), ...marginsByDate.keys()]);
  let earned = 0, commissionCents = 0, teamMarginCents = 0, debtCents = 0;
  for (const date of dates) {
    const daily = sales.filter((sale) => sale.date === date);
    const commission = daily.reduce((sum, sale) => sum + saleEarnings(sale), 0);
    const cost2 = costs.filter((cost3) => cost3.date === date).reduce((sum, cost3) => sum + (accountKind === "partner" ? 0 : cost3.adsCents) + cost3.withdrawalFeeCents, 0);
    const teamMargin = marginsByDate.get(date) ?? 0;
    earned += commission + teamMargin - cost2;
    if (inPeriod(date, period, today)) {
      commissionCents += commission;
      teamMarginCents += teamMargin;
      debtCents += Math.max(0, cost2 - commission - teamMargin);
    }
  }
  const filtered = sales.filter((sale) => inPeriod(sale.date, period, today));
  const filteredCosts = costs.filter((cost2) => inPeriod(cost2.date, period, today));
  const pendingPayoutCents = payouts.filter((payout) => payout.status === "pending").reduce((sum, payout) => sum + payout.amountCents, 0);
  const paidPayoutCents = payouts.filter((payout) => payout.status === "paid").reduce((sum, payout) => sum + payout.amountCents, 0);
  const transactionFeeCents = filtered.reduce((sum, sale) => sum + attendantSaleFee(sale), 0);
  const gatewayFeeCents = filtered.reduce((sum, sale) => sum + sale.feeCents, 0), businessGatewayFeeCents = gatewayFeeCents - transactionFeeCents;
  const withdrawalFeeCents = filteredCosts.reduce((sum, cost2) => sum + cost2.withdrawalFeeCents, 0) + payouts.filter((payout) => payout.status === "paid" && inPeriod(businessToday(new Date(payout.paidAt ?? payout.requestedAt)), period, today)).reduce((sum, payout) => sum + (payout.withdrawalFeeCents ?? 0), 0);
  const businessShareCents = filtered.reduce((sum, sale) => sum + sale.amountCents - sale.feeCents - saleEarnings(sale), 0);
  const paidPayoutNetCents = payouts.filter((payout) => payout.status === "paid").reduce((sum, payout) => sum + payoutNet(payout), 0);
  return { grossCents: filtered.reduce((sum, sale) => sum + sale.amountCents, 0), feeCents: transactionFeeCents + withdrawalFeeCents, transactionFeeCents, gatewayFeeCents, businessGatewayFeeCents, withdrawalFeeCents, businessShareCents, adsCents: filteredCosts.reduce((sum, cost2) => sum + cost2.adsCents, 0), commissionCents, ...teamMarginCents ? { teamMarginCents } : {}, availableCents: earned - pendingPayoutCents - paidPayoutCents, pendingPayoutCents, paidPayoutCents, paidPayoutNetCents, debtCents, count: filtered.length, pendingSalesCount: pending.length, pendingSalesCents: pending.reduce((sum, sale) => sum + sale.amountCents, 0), rejectedSalesCount };
}
function calculateMarketingSummary(earningsCents, chargedAdsCents, ownAdsCents) {
  const totalAdsCents = chargedAdsCents + ownAdsCents, profitCents = earningsCents - totalAdsCents;
  return { earningsCents, chargedAdsCents, ownAdsCents, totalAdsCents, profitCents, roiPercent: totalAdsCents > 0 ? profitCents / totalAdsCents * 100 : null };
}
function calculateMarketing(finance, ownCosts, period, today) {
  const history = ownCosts.filter((cost2) => inPeriod(cost2.date, period, today)).map((cost2) => ({ date: cost2.date, adsCents: cost2.adsCents }));
  return { ...calculateMarketingSummary(finance.commissionCents + (finance.teamMarginCents ?? 0), finance.adsCents, history.reduce((sum, cost2) => sum + cost2.adsCents, 0)), history: history.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100) };
}
function validateSaleReview(input) {
  if (!input || typeof input !== "object") throw new Error("Informe a decis\xE3o sobre a venda.");
  const data = input;
  if (data.status !== "approved" && data.status !== "rejected" || typeof data.note !== "string" || data.note.length > 500) throw new Error("Informe uma decis\xE3o v\xE1lida e uma observa\xE7\xE3o de at\xE9 500 caracteres.");
  const note = data.note.trim();
  if (data.status === "rejected" && !note) throw new Error("Informe o motivo da recusa.");
  return { status: data.status, note };
}
function validateSaleCancellation(input) {
  const note = input?.note;
  if (typeof note !== "string" || !note.trim() || note.length > 500) throw new Error("Informe o motivo do cancelamento, com at\xE9 500 caracteres.");
  return note.trim();
}
function validateProfile(value) {
  if (!value || typeof value !== "object") throw new Error("Dados de perfil inv\xE1lidos.");
  const source = value;
  function field(name2, max) {
    if (typeof source[name2] !== "string" || source[name2].length > max) throw new Error("Confira os dados do perfil.");
    return source[name2].trim();
  }
  const name = field("name", 120), email = field("email", 160), phone = field("phone", 40), pixType = field("pixType", 10), pixKey = field("pixKey", 180), pixOwner = field("pixOwner", 120);
  if (!name) throw new Error("Informe seu nome.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Informe um e-mail v\xE1lido.");
  if (!Object.hasOwn(pixLabels, pixType)) throw new Error("Selecione um tipo de chave PIX v\xE1lido.");
  if (pixType || pixKey || pixOwner) {
    if (!pixType || !pixKey || !pixOwner) throw new Error("Preencha o tipo, a chave PIX e o nome do titular.");
    const digits2 = pixKey.replace(/\D/g, "");
    if (pixType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pixKey)) throw new Error("A chave PIX deve ser um e-mail v\xE1lido.");
    if (pixType === "cpf" && (digits2.length !== 11 || /^(\d)\1+$/.test(digits2))) throw new Error("Informe um CPF com 11 d\xEDgitos.");
    if (pixType === "cnpj" && (digits2.length !== 14 || /^(\d)\1+$/.test(digits2))) throw new Error("Informe um CNPJ com 14 d\xEDgitos.");
    if (pixType === "phone" && ![10, 11, 12, 13].includes(digits2.length)) throw new Error("Informe um telefone PIX v\xE1lido, com DDD.");
    if (pixType === "random" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pixKey)) throw new Error("Informe uma chave aleat\xF3ria PIX v\xE1lida.");
  }
  const extra = {};
  if (source.photoUrl !== void 0) {
    if (typeof source.photoUrl !== "string") throw new Error("A foto de perfil \xE9 inv\xE1lida.");
    extra.photoUrl = validateAvatar(source.photoUrl);
  }
  if (source.saleAlertTemplate !== void 0) {
    if (typeof source.saleAlertTemplate !== "string" || !source.saleAlertTemplate.trim() || source.saleAlertTemplate.length > 240) throw new Error("O alerta de venda deve ter de 1 a 240 caracteres.");
    if (/\{(?!valor\}|qtd\}|nome\})[^}]*\}/.test(source.saleAlertTemplate)) throw new Error("Use {valor}, {qtd} e {nome} como vari\xE1veis do alerta.");
    extra.saleAlertTemplate = source.saleAlertTemplate.trim();
  }
  return { name, email, phone, pixType, pixKey, pixOwner, ...extra };
}
var demoCheckouts = [{ id: "main", name: "Checkout principal", ...CHECKOUT_PIX_TARIFF }, { id: "pix", name: "PIX manual", ...MANUAL_PIX_TARIFF, minAmountCents: 600 }, { id: "buckpay", name: "Checkout Buckpay", ...BUCKPAY_TARIFF }];

// src/partner-business.ts
var PARTNER_PROVIDER_FEE_BPS = 300;
var PARTNER_PROVIDER_FIXED_FEE_CENTS = 100;
function partnerGatewayCost(amountCents, profile) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CONFIRMED_CHECKOUT_CENTS) throw new Error("Valor inv\xE1lido para calcular o custo do gateway.");
  const current = profile;
  const basisPoints = current?.basisPoints ?? PARTNER_PROVIDER_FEE_BPS;
  const fixedCents = current?.fixedCents ?? PARTNER_PROVIDER_FIXED_FEE_CENTS;
  const rounding = current?.rounding ?? "nearest";
  const variable = rounding === "up" ? Math.floor((amountCents * basisPoints + 9999) / 1e4) : Math.floor((amountCents * basisPoints + 5e3) / 1e4);
  return variable + fixedCents;
}
var reportCost = { basisPoints: 600, fixedCents: 200, rounding: "nearest" };
function reportingGatewayCost(amountCents) {
  return partnerGatewayCost(amountCents, reportCost);
}
function calculatePartnerBusiness(sales, period, today) {
  const result = { saleCount: 0, partnerFeeCents: 0, gatewayCostCents: 0, profitCents: 0 };
  for (const sale of sales) {
    if (sale.status && sale.status !== "approved" || !inPeriod(sale.date, period, today)) continue;
    result.saleCount++;
    result.partnerFeeCents += sale.feeCents;
    result.gatewayCostCents += reportingGatewayCost(sale.amountCents);
  }
  result.profitCents = result.partnerFeeCents - result.gatewayCostCents;
  return result;
}

// src/ranking-domain.ts
function rankingRange(period, today, start = "", end = "") {
  if (period === "custom") {
    if (!validDate(start) || !validDate(end) || start > end || end > today) throw new Error("Informe datas v\xE1lidas, com in\xEDcio at\xE9 o fim e sem datas futuras.");
    return { start, end };
  }
  if (period === "all") return null;
  if (period === "today") return { start: today, end: today };
  if (period === "month") return { start: today.slice(0, 8) + "01", end: today };
  if (!["yesterday", "week", "last30"].includes(period)) throw new Error("Per\xEDodo do ranking inv\xE1lido.");
  const date = /* @__PURE__ */ new Date(today + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() - (period === "yesterday" ? 1 : period === "week" ? 6 : 29));
  const lower = date.toISOString().slice(0, 10);
  return { start: lower, end: period === "yesterday" ? lower : today };
}
function inRankingRange(date, range) {
  return !range || date >= range.start && date <= range.end;
}

// server/database.ts
async function openDatabase(source) {
  if (typeof source === "string") {
    const { openSqliteDatabase: openSqliteDatabase2 } = await Promise.resolve().then(() => (init_sqlite_database(), sqlite_database_exports));
    return openSqliteDatabase2(source);
  }
  const { openTursoDatabase: openTursoDatabase2 } = await Promise.resolve().then(() => (init_turso_database(), turso_database_exports));
  return openTursoDatabase2(source);
}

// server/store.ts
import { createHash, randomBytes, randomUUID as randomUUID2 } from "node:crypto";

// src/admin-domain.ts
var auditActions = {
  "gateway.reconciled": "Saque confirmado pela Beehive",
  "sale.approved": "Venda aprovada",
  "sale.rejected": "Venda recusada",
  "sale.cancelled": "Aprova\xE7\xE3o da venda cancelada",
  "sales.submitted": "Vendas lan\xE7adas",
  "costs.updated": "Custos alterados",
  "partner.ads_updated": "ADS pr\xF3prio do parceiro alterado",
  "checkout.updated": "Taxas alteradas",
  "payout.paid": "Repasse confirmado",
  "payout.cancelled": "Repasse cancelado",
  "attendant.created": "Atendente cadastrado",
  "attendant.access_changed": "Acesso alterado",
  "attendant.token_rotated": "Token renovado",
  "attendant.deleted": "Cadastro revogado exclu\xEDdo",
  "attendant.routing_updated": "Checkout e gateway da conta alterados",
  "attendant.rule_updated": "Regra financeira da conta alterada",
  "partner.sale_repriced": "Taxa da venda do parceiro recalculada",
  "partner.sale_tariff_updated": "Venda do parceiro atualizada para 12% + R$ 2,00",
  "partner.gateway_cost_recorded": "Custo do gateway do parceiro registrado",
  "partner.tariff_changed": "Taxa individual do parceiro alterada com vig\xEAncia",
  "partner.team_margin_refunded": "Margem da equipe ajustada por estorno",
  "partner.dated_sale_repriced": "Venda atualizada pela taxa individual vigente",
  "referral.invite_created": "Convite de indica\xE7\xE3o criado",
  "referral.invite_revoked": "Convite de indica\xE7\xE3o revogado",
  "referral.application_submitted": "Solicita\xE7\xE3o de indica\xE7\xE3o enviada",
  "referral.approved": "Indica\xE7\xE3o aprovada",
  "referral.rejected": "Indica\xE7\xE3o recusada",
  "referral.pilot_updated": "Piloto de indica\xE7\xE3o atualizado",
  "referral.rule_published": "Taxa de indica\xE7\xE3o publicada",
  "referral.credited": "Cr\xE9dito de indica\xE7\xE3o lan\xE7ado",
  "referral.refund_recorded": "Estorno de indica\xE7\xE3o registrado",
  "referral.reversed": "Cr\xE9dito de indica\xE7\xE3o revertido",
  "referral.payout_reserved": "Reserva de repasse de indica\xE7\xE3o criada",
  "referral.payout_confirmed": "Repasse de indica\xE7\xE3o confirmado",
  "referral.payout_cancelled": "Reserva de repasse de indica\xE7\xE3o cancelada",
  "referral.payout_reviewed": "Reserva de repasse devolvida \xE0 revis\xE3o",
  "referral.payout_settings_updated": "Configura\xE7\xE3o de repasse de indica\xE7\xE3o atualizada",
  "referral.cost_cap_updated": "Teto de custo do incentivo atualizado"
};
function validateDateRange(start, end) {
  if (!validDate(start) || !validDate(end) || start > end || end > businessToday()) throw new Error("Informe um per\xEDodo v\xE1lido, com in\xEDcio at\xE9 o fim e sem datas futuras.");
}
function financialReport(input, start, end, attendantId = "") {
  validateDateRange(start, end);
  const inside = (date) => date >= start && date <= end;
  const empty = () => ({ count: 0, pendingCount: 0, rejectedCount: 0, grossCents: 0, gatewayFeeCents: 0, gatewayCostCents: 0, commissionCents: 0, adsCents: 0, adjustmentsCents: 0, netCommissionCents: 0, paidPayoutCents: 0, paidPayoutNetCents: 0, withdrawalGatewayFeeCents: 0, attendantWithdrawalFeeCents: 0, businessWithdrawalFeeCents: 0, businessProfitCents: 0, cashMovementCents: 0 });
  const rows2 = new Map(input.attendants.filter((a) => !attendantId || a.id === attendantId).map((a) => [a.id, { ...empty(), attendantId: a.id, attendantName: a.name, accountKind: a.accountKind }]));
  const marginsOnSales = /* @__PURE__ */ new Map();
  const marginsByPartner = /* @__PURE__ */ new Map();
  for (const sale of input.sales) {
    const row = rows2.get(sale.attendantId);
    if (!row || !inside(sale.date)) continue;
    if (sale.status === "pending") {
      row.pendingCount++;
      continue;
    }
    if (sale.status === "rejected") {
      row.rejectedCount++;
      continue;
    }
    row.count++;
    row.grossCents += sale.amountCents;
    row.gatewayFeeCents += sale.feeCents;
    row.gatewayCostCents += reportingGatewayCost(sale.amountCents);
    row.commissionCents += saleEarnings(sale);
    if (sale.teamMarginCents) marginsOnSales.set(sale.attendantId, (marginsOnSales.get(sale.attendantId) ?? 0) + sale.teamMarginCents);
  }
  for (const margin of input.teamMargins ?? []) {
    const row = rows2.get(margin.partnerId);
    if (row?.accountKind === "partner" && inside(margin.date)) marginsByPartner.set(row.attendantId, (marginsByPartner.get(row.attendantId) ?? 0) + margin.amountCents);
  }
  for (const cost2 of input.costs) {
    const row = rows2.get(cost2.attendantId);
    if (!row || !inside(cost2.date)) continue;
    row.adsCents += cost2.adsCents;
    row.adjustmentsCents += cost2.withdrawalFeeCents;
  }
  for (const payout of input.payouts) {
    const row = rows2.get(payout.attendantId);
    if (!row || payout.status !== "paid" || !inside(businessToday(new Date(payout.paidAt ?? payout.requestedAt)))) continue;
    row.paidPayoutCents += payout.amountCents;
    row.paidPayoutNetCents += payoutNet(payout);
    row.withdrawalGatewayFeeCents += payout.gatewayFeeCents ?? 0;
    row.attendantWithdrawalFeeCents += payout.withdrawalFeeCents ?? 0;
  }
  const ownAds = /* @__PURE__ */ new Map();
  for (const cost2 of input.partnerAds ?? []) if (inside(cost2.date) && rows2.get(cost2.attendantId)?.accountKind === "partner") ownAds.set(cost2.attendantId, (ownAds.get(cost2.attendantId) ?? 0) + cost2.adsCents);
  let partnerEarnings = 0, partnerChargedAds = 0, partnerOwnAds = 0;
  const totals = empty();
  for (const row of rows2.values()) {
    row.businessWithdrawalFeeCents = row.withdrawalGatewayFeeCents - row.attendantWithdrawalFeeCents;
    const debitAds = row.accountKind === "partner" ? 0 : row.adsCents;
    row.businessProfitCents = row.grossCents - row.gatewayCostCents - row.commissionCents - (marginsOnSales.get(row.attendantId) ?? 0) - row.businessWithdrawalFeeCents;
    row.commissionCents += marginsByPartner.get(row.attendantId) ?? 0;
    row.netCommissionCents = row.commissionCents - debitAds - row.adjustmentsCents - row.attendantWithdrawalFeeCents;
    row.cashMovementCents = row.grossCents - row.gatewayCostCents - debitAds - row.adjustmentsCents - row.paidPayoutNetCents - row.withdrawalGatewayFeeCents;
    if (row.accountKind === "partner") {
      row.marketing = calculateMarketingSummary(row.commissionCents, row.adsCents, ownAds.get(row.attendantId) ?? 0);
      partnerEarnings += row.commissionCents;
      partnerChargedAds += row.adsCents;
      partnerOwnAds += row.marketing.ownAdsCents;
    }
    for (const key of Object.keys(totals)) totals[key] += row[key];
  }
  const gatewayWithdrawals = attendantId ? void 0 : { count: 0, amountCents: 0, feeCents: 0, missingFees: 0 };
  if (gatewayWithdrawals) {
    for (const transfer of input.gatewayWithdrawals ?? []) {
      if (!inside(businessToday(new Date(transfer.createdAt)))) continue;
      gatewayWithdrawals.count++;
      gatewayWithdrawals.amountCents += Number(transfer.amountCents);
      if (transfer.feeCents == null) gatewayWithdrawals.missingFees++;
      else gatewayWithdrawals.feeCents += Number(transfer.feeCents);
    }
    totals.businessProfitCents -= gatewayWithdrawals.feeCents;
    totals.cashMovementCents -= gatewayWithdrawals.feeCents;
  }
  return { start, end, gatewayWithdrawals, generatedAt: (/* @__PURE__ */ new Date()).toISOString(), totals, marketing: calculateMarketingSummary(partnerEarnings, partnerChargedAds, partnerOwnAds), attendants: [...rows2.values()].sort((a, b) => a.attendantName.localeCompare(b.attendantName, "pt-BR")) };
}
function financialCsv(report) {
  const text = (value) => '"' + (/^[\s]*[=+\-@]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
  const headings = ["Atendente", "In\xEDcio", "Fim", "Vendas aprovadas", "Faturamento", "Taxas de venda", "Comiss\xE3o ap\xF3s taxas de venda", "ADS", "Ajustes", "Parte do atendente no saque", "Valor gerado para repasse", "Repasses brutos pagos", "PIX l\xEDquido pago", "Taxa total de saque", "Parte BRAVUS no saque", "Lucro BRAVUS", "Movimenta\xE7\xE3o de caixa", "ADS pr\xF3prios do parceiro (controle)", "ADS totais do parceiro (controle)", "Lucro do parceiro ap\xF3s ADS", "ROI do parceiro (%)", "Custo real do gateway", "Saques pagos do gateway", "Valor transferido", "Tarifas de saque do gateway", "Saques sem tarifa informada"];
  const withdrawals = report.gatewayWithdrawals;
  const decimal = (cents2) => (cents2 / 100).toFixed(2).replace(".", ",");
  const row = (name, values, marketing) => [
    text(name),
    report.start,
    report.end,
    values.count,
    ...["grossCents", "gatewayFeeCents", "commissionCents", "adsCents", "adjustmentsCents", "attendantWithdrawalFeeCents", "netCommissionCents", "paidPayoutCents", "paidPayoutNetCents", "withdrawalGatewayFeeCents", "businessWithdrawalFeeCents", "businessProfitCents", "cashMovementCents"].map((key) => (values[key] / 100).toFixed(2).replace(".", ",")),
    ...["ownAdsCents", "totalAdsCents", "profitCents"].map((key) => marketing ? (marketing[key] / 100).toFixed(2).replace(".", ",") : ""),
    marketing?.roiPercent == null ? "" : marketing.roiPercent.toFixed(2).replace(".", ","),
    decimal(values.gatewayCostCents ?? values.gatewayFeeCents),
    ...values === report.totals && withdrawals ? [withdrawals.count, decimal(withdrawals.amountCents), decimal(withdrawals.feeCents), withdrawals.missingFees] : ["", "", "", ""]
  ].join(";");
  return "\uFEFF" + [headings.map(text).join(";"), ...report.attendants.map((a) => row(a.attendantName, a, a.marketing)), row("TOTAL", report.totals, report.marketing)].join("\r\n") + "\r\n";
}
function referralPayoutsCsv(payouts) {
  const text = (value) => '"' + (/^[\s]*[=+\-@]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
  const stateLabel = (state) => state === "confirmed" ? "Pago" : state === "cancelled" ? "Cancelado" : state === "review" ? "Em revis\xE3o" : "Reservado";
  const cents2 = (value) => (value / 100).toFixed(2).replace(".", ",");
  const headings = ["Indicador", "Valor", "Estado", "Refer\xEAncia externa", "Comprovante", "Respons\xE1vel", "Destino", "Lote", "Reservado em", "Confirmado em"];
  return "\uFEFF" + [headings.map(text).join(";"), ...payouts.map((payout) => [text(payout.beneficiaryName), cents2(payout.amountCents), text(stateLabel(payout.state)), text(payout.externalReference ?? ""), text(payout.receiptNote), text(payout.responsible), text(payout.destination), text(payout.batchId), payout.reservedAt, payout.confirmedAt ?? ""].join(";"))].join("\r\n") + "\r\n";
}

// server/partner-checkouts.ts
var PARTNER_GATEWAY_SEED = {
  migration: "exclusive-partner-gateway-2026-11-06-v1",
  limitMigration: "exclusive-partner-limit-3000-2026-11-06-v1",
  feeMigration: "exclusive-partner-fee-12-2026-11-06-v1",
  settlementMigration: "exclusive-partner-net-88-2026-11-06-v1",
  tokenHash: "81671f382c4f28195f09eedf618fe21032d0b0237cee3a2d378b94b922a78551",
  feeBps: 1200,
  fixedFeeCents: 0,
  maxAmountCents: 3e5
};
function exclusiveCheckoutId(attendantId) {
  return "exclusive_" + attendantId;
}
function isExclusiveCheckout(id) {
  return id.startsWith("exclusive_");
}

// server/partner-tariff-migration.ts
var REQUESTED_PARTNER_TARIFF = {
  migration: "named-parceiro-14-percent-from-2026-11-13-v2",
  name: "parceiro",
  effectiveFrom: "2026-11-13",
  feeBps: 1400,
  fixedFeeCents: 200,
  // This account already appears in the owner's report through November 12.
  // Do not attach the request to a similarly named account created afterwards.
  accountCreatedBefore: "2026-11-13T03:00:00.000Z"
};
var CAPITAL_PARTNER_TARIFF = {
  migration: "named-capital-15-percent-200-all-sales-v7",
  name: "capital",
  effectiveFrom: "0001-01-01",
  feeBps: 1500,
  fixedFeeCents: 200,
  allSales: true,
  accountCreatedBefore: "2026-11-18T03:00:00.000Z"
};
var TECNINHO_PARTNER_TARIFF = {
  migration: "named-techninho-17-percent-200-all-sales-v1",
  name: "tecninho",
  effectiveFrom: "0001-01-01",
  feeBps: 1700,
  fixedFeeCents: 200,
  allSales: true,
  accountCreatedBefore: "2999-12-31T23:59:59.999Z"
};
var DEDA_PARTNER_TARIFF = {
  migration: "named-deda-20-percent-300-all-sales-2026-12-07-v1",
  name: "deda",
  effectiveFrom: "0001-01-01",
  feeBps: 2e3,
  fixedFeeCents: 300,
  allSales: true,
  accountCreatedBefore: "2026-12-08T03:00:00.000Z"
};
async function applyRequestedPartnerTariff(db) {
  await applyTariff(db, REQUESTED_PARTNER_TARIFF);
  await applyTariff(db, CAPITAL_PARTNER_TARIFF);
  await applyTariff(db, TECNINHO_PARTNER_TARIFF);
  await applyTariff(db, DEDA_PARTNER_TARIFF);
}
async function applyTariff(db, rule) {
  if (await db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(rule.migration)) return;
  const matches = await db.prepare("SELECT id, name, partner_fee_rules FROM attendants WHERE account_kind='partner' AND active=1 AND lower(trim(name))=? AND created_at<?").all(rule.name, rule.accountCreatedBefore);
  if (matches.length !== 1) return;
  const account = matches[0], oldRules = String(account.partner_fee_rules), actor = { id: "system", name: "Sistema / altera\xE7\xE3o solicitada" };
  const rules = rule.allSales ? [] : JSON.parse(oldRules).filter((item) => item.effectiveFrom !== rule.effectiveFrom);
  rules.push({ effectiveFrom: rule.effectiveFrom, feeBps: rule.feeBps, fixedFeeCents: rule.fixedFeeCents });
  rules.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  await db.prepare("UPDATE attendants SET partner_fee_rules=? WHERE id=?").run(JSON.stringify(rules), String(account.id));
  await appendAudit(db, actor, "partner.tariff_changed", String(account.id), String(account.name), { rules: oldRules }, { rules: JSON.stringify(rules), effectiveFrom: rule.effectiveFrom, feeBps: rule.feeBps, fixedFeeCents: rule.fixedFeeCents });
  const sales = await db.prepare("SELECT id, date, amount_cents, fee_cents, attendant_fee_cents, commission_bps, commission_mode FROM sales WHERE attendant_id=? AND date>=?").all(String(account.id), rule.effectiveFrom);
  for (const sale of sales) {
    const tariff = partnerTariffAt(rules, String(sale.date));
    const fee = Math.floor((Number(sale.amount_cents) * tariff.feeBps + 5e3) / 1e4) + tariff.fixedFeeCents;
    if (Number(sale.fee_cents) === fee && Number(sale.attendant_fee_cents) === fee && sale.attendant_fee_cents !== null && Number(sale.commission_bps) === 1e4 && sale.commission_mode === "gross-share-less-fees") continue;
    const before = { date: String(sale.date), feeCents: Number(sale.fee_cents), attendantFeeCents: sale.attendant_fee_cents == null ? null : Number(sale.attendant_fee_cents), commissionBps: Number(sale.commission_bps), commissionMode: String(sale.commission_mode) };
    const after = { date: String(sale.date), feeCents: fee, attendantFeeCents: fee, commissionBps: 1e4, commissionMode: "gross-share-less-fees" };
    await appendAudit(db, actor, "partner.dated_sale_repriced", String(sale.id), String(account.name), before, after);
    await db.prepare("UPDATE sales SET fee_cents=?, attendant_fee_cents=?, commission_bps=10000, commission_mode='gross-share-less-fees' WHERE id=?").run(fee, fee, String(sale.id));
  }
  await db.prepare("INSERT INTO schema_migrations VALUES (?)").run(rule.migration);
}

// src/receipt-types.ts
function isPdfReceipt(bytes) {
  const header = String.fromCharCode(...bytes.subarray(0, 9));
  const trailer = String.fromCharCode(...bytes.subarray(Math.max(0, bytes.length - 2048)));
  return /^%PDF-(?:1\.[0-7]|2\.0)[\r\n\s]/.test(header) && trailer.includes("%%EOF");
}
function receiptExtension(mime) {
  return mime === "application/pdf" ? "pdf" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
}

// src/checkout-link.ts
var CHECKOUT_ORIGIN = "https://pagamento.bravuspix.shop";
var BIOTWO_CHECKOUT_ORIGIN = "https://biotwoconfeccoes.online";
var RAIZBRUTA_CHECKOUT_ORIGIN = "https://raizbruta.shop";
var ATLAS_CHECKOUT_ORIGIN = "https://atlasuniformes.online";
var checkoutOrigins = {
  bravus: CHECKOUT_ORIGIN,
  biotwo: BIOTWO_CHECKOUT_ORIGIN,
  raizbruta: RAIZBRUTA_CHECKOUT_ORIGIN,
  atlas: ATLAS_CHECKOUT_ORIGIN
};
var CHECKOUT_TRANSITION_ORIGINS = [CHECKOUT_ORIGIN, BIOTWO_CHECKOUT_ORIGIN, RAIZBRUTA_CHECKOUT_ORIGIN];
var GENERAL_CHECKOUT_URL = `${CHECKOUT_ORIGIN}/checkout`;
var isCheckoutAttendantId = (id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

// server/team-margins.ts
var teamMarginSchema = `
  CREATE TABLE IF NOT EXISTS partner_team_sales (
    sale_id TEXT PRIMARY KEY NOT NULL REFERENCES sales(id),
    partner_id TEXT NOT NULL REFERENCES attendants(id),
    base_fee_bps INTEGER NOT NULL,
    base_fixed_fee_cents INTEGER NOT NULL,
    team_fee_bps INTEGER NOT NULL,
    team_fixed_fee_cents INTEGER NOT NULL,
    margin_cents INTEGER NOT NULL CHECK (margin_cents >= 0),
    full_tariff INTEGER NOT NULL DEFAULT 0 CHECK (full_tariff IN (0, 1)),
    refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0)
  );
  CREATE INDEX IF NOT EXISTS partner_team_sales_partner ON partner_team_sales(partner_id);
  CREATE TABLE IF NOT EXISTS partner_team_refunds (
    request_key TEXT PRIMARY KEY NOT NULL,
    sale_id TEXT NOT NULL REFERENCES partner_team_sales(sale_id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
  );`;
function teamTariffFloor(rules, date, provider) {
  const { effectiveFrom, feeBps, fixedFeeCents } = partnerTariffAt(rules, date);
  return checkoutProviderTariff({ feeBps, fixedFeeCents }, provider, Boolean(effectiveFrom));
}
function effectiveTeamTariff(base, individualFeeBps = base.feeBps) {
  return { ...base, feeBps: Math.max(base.feeBps, individualFeeBps) };
}
function teamSaleMargin(amountCents, base, tariff) {
  return amountCents > 0 ? saleTariffAmount(amountCents, tariff) - saleTariffAmount(amountCents, base) : 0;
}
function teamSaleMarginAfterRefund(amountCents, refundedCents, base, tariff) {
  if (refundedCents >= amountCents) return 0;
  const originalMargin = teamSaleMargin(amountCents, base, tariff);
  const reversal = saleTariffAmount(refundedCents, { feeBps: tariff.feeBps - base.feeBps, fixedFeeCents: 0 });
  return Math.max(0, originalMargin - reversal);
}
async function readTeamMarginDays(db, partnerId = "", start = "", end = "") {
  const partnerFilter = partnerId ? " AND m.partner_id = ?" : "";
  const dateFilter = start && end ? " AND s.date BETWEEN ? AND ?" : "";
  const params = [...partnerId ? [partnerId] : [], ...start && end ? [start, end] : []];
  const rows2 = await db.prepare(`SELECT m.partner_id AS partnerId, s.date, SUM(m.margin_cents) AS amountCents
    FROM partner_team_sales m JOIN sales s ON s.id = m.sale_id
    WHERE s.status = 'approved' AND m.margin_cents > 0${partnerFilter}${dateFilter}
    GROUP BY m.partner_id, s.date`).all(...params);
  return rows2.map((row) => ({ partnerId: String(row.partnerId), date: String(row.date), amountCents: Number(row.amountCents) }));
}

// src/partner-admin-domain.ts
function partnerAdminReport(report) {
  const fields2 = (values) => ({
    count: values.count,
    grossCents: values.grossCents,
    commissionCents: values.commissionCents,
    adsCents: values.adsCents,
    adjustmentsCents: values.adjustmentsCents,
    netCommissionCents: values.netCommissionCents,
    paidPayoutNetCents: values.paidPayoutNetCents
  });
  return {
    start: report.start,
    end: report.end,
    totals: fields2(report.totals),
    attendants: report.attendants.map(({ attendantId, attendantName, ...values }) => ({
      attendantId,
      attendantName,
      ...fields2(values)
    }))
  };
}

// server/partner-admin.ts
async function readTeamFinance(db, partnerId, filter) {
  const accountFilter = filter?.attendantId ? " AND a.id = ?" : "";
  const scope = `FROM attendants a JOIN partner_team_members m ON m.attendant_id = a.id
    WHERE m.partner_id = ? AND a.account_kind = 'attendant'${accountFilter}`;
  const scopeValues = filter?.attendantId ? [partnerId, filter.attendantId] : [partnerId];
  const accounts = await db.prepare(`SELECT a.id, a.name, a.active, a.account_kind AS accountKind,
    a.commission_bps AS commissionBps, a.created_at AS createdAt
    ${scope} ORDER BY a.name, a.id`).all(...scopeValues);
  const members = "attendant_id IN (SELECT a.id " + scope + ")";
  const period = filter ? " AND date BETWEEN ? AND ?" : "";
  const datedValues = filter ? [...scopeValues, filter.start, filter.end] : scopeValues;
  const sales = await db.prepare(`SELECT attendant_id AS attendantId, date, status, amount_cents AS amountCents,
    fee_cents AS feeCents, attendant_fee_cents AS attendantFeeCents, commission_bps AS commissionBps,
    commission_mode AS commissionMode FROM sales WHERE ${members}${period}`).all(...datedValues);
  const costs = await db.prepare(`SELECT attendant_id AS attendantId, date, ads_cents AS adsCents,
    withdrawal_fee_cents AS withdrawalFeeCents FROM costs WHERE ${members}${period} ORDER BY date DESC`).all(...datedValues);
  const payoutStatus = filter ? " AND p.status = 'paid'" : "";
  const payouts = await db.prepare(`SELECT p.id, p.attendant_id AS attendantId, a.name AS attendantName,
    p.amount_cents AS amountCents, p.withdrawal_fee_cents AS withdrawalFeeCents, p.status,
    p.requested_at AS requestedAt, p.paid_at AS paidAt,
    CASE WHEN p.id GLOB 'manual_team_*' THEN p.note ELSE NULL END AS teamNote
    FROM payouts p JOIN attendants a ON a.id = p.attendant_id
    WHERE p.${members}${payoutStatus} ORDER BY p.requested_at DESC, p.id`).all(...scopeValues);
  const names = new Map(accounts.map((row) => [String(row.id), String(row.name)]));
  return {
    accounts,
    sales,
    payouts,
    costs: costs.map((row) => ({
      attendantId: String(row.attendantId),
      attendantName: names.get(String(row.attendantId)) ?? "",
      date: String(row.date),
      adsCents: Number(row.adsCents),
      withdrawalFeeCents: Number(row.withdrawalFeeCents)
    }))
  };
}
async function readPartnerAdminDashboard(db, partnerId, minimum) {
  const { accounts, sales, costs, payouts } = await readTeamFinance(db, partnerId);
  const today = businessToday();
  const attendants = accounts.map((row) => {
    const id = String(row.id);
    const records = sales.filter((sale) => sale.attendantId === id);
    const { gatewayFeeCents: _gatewayFee, businessGatewayFeeCents: _businessFee, businessShareCents: _businessShare, ...finance } = calculateFinance(records, costs.filter((cost2) => cost2.attendantId === id), payouts.filter((payout) => payout.attendantId === id), "all", today, "attendant");
    return {
      id,
      name: String(row.name),
      accountKind: "attendant",
      active: row.active === 1,
      commissionBps: Number(row.commissionBps),
      createdAt: String(row.createdAt),
      salesCount: records.length,
      grossCents: finance.grossCents,
      finance,
      teamRateMinimum: minimum
    };
  });
  return {
    attendants,
    payouts,
    costs: costs.slice(0, 100),
    pendingSalesCount: sales.filter((sale) => sale.status === "pending").length,
    todayAdsCents: costs.filter((cost2) => cost2.date === today).reduce((total, cost2) => total + cost2.adsCents, 0)
  };
}
async function readPartnerAdminReport(db, partnerId, start, end, attendantId) {
  const { accounts, sales, costs, payouts } = await readTeamFinance(db, partnerId, { start, end, attendantId });
  const attendants = accounts.map((row) => ({ id: String(row.id), name: String(row.name), accountKind: "attendant" }));
  return partnerAdminReport(financialReport({ attendants, sales, costs, payouts }, start, end, attendantId));
}

// src/referral-domain.ts
var REFERRAL_INVITE_TOKEN_LENGTH = 43;
var REFERRAL_INVITE_TTL_DAYS = 7;
function normalizeReferralContact(raw) {
  const value = raw.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { kind: "email", normalized: value.toLowerCase() };
  const digits2 = value.replace(/\D+/g, "");
  if (digits2.length >= 8 && digits2.length <= 15) return { kind: "phone", normalized: digits2 };
  return null;
}
function referralCreditCents(baseCents, rateBps) {
  return Math.floor((baseCents * rateBps + 5e3) / 1e4);
}
function saoPauloCivilDay(isoUtc) {
  return new Date(Date.parse(isoUtc) - 3 * 36e5).toISOString().slice(0, 10);
}

// server/store.ts
var PortalError = class extends Error {
  status;
  code;
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
};
var systemActor = { id: "system", name: "Sistema / terminal" };
var referralRuleColumns = "id, rate_bps, valid_from, calculation_base, checkout_origins, actor_name, created_at";
var teamMemberColumns = "a.id, a.name, a.active, a.commission_bps AS commissionBps, a.partner_fee_rules AS partnerFeeRules";
function readAttendantRate(data) {
  const { commission, fee, fixedFee } = data;
  if (commission !== void 0 && typeof commission !== "string") invalid("Informe a comiss\xE3o do atendente como percentual.");
  const hasTariff = fee !== void 0 || fixedFee !== void 0;
  if (hasTariff && (typeof fee !== "string" || typeof fixedFee !== "string")) invalid("Informe o percentual e o valor fixo da taxa da venda.");
  try {
    const commissionBps = typeof commission === "string" ? percentageToBps(commission) : void 0;
    const tariff = typeof fee === "string" && typeof fixedFee === "string" ? {
      feeBps: percentageToBps(fee),
      fixedFeeCents: /^0+(?:[.,]0{1,2})?$/.test(fixedFee.trim()) ? 0 : amountToCents(fixedFee)
    } : void 0;
    return { commissionBps, tariff };
  } catch (error) {
    return invalid(error.message);
  }
}
function readTeamAttendantRate(data, minimum, teamPercentage) {
  const percentage = (value) => typeof value === "string" ? value.trim().replace(/\s*%$/, "") : value;
  const base = teamPercentage?.partnerTariff ?? minimum;
  const tariff = data.fee === void 0 ? {} : { fee: percentage(data.fee), fixedFee: teamPercentage ? "0" : (minimum.fixedFeeCents / 100).toFixed(2) };
  const change = readAttendantRate({ commission: percentage(data.commission), ...tariff });
  if (change.tariff && change.tariff.feeBps < base.feeBps) {
    invalid(`A taxa do atendente deve ser de pelo menos ${new Intl.NumberFormat("pt-BR").format(base.feeBps / 100)}%, o percentual vigente do parceiro.`);
  }
  if (change.tariff && teamPercentage) {
    if (teamPercentageMinimum(change.tariff.feeBps, base) == null) {
      invalid("A taxa do atendente precisa superar o percentual do parceiro para cobrir a taxa fixa da venda.");
    }
    change.tariff.teamPercentage = teamPercentage;
  }
  return change;
}
function teamMember(row, fixedFeeCents) {
  const { feeBps, effectiveFrom, teamPercentage } = partnerTariffAt(JSON.parse(String(row.partnerFeeRules)));
  return {
    id: String(row.id),
    name: String(row.name),
    active: row.active === 1,
    commissionBps: Number(row.commissionBps),
    tariff: effectiveFrom ? { feeBps, fixedFeeCents: teamPercentage ? 0 : fixedFeeCents } : null,
    ...teamPercentage && { teamPercentage }
  };
}
function referralRuleFromRow(row) {
  return {
    id: String(row.id),
    rateBps: Number(row.rate_bps),
    validFrom: String(row.valid_from),
    calculationBase: row.calculation_base === "after_checkout_fee" ? "after_checkout_fee" : "paid",
    checkoutOrigins: JSON.parse(String(row.checkout_origins)),
    actorName: String(row.actor_name),
    createdAt: String(row.created_at)
  };
}
var accountHistorySql = [
  ...["sales", "costs", "payouts", "batches", "receipts"].map((table) => `EXISTS (SELECT 1 FROM ${table} WHERE attendant_id = a.id)`),
  "EXISTS (SELECT 1 FROM partner_team_members WHERE partner_id = a.id)"
].join(" OR ");
var referralHistorySql = `(EXISTS (SELECT 1 FROM referral_invites WHERE referrer_id = a.id) OR EXISTS (SELECT 1 FROM referrals WHERE referrer_id = a.id OR invitee_id = a.id) OR EXISTS (SELECT 1 FROM referral_applications WHERE account_id = a.id))`;
var approvalNote = "Pagamento confirmado automaticamente pelo checkout.";
var tokenHash = (token) => createHash("sha256").update(token).digest("hex");
var payoutDestinationVersion = (type, key, owner) => createHash("sha256").update(JSON.stringify([type, key, owner])).digest("hex");
var invalid = (message) => {
  throw new PortalError(400, message);
};
var PortalStore = class _PortalStore {
  sql;
  gatewayConfig = null;
  gatewaySyncView;
  constructor(database, gatewayConfig = null, gatewaySyncView2) {
    this.sql = database;
    this.gatewayConfig = gatewayConfig;
    this.gatewaySyncView = gatewaySyncView2;
  }
  static async open(source) {
    const database = typeof source === "object" && "prepare" in source ? source : await openDatabase(source);
    const store = new _PortalStore(database);
    for (let attempt = 0; ; attempt++) {
      try {
        await store.initialize();
        return store;
      } catch (error) {
        const busy = String(error.code ?? "").startsWith("SQLITE_BUSY");
        if (!busy || attempt >= 3) {
          database.close();
          throw error;
        }
        await new Promise((resolve2) => setTimeout(resolve2, 40 * 2 ** attempt));
      }
    }
  }
  get db() {
    if (!this.sql.native) throw new Error("Esta opera\xE7\xE3o exige um banco SQLite local. Use a administra\xE7\xE3o HTTP para o banco remoto.");
    return this.sql.native;
  }
  withTransaction(work) {
    return this.sql.transaction((connection) => work(new _PortalStore(connection, this.gatewayConfig, this.gatewaySyncView)));
  }
  async setGatewayConfig(config) {
    if (this.gatewayConfig?.revision === config.revision) return;
    this.gatewayConfig = config;
    const limits2 = config.active.amountLimits?.pix;
    if (!limits2) return;
    await this.sql.prepare("UPDATE checkouts SET min_amount_cents = ?, max_amount_cents = ?").run(Math.max(600, Number(limits2.minCents ?? 600)), limits2.maxCents);
  }
  setGatewaySyncView(view) {
    this.gatewaySyncView = view;
  }
  gatewayConfigSnapshot() {
    return this.gatewayConfig;
  }
  async health() {
    await this.sql.prepare("SELECT 1").get();
  }
  async audit(actor, action, targetId, targetName, before, after) {
    await appendAudit(this.sql, actor, action, targetId, targetName, before, after);
  }
  async initialize() {
    await this.withTransaction(async (store) => {
      await store.sql.exec(`
      CREATE TABLE IF NOT EXISTS attendants (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', pix_type TEXT NOT NULL DEFAULT '', pix_key TEXT NOT NULL DEFAULT '', pix_owner TEXT NOT NULL DEFAULT '', commission_bps INTEGER NOT NULL CHECK(commission_bps BETWEEN 0 AND 10000), daily_goal_cents INTEGER NOT NULL CHECK(daily_goal_cents > 0), active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checkouts (id TEXT PRIMARY KEY, name TEXT NOT NULL, fee_bps INTEGER NOT NULL CHECK(fee_bps BETWEEN 0 AND 10000));
      INSERT OR IGNORE INTO checkouts (id, name, fee_bps) VALUES ('main', 'Checkout principal', 0), ('pix', 'PIX manual', 0);
      CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY, attendant_id TEXT NOT NULL REFERENCES attendants(id), request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, UNIQUE(attendant_id, request_key));
      CREATE UNIQUE INDEX IF NOT EXISTS batches_checkout_order ON batches(request_key) WHERE request_key GLOB 'sites:*';
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, attendant_id TEXT NOT NULL REFERENCES attendants(id), name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS sales (id TEXT PRIMARY KEY, attendant_id TEXT NOT NULL REFERENCES attendants(id), batch_id TEXT NOT NULL REFERENCES batches(id), date TEXT NOT NULL, time TEXT NOT NULL, checkout_id TEXT NOT NULL REFERENCES checkouts(id), checkout_name TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), fee_cents INTEGER NOT NULL, commission_bps INTEGER NOT NULL, goal_cents INTEGER NOT NULL, note TEXT NOT NULL, receipt_id TEXT NOT NULL REFERENCES receipts(id), created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS sales_attendant_date ON sales(attendant_id, date);
      CREATE INDEX IF NOT EXISTS sales_receipt ON sales(receipt_id);
      CREATE INDEX IF NOT EXISTS receipts_content_match ON receipts(length(bytes), substr(bytes, 1, 64), substr(bytes, -64));
      CREATE TABLE IF NOT EXISTS costs (attendant_id TEXT NOT NULL REFERENCES attendants(id), date TEXT NOT NULL, ads_cents INTEGER NOT NULL CHECK(ads_cents >= 0), withdrawal_fee_cents INTEGER NOT NULL CHECK(withdrawal_fee_cents >= 0), PRIMARY KEY(attendant_id, date));
      CREATE TABLE IF NOT EXISTS payouts (id TEXT PRIMARY KEY, attendant_id TEXT NOT NULL REFERENCES attendants(id), amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), status TEXT NOT NULL CHECK(status IN ('pending','paid','cancelled')), requested_at TEXT NOT NULL, paid_at TEXT, note TEXT NOT NULL, pix_type TEXT NOT NULL, pix_key TEXT NOT NULL, pix_owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS gateway_withdrawals (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK(provider IN ('beehive','poseidon')),
        amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), fee_cents INTEGER CHECK(fee_cents >= 0),
        bank_summary TEXT NOT NULL, destination_hash TEXT NOT NULL, created_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('draft','sending','pending','paid','failed','unknown')),
        provider_id TEXT, UNIQUE (provider, provider_id)
      );
      CREATE INDEX IF NOT EXISTS gateway_withdrawals_status ON gateway_withdrawals(provider, status);
    `);
      await store.sql.exec(controlsSchema);
      const costColumns = new Set((await store.sql.prepare("PRAGMA table_info(costs)").all()).map((column) => column.name));
      if (!costColumns.has("partner_ads_cents")) await store.sql.exec("ALTER TABLE costs ADD COLUMN partner_ads_cents INTEGER NOT NULL DEFAULT 0 CHECK(partner_ads_cents BETWEEN 0 AND 100000000)");
      const saleColumns = new Set((await store.sql.prepare("PRAGMA table_info(sales)").all()).map((column) => column.name));
      if (!saleColumns.has("status")) await store.sql.exec("ALTER TABLE sales ADD COLUMN status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('pending','approved','rejected'))");
      if (!saleColumns.has("review_note")) await store.sql.exec("ALTER TABLE sales ADD COLUMN review_note TEXT NOT NULL DEFAULT ''");
      if (!saleColumns.has("reviewed_at")) await store.sql.exec("ALTER TABLE sales ADD COLUMN reviewed_at TEXT");
      await store.sql.exec("CREATE INDEX IF NOT EXISTS sales_status_created ON sales(status, created_at)");
      if (!saleColumns.has("commission_mode")) await store.sql.exec("ALTER TABLE sales ADD COLUMN commission_mode TEXT NOT NULL DEFAULT 'net-share' CHECK(commission_mode IN ('net-share','gross-share-less-fees'))");
      if (!saleColumns.has("attendant_fee_cents")) await store.sql.exec("ALTER TABLE sales ADD COLUMN attendant_fee_cents INTEGER CHECK(attendant_fee_cents IS NULL OR attendant_fee_cents >= 0 AND attendant_fee_cents <= fee_cents)");
      if (!saleColumns.has("gateway_cost_cents")) await store.sql.exec("ALTER TABLE sales ADD COLUMN gateway_cost_cents INTEGER CHECK(gateway_cost_cents IS NULL OR gateway_cost_cents >= 0)");
      const payoutColumns = new Set((await store.sql.prepare("PRAGMA table_info(payouts)").all()).map((column) => column.name));
      if (!payoutColumns.has("withdrawal_fee_cents")) await store.sql.exec("ALTER TABLE payouts ADD COLUMN withdrawal_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK(withdrawal_fee_cents >= 0 AND withdrawal_fee_cents < amount_cents)");
      if (!payoutColumns.has("gateway_fee_cents")) {
        await store.sql.exec("ALTER TABLE payouts ADD COLUMN gateway_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK(gateway_fee_cents >= 0)");
        await store.sql.exec("UPDATE payouts SET gateway_fee_cents = withdrawal_fee_cents WHERE status = 'paid'");
      }
      const profileColumns = new Set((await store.sql.prepare("PRAGMA table_info(attendants)").all()).map((column) => column.name));
      if (!profileColumns.has("partner_fee_rules")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN partner_fee_rules TEXT NOT NULL DEFAULT '[]'");
      if (!profileColumns.has("account_kind")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'attendant' CHECK(account_kind IN ('attendant','partner'))");
      if (!profileColumns.has("photo_url")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN photo_url TEXT NOT NULL DEFAULT ''");
      if (!profileColumns.has("sale_alert_template")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN sale_alert_template TEXT NOT NULL DEFAULT '\u2705 Venda de {valor} lan\xE7ada com sucesso!'");
      if (!profileColumns.has("checkout_domain_extension")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN checkout_domain_extension TEXT CHECK(checkout_domain_extension IS NULL OR checkout_domain_extension = 'atlas')");
      if (!profileColumns.has("checkout_domain")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN checkout_domain TEXT CHECK(checkout_domain IS NULL OR checkout_domain IN ('bravus','biotwo','raizbruta'))");
      if (!profileColumns.has("gateway_provider_extension")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN gateway_provider_extension TEXT CHECK(gateway_provider_extension IS NULL OR gateway_provider_extension = 'horizon')");
      if (!profileColumns.has("gateway_provider")) await store.sql.exec("ALTER TABLE attendants ADD COLUMN gateway_provider TEXT CHECK(gateway_provider IS NULL OR gateway_provider IN ('gestao','poseidon','beehive'))");
      await store.sql.exec(`CREATE TABLE IF NOT EXISTS partner_team_members (
        attendant_id TEXT PRIMARY KEY NOT NULL REFERENCES attendants(id) ON DELETE CASCADE,
        partner_id TEXT NOT NULL REFERENCES attendants(id),
        request_key TEXT NOT NULL,
        registered_name TEXT NOT NULL,
        CHECK (attendant_id <> partner_id),
        UNIQUE (partner_id, request_key)
      );`);
      await store.sql.exec(teamMarginSchema);
      const teamSaleColumns = new Set((await store.sql.prepare("PRAGMA table_info(partner_team_sales)").all()).map((column) => column.name));
      if (!teamSaleColumns.has("full_tariff")) await store.sql.exec("ALTER TABLE partner_team_sales ADD COLUMN full_tariff INTEGER NOT NULL DEFAULT 0 CHECK (full_tariff IN (0, 1))");
      await store.sql.exec("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint_hash TEXT PRIMARY KEY, attendant_id TEXT NOT NULL REFERENCES attendants(id), subscription TEXT NOT NULL)");
      await store.sql.exec("CREATE TABLE IF NOT EXISTS admin_push_subscriptions (endpoint_hash TEXT PRIMARY KEY, admin_scope TEXT NOT NULL, subscription TEXT NOT NULL)");
      await store.sql.exec(`CREATE TABLE IF NOT EXISTS referral_invites (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, referrer_id TEXT NOT NULL REFERENCES attendants(id),
        created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, consumed_application_id TEXT, created_by TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS referral_applications (
        id TEXT PRIMARY KEY, invite_id TEXT NOT NULL UNIQUE REFERENCES referral_invites(id),
        candidate_name TEXT NOT NULL, contact_raw TEXT NOT NULL, contact_normalized TEXT NOT NULL,
        contact_kind TEXT NOT NULL CHECK(contact_kind IN ('email','phone')), policy_accepted INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected')),
        submitted_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, decided_by_name TEXT,
        reason TEXT NOT NULL DEFAULT '', account_id TEXT
      );
      CREATE TABLE IF NOT EXISTS referrals (
        id TEXT PRIMARY KEY, referrer_id TEXT NOT NULL REFERENCES attendants(id), invitee_id TEXT NOT NULL UNIQUE REFERENCES attendants(id),
        invite_id TEXT NOT NULL REFERENCES referral_invites(id), application_id TEXT NOT NULL UNIQUE REFERENCES referral_applications(id),
        activated_at TEXT NOT NULL, activated_by TEXT, activated_by_name TEXT
      );
      CREATE TABLE IF NOT EXISTS referral_pilot_accounts (
        account_id TEXT PRIMARY KEY REFERENCES attendants(id), enabled INTEGER NOT NULL DEFAULT 1,
        valid_from TEXT, valid_to TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS referral_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS referral_rules (
        id TEXT PRIMARY KEY, rate_bps INTEGER NOT NULL CHECK(rate_bps >= 0 AND rate_bps <= 10000),
        valid_from TEXT NOT NULL, actor_id TEXT, actor_name TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS referral_commissions (
        id TEXT PRIMARY KEY, sale_id TEXT, order_id TEXT, referral_id TEXT NOT NULL,
        beneficiary_id TEXT NOT NULL REFERENCES attendants(id), invitee_id TEXT,
        rule_id TEXT, confirmed_at TEXT, base_cents INTEGER, rate_bps INTEGER,
        kind TEXT NOT NULL CHECK(kind IN ('credit','refund','cancellation')),
        amount_cents INTEGER NOT NULL, refund_cents INTEGER, status TEXT NOT NULL CHECK(status IN ('credited','review')),
        idempotency_key TEXT NOT NULL UNIQUE, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS referral_commissions_beneficiary ON referral_commissions(beneficiary_id, created_at);
      CREATE INDEX IF NOT EXISTS referral_commissions_sale ON referral_commissions(sale_id);
      CREATE INDEX IF NOT EXISTS referral_invites_referrer ON referral_invites(referrer_id);
      CREATE INDEX IF NOT EXISTS referral_applications_state ON referral_applications(state);
      CREATE INDEX IF NOT EXISTS referral_referrer ON referrals(referrer_id);
      CREATE TABLE IF NOT EXISTS referral_payouts (
        id TEXT PRIMARY KEY, beneficiary_id TEXT NOT NULL REFERENCES attendants(id),
        amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
        state TEXT NOT NULL CHECK(state IN ('reserved','review','confirmed','cancelled')),
        external_reference TEXT, receipt_note TEXT NOT NULL DEFAULT '',
        reserved_at TEXT NOT NULL, confirmed_at TEXT, cancelled_at TEXT,
        idempotency_key TEXT NOT NULL UNIQUE, note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_by TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS referral_payouts_external_ref ON referral_payouts(external_reference) WHERE external_reference IS NOT NULL;
      CREATE INDEX IF NOT EXISTS referral_payouts_beneficiary ON referral_payouts(beneficiary_id, reserved_at);`);
      const referralRuleFields = new Set((await store.sql.prepare("PRAGMA table_info(referral_rules)").all()).map((column) => column.name));
      if (!referralRuleFields.has("calculation_base")) await store.sql.exec("ALTER TABLE referral_rules ADD COLUMN calculation_base TEXT NOT NULL DEFAULT 'paid' CHECK(calculation_base IN ('paid','after_checkout_fee'))");
      if (!referralRuleFields.has("checkout_origins")) await store.sql.exec("ALTER TABLE referral_rules ADD COLUMN checkout_origins TEXT NOT NULL DEFAULT '[]'");
      const referralPayoutColumns = new Set((await store.sql.prepare("PRAGMA table_info(referral_payouts)").all()).map((column) => column.name));
      if (!referralPayoutColumns.has("responsible")) await store.sql.exec("ALTER TABLE referral_payouts ADD COLUMN responsible TEXT NOT NULL DEFAULT ''");
      if (!referralPayoutColumns.has("destination")) await store.sql.exec("ALTER TABLE referral_payouts ADD COLUMN destination TEXT NOT NULL DEFAULT ''");
      if (!referralPayoutColumns.has("batch_id")) await store.sql.exec("ALTER TABLE referral_payouts ADD COLUMN batch_id TEXT NOT NULL DEFAULT ''");
      const columns = new Set((await store.sql.prepare("PRAGMA table_info(checkouts)").all()).map((column) => column.name));
      if (!columns.has("fixed_fee_cents")) await store.sql.exec("ALTER TABLE checkouts ADD COLUMN fixed_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK(fixed_fee_cents >= 0)");
      if (!columns.has("min_amount_cents")) await store.sql.exec("ALTER TABLE checkouts ADD COLUMN min_amount_cents INTEGER NOT NULL DEFAULT 1 CHECK(min_amount_cents > 0)");
      if (!columns.has("tier_above_cents")) await store.sql.exec("ALTER TABLE checkouts ADD COLUMN tier_above_cents INTEGER CHECK(tier_above_cents IS NULL OR tier_above_cents > 0)");
      if (!columns.has("tier_fee_bps")) await store.sql.exec("ALTER TABLE checkouts ADD COLUMN tier_fee_bps INTEGER CHECK(tier_fee_bps IS NULL OR tier_fee_bps BETWEEN 0 AND 10000)");
      if (!columns.has("tier_fixed_fee_cents")) await store.sql.exec("ALTER TABLE checkouts ADD COLUMN tier_fixed_fee_cents INTEGER CHECK(tier_fixed_fee_cents IS NULL OR tier_fixed_fee_cents >= 0)");
      if (!columns.has("max_amount_cents")) await store.sql.exec("ALTER TABLE checkouts ADD COLUMN max_amount_cents INTEGER CHECK(max_amount_cents IS NULL OR max_amount_cents > 0)");
      await store.sql.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY)");
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("manual-pix-tariff-v1")) {
        await store.sql.prepare("UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = ?, min_amount_cents = ? WHERE id = ?").run(MANUAL_PIX_TARIFF.feeBps, MANUAL_PIX_TARIFF.fixedFeeCents, MANUAL_PIX_TARIFF.minAmountCents, "pix");
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("manual-pix-tariff-v1");
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("checkout-pix-tiered-tariff-v1")) {
        const tariff = CHECKOUT_PIX_TARIFF;
        await store.sql.prepare("UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = ?, min_amount_cents = ? WHERE id = ?").run(tariff.feeBps, tariff.fixedFeeCents, tariff.minAmountCents, "main");
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("checkout-pix-tiered-tariff-v1");
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("checkout-maximum-3000-v2")) {
        await store.sql.prepare("UPDATE checkouts SET max_amount_cents = ?, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL WHERE id = ?").run(CHECKOUT_PIX_TARIFF.maxAmountCents, "main");
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("checkout-maximum-3000-v2");
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("checkout-buckpay-v1")) {
        await store.sql.prepare("INSERT OR IGNORE INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)").run("buckpay", "Checkout Buckpay", BUCKPAY_TARIFF.feeBps, BUCKPAY_TARIFF.fixedFeeCents, BUCKPAY_TARIFF.minAmountCents, BUCKPAY_TARIFF.maxAmountCents);
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("checkout-buckpay-v1");
      }
      await store.sql.prepare("INSERT OR IGNORE INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)").run(PARTNER_CHECKOUT.id, PARTNER_CHECKOUT.name, PARTNER_CHECKOUT.feeBps, PARTNER_CHECKOUT.fixedFeeCents, PARTNER_CHECKOUT.minAmountCents, PARTNER_CHECKOUT.maxAmountCents);
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(PARTNER_GATEWAY_SEED.migration)) {
        const partner = await store.sql.prepare("SELECT id, name FROM attendants WHERE token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (partner) {
          const id = exclusiveCheckoutId(String(partner.id));
          const before = await store.sql.prepare("SELECT fee_bps AS feeBps, fixed_fee_cents AS fixedFeeCents, tier_above_cents AS aboveAmountCents, tier_fee_bps AS aboveFeeBps, tier_fixed_fee_cents AS aboveFixedFeeCents FROM checkouts WHERE id = ?").get(id);
          await store.sql.prepare(`INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET fee_bps = excluded.fee_bps, fixed_fee_cents = excluded.fixed_fee_cents, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL`).run(id, "Gateway exclusivo", PARTNER_GATEWAY_SEED.feeBps, PARTNER_GATEWAY_SEED.fixedFeeCents, CHECKOUT_PIX_TARIFF.minAmountCents, PARTNER_GATEWAY_SEED.maxAmountCents);
          await store.audit(systemActor, "checkout.updated", id, "Gateway exclusivo \xB7 " + String(partner.name), before ? { feeBps: Number(before.feeBps), fixedFeeCents: Number(before.fixedFeeCents), aboveAmountCents: before.aboveAmountCents == null ? null : Number(before.aboveAmountCents), aboveFeeBps: before.aboveFeeBps == null ? null : Number(before.aboveFeeBps), aboveFixedFeeCents: before.aboveFixedFeeCents == null ? null : Number(before.aboveFixedFeeCents) } : null, { attendantId: String(partner.id), exclusive: true, feeBps: PARTNER_GATEWAY_SEED.feeBps, fixedFeeCents: PARTNER_GATEWAY_SEED.fixedFeeCents, aboveAmountCents: null, aboveFeeBps: null, aboveFixedFeeCents: null });
          await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(PARTNER_GATEWAY_SEED.migration);
        }
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(PARTNER_GATEWAY_SEED.limitMigration)) {
        const checkout = await store.sql.prepare("SELECT c.id, c.max_amount_cents, a.name FROM attendants a JOIN checkouts c ON c.id = 'exclusive_' || a.id WHERE a.token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (checkout) {
          if (checkout.max_amount_cents !== PARTNER_GATEWAY_SEED.maxAmountCents) {
            await store.sql.prepare("UPDATE checkouts SET max_amount_cents = ? WHERE id = ?").run(PARTNER_GATEWAY_SEED.maxAmountCents, String(checkout.id));
            await store.audit(systemActor, "checkout.updated", String(checkout.id), "Gateway exclusivo \xB7 " + String(checkout.name), { maxAmountCents: checkout.max_amount_cents == null ? null : Number(checkout.max_amount_cents) }, { maxAmountCents: PARTNER_GATEWAY_SEED.maxAmountCents });
          }
          await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(PARTNER_GATEWAY_SEED.limitMigration);
        }
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(PARTNER_GATEWAY_SEED.feeMigration)) {
        const checkout = await store.sql.prepare("SELECT c.*, a.name AS attendant_name FROM attendants a JOIN checkouts c ON c.id = 'exclusive_' || a.id WHERE a.token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (checkout) {
          if (Number(checkout.fee_bps) !== PARTNER_GATEWAY_SEED.feeBps || Number(checkout.fixed_fee_cents) !== 0 || checkout.tier_above_cents != null) {
            await store.sql.prepare("UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = 0, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL WHERE id = ?").run(PARTNER_GATEWAY_SEED.feeBps, String(checkout.id));
            await store.audit(systemActor, "checkout.updated", String(checkout.id), "Gateway exclusivo \xB7 " + String(checkout.attendant_name), { feeBps: Number(checkout.fee_bps), fixedFeeCents: Number(checkout.fixed_fee_cents), aboveAmountCents: checkout.tier_above_cents == null ? null : Number(checkout.tier_above_cents) }, { feeBps: PARTNER_GATEWAY_SEED.feeBps, fixedFeeCents: 0, aboveAmountCents: null });
          }
          await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(PARTNER_GATEWAY_SEED.feeMigration);
        }
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("checkout-amount-contract-v1")) {
        await store.sql.prepare("UPDATE checkouts SET min_amount_cents = ?, max_amount_cents = ?, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL").run(CHECKOUT_PIX_TARIFF.minAmountCents, CHECKOUT_PIX_TARIFF.maxAmountCents);
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("checkout-amount-contract-v1");
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("attendant-gross-share-50-v1")) {
        await store.sql.prepare("UPDATE attendants SET commission_bps = ? WHERE account_kind = 'attendant'").run(DEFAULT_COMMISSION_BPS);
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("attendant-gross-share-50-v1");
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(PARTNER_GATEWAY_SEED.settlementMigration)) {
        const partner = await store.sql.prepare("SELECT a.id, a.name, a.account_kind, a.commission_bps FROM attendants a JOIN checkouts c ON c.id = 'exclusive_' || a.id WHERE a.token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (partner) {
          await store.sql.prepare("UPDATE attendants SET account_kind = 'partner', commission_bps = 10000 WHERE id = ?").run(String(partner.id));
          await store.audit(systemActor, "attendant.rule_updated", String(partner.id), String(partner.name), { accountKind: String(partner.account_kind), commissionBps: Number(partner.commission_bps) }, { accountKind: "partner", commissionBps: 1e4 });
          await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(PARTNER_GATEWAY_SEED.settlementMigration);
        }
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("payout-fee-on-payment-v1")) {
        await store.sql.exec("UPDATE payouts SET withdrawal_fee_cents = 0 WHERE status IN ('pending','cancelled')");
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("payout-fee-on-payment-v1");
      }
      if (!await store.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("admin-manual-payouts-v1")) {
        const pending = await store.sql.prepare("SELECT p.id, p.amount_cents, p.note, a.name FROM payouts p JOIN attendants a ON a.id = p.attendant_id WHERE p.status = 'pending'").all();
        for (const item of pending) {
          const reason = "Solicita\xE7\xE3o cancelada: repasses agora s\xE3o registrados manualmente pela administra\xE7\xE3o.";
          const note = (String(item.note) ? (String(item.note) + " \xB7 ").slice(0, 500 - reason.length) : "") + reason;
          await store.sql.prepare("UPDATE payouts SET status = 'cancelled', withdrawal_fee_cents = 0, gateway_fee_cents = 0, note = ? WHERE id = ? AND status = 'pending'").run(note, String(item.id));
          await store.audit(systemActor, "payout.cancelled", String(item.id), String(item.name), { status: "pending", amountCents: Number(item.amount_cents), note: String(item.note) }, { status: "cancelled", amountCents: Number(item.amount_cents), withdrawalFeeCents: 0, gatewayFeeCents: 0, note });
        }
        await store.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run("admin-manual-payouts-v1");
      }
      await store.applyPartnerTerms();
      await store.recordPartnerGatewayCosts();
      await store.applyPartnerFixedFee();
      await applyRequestedPartnerTariff(store.sql);
      await recalculateBeehiveCosts(store.sql);
      await correctThaysHistory(store.sql);
      await applyThaysCurrentTariff(store.sql);
    });
  }
  /** Runs inside initialization's write transaction, including the audit and marker. */
  async applyPartnerTerms() {
    const migration = "partners-twelve-percent-history-2026-11-11-v1";
    if (await this.sql.prepare("SELECT id FROM schema_migrations WHERE id = ?").get(migration)) return;
    const accounts = await this.sql.prepare("SELECT id, name, account_kind, commission_bps FROM attendants a WHERE account_kind = 'partner' OR EXISTS (SELECT 1 FROM checkouts c WHERE c.id = 'exclusive_' || a.id)").all();
    for (const account of accounts) {
      if (account.account_kind !== "partner" || Number(account.commission_bps) !== 1e4) {
        await this.sql.prepare("UPDATE attendants SET account_kind = 'partner', commission_bps = 10000 WHERE id = ?").run(String(account.id));
        await this.audit(systemActor, "attendant.rule_updated", String(account.id), String(account.name), { accountKind: String(account.account_kind), commissionBps: Number(account.commission_bps) }, { accountKind: "partner", commissionBps: 1e4 });
      }
    }
    const fee = `CAST((amount_cents * ${PARTNER_CHECKOUT.feeBps} + 5000) / 10000 AS INTEGER)`;
    const changed = `attendant_id IN (SELECT id FROM attendants WHERE account_kind = 'partner') AND (fee_cents <> ${fee} OR attendant_fee_cents IS NULL OR attendant_fee_cents <> ${fee} OR commission_bps <> 10000 OR commission_mode <> 'gross-share-less-fees')`;
    await this.sql.prepare(`INSERT INTO audit_events (id, created_at, actor_id, actor_name, action, target_id, target_name, before_json, after_json)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, 'partner.sale_repriced', id, (SELECT a.name FROM attendants a WHERE a.id = sales.attendant_id),
        json_object('amountCents', amount_cents, 'feeCents', fee_cents, 'attendantFeeCents', attendant_fee_cents, 'commissionBps', commission_bps, 'commissionMode', commission_mode),
        json_object('amountCents', amount_cents, 'feeCents', ${fee}, 'attendantFeeCents', ${fee}, 'commissionBps', 10000, 'commissionMode', 'gross-share-less-fees')
      FROM sales WHERE ${changed}`).run((/* @__PURE__ */ new Date()).toISOString(), systemActor.id, systemActor.name);
    await this.sql.exec(`UPDATE sales SET fee_cents = ${fee}, attendant_fee_cents = ${fee}, commission_bps = 10000, commission_mode = 'gross-share-less-fees' WHERE ${changed}`);
    const dedicated = await this.sql.prepare("SELECT c.*, a.name AS owner_name FROM checkouts c JOIN attendants a ON c.id = 'exclusive_' || a.id WHERE a.account_kind = 'partner'").all();
    for (const checkout of dedicated) {
      if (Number(checkout.fee_bps) === PARTNER_CHECKOUT.feeBps && Number(checkout.fixed_fee_cents) === 0 && checkout.tier_above_cents == null) continue;
      await this.sql.prepare("UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = 0, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL WHERE id = ?").run(PARTNER_CHECKOUT.feeBps, String(checkout.id));
      await this.audit(systemActor, "checkout.updated", String(checkout.id), String(checkout.owner_name), { feeBps: Number(checkout.fee_bps), fixedFeeCents: Number(checkout.fixed_fee_cents), aboveAmountCents: checkout.tier_above_cents == null ? null : Number(checkout.tier_above_cents) }, { feeBps: PARTNER_CHECKOUT.feeBps, fixedFeeCents: 0, aboveAmountCents: null });
    }
    await this.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(migration);
  }
  async recordPartnerGatewayCosts() {
    const migration = "partner-provider-cost-300-100-2026-11-24-v1";
    if (await this.sql.prepare("SELECT id FROM schema_migrations WHERE id=?").get(migration)) return;
    const fee = `CAST((amount_cents * ${PARTNER_PROVIDER_FEE_BPS} + 5000) / 10000 AS INTEGER) + ${PARTNER_PROVIDER_FIXED_FEE_CENTS}`;
    const where = "gateway_cost_cents IS NULL AND attendant_id IN (SELECT id FROM attendants WHERE account_kind='partner')";
    await this.sql.prepare(`INSERT INTO audit_events (id,created_at,actor_id,actor_name,action,target_id,target_name,before_json,after_json)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, 'partner.gateway_cost_recorded', id, (SELECT a.name FROM attendants a WHERE a.id=sales.attendant_id),
      json_object('gatewayCostCents',NULL), json_object('gatewayCostCents',${fee},'feeBps',${PARTNER_PROVIDER_FEE_BPS},'fixedFeeCents',${PARTNER_PROVIDER_FIXED_FEE_CENTS}) FROM sales WHERE ${where}`).run((/* @__PURE__ */ new Date()).toISOString(), systemActor.id, systemActor.name);
    await this.sql.exec(`UPDATE sales SET gateway_cost_cents=${fee} WHERE ${where}`);
    await this.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(migration);
  }
  /** Partner-only repricing: snapshots, audit and marker commit together. */
  async applyPartnerFixedFee() {
    const migration = "partners-twelve-percent-plus-two-history-2026-11-12-v1";
    if (await this.sql.prepare("SELECT id FROM schema_migrations WHERE id=?").get(migration)) return;
    const fee = `(CAST((amount_cents * ${PARTNER_CHECKOUT.feeBps} + 5000) / 10000 AS INTEGER) + ${PARTNER_CHECKOUT.fixedFeeCents})`;
    const changed = `attendant_id IN (SELECT id FROM attendants WHERE account_kind='partner') AND (fee_cents <> ${fee} OR attendant_fee_cents IS NULL OR attendant_fee_cents <> ${fee} OR commission_bps <> 10000 OR commission_mode <> 'gross-share-less-fees')`;
    await this.sql.prepare(`INSERT INTO audit_events (id,created_at,actor_id,actor_name,action,target_id,target_name,before_json,after_json)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, 'partner.sale_tariff_updated', id, (SELECT a.name FROM attendants a WHERE a.id=sales.attendant_id),
      json_object('amountCents',amount_cents,'feeCents',fee_cents,'attendantFeeCents',attendant_fee_cents,'commissionBps',commission_bps,'commissionMode',commission_mode),
      json_object('amountCents',amount_cents,'feeCents',${fee},'attendantFeeCents',${fee},'commissionBps',10000,'commissionMode','gross-share-less-fees') FROM sales WHERE ${changed}`).run((/* @__PURE__ */ new Date()).toISOString(), systemActor.id, systemActor.name);
    await this.sql.exec(`UPDATE sales SET fee_cents=${fee}, attendant_fee_cents=${fee}, commission_bps=10000, commission_mode='gross-share-less-fees' WHERE ${changed}`);
    const checkouts = await this.sql.prepare("SELECT c.* FROM checkouts c WHERE c.id=? OR EXISTS (SELECT 1 FROM attendants a WHERE a.account_kind='partner' AND c.id='exclusive_' || a.id)").all(PARTNER_CHECKOUT.id);
    for (const checkout of checkouts) {
      if (Number(checkout.fee_bps) === PARTNER_CHECKOUT.feeBps && Number(checkout.fixed_fee_cents) === PARTNER_CHECKOUT.fixedFeeCents && checkout.tier_above_cents == null) continue;
      await this.sql.prepare("UPDATE checkouts SET fee_bps=?, fixed_fee_cents=?, tier_above_cents=NULL, tier_fee_bps=NULL, tier_fixed_fee_cents=NULL WHERE id=?").run(PARTNER_CHECKOUT.feeBps, PARTNER_CHECKOUT.fixedFeeCents, String(checkout.id));
      await this.audit(systemActor, "checkout.updated", String(checkout.id), String(checkout.name), { feeBps: Number(checkout.fee_bps), fixedFeeCents: Number(checkout.fixed_fee_cents), aboveAmountCents: checkout.tier_above_cents == null ? null : Number(checkout.tier_above_cents) }, { feeBps: PARTNER_CHECKOUT.feeBps, fixedFeeCents: PARTNER_CHECKOUT.fixedFeeCents, aboveAmountCents: null });
    }
    await this.sql.prepare("INSERT INTO schema_migrations VALUES (?)").run(migration);
  }
  close() {
    this.sql.close();
  }
  async adminDashboard() {
    return this.sql.transaction(async (db) => {
      const rows2 = await db.prepare(`SELECT id, name, account_kind AS accountKind, COALESCE(checkout_domain_extension,checkout_domain) AS checkoutDomain, COALESCE(gateway_provider_extension,gateway_provider) AS gatewayProvider, partner_fee_rules AS partnerFeeRules, active, pix_type AS pixType, pix_key AS pixKey, pix_owner AS pixOwner, commission_bps AS commissionBps, created_at AS createdAt, active = 0 AND NOT ((${accountHistorySql}) OR ${referralHistorySql}) AS canDelete FROM attendants a ORDER BY created_at DESC`).all();
      const sales = await db.prepare("SELECT attendant_id AS attendantId, date, status, amount_cents AS amountCents, fee_cents AS feeCents, gateway_cost_cents AS gatewayCostCents, attendant_fee_cents AS attendantFeeCents, commission_bps AS commissionBps, commission_mode AS commissionMode FROM sales").all();
      const payouts = await db.prepare(`SELECT p.id, p.attendant_id AS attendantId, a.name AS attendantName, p.amount_cents AS amountCents, p.withdrawal_fee_cents AS withdrawalFeeCents, p.gateway_fee_cents AS gatewayFeeCents, p.status, p.requested_at AS requestedAt, p.paid_at AS paidAt, p.note, p.pix_type AS pixType, p.pix_key AS pixKey, p.pix_owner AS pixOwner FROM payouts p JOIN attendants a ON a.id = p.attendant_id ORDER BY p.requested_at DESC`).all();
      const costs = await db.prepare("SELECT c.attendant_id AS attendantId, a.name AS attendantName, c.date, c.ads_cents AS adsCents, c.withdrawal_fee_cents AS withdrawalFeeCents FROM costs c JOIN attendants a ON a.id = c.attendant_id ORDER BY c.date DESC, a.name").all();
      const partnerAds = await db.prepare("SELECT attendant_id AS attendantId, date, partner_ads_cents AS adsCents FROM costs WHERE partner_ads_cents > 0").all();
      const ownerRules = await db.prepare(`SELECT m.attendant_id, a.partner_fee_rules FROM partner_team_members m
        JOIN attendants a ON a.id = m.partner_id WHERE a.account_kind = 'partner'`).all();
      const minimumByMember = new Map(ownerRules.map((row) => [String(row.attendant_id), teamTariffFloor(JSON.parse(String(row.partner_fee_rules)))]));
      function byAttendant(records) {
        const grouped = /* @__PURE__ */ new Map();
        for (const record of records) {
          const group = grouped.get(record.attendantId);
          if (group) group.push(record);
          else grouped.set(record.attendantId, [record]);
        }
        return grouped;
      }
      const teamMargins = byAttendant((await readTeamMarginDays(db)).map((margin) => ({ ...margin, attendantId: margin.partnerId })));
      const ownSales = byAttendant(sales), ownCosts = byAttendant(costs), ownPayouts = byAttendant(payouts), ownPartnerAds = byAttendant(partnerAds), today = businessToday();
      const attendants = rows2.map((row) => {
        const records = ownSales.get(String(row.id)) ?? [];
        const finance = calculateFinance(records, ownCosts.get(String(row.id)) ?? [], ownPayouts.get(String(row.id)) ?? [], "all", today, row.accountKind, teamMargins.get(String(row.id)));
        const historicalTariffCheck = row.accountKind === "partner" && String(row.name).trim().toLowerCase() === "thays" ? records.filter((s) => s.status === "approved").reduce((r, s) => ({ count: r.count + 1, grossCents: r.grossCents + s.amountCents, actualFeeCents: r.actualFeeCents + s.feeCents, expectedFeeCents: r.expectedFeeCents + Math.floor((s.amountCents * (s.date >= "2026-12-13" ? 2e3 : 1500) + 5e3) / 1e4) + 300 }), { count: 0, grossCents: 0, actualFeeCents: 0, expectedFeeCents: 0 }) : void 0;
        const teamRateMinimum = minimumByMember.get(String(row.id));
        return { ...row, ...historicalTariffCheck ? { historicalTariffCheck } : {}, ...teamRateMinimum ? { teamRateMinimum } : {}, checkoutDomain: row.checkoutDomain ?? defaultCheckoutDomain(row.accountKind), gatewayProvider: row.gatewayProvider === null || isGatewayProviderId(row.gatewayProvider) ? row.gatewayProvider : null, partnerFeeRules: JSON.parse(String(row.partnerFeeRules)), active: row.active === 1, canDelete: row.canDelete === 1, salesCount: records.length, grossCents: records.reduce((sum, sale) => sum + sale.amountCents, 0), finance, ...row.accountKind === "partner" ? { marketing: calculateMarketing(finance, ownPartnerAds.get(String(row.id)) ?? [], "all", today), business: calculatePartnerBusiness(records, "all", today) } : {} };
      });
      return { attendants, payouts, checkouts: await new _PortalStore(db, this.gatewayConfig, this.gatewaySyncView).checkouts(), costs: costs.slice(0, 100), pendingSalesCount: sales.filter((sale) => sale.status === "pending").length, todayAdsCents: costs.filter((cost2) => cost2.date === today).reduce((sum, cost2) => sum + cost2.adsCents, 0), ...this.gatewaySyncView ? { gatewaySync: this.gatewaySyncView } : {}, ...this.gatewayConfig ? { gatewayProviders: this.gatewayConfig.providers.map(({ id, configured, excluded, pausedUntil }) => ({ id, configured, excluded, pausedUntil })) } : {} };
    }, "read");
  }
  async adminSales(status = "pending", attendantId = "", pageValue = "1", team) {
    if (!["pending", "approved", "rejected", "all"].includes(status) || !/^\d{1,6}$/.test(pageValue) || Number(pageValue) < 1 || attendantId.length > 100) invalid("Filtro de vendas inv\xE1lido.");
    const page = Number(pageValue), pageSize = 50;
    const teamFilter = team ? " AND EXISTS (SELECT 1 FROM partner_team_members m JOIN attendants member ON member.id = m.attendant_id WHERE m.attendant_id = s.attendant_id AND m.partner_id = ? AND member.account_kind = 'attendant')" : "";
    const where = "WHERE (? = 'all' OR s.status = ?) AND (? = '' OR s.attendant_id = ?)" + teamFilter;
    const args = [status, status, attendantId, attendantId, ...team ? [team.id] : []];
    return this.sql.transaction(async (database) => {
      if (team) {
        const scoped = new _PortalStore(database);
        if (attendantId) await scoped.requireTeamMember(team, attendantId);
        else await scoped.teamPartner(team);
      }
      const total = Number((await database.prepare("SELECT COUNT(*) AS count FROM sales s " + where).get(...args)).count);
      const gatewayCost = team ? "" : "s.gateway_cost_cents AS gatewayCostCents,";
      const sales = await database.prepare(`SELECT s.id, s.attendant_id AS attendantId, a.name AS attendantName, a.account_kind AS accountKind, s.date, s.time, s.checkout_id AS checkoutId, s.checkout_name AS checkoutName, s.amount_cents AS amountCents, s.fee_cents AS feeCents, ${gatewayCost} s.attendant_fee_cents AS attendantFeeCents, s.commission_bps AS commissionBps, s.commission_mode AS commissionMode, s.note, s.receipt_id AS receiptId, s.created_at AS createdAt, s.status, s.review_note AS reviewNote, s.reviewed_at AS reviewedAt,
        tariff.team_fee_bps AS teamFeeBps, tariff.team_fixed_fee_cents AS teamFixedFeeCents,
        tariff.base_fee_bps AS teamBaseFeeBps, tariff.base_fixed_fee_cents AS teamBaseFixedFeeCents,
        tariff.margin_cents AS teamMarginCents, tariff.full_tariff AS teamPaysFullTariff,
        (SELECT e.created_at FROM audit_events e WHERE e.target_id = s.id AND e.action = 'sale.cancelled' LIMIT 1) AS cancelledAt
        FROM sales s JOIN attendants a ON a.id = s.attendant_id
        LEFT JOIN partner_team_sales tariff ON tariff.sale_id = s.id
        ${where} ORDER BY s.created_at DESC, s.id LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
      if (sales.length && !team) {
        const matches = await database.prepare(`WITH receipt_matches AS (
          SELECT source.id AS sourceSaleId, related.id, owner.name AS attendantName, related.date, related.time, related.amount_cents AS amountCents, related.status,
            COUNT(*) OVER (PARTITION BY source.id) AS total,
            ROW_NUMBER() OVER (PARTITION BY source.id ORDER BY (related.status = 'approved') DESC, related.created_at DESC, related.id) AS position
          FROM sales source JOIN receipts original ON original.id = source.receipt_id
          JOIN receipts candidate ON length(candidate.bytes) = length(original.bytes) AND substr(candidate.bytes, 1, 64) = substr(original.bytes, 1, 64) AND substr(candidate.bytes, -64) = substr(original.bytes, -64) AND candidate.bytes = original.bytes
          JOIN sales related ON related.receipt_id = candidate.id JOIN attendants owner ON owner.id = related.attendant_id
          WHERE source.id IN (${sales.map(() => "?").join(",")}) AND related.id <> source.id
        ) SELECT *, (SELECT e.created_at FROM audit_events e WHERE e.target_id = receipt_matches.id AND e.action = 'sale.cancelled' LIMIT 1) AS cancelledAt
        FROM receipt_matches WHERE position <= 5 ORDER BY sourceSaleId, position`).all(...sales.map((sale) => sale.id));
        const groups = /* @__PURE__ */ new Map();
        for (const row of matches) {
          const { sourceSaleId, total: total2, position: _position, ...match } = row;
          const id = String(sourceSaleId), group = groups.get(id) ?? { total: Number(total2), matches: [] };
          group.matches.push(match);
          groups.set(id, group);
        }
        for (const sale of sales) if (groups.has(sale.id)) sale.receiptDuplicates = groups.get(sale.id);
      }
      return { sales, total, page, pageSize };
    }, "read");
  }
  async reviewSale(id, input, actor = systemActor) {
    let review;
    try {
      review = validateSaleReview(input);
    } catch (error) {
      return invalid(error.message);
    }
    return this.withTransaction(async (store) => {
      const before = await store.sql.prepare("SELECT s.status, s.review_note, a.name FROM sales s JOIN attendants a ON a.id = s.attendant_id WHERE s.id = ?").get(id);
      const result = await store.sql.prepare("UPDATE sales SET status = ?, review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'").run(review.status, review.note, (/* @__PURE__ */ new Date()).toISOString(), id);
      if (!result.changes) {
        if (!before) throw new PortalError(404, "Venda n\xE3o encontrada.");
        throw new PortalError(409, "Esta venda j\xE1 foi analisada. Atualize a lista para conferir a decis\xE3o.");
      }
      await store.audit(actor, review.status === "approved" ? "sale.approved" : "sale.rejected", id, String(before.name), { status: String(before.status), note: String(before.review_note) }, { status: review.status, note: review.note });
      return { saved: true };
    });
  }
  async adminReceipt(id) {
    const row = await this.sql.prepare("SELECT mime, bytes FROM receipts WHERE id = ?").get(id);
    if (!row) throw new PortalError(404, "Comprovante n\xE3o encontrado.");
    return { mime: String(row.mime), bytes: row.bytes };
  }
  async cancelSale(id, input, actor = systemActor) {
    let note;
    try {
      note = validateSaleCancellation(input);
    } catch (error) {
      return invalid(error.message);
    }
    return this.withTransaction(async (store) => {
      const before = await store.sql.prepare("SELECT s.status, s.review_note, s.reviewed_at, s.amount_cents AS amountCents, s.fee_cents AS feeCents, s.attendant_fee_cents AS attendantFeeCents, s.commission_bps AS commissionBps, s.commission_mode AS commissionMode, a.name FROM sales s JOIN attendants a ON a.id = s.attendant_id WHERE s.id = ?").get(id);
      if (!before) throw new PortalError(404, "Venda n\xE3o encontrada.");
      const cancelledAt = (/* @__PURE__ */ new Date()).toISOString();
      const result = await store.sql.prepare("UPDATE sales SET status = 'rejected', review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'approved'").run(note, cancelledAt, id);
      if (!result.changes) throw new PortalError(409, "Somente uma venda aprovada pode ser cancelada. Atualize a lista para conferir a situa\xE7\xE3o.");
      const commissionCents = saleEarnings({ amountCents: Number(before.amountCents), feeCents: Number(before.feeCents), attendantFeeCents: before.attendantFeeCents == null ? null : Number(before.attendantFeeCents), commissionBps: Number(before.commissionBps), commissionMode: before.commissionMode });
      await store.audit(actor, "sale.cancelled", id, String(before.name), { status: String(before.status), note: String(before.review_note), reviewedAt: before.reviewed_at == null ? null : String(before.reviewed_at), amountCents: Number(before.amountCents), commissionCents }, { status: "rejected", note, cancelledAt, amountCents: Number(before.amountCents), commissionCents: 0 });
      await store.recordReferralCancellation(id, actor);
      return { saved: true };
    });
  }
  async adminCreateAttendant(input, actor = systemActor) {
    const data = { commission: String(DEFAULT_COMMISSION_BPS / 100), ...this.adminFields(input) };
    const accountKind = data.accountKind === void 0 ? "attendant" : data.accountKind;
    if (accountKind !== "attendant" && accountKind !== "partner") return invalid("Tipo de conta inv\xE1lido.");
    if (typeof data.name !== "string") invalid("Informe o nome da conta.");
    let commission = 1e4;
    if (accountKind === "attendant") {
      if (typeof data.commission !== "string") invalid("Informe nome e comiss\xE3o.");
      try {
        commission = percentageToBps(data.commission);
      } catch (error) {
        return invalid(error.message);
      }
    }
    const name = data.name.trim();
    if (data.token !== void 0 && typeof data.token !== "string") invalid("Informe um token v\xE1lido.");
    const chosenToken = typeof data.token === "string" ? data.token.trim() : "";
    if (chosenToken && !/^[A-Za-z0-9_-]{32,160}$/.test(chosenToken)) invalid("O token deve ter de 32 a 160 letras, n\xFAmeros, h\xEDfen ou sublinhado.");
    const { id, token } = await this.createAttendant(name, commission, chosenToken || void 0, actor, accountKind);
    return { attendantId: id, name, token, accountKind };
  }
  adminFields(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("Dados inv\xE1lidos.");
    return input;
  }
  async rotateToken(id, actor = systemActor, team) {
    return this.withTransaction(async (store) => {
      const author = team ? await store.requireTeamMember(team, id) : actor;
      const row = await store.sql.prepare("SELECT name, active, account_kind FROM attendants WHERE id = ?").get(id);
      if (!row) throw new PortalError(404, "Atendente n\xE3o encontrado.");
      if (row.active !== 1) invalid("Reative o atendente antes de gerar um novo token.");
      const accountKind = row.account_kind === "partner" ? "partner" : "attendant";
      const token = `${accountKind === "partner" ? "par" : "atd"}_${randomBytes(32).toString("base64url")}`;
      await store.sql.prepare("UPDATE attendants SET token_hash = ? WHERE id = ?").run(tokenHash(token), id);
      await store.sql.prepare("DELETE FROM push_subscriptions WHERE attendant_id = ?").run(id);
      await store.audit(author, "attendant.token_rotated", id, String(row.name), null, { renewed: true });
      return { attendantId: id, name: String(row.name), token, accountKind };
    });
  }
  async setAttendantActive(id, input, actor = systemActor, team) {
    const data = this.adminFields(input);
    if (typeof data.active !== "boolean") invalid("Informe se o acesso deve ficar ativo ou revogado.");
    return this.withTransaction(async (store) => {
      const author = team ? await store.requireTeamMember(team, id) : actor;
      const before = await store.sql.prepare("SELECT name, active FROM attendants WHERE id = ?").get(id);
      if (team && before) {
        if (before.active === 1 === data.active) return;
        if (data.active) {
          const restriction = await store.sql.prepare(`SELECT actor_id FROM audit_events WHERE target_id = ?
          AND action = 'attendant.access_changed' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(id);
          if (restriction?.actor_id !== author.id) throw new PortalError(403, "A administra\xE7\xE3o da Omega precisa reativar este acesso.");
        }
      }
      const result = await store.sql.prepare("UPDATE attendants SET active = ? WHERE id = ?").run(data.active ? 1 : 0, id);
      if (!result.changes) throw new PortalError(404, "Atendente n\xE3o encontrado.");
      if (!data.active) await store.sql.prepare("DELETE FROM push_subscriptions WHERE attendant_id = ?").run(id);
      await store.audit(author, "attendant.access_changed", id, String(before.name), { active: before.active === 1 }, { active: data.active });
    });
  }
  async deleteRevokedAccount(id, actor = systemActor) {
    return this.withTransaction(async (store) => {
      const before = await store.sql.prepare(`SELECT name, active, account_kind, (((${accountHistorySql}) OR ${referralHistorySql})) AS hasHistory FROM attendants a WHERE id = ?`).get(id);
      if (!before) throw new PortalError(404, "Cadastro n\xE3o encontrado.");
      if (before.active !== 0) throw new PortalError(409, "Revogue o acesso antes de excluir o cadastro.");
      if (before.hasHistory) throw new PortalError(409, "Este cadastro possui vendas, custos, repasses, comprovantes, indica\xE7\xF5es ou atendentes vinculados. A exclus\xE3o n\xE3o \xE9 permitida para preservar o hist\xF3rico.");
      await store.sql.prepare("DELETE FROM push_subscriptions WHERE attendant_id = ?").run(id);
      await store.sql.prepare("DELETE FROM attendants WHERE id = ? AND active = 0").run(id);
      await store.sql.prepare("DELETE FROM checkouts WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sales WHERE checkout_id = checkouts.id)").run(exclusiveCheckoutId(id));
      await store.audit(actor, "attendant.deleted", id, String(before.name), { exists: true, active: false, accountKind: String(before.account_kind) }, { exists: false });
      return { deleted: true };
    });
  }
  async adminSetCosts(id, input, actor = systemActor) {
    const data = this.adminFields(input);
    if (!await this.sql.prepare("SELECT id FROM attendants WHERE id = ?").get(id)) throw new PortalError(404, "Atendente n\xE3o encontrado.");
    if (typeof data.date !== "string" || typeof data.ads !== "string" || typeof data.withdrawalFee !== "string") invalid("Informe data, custo ADS e taxa de saque.");
    const amount = (value) => /^0+(?:[.,]0{1,2})?$/.test(value.trim()) ? 0 : amountToCents(value);
    try {
      await this.setCosts(id, data.date, amount(data.ads), amount(data.withdrawalFee), actor);
    } catch (error) {
      if (error instanceof PortalError) throw error;
      invalid(error.message);
    }
  }
  async adminCosts(id, date) {
    if (!validDate(date)) invalid("Informe uma data v\xE1lida.");
    if (!await this.sql.prepare("SELECT id FROM attendants WHERE id = ?").get(id)) throw new PortalError(404, "Atendente n\xE3o encontrado.");
    return (await this.costs({ id })).find((cost2) => cost2.date === date) ?? { date, adsCents: 0, withdrawalFeeCents: 0 };
  }
  async adminSetRate(id, input, actor = systemActor) {
    const data = this.adminFields(input);
    return this.withTransaction(async (store) => {
      const current = await store.sql.prepare("SELECT id, name, account_kind AS accountKind, commission_bps AS commissionBps, partner_fee_rules AS partnerFeeRules FROM attendants WHERE id = ?").get(id);
      if (!current) throw new PortalError(404, "Atendente n\xE3o encontrado.");
      if (current.accountKind === "partner") {
        const fee = typeof data.fee === "string" ? data.fee : invalid("Informe o percentual e a taxa fixa do parceiro.");
        const fixedFee = typeof data.fixedFee === "string" ? data.fixedFee : invalid("Informe o percentual e a taxa fixa do parceiro.");
        let feeBps, fixedFeeCents;
        try {
          feeBps = percentageToBps(fee);
          fixedFeeCents = /^0+(?:[.,]0{1,2})?$/.test(fixedFee.trim()) ? 0 : amountToCents(fixedFee);
        } catch (error) {
          return invalid(error.message);
        }
        const effectiveFrom = businessToday();
        const previousRules = JSON.parse(String(current.partnerFeeRules));
        const rules = previousRules.filter((rule) => rule.effectiveFrom !== effectiveFrom);
        rules.push({ effectiveFrom, feeBps, fixedFeeCents });
        rules.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
        const serializedRules = JSON.stringify(rules);
        await store.sql.prepare("UPDATE attendants SET partner_fee_rules = ? WHERE id = ?").run(serializedRules, id);
        await store.audit(actor, "partner.tariff_changed", id, String(current.name), { rules: String(current.partnerFeeRules) }, { rules: serializedRules, effectiveFrom, feeBps, fixedFeeCents });
        return { saved: true };
      }
      const commission = typeof data.commission === "string" ? data.commission : void 0;
      const tariff = typeof data.fee === "string" && typeof data.fixedFee === "string" ? { fee: data.fee, fixedFee: data.fixedFee } : {};
      const owner = await store.teamOwner(id);
      const change = owner ? readTeamAttendantRate({ commission, fee: data.fee }, teamTariffFloor(owner.rules), partnerTariffAt(JSON.parse(String(current.partnerFeeRules))).teamPercentage) : readAttendantRate({ commission, ...tariff });
      if (change.commissionBps === void 0 && !change.tariff) invalid("Informe a comiss\xE3o ou a tarifa da venda (percentual e taxa fixa).");
      await store.writeAttendantRate(current, change, actor, !!owner);
      return { saved: true };
    });
  }
  async writeAttendantRate(current, change, actor, team = false) {
    const id = String(current.id);
    const { commissionBps, tariff } = change;
    if (commissionBps === void 0 && !tariff) invalid("Informe a comiss\xE3o ou a taxa da venda.");
    const before = { commissionBps: Number(current.commissionBps), tariff: String(current.partnerFeeRules) };
    const after = {};
    let rulesJson = before.tariff;
    if (commissionBps !== void 0) {
      await this.sql.prepare("UPDATE attendants SET commission_bps = ? WHERE id = ?").run(commissionBps, id);
      after.commissionBps = commissionBps;
    }
    if (tariff) {
      const now = /* @__PURE__ */ new Date();
      const effectiveFrom = businessToday(now);
      const effectiveAt = team ? now.toISOString() : void 0;
      const rules = JSON.parse(before.tariff).filter((rule) => effectiveAt ? rule.effectiveAt !== effectiveAt : rule.effectiveFrom !== effectiveFrom);
      rules.push({ effectiveFrom, ...tariff, ...effectiveAt && { effectiveAt } });
      rules.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      rulesJson = JSON.stringify(rules);
      await this.sql.prepare("UPDATE attendants SET partner_fee_rules = ? WHERE id = ?").run(rulesJson, id);
      Object.assign(after, tariff, { tariff: rulesJson });
    }
    await this.audit(actor, "attendant.rule_updated", id, String(current.name), before, after);
    return { ...current, commissionBps: commissionBps ?? before.commissionBps, partnerFeeRules: rulesJson };
  }
  async adminSetRouting(id, input, actor = systemActor) {
    const data = this.adminFields(input);
    return this.withTransaction(async (store) => {
      const current = await store.sql.prepare("SELECT id, name, account_kind AS accountKind, COALESCE(checkout_domain_extension,checkout_domain) AS checkoutDomain, COALESCE(gateway_provider_extension,gateway_provider) AS gatewayProvider FROM attendants WHERE id = ?").get(id);
      if (!current) throw new PortalError(404, "Atendente n\xE3o encontrado.");
      const checkoutDomain = data.checkoutDomain === "bravus" || data.checkoutDomain === "biotwo" || data.checkoutDomain === "raizbruta" || data.checkoutDomain === "atlas" ? data.checkoutDomain : invalid("Escolha um checkout v\xE1lido.");
      const selectedGateway = data.gatewayProvider;
      const gatewayProvider = selectedGateway === "" || selectedGateway === null ? null : isGatewayProviderId(selectedGateway) ? selectedGateway : invalid("Escolha uma gateway v\xE1lida ou use a gateway global.");
      const previousDomain = current.checkoutDomain === "bravus" || current.checkoutDomain === "biotwo" || current.checkoutDomain === "raizbruta" || current.checkoutDomain === "atlas" ? current.checkoutDomain : defaultCheckoutDomain(current.accountKind);
      const before = {
        checkoutDomain: previousDomain,
        gatewayProvider: isGatewayProviderId(current.gatewayProvider) ? current.gatewayProvider : null
      };
      const after = { checkoutDomain, gatewayProvider };
      const update = await store.sql.prepare("UPDATE attendants SET checkout_domain = ?, checkout_domain_extension = ?, gateway_provider = ?, gateway_provider_extension = ? WHERE id = ?").run(checkoutDomain === "atlas" ? null : checkoutDomain, checkoutDomain === "atlas" ? "atlas" : null, gatewayProvider === "horizon" ? null : gatewayProvider, gatewayProvider === "horizon" ? "horizon" : null, id);
      if (update.changes !== 1) throw new PortalError(409, "N\xE3o foi poss\xEDvel atualizar o checkout e a gateway desta conta.");
      const saved = await store.sql.prepare("SELECT COALESCE(checkout_domain_extension,checkout_domain) AS checkoutDomain, COALESCE(gateway_provider_extension,gateway_provider) AS gatewayProvider FROM attendants WHERE id = ?").get(id);
      if (saved?.checkoutDomain !== checkoutDomain || saved.gatewayProvider !== gatewayProvider) {
        throw new PortalError(500, "A gateway selecionada n\xE3o foi persistida. Tente novamente.");
      }
      await store.audit(actor, "attendant.routing_updated", id, String(current.name), before, after);
      return { saved: true, checkoutDomain, gatewayProvider };
    });
  }
  async adminSetCheckout(id, input, actor = systemActor) {
    const data = this.adminFields(input);
    return this.withTransaction(async (store) => {
      const current = (await store.checkouts()).find((checkout) => checkout.id === id);
      if (!current) throw new PortalError(404, "Checkout n\xE3o encontrado.");
      if (id === PARTNER_CHECKOUT.id || isExclusiveCheckout(id)) invalid("A taxa dos parceiros \xE9 padr\xE3o de 12% + R$ 2,00 por venda. N\xE3o \xE9 necess\xE1rio escolher checkout.");
      if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 100 || typeof data.fee !== "string") invalid("Informe nome e percentual de taxa.");
      if (data.fixedFee !== void 0 && typeof data.fixedFee !== "string" || data.minimum !== void 0 && typeof data.minimum !== "string") invalid("Informe valores v\xE1lidos para a taxa fixa e o m\xEDnimo por venda.");
      let fee, fixedFee, minimum, higherTier = current.higherTier;
      try {
        fee = percentageToBps(data.fee);
        fixedFee = data.fixedFee === void 0 ? current.fixedFeeCents : /^0+(?:[.,]0{1,2})?$/.test(data.fixedFee.trim()) ? 0 : amountToCents(data.fixedFee);
        minimum = data.minimum === void 0 ? current.minAmountCents : amountToCents(data.minimum);
        if (data.higherTier !== void 0) {
          if (data.higherTier === null) higherTier = null;
          else {
            const tier = this.adminFields(data.higherTier);
            if (typeof tier.aboveAmount !== "string" || typeof tier.fee !== "string" || typeof tier.fixedFee !== "string") throw new Error("Preencha o limite, o percentual e a taxa fixa da faixa superior.");
            higherTier = { aboveAmountCents: amountToCents(tier.aboveAmount), feeBps: percentageToBps(tier.fee), fixedFeeCents: /^0+(?:[.,]0{1,2})?$/.test(tier.fixedFee.trim()) ? 0 : amountToCents(tier.fixedFee) };
          }
        }
        if (higherTier && higherTier.aboveAmountCents < minimum) throw new Error("O limite da faixa inicial deve ser maior ou igual ao m\xEDnimo por venda.");
        if (current.maxAmountCents !== null && minimum > current.maxAmountCents) throw new Error("O m\xEDnimo n\xE3o pode ultrapassar o limite de recebimento do checkout.");
        if (higherTier && current.maxAmountCents !== null && higherTier.aboveAmountCents >= current.maxAmountCents) throw new Error("A faixa superior deve come\xE7ar abaixo do limite de recebimento do checkout.");
      } catch (error) {
        return invalid(error.message);
      }
      await store.sql.prepare("UPDATE checkouts SET name = ?, fee_bps = ?, fixed_fee_cents = ?, min_amount_cents = ?, tier_above_cents = ?, tier_fee_bps = ?, tier_fixed_fee_cents = ? WHERE id = ?").run(data.name.trim(), fee, fixedFee, minimum, higherTier?.aboveAmountCents ?? null, higherTier?.feeBps ?? null, higherTier?.fixedFeeCents ?? null, id);
      const values = (checkout) => ({ name: checkout.name, feeBps: checkout.feeBps, fixedFeeCents: checkout.fixedFeeCents, minAmountCents: checkout.minAmountCents, aboveAmountCents: checkout.higherTier?.aboveAmountCents ?? null, aboveFeeBps: checkout.higherTier?.feeBps ?? null, aboveFixedFeeCents: checkout.higherTier?.fixedFeeCents ?? null });
      await store.audit(actor, "checkout.updated", id, current.name, values(current), values({ ...current, name: data.name.trim(), feeBps: fee, fixedFeeCents: fixedFee, minAmountCents: minimum, higherTier }));
    });
  }
  /** Core account creation shared by the admin flow and referral approval (escopo §3.4). */
  async insertAttendant(store, name, commissionBps, token, actor, accountKind, contact) {
    if (await store.sql.prepare("SELECT id FROM attendants WHERE token_hash = ?").get(tokenHash(token))) throw new PortalError(409, "Esse token j\xE1 est\xE1 em uso. Defina outro token para este atendente.");
    const id = randomUUID2();
    await store.sql.prepare("INSERT INTO attendants (id, token_hash, name, commission_bps, daily_goal_cents, created_at, account_kind) VALUES (?, ?, ?, ?, 1, ?, ?)").run(id, tokenHash(token), name.trim(), commissionBps, (/* @__PURE__ */ new Date()).toISOString(), accountKind);
    if (contact) await store.sql.prepare(contact.kind === "email" ? "UPDATE attendants SET email = ? WHERE id = ?" : "UPDATE attendants SET phone = ? WHERE id = ?").run(contact.normalized, id);
    await store.audit(actor, "attendant.created", id, name.trim(), null, { name: name.trim(), accountKind, commissionBps, active: true });
    return { id, token };
  }
  async createAttendant(name, commissionBps, providedToken, actor = systemActor, accountKind = "attendant") {
    if (accountKind !== "attendant" && accountKind !== "partner") invalid("Tipo de conta inv\xE1lido.");
    if (accountKind === "partner") commissionBps = 1e4;
    if (!name.trim() || name.length > 120 || !Number.isInteger(commissionBps) || commissionBps < 0 || commissionBps > 1e4) invalid("Nome e comiss\xE3o s\xE3o obrigat\xF3rios e devem ser v\xE1lidos.");
    const token = providedToken ?? `${accountKind === "partner" ? "par" : "atd"}_${randomBytes(32).toString("base64url")}`;
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(token)) invalid("Token inv\xE1lido.");
    return this.withTransaction(async (store) => this.insertAttendant(store, name, commissionBps, token, actor, accountKind));
  }
  async createPartner(name, providedToken, actor = systemActor) {
    return this.createAttendant(name, 1e4, providedToken, actor, "partner");
  }
  async teamPartner(auth) {
    const row = await this.sql.prepare("SELECT name, partner_fee_rules FROM attendants WHERE id = ? AND active = 1 AND account_kind = 'partner'").get(auth.id);
    if (!row) throw new PortalError(403, "A gest\xE3o da equipe \xE9 exclusiva de parceiros ativos.");
    return { id: auth.id, name: String(row.name), rules: JSON.parse(String(row.partner_fee_rules)) };
  }
  async requireTeamMember(auth, id) {
    const partner = await this.teamPartner(auth);
    const member = await this.sql.prepare(`SELECT 1 FROM partner_team_members m JOIN attendants a ON a.id = m.attendant_id
      WHERE m.partner_id = ? AND m.attendant_id = ? AND a.account_kind = 'attendant'`).get(partner.id, id);
    if (!member) throw new PortalError(404, "Atendente n\xE3o encontrado na sua equipe.");
    return partner;
  }
  async partnerTeamPix(auth, id) {
    return this.sql.transaction(async (db) => {
      const store = new _PortalStore(db);
      await store.requireTeamMember(auth, id);
      const { pixType, pixKey, pixOwner } = await store.profile({ id });
      return pixKey && pixOwner ? { pixType, pixKey, pixOwner, version: payoutDestinationVersion(pixType, pixKey, pixOwner) } : null;
    }, "read");
  }
  async partnerAdminDashboard(auth) {
    return this.sql.transaction(async (db) => {
      const partner = await new _PortalStore(db).teamPartner(auth);
      return readPartnerAdminDashboard(db, partner.id, teamTariffFloor(partner.rules));
    }, "read");
  }
  async partnerAdminReport(auth, start, end, attendantId = "") {
    try {
      validateDateRange(start, end);
    } catch (error) {
      return invalid(error.message);
    }
    return this.sql.transaction(async (db) => {
      const store = new _PortalStore(db);
      const partner = attendantId ? await store.requireTeamMember(auth, attendantId) : await store.teamPartner(auth);
      return readPartnerAdminReport(db, partner.id, start, end, attendantId);
    }, "read");
  }
  async partnerTeamReceipt(auth, id) {
    return this.sql.transaction(async (db) => {
      const partner = await new _PortalStore(db).teamPartner(auth);
      const row = await db.prepare(`SELECT r.mime, r.bytes FROM receipts r JOIN partner_team_members m ON m.attendant_id = r.attendant_id
        JOIN attendants a ON a.id = r.attendant_id WHERE r.id = ? AND m.partner_id = ? AND a.account_kind = 'attendant'`).get(id, partner.id);
      if (!row) throw new PortalError(404, "Comprovante n\xE3o encontrado.");
      return { mime: String(row.mime), bytes: row.bytes };
    }, "read");
  }
  async teamOwner(attendantId) {
    const row = await this.sql.prepare(`SELECT a.id, a.partner_fee_rules FROM partner_team_members m
      JOIN attendants a ON a.id = m.partner_id WHERE m.attendant_id = ? AND a.account_kind = 'partner'`).get(attendantId);
    return row ? { id: String(row.id), rules: JSON.parse(String(row.partner_fee_rules)) } : null;
  }
  async partnerTeam(auth) {
    const partner = await this.teamPartner(auth);
    return this.listPartnerTeamMembers(partner.id, teamTariffFloor(partner.rules).fixedFeeCents);
  }
  async listPartnerTeamMembers(partnerId, fixedFeeCents) {
    const rows2 = await this.sql.prepare(`SELECT ${teamMemberColumns} FROM partner_team_members m
      JOIN attendants a ON a.id = m.attendant_id WHERE m.partner_id = ?
      ORDER BY a.created_at DESC, a.id`).all(partnerId);
    return rows2.map((row) => teamMember(row, fixedFeeCents));
  }
  async partnerTeamView(auth) {
    const partner = await this.teamPartner(auth);
    const minimum = teamTariffFloor(partner.rules);
    const members = await this.listPartnerTeamMembers(partner.id, minimum.fixedFeeCents);
    const rows2 = await this.sql.prepare(`SELECT s.attendant_id AS attendantId, SUM(m.margin_cents) AS amountCents
      FROM partner_team_sales m JOIN sales s ON s.id = m.sale_id
      WHERE m.partner_id = ? AND s.status = 'approved' GROUP BY s.attendant_id`).all(partner.id);
    const margins = new Map(rows2.map((row) => [String(row.attendantId), Number(row.amountCents)]));
    const beehive = teamTariffFloor(partner.rules, void 0, "beehive");
    return {
      minimum,
      ...beehive.feeBps !== minimum.feeBps || beehive.fixedFeeCents !== minimum.fixedFeeCents ? { beehiveMinimum: beehive } : {},
      members: members.map((member) => ({ ...member, marginCents: margins.get(member.id) ?? 0 }))
    };
  }
  async setPartnerTeamMemberRate(auth, id, input) {
    const data = this.adminFields(input);
    return this.withTransaction(async (store) => {
      const partner = await store.teamPartner(auth);
      const row = await store.sql.prepare(`SELECT ${teamMemberColumns} FROM partner_team_members m
        JOIN attendants a ON a.id = m.attendant_id WHERE m.partner_id = ? AND m.attendant_id = ? AND a.account_kind = 'attendant'`).get(partner.id, id);
      if (!row) throw new PortalError(404, "Atendente n\xE3o encontrado na sua equipe.");
      const minimum = teamTariffFloor(partner.rules);
      const change = readTeamAttendantRate(data, minimum, partnerTariffAt(JSON.parse(String(row.partnerFeeRules))).teamPercentage);
      return teamMember(await store.writeAttendantRate(row, change, partner, true), minimum.fixedFeeCents);
    });
  }
  async createPartnerTeamMember(auth, input, requestKey) {
    const data = this.adminFields(input);
    const name = typeof data.name === "string" ? data.name.trim() : "";
    if (!name || name.length > 120) invalid("Informe o nome do atendente com at\xE9 120 caracteres.");
    if (!/^[A-Za-z0-9_-]{12,100}$/.test(requestKey)) invalid("Identificador de cadastro inv\xE1lido. Atualize a p\xE1gina e tente novamente.");
    return this.withTransaction(async (store) => {
      const partner = await store.teamPartner(auth);
      const minimum = teamTariffFloor(partner.rules);
      const previous = await store.sql.prepare(`SELECT m.registered_name, ${teamMemberColumns} FROM partner_team_members m
        JOIN attendants a ON a.id = m.attendant_id WHERE m.partner_id = ? AND m.request_key = ?`).get(partner.id, requestKey);
      if (previous) {
        if (previous.registered_name !== name) throw new PortalError(409, "Este envio j\xE1 foi usado para cadastrar outro atendente.");
        return { member: teamMember(previous, minimum.fixedFeeCents), token: null };
      }
      const { commissionBps = DEFAULT_COMMISSION_BPS, tariff } = readTeamAttendantRate(data, minimum);
      const token = "atd_" + randomBytes(32).toString("base64url");
      const { id } = await store.insertAttendant(store, name, commissionBps, token, partner, "attendant");
      await store.sql.prepare("INSERT INTO partner_team_members (attendant_id, partner_id, request_key, registered_name) VALUES (?, ?, ?, ?)").run(id, partner.id, requestKey, name);
      const row = { id, name, active: 1, commissionBps, partnerFeeRules: "[]" };
      return { member: teamMember(tariff ? await store.writeAttendantRate(row, { tariff }, partner, true) : row, minimum.fixedFeeCents), token };
    });
  }
  async authenticate(token) {
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(token)) throw new PortalError(401, "Atendente n\xE3o encontrado pelo token informado.");
    const row = await this.sql.prepare("SELECT id FROM attendants WHERE token_hash = ? AND active = 1").get(tokenHash(token));
    if (!row) throw new PortalError(401, "Atendente n\xE3o encontrado pelo token informado.");
    return { id: String(row.id) };
  }
  async profile(auth) {
    const row = await this.sql.prepare("SELECT id, name, account_kind, COALESCE(checkout_domain_extension,checkout_domain) AS checkout_domain, COALESCE(gateway_provider_extension,gateway_provider) AS gateway_provider, partner_fee_rules, email, phone, pix_type, pix_key, pix_owner, commission_bps, photo_url, sale_alert_template FROM attendants WHERE id = ?").get(auth.id);
    if (!row) throw new PortalError(401, "Atendente n\xE3o encontrado pelo token informado.");
    return { id: row.id, name: row.name, accountKind: row.account_kind, checkoutDomain: row.checkout_domain ?? defaultCheckoutDomain(row.account_kind), gatewayProvider: row.gateway_provider, partnerFeeRules: JSON.parse(row.partner_fee_rules), email: row.email, phone: row.phone, pixType: row.pix_type, pixKey: row.pix_key, pixOwner: row.pix_owner, commissionBps: row.commission_bps, photoUrl: row.photo_url, saleAlertTemplate: row.sale_alert_template || DEFAULT_SALE_ALERT };
  }
  async checkoutAttendant(id) {
    const row = await this.sql.prepare("SELECT name, account_kind, partner_fee_rules, COALESCE(checkout_domain_extension,checkout_domain) AS checkout_domain, COALESCE(gateway_provider_extension,gateway_provider) AS gateway_provider FROM attendants WHERE id = ? AND active = 1").get(id);
    if (!row) return null;
    const tariff = partnerTariffAt(JSON.parse(String(row.partner_fee_rules)));
    const minAmountCents = tariff.teamPercentage && row.account_kind === "attendant" && await this.teamOwner(id) ? teamPercentageMinimum(tariff.feeBps, tariff.teamPercentage.partnerTariff) : null;
    return {
      name: String(row.name),
      kind: row.account_kind === "partner" ? "partner" : "attendant",
      checkoutDomain: row.checkout_domain === "bravus" || row.checkout_domain === "biotwo" || row.checkout_domain === "raizbruta" || row.checkout_domain === "atlas" ? row.checkout_domain : defaultCheckoutDomain(row.account_kind === "partner" ? "partner" : "attendant"),
      gatewayProvider: isGatewayProviderId(row.gateway_provider) ? row.gateway_provider : null,
      ...minAmountCents != null && { minAmountCents }
    };
  }
  async checkouts() {
    return (await this.sql.prepare("SELECT * FROM checkouts ORDER BY rowid").all()).map((row) => ({ id: String(row.id), name: String(row.name), feeBps: Number(row.fee_bps), fixedFeeCents: Number(row.fixed_fee_cents), minAmountCents: Number(row.min_amount_cents), maxAmountCents: row.max_amount_cents == null ? null : Number(row.max_amount_cents), higherTier: row.tier_above_cents == null ? null : { aboveAmountCents: Number(row.tier_above_cents), feeBps: Number(row.tier_fee_bps), fixedFeeCents: Number(row.tier_fixed_fee_cents) } }));
  }
  async checkoutsFor(auth) {
    const checkouts = await this.checkouts(), exclusive = checkouts.find((checkout) => checkout.id === exclusiveCheckoutId(auth.id));
    return exclusive ? [exclusive] : checkouts.filter((checkout) => !isExclusiveCheckout(checkout.id) && checkout.id !== PARTNER_CHECKOUT.id);
  }
  async sales(auth) {
    return await this.sql.prepare(`SELECT id, date, time, checkout_id AS checkoutId, checkout_name AS checkoutName, amount_cents AS amountCents, fee_cents AS feeCents, attendant_fee_cents AS attendantFeeCents, commission_bps AS commissionBps, commission_mode AS commissionMode, note, receipt_id AS receiptId, created_at AS createdAt, status, review_note AS reviewNote, reviewed_at AS reviewedAt, (SELECT e.created_at FROM audit_events e WHERE e.target_id = s.id AND e.action = 'sale.cancelled' LIMIT 1) AS cancelledAt FROM sales s WHERE attendant_id = ? ORDER BY date DESC, time DESC, created_at DESC`).all(auth.id);
  }
  async costs(auth) {
    return await this.sql.prepare("SELECT date, ads_cents AS adsCents, withdrawal_fee_cents AS withdrawalFeeCents FROM costs WHERE attendant_id = ?").all(auth.id);
  }
  async payouts(auth) {
    return await this.sql.prepare("SELECT id, amount_cents AS amountCents, withdrawal_fee_cents AS withdrawalFeeCents, gateway_fee_cents AS gatewayFeeCents, status, requested_at AS requestedAt, paid_at AS paidAt, note FROM payouts WHERE attendant_id = ? ORDER BY requested_at DESC").all(auth.id);
  }
  async portal(auth, period = "today") {
    const profile = await this.profile(auth), sales = await this.sales(auth), costs = await this.costs(auth), payouts = await this.payouts(auth), today = businessToday();
    const teamMargins = profile.accountKind === "partner" ? await readTeamMarginDays(this.sql, auth.id) : [];
    const checkouts = accountCheckouts(await this.checkoutsFor(auth), profile.accountKind, profile.partnerFeeRules, today), finance = calculateFinance(sales, costs, payouts, period, today, profile.accountKind, teamMargins);
    const partner = profile.accountKind === "partner" || checkouts.some((checkout) => checkout.id === exclusiveCheckoutId(auth.id));
    const ownAds = partner ? (await this.sql.prepare("SELECT date, partner_ads_cents AS adsCents FROM costs WHERE attendant_id = ? AND partner_ads_cents > 0").all(auth.id)).map((row) => ({ date: String(row.date), adsCents: Number(row.adsCents) })) : [];
    return { profile, checkouts, sales: sales.filter((sale) => inPeriod(sale.date, period, today)).slice(0, 100), payouts, finance, ...partner ? { marketing: calculateMarketing(finance, ownAds, period, today) } : {}, today };
  }
  async requirePartner(auth) {
    const profile = await this.profile(auth);
    if (profile.accountKind !== "partner" && !await this.sql.prepare("SELECT id FROM checkouts WHERE id = ?").get(exclusiveCheckoutId(auth.id))) throw new PortalError(403, "O lan\xE7amento de ADS pr\xF3prio est\xE1 dispon\xEDvel apenas no portal do parceiro.");
    return profile;
  }
  async partnerAds(auth, date) {
    await this.requirePartner(auth);
    if (!validDate(date) || date > businessToday()) invalid("Informe uma data v\xE1lida, at\xE9 hoje.");
    const row = await this.sql.prepare("SELECT date, partner_ads_cents AS adsCents FROM costs WHERE attendant_id = ? AND date = ?").get(auth.id, date);
    return { date, adsCents: row ? Number(row.adsCents) : 0 };
  }
  async savePartnerAds(auth, input) {
    const data = this.adminFields(input);
    await this.requirePartner(auth);
    if (Object.keys(data).some((key) => key !== "date" && key !== "ads") || typeof data.date !== "string" || !validDate(data.date) || data.date > businessToday() || typeof data.ads !== "string") invalid("Informe somente a data e o total de ADS pago por voc\xEA.");
    let adsCents;
    try {
      adsCents = /^0+(?:[.,]0{1,2})?$/.test(data.ads.trim()) ? 0 : amountToCents(data.ads);
    } catch (error) {
      return invalid(error.message);
    }
    if (adsCents > 1e8) invalid("O custo de ADS deve ser de at\xE9 R$ 1.000.000,00 por dia.");
    const date = data.date;
    return this.withTransaction(async (store) => {
      const profile = await store.requirePartner(auth), before = await store.partnerAds(auth, date);
      await store.sql.prepare("INSERT INTO costs (attendant_id, date, ads_cents, withdrawal_fee_cents, partner_ads_cents) VALUES (?, ?, 0, 0, ?) ON CONFLICT(attendant_id,date) DO UPDATE SET partner_ads_cents = excluded.partner_ads_cents").run(auth.id, date, adsCents);
      await store.audit({ id: auth.id, name: profile.name }, "partner.ads_updated", auth.id, profile.name, { date, partnerAdsCents: before.adsCents }, { date, partnerAdsCents: adsCents });
      return { date, adsCents };
    });
  }
  async saveProfile(auth, input) {
    let fields2;
    try {
      fields2 = validateProfile(input);
    } catch (error) {
      return invalid(error.message);
    }
    const current = await this.profile(auth);
    await this.sql.prepare("UPDATE attendants SET name = ?, email = ?, phone = ?, pix_type = ?, pix_key = ?, pix_owner = ?, photo_url = ?, sale_alert_template = ? WHERE id = ?").run(fields2.name, fields2.email, fields2.phone, fields2.pixType, fields2.pixKey, fields2.pixOwner, fields2.photoUrl ?? current.photoUrl, fields2.saleAlertTemplate ?? current.saleAlertTemplate, auth.id);
    return await this.profile(auth);
  }
  receiptInput(value) {
    if (!value || typeof value !== "object") return invalid("Anexe uma imagem ou PDF como comprovante de cada venda.");
    const receipt = value;
    if (typeof receipt.name !== "string" || !receipt.name || receipt.name.length > 180 || typeof receipt.base64 !== "string" || receipt.base64.length > Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(receipt.base64)) return invalid("O comprovante deve ser uma imagem ou PDF v\xE1lido de at\xE9 2 MB.");
    const bytes = Buffer.from(receipt.base64, "base64");
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp = bytes.length > 12 && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
    if (!bytes.length || bytes.length > MAX_RECEIPT_BYTES || !(receipt.mime === "image/png" && png || receipt.mime === "image/jpeg" && jpeg || receipt.mime === "image/webp" && webp || receipt.mime === "application/pdf" && isPdfReceipt(bytes))) return invalid("Use um print PNG, JPG ou WEBP, ou um PDF v\xE1lido, de at\xE9 2 MB.");
    return { name: receipt.name, mime: receipt.mime, bytes };
  }
  async insertRecordedSale(sale) {
    const { profile, batchId, date, time, checkout, amountCents, note, receipt, createdAt, approved } = sale;
    let feeCents = sale.feeCents;
    let attendantFeeCents = allocatedSaleFee(feeCents, profile.accountKind);
    const owner = profile.accountKind === "attendant" ? await this.teamOwner(profile.id) : null;
    const confirmed = owner && sale.confirmedAt ? new Date(sale.confirmedAt) : null;
    const tariffDate = confirmed ? businessToday(confirmed) : date;
    let configured = partnerTariffAt(profile.partnerFeeRules, tariffDate, confirmed?.toISOString());
    let percentage = owner ? configured.teamPercentage : void 0;
    if (percentage) {
      const minimum = teamPercentageMinimum(configured.feeBps, percentage.partnerTariff);
      if (minimum == null || amountCents < minimum) {
        configured = partnerTariffAt(profile.partnerFeeRules?.filter((rule) => !rule.teamPercentage), tariffDate, confirmed?.toISOString());
        percentage = void 0;
      }
    }
    const base = owner ? percentage?.partnerTariff ?? teamTariffFloor(owner.rules, tariffDate, sale.provider) : null;
    const teamTariff = percentage ? { feeBps: configured.feeBps, fixedFeeCents: 0 } : base ? effectiveTeamTariff(base, configured.effectiveFrom ? configured.feeBps : void 0) : null;
    let marginCents = 0;
    if (base && teamTariff) {
      feeCents = saleTariffAmount(amountCents, teamTariff);
      marginCents = teamSaleMargin(amountCents, base, teamTariff);
      attendantFeeCents = percentage ? feeCents : allocatedSaleFee(feeCents - marginCents, profile.accountKind) + marginCents;
    }
    const receiptId = randomUUID2(), id = randomUUID2();
    await this.sql.prepare("INSERT INTO receipts VALUES (?, ?, ?, ?, ?)").run(receiptId, profile.id, receipt.name, receipt.mime, receipt.bytes);
    await this.sql.prepare("INSERT INTO sales (id, attendant_id, batch_id, date, time, checkout_id, checkout_name, amount_cents, fee_cents, commission_bps, goal_cents, note, receipt_id, created_at, status, review_note, reviewed_at, commission_mode, attendant_fee_cents, gateway_cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gross-share-less-fees', ?, ?)").run(id, profile.id, batchId, date, time, checkout.id, checkout.name, amountCents, feeCents, profile.commissionBps, 0, note, receiptId, createdAt, approved ? "approved" : "pending", approved ? approvalNote : "", approved ? createdAt : null, attendantFeeCents, profile.accountKind === "partner" ? sale.gatewayCostCents ?? partnerGatewayCost(amountCents, this.gatewayConfig?.active.cost) : null);
    if (owner && base && teamTariff) await this.sql.prepare(`INSERT INTO partner_team_sales
      (sale_id, partner_id, base_fee_bps, base_fixed_fee_cents, team_fee_bps, team_fixed_fee_cents, margin_cents, full_tariff)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, owner.id, base.feeBps, base.fixedFeeCents, teamTariff.feeBps, teamTariff.fixedFeeCents, marginCents, percentage ? 1 : 0);
    return { id, feeCents };
  }
  async recordCheckoutSale(sale, requestedCheckoutId = "") {
    const requestKey = `sites:${sale.orderId}`;
    const payloadHash = createHash("sha256").update(JSON.stringify([sale.accountId, sale.amountCents, sale.provider, sale.date, sale.time])).digest("hex");
    return this.withTransaction(async (store) => {
      const previous = await store.sql.prepare("SELECT b.payload_hash, s.id AS sale_id FROM batches b JOIN sales s ON s.batch_id = b.id WHERE b.request_key = ? AND b.request_key GLOB 'sites:*'").get(requestKey);
      if (previous) {
        if (previous.payload_hash !== payloadHash) throw new PortalError(409, "Este pagamento j\xE1 foi recebido com outros dados.");
        return { processed: true, duplicate: true, saleId: String(previous.sale_id) };
      }
      const legacySales = await store.sql.prepare(`SELECT s.id, s.date, s.time, s.amount_cents AS amountCents, s.fee_cents AS feeCents, s.status, s.review_note AS reviewNote
        FROM batches b JOIN sales s ON s.batch_id = b.id
        WHERE b.attendant_id = ? AND b.request_key = ?`).all(sale.accountId, sale.orderId);
      if (legacySales.length) {
        if (legacySales.length !== 1) throw new PortalError(409, "O pedido j\xE1 est\xE1 associado a mais de uma venda no portal.");
        const existing = legacySales[0];
        if (existing.date !== sale.date || existing.time !== sale.time || Number(existing.amountCents) !== sale.amountCents) {
          throw new PortalError(409, "O pagamento confirmado n\xE3o corresponde aos dados da venda existente.");
        }
        if (existing.status === "rejected") throw new PortalError(409, "A venda existente foi recusada ou cancelada. Revise-a manualmente antes de sincronizar novamente.");
        if (existing.status === "pending") {
          const reviewedAt = (/* @__PURE__ */ new Date()).toISOString();
          const updated = await store.sql.prepare("UPDATE sales SET status = 'approved', review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'").run(approvalNote, reviewedAt, String(existing.id));
          if (!updated.changes) throw new PortalError(409, "A venda foi analisada em outra sess\xE3o. Atualize a lista antes de sincronizar novamente.");
          const owner = await store.sql.prepare("SELECT name FROM attendants WHERE id = ?").get(sale.accountId);
          await store.audit({ id: "checkout-sites", name: "Checkout Lucro Certo Pay" }, "sale.approved", String(existing.id), String(owner?.name ?? ""), { status: "pending", note: String(existing.reviewNote) }, { status: "approved", note: approvalNote, orderId: sale.orderId, provider: sale.provider });
          await store.recordReferralCredit({ ...sale, saleId: String(existing.id), feeCents: Number(existing.feeCents) });
        }
        return { processed: true, duplicate: true, saleId: String(existing.id) };
      }
      const auth = { id: sale.accountId };
      const profile = await store.profile(auth).catch((error) => {
        if (error instanceof PortalError && error.status === 401) throw new PortalError(404, "Conta do pagamento n\xE3o encontrada.");
        throw error;
      });
      const checkouts = accountCheckouts(await store.checkoutsFor(auth), profile.accountKind, profile.partnerFeeRules, sale.date);
      const checkout = profile.accountKind === "partner" || checkouts.length === 1 && isExclusiveCheckout(checkouts[0].id) ? checkouts[0] : requestedCheckoutId ? checkouts.find((item) => item.id === requestedCheckoutId) : checkouts.find((item) => item.id === (sale.provider === "buckpay" ? "buckpay" : "main"));
      if (!checkout) throw new PortalError(503, "Tarifa do checkout indispon\xEDvel.");
      const hasIndividualTariff = Boolean(partnerTariffAt(profile.partnerFeeRules, sale.date).effectiveFrom);
      const feeCents = checkoutTariffFee(sale.amountCents, checkout, sale.provider, hasIndividualTariff);
      const receipt = store.receiptInput(sale.receipt);
      const batchId = randomUUID2(), createdAt = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("INSERT INTO batches VALUES (?, ?, ?, ?)").run(batchId, profile.id, requestKey, payloadHash);
      const recorded = await store.insertRecordedSale({ profile, batchId, date: sale.date, time: sale.time, checkout, amountCents: sale.amountCents, feeCents, note: `Pagamento do checkout ${sale.orderId}.`, receipt, createdAt, approved: true, provider: sale.provider, confirmedAt: sale.confirmedAt, gatewayCostCents: sale.gatewayCostCents ?? partnerGatewayCost(sale.amountCents, store.gatewayConfig?.providers.find((p) => p.id === (sale.provider === "beehive_card" ? "beehive" : sale.provider))?.cost) });
      const saleId = recorded.id;
      const actor = { id: "checkout-sites", name: "Checkout Lucro Certo Pay" };
      await store.audit(actor, "sales.submitted", batchId, profile.name, null, { count: 1, amountCents: sale.amountCents, date: sale.date });
      await store.audit(actor, "sale.approved", saleId, profile.name, null, { status: "approved", note: approvalNote, orderId: sale.orderId, provider: sale.provider });
      await store.recordReferralCredit({ ...sale, saleId, feeCents: recorded.feeCents });
      return { processed: true, duplicate: false, saleId };
    });
  }
  async recordSales(auth, input, requestKey) {
    if (!/^[A-Za-z0-9_-]{12,100}$/.test(requestKey)) invalid("Identificador de envio inv\xE1lido. Atualize a p\xE1gina.");
    if (!input || typeof input !== "object") invalid("Lan\xE7amento inv\xE1lido.");
    const payloadHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const received = await this.sql.prepare("SELECT b.payload_hash, (SELECT COUNT(*) FROM sales s WHERE s.batch_id = b.id) AS count FROM batches b WHERE b.attendant_id = ? AND b.request_key = ?").get(auth.id, requestKey);
    if (received) {
      if (received.payload_hash !== payloadHash) throw new PortalError(409, "Este envio j\xE1 foi registrado com outros dados. Confira o hist\xF3rico e atualize a p\xE1gina antes de lan\xE7ar novas vendas.");
      return { duplicate: true, count: Number(received.count) };
    }
    const batch = input;
    if (typeof batch.date !== "string" || !validDate(batch.date) || batch.date > businessToday()) invalid("Informe uma data v\xE1lida, at\xE9 hoje.");
    if (!Array.isArray(batch.sales) || !batch.sales.length || batch.sales.length > 10) invalid("Envie entre 1 e 10 vendas por vez.");
    const profile = await this.profile(auth), checkouts = accountCheckouts(await this.checkoutsFor(auth), profile.accountKind, profile.partnerFeeRules, batch.date);
    const normalized = batch.sales.map((row) => {
      if (!row || typeof row !== "object" || typeof row.amount !== "string" || typeof row.note !== "string" || row.note.length > 500 || typeof row.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.time)) return invalid("Confira o valor, o hor\xE1rio e a observa\xE7\xE3o de cada venda.");
      const checkout = profile.accountKind === "partner" ? checkouts[0] : checkouts.find((item) => item.id === row.checkoutId);
      if (!checkout) return invalid("Selecione um checkout v\xE1lido para cada venda.");
      let amountCents;
      try {
        amountCents = amountToCents(row.amount);
      } catch (error) {
        return invalid(error.message);
      }
      let feeCents;
      try {
        feeCents = checkoutFee(amountCents, checkout);
      } catch (error) {
        return invalid(error.message);
      }
      return { amountCents, feeCents, checkout, time: row.time, note: row.note.trim(), receipt: this.receiptInput(row.receipt) };
    });
    return this.withTransaction(async (store) => {
      const existing = await store.sql.prepare("SELECT id, payload_hash FROM batches WHERE attendant_id = ? AND request_key = ?").get(auth.id, requestKey);
      if (existing) {
        if (existing.payload_hash !== payloadHash) throw new PortalError(409, "Este envio j\xE1 foi registrado com outros dados. Confira o hist\xF3rico e atualize a p\xE1gina antes de lan\xE7ar novas vendas.");
        return { duplicate: true, count: normalized.length };
      }
      const settlementProfile = profile.accountKind === "partner" ? await store.profile(auth) : profile;
      const partnerCheckout = settlementProfile.accountKind === "partner" ? accountCheckouts(await store.checkoutsFor(auth), "partner", settlementProfile.partnerFeeRules, batch.date)[0] : void 0;
      const batchId = randomUUID2(), createdAt = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("INSERT INTO batches VALUES (?, ?, ?, ?)").run(batchId, auth.id, requestKey, payloadHash);
      for (const row of normalized) {
        const checkout = partnerCheckout ?? row.checkout;
        const feeCents = partnerCheckout ? checkoutFee(row.amountCents, checkout) : row.feeCents;
        await store.insertRecordedSale({ ...row, profile: settlementProfile, batchId, date: batch.date, checkout, feeCents, createdAt });
      }
      await store.audit({ id: auth.id, name: profile.name }, "sales.submitted", batchId, profile.name, null, { count: normalized.length, amountCents: normalized.reduce((sum, row) => sum + row.amountCents, 0), date: batch.date });
      return { duplicate: false, count: normalized.length };
    });
  }
  async receipt(auth, id) {
    const row = await this.sql.prepare("SELECT mime, bytes FROM receipts WHERE id = ? AND attendant_id = ?").get(id, auth.id);
    if (!row) throw new PortalError(404, "Comprovante n\xE3o encontrado.");
    return { mime: String(row.mime), bytes: row.bytes };
  }
  async ranking(auth, period = "last30", start = "", end = "") {
    let range;
    try {
      range = rankingRange(period, businessToday(), start, end);
    } catch (error) {
      return invalid(error.message);
    }
    await this.profile(auth);
    const attendants = await this.sql.prepare("SELECT id, name, photo_url FROM attendants WHERE active = 1").all();
    return (await Promise.all(attendants.map(async (attendant) => {
      const sales = (await this.sales({ id: String(attendant.id) })).filter((sale) => sale.status === "approved" && inRankingRange(sale.date, range));
      return { id: String(attendant.id), name: String(attendant.name), photoUrl: String(attendant.photo_url), grossCents: sales.reduce((sum, sale) => sum + sale.amountCents, 0), count: sales.length, mine: attendant.id === auth.id };
    }))).filter((item) => item.count > 0).sort((a, b) => b.grossCents - a.grossCents || b.count - a.count || a.name.localeCompare(b.name, "pt-BR") || a.id.localeCompare(b.id));
  }
  /** Historical ledger support; attendants cannot create requests through the API. */
  async requestPayout(auth, input) {
    if (!input || typeof input !== "object" || typeof input.amount !== "string") invalid("Informe o valor do repasse.");
    let amountCents;
    try {
      amountCents = amountToCents(input.amount);
    } catch (error) {
      return invalid(error.message);
    }
    return this.withTransaction(async (store) => {
      const profile = await store.profile(auth), portal = await store.portal(auth, "all");
      if (!profile.pixKey || !profile.pixOwner) invalid("Cadastre sua chave PIX e o titular antes de solicitar um repasse.");
      try {
        validatePayoutAmount(amountCents, portal.finance.availableCents, profile.accountKind);
      } catch (error) {
        return invalid(error.message);
      }
      const id = randomUUID2(), requestedAt = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("INSERT INTO payouts (id, attendant_id, amount_cents, status, requested_at, paid_at, note, pix_type, pix_key, pix_owner, withdrawal_fee_cents, gateway_fee_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, auth.id, amountCents, "pending", requestedAt, null, "", profile.pixType, profile.pixKey, profile.pixOwner, 0, 0);
      return { id, amountCents, withdrawalFeeCents: 0, gatewayFeeCents: 0, status: "pending", requestedAt, paidAt: null, note: "" };
    });
  }
  async setCosts(attendantId, date, adsCents, withdrawalFeeCents, actor = systemActor) {
    if (!validDate(date) || ![adsCents, withdrawalFeeCents].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 1e8)) invalid("Custos ou data inv\xE1lidos.");
    return this.withTransaction(async (store) => {
      const attendant = await store.sql.prepare("SELECT name FROM attendants WHERE id = ?").get(attendantId);
      if (!attendant) throw new PortalError(404, "Atendente n\xE3o encontrado.");
      const before = await store.adminCosts(attendantId, date);
      await store.sql.prepare("INSERT INTO costs (attendant_id, date, ads_cents, withdrawal_fee_cents) VALUES (?, ?, ?, ?) ON CONFLICT(attendant_id,date) DO UPDATE SET ads_cents=excluded.ads_cents, withdrawal_fee_cents=excluded.withdrawal_fee_cents").run(attendantId, date, adsCents, withdrawalFeeCents);
      await store.audit(actor, "costs.updated", attendantId, String(attendant.name), { date, adsCents: before.adsCents, withdrawalFeeCents: before.withdrawalFeeCents }, { date, adsCents, withdrawalFeeCents });
    });
  }
  async markPayout(id, status, note, actor = systemActor) {
    if (!["paid", "cancelled"].includes(status) || note.length > 500) invalid("Status ou observa\xE7\xE3o inv\xE1lidos.");
    return this.withTransaction(async (store) => {
      const before = await store.sql.prepare("SELECT p.status, p.amount_cents, p.withdrawal_fee_cents, p.gateway_fee_cents, p.note, a.name, a.account_kind FROM payouts p JOIN attendants a ON a.id = p.attendant_id WHERE p.id = ?").get(id);
      const fees = withdrawalFees(before?.account_kind);
      if (status === "paid") {
        const pending = await store.sql.prepare("SELECT amount_cents, attendant_id FROM payouts WHERE id = ? AND status = 'pending'").get(id);
        if (pending && Number(pending.amount_cents) <= fees.withdrawalFeeCents) invalid(`O repasse precisa ser maior que a sua parte da taxa de ${ATTENDANT_WITHDRAWAL_FEE_CENTS / 100} reais. Cancele o pedido e solicite um valor maior.`);
        if (pending && (await store.portal({ id: String(pending.attendant_id) }, "all")).finance.availableCents < 0) invalid("Saldo insuficiente ap\xF3s altera\xE7\xF5es nas vendas ou nos custos. Confira o saldo e cancele os pedidos de repasse sem cobertura antes de confirmar pagamentos.");
      }
      const result = await store.sql.prepare("UPDATE payouts SET status = ?, paid_at = ?, note = ?, withdrawal_fee_cents = ?, gateway_fee_cents = ? WHERE id = ? AND status = 'pending'").run(status, status === "paid" ? (/* @__PURE__ */ new Date()).toISOString() : null, note, status === "paid" ? fees.withdrawalFeeCents : 0, status === "paid" ? fees.gatewayFeeCents : 0, id);
      if (!result.changes) invalid("Repasse pendente n\xE3o encontrado.");
      await store.audit(actor, status === "paid" ? "payout.paid" : "payout.cancelled", id, String(before.name), { status: String(before.status), amountCents: Number(before.amount_cents), withdrawalFeeCents: Number(before.withdrawal_fee_cents), gatewayFeeCents: Number(before.gateway_fee_cents), note: String(before.note) }, { status, amountCents: Number(before.amount_cents), withdrawalFeeCents: status === "paid" ? fees.withdrawalFeeCents : 0, gatewayFeeCents: status === "paid" ? fees.gatewayFeeCents : 0, note });
    });
  }
  async recordManualPayout(input, requestKey, actor = systemActor, team) {
    const data = this.adminFields(input);
    if (typeof data.attendantId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(data.attendantId) || typeof data.amount !== "string" || typeof data.note !== "string" || !data.note.trim() || data.note.length > 500) invalid("Informe atendente, valor e observa\xE7\xE3o do pagamento.");
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(requestKey)) invalid("Identificador do pagamento inv\xE1lido. Atualize a p\xE1gina e tente novamente.");
    const destinationVersion = data.destinationVersion;
    if (team && (typeof destinationVersion !== "string" || !/^[a-f0-9]{64}$/.test(destinationVersion))) invalid("Consulte os dados PIX antes de dar baixa.");
    let amountCents;
    try {
      amountCents = amountToCents(data.amount);
    } catch (error) {
      return invalid(error.message);
    }
    const attendantId = data.attendantId, note = data.note.trim();
    const operation = team ? "bravus-team-payout-v1\0" + team.id + "\0" + requestKey : "bravus-manual-payout-v1\0" + requestKey;
    const id = (team ? "manual_team_" : "manual_") + createHash("sha256").update(operation).digest("hex");
    return this.withTransaction(async (store) => {
      const author = team ? await store.requireTeamMember(team, attendantId) : actor;
      const existing = await store.sql.prepare("SELECT attendant_id, amount_cents, note, status, pix_type, pix_key, pix_owner FROM payouts WHERE id = ?").get(id);
      if (existing) {
        const sameDestination = !team || destinationVersion === payoutDestinationVersion(String(existing.pix_type), String(existing.pix_key), String(existing.pix_owner));
        if (existing.attendant_id !== attendantId || Number(existing.amount_cents) !== amountCents || existing.note !== note || existing.status !== "paid" || !sameDestination) throw new PortalError(409, "Este pagamento j\xE1 foi registrado com outros dados. Confira o hist\xF3rico antes de registrar outro.");
        return { id, duplicate: true };
      }
      if (!team && !await store.sql.prepare("SELECT id FROM attendants WHERE id = ?").get(attendantId)) throw new PortalError(404, "Atendente n\xE3o encontrado.");
      const portal = await store.portal({ id: attendantId }, "all"), profile = portal.profile;
      if (team && destinationVersion !== payoutDestinationVersion(profile.pixType, profile.pixKey, profile.pixOwner)) {
        throw new PortalError(409, "Os dados PIX mudaram. Se voc\xEA j\xE1 pagou, pe\xE7a \xE0 administra\xE7\xE3o da Omega para conferir o comprovante antes de dar baixa.");
      }
      if (!profile.pixKey || !profile.pixOwner) invalid("O atendente precisa cadastrar sua chave PIX e o titular antes de registrar o pagamento.");
      const fees = team ? { withdrawalFeeCents: 0, gatewayFeeCents: 0 } : withdrawalFees(profile.accountKind);
      try {
        validatePayoutAmount(amountCents, portal.finance.availableCents, profile.accountKind, fees.withdrawalFeeCents);
      } catch (error) {
        return invalid(error.message);
      }
      const paidAt = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("INSERT INTO payouts (id, attendant_id, amount_cents, status, requested_at, paid_at, note, pix_type, pix_key, pix_owner, withdrawal_fee_cents, gateway_fee_cents) VALUES (?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)").run(id, attendantId, amountCents, paidAt, paidAt, note, profile.pixType, profile.pixKey, profile.pixOwner, fees.withdrawalFeeCents, fees.gatewayFeeCents);
      await store.audit(author, "payout.paid", id, profile.name, null, { status: "paid", amountCents, pixNetCents: amountCents - fees.withdrawalFeeCents, withdrawalFeeCents: fees.withdrawalFeeCents, gatewayFeeCents: fees.gatewayFeeCents, note });
      return { id, duplicate: false };
    });
  }
  // ---- Sistema de Indicação BRAVUS (F2 — escopo §3-§4) ----
  async referralPilotEnabledValue(store) {
    const row = await store.sql.prepare("SELECT value FROM referral_settings WHERE key = 'pilot_enabled'").get();
    return row ? row.value === "1" : false;
  }
  async referralPilotState() {
    const enabled = await this.referralPilotEnabledValue(this);
    const slots = await this.referralSettingValue("slots_per_referrer");
    const slotsParsed = slots == null ? NaN : Number(slots);
    const accounts = (await this.sql.prepare("SELECT p.account_id, a.name, p.enabled, p.valid_from, p.valid_to FROM referral_pilot_accounts p JOIN attendants a ON a.id = p.account_id ORDER BY a.name").all()).map((row) => ({ accountId: String(row.account_id), name: String(row.name), enabled: row.enabled === 1, validFrom: row.valid_from == null ? null : String(row.valid_from), validTo: row.valid_to == null ? null : String(row.valid_to) }));
    return { enabled, accounts, slotsPerReferrer: Number.isSafeInteger(slotsParsed) && slotsParsed >= 0 ? slotsParsed : 0 };
  }
  async setReferralPilot(input, actor = systemActor) {
    const data = this.adminFields(input);
    const pilotEnabled = typeof data.enabled === "boolean" ? data.enabled : invalid("Informe o estado do piloto: ligado ou desligado.");
    if (data.accounts != null && !Array.isArray(data.accounts)) invalid("Lista de contas do piloto inv\xE1lida.");
    const accounts = data.accounts ?? [];
    const before = await this.referralPilotState();
    return this.withTransaction(async (store) => {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES ('pilot_enabled', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(pilotEnabled ? "1" : "0", now, actor.name);
      for (const item of accounts) {
        if (!item || typeof item !== "object") invalid("Conta do piloto inv\xE1lida.");
        const accountId = String(item.accountId ?? "");
        const enabledValue = item.enabled;
        if (enabledValue !== true && enabledValue !== false) invalid("Informe ligado ou desligado para cada conta do piloto.");
        if (!accountId || !await store.sql.prepare("SELECT id FROM attendants WHERE id = ?").get(accountId)) throw new PortalError(404, "Conta do piloto n\xE3o encontrada.");
        const rawFrom = item.validFrom;
        const rawTo = item.validTo;
        const validFrom = rawFrom == null || rawFrom === "" ? null : typeof rawFrom === "string" && validDate(rawFrom) ? rawFrom : invalid("Data inicial do piloto inv\xE1lida. Use o formato AAAA-MM-DD.");
        const validTo = rawTo == null || rawTo === "" ? null : typeof rawTo === "string" && validDate(rawTo) ? rawTo : invalid("Data final do piloto inv\xE1lida. Use o formato AAAA-MM-DD.");
        if (validFrom != null && validTo != null && validFrom > validTo) invalid("A janela do piloto precisa come\xE7ar antes do fim.");
        await store.sql.prepare("INSERT INTO referral_pilot_accounts (account_id, enabled, valid_from, valid_to, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET enabled = excluded.enabled, valid_from = excluded.valid_from, valid_to = excluded.valid_to, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(accountId, enabledValue ? 1 : 0, validFrom, validTo, now, actor.name);
      }
      let slotsPerReferrer = null;
      if (data.slotsPerReferrer !== void 0) {
        const value = Number(data.slotsPerReferrer);
        if (!Number.isSafeInteger(value) || value < 0 || value > 1e4) invalid("O limite de vagas por indicador deve ser um n\xFAmero inteiro entre 0 e 10000.");
        slotsPerReferrer = value;
      }
      if (slotsPerReferrer != null) await store.sql.prepare("INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES ('slots_per_referrer', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(String(slotsPerReferrer), now, actor.name);
      await store.audit(actor, "referral.pilot_updated", "pilot", "Piloto de indica\xE7\xE3o", { enabled: before.enabled, accounts: before.accounts.length, slotsPerReferrer: before.slotsPerReferrer }, { enabled: pilotEnabled, accounts: accounts.length, slotsPerReferrer: slotsPerReferrer ?? before.slotsPerReferrer });
      return store.referralPilotState();
    });
  }
  /** Janela do piloto por conta (F5): sem datas a conta vale sempre; com datas, o dia civil de São Paulo deve estar dentro. */
  referralWindowOpen(pilot, accountId, day) {
    const account = pilot.accounts.find((item) => item.accountId === accountId);
    if (!account || !account.enabled) return false;
    if (account.validFrom != null && day < account.validFrom) return false;
    if (account.validTo != null && day > account.validTo) return false;
    return true;
  }
  async createReferralInvite(auth) {
    const profile = await this.profile(auth);
    if ((await this.referralPayoutSettings()).paused) throw new PortalError(403, "O piloto de indica\xE7\xE3o est\xE1 pausado. A administra\xE7\xE3o precisa retom\xE1-lo para criar convites.");
    const pilot = await this.referralPilotState();
    if (!pilot.enabled) throw new PortalError(403, "O piloto de indica\xE7\xE3o est\xE1 desligado. A administra\xE7\xE3o precisa lig\xE1-lo para criar convites.");
    if (!pilot.accounts.some((item) => item.accountId === auth.id && item.enabled)) throw new PortalError(403, "Esta conta ainda n\xE3o est\xE1 habilitada no piloto de indica\xE7\xE3o.");
    if (!this.referralWindowOpen(pilot, auth.id, saoPauloCivilDay((/* @__PURE__ */ new Date()).toISOString()))) throw new PortalError(403, "A janela do piloto desta conta est\xE1 fechada hoje. A administra\xE7\xE3o precisa reabrir as datas do piloto.");
    const token = randomBytes(32).toString("base64url");
    const createdAt = /* @__PURE__ */ new Date();
    const expiresAt = new Date(createdAt.getTime() + REFERRAL_INVITE_TTL_DAYS * 864e5).toISOString();
    const id = randomUUID2();
    const actor = { id: auth.id, name: profile.name };
    await this.withTransaction(async (store) => {
      await store.sql.prepare("INSERT INTO referral_invites (id, token_hash, referrer_id, created_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(id, tokenHash(token), auth.id, createdAt.toISOString(), expiresAt, profile.name);
      await store.audit(actor, "referral.invite_created", id, profile.name, null, { referrerId: auth.id, expiresAt });
    });
    return { id, token, expiresAt };
  }
  async referralInviteViews(where, params) {
    const rows2 = await this.sql.prepare(`SELECT i.id, i.referrer_id, a.name AS referrer_name, i.created_at, i.expires_at, i.revoked_at, i.consumed_application_id,
      ap.submitted_at AS consumed_at, ap.id AS application_id, ap.state AS application_state, ap.candidate_name
      FROM referral_invites i JOIN attendants a ON a.id = i.referrer_id
      LEFT JOIN referral_applications ap ON ap.invite_id = i.id ${where} ORDER BY i.created_at DESC`).all(...params);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    return rows2.map((row) => {
      const consumed = row.consumed_application_id != null;
      const revoked = row.revoked_at != null;
      const expired = !consumed && !revoked && String(row.expires_at) < now;
      const state = revoked ? "revoked" : consumed ? "used" : expired ? "expired" : "active";
      return { id: String(row.id), referrerId: String(row.referrer_id), referrerName: String(row.referrer_name), createdAt: String(row.created_at), expiresAt: String(row.expires_at), revokedAt: row.revoked_at == null ? null : String(row.revoked_at), consumedAt: consumed && row.consumed_at != null ? String(row.consumed_at) : null, state, applicationId: row.application_id == null ? null : String(row.application_id), applicationState: row.application_state == null ? null : row.application_state, candidateName: row.candidate_name == null ? null : String(row.candidate_name) };
    });
  }
  async listReferralInvites(auth) {
    return this.referralInviteViews("WHERE i.referrer_id = ?", [auth.id]);
  }
  async revokeReferralInvite(auth, id) {
    const profile = await this.profile(auth);
    return this.withTransaction(async (store) => {
      const row = await store.sql.prepare("SELECT id, referrer_id, revoked_at, consumed_application_id FROM referral_invites WHERE id = ?").get(id);
      if (!row || String(row.referrer_id) !== auth.id) throw new PortalError(404, "Convite n\xE3o encontrado.");
      if (row.revoked_at != null) return { revoked: true };
      if (row.consumed_application_id != null) throw new PortalError(409, "O convite j\xE1 foi usado por uma solicita\xE7\xE3o e n\xE3o pode ser revogado.");
      const revokedAt = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("UPDATE referral_invites SET revoked_at = ? WHERE id = ?").run(revokedAt, id);
      await store.audit({ id: auth.id, name: profile.name }, "referral.invite_revoked", id, profile.name, { revokedAt: null }, { revokedAt });
      return { revoked: true };
    });
  }
  /** Public validation: format, size, validity and single submission (escopo §3). */
  async referralInviteByToken(token) {
    const invalidView = { state: "invalid", referrerName: null, expiresAt: null, applicationState: null, candidateName: null, pilotEnabled: false };
    if (!new RegExp(`^[A-Za-z0-9_-]{${REFERRAL_INVITE_TOKEN_LENGTH}}$`).test(token)) return invalidView;
    const row = await this.sql.prepare(`SELECT i.referrer_id, a.name AS referrer_name, i.expires_at, i.revoked_at, i.consumed_application_id,
      ap.state AS application_state, ap.candidate_name
      FROM referral_invites i JOIN attendants a ON a.id = i.referrer_id
      LEFT JOIN referral_applications ap ON ap.invite_id = i.id WHERE i.token_hash = ?`).get(tokenHash(token));
    if (!row) return invalidView;
    const pilotEnabled = await this.referralPilotEnabledValue(this);
    const base = { referrerName: String(row.referrer_name), expiresAt: String(row.expires_at), applicationState: row.application_state == null ? null : row.application_state, candidateName: row.candidate_name == null ? null : String(row.candidate_name), pilotEnabled };
    if (row.revoked_at != null) return { ...base, state: "revoked" };
    if (row.consumed_application_id != null) return { ...base, state: "used" };
    if (String(row.expires_at) < (/* @__PURE__ */ new Date()).toISOString()) return { ...base, state: "expired" };
    return { ...base, state: "active" };
  }
  async submitReferralApplication(token, input) {
    const data = this.adminFields(input);
    if (!new RegExp(`^[A-Za-z0-9_-]{${REFERRAL_INVITE_TOKEN_LENGTH}}$`).test(token)) invalid("Convite de indica\xE7\xE3o inv\xE1lido.");
    if (typeof data.name !== "string" || !data.name.trim() || data.name.trim().length > 120) invalid("Informe o nome completo do candidato.");
    if (typeof data.contact !== "string") invalid("Informe o contato do candidato.");
    const contactRaw = data.contact;
    const contact = normalizeReferralContact(contactRaw) ?? invalid("Contato inv\xE1lido: informe um e-mail ou um telefone com 8 a 15 d\xEDgitos.");
    if (data.policyAccepted !== true) invalid("Confirme o aceite das condi\xE7\xF5es de uso e de repasse.");
    const contactKind = contact.kind, contactNormalized = contact.normalized;
    const candidateName = data.name.trim();
    return this.withTransaction(async (store) => {
      const row = await store.sql.prepare(`SELECT i.id, i.referrer_id, i.expires_at, i.revoked_at, i.consumed_application_id, a.name AS referrer_name, a.email, a.phone
        FROM referral_invites i JOIN attendants a ON a.id = i.referrer_id WHERE i.token_hash = ?`).get(tokenHash(token));
      if (!row) throw new PortalError(404, "Convite de indica\xE7\xE3o n\xE3o encontrado.");
      if (row.revoked_at != null) throw new PortalError(409, "Este convite foi revogado. Pe\xE7a um novo convite ao indicador.");
      if (row.consumed_application_id != null) throw new PortalError(409, "Este convite j\xE1 foi usado. Em novo cadastro, use um novo convite.");
      if (String(row.expires_at) < (/* @__PURE__ */ new Date()).toISOString()) throw new PortalError(410, "Este convite venceu. Pe\xE7a um novo convite ao indicador.");
      const referrerContact = [String(row.email ?? ""), String(row.phone ?? "")].map((value) => normalizeReferralContact(value)).find(Boolean);
      if (referrerContact && referrerContact.normalized === contactNormalized) throw new PortalError(409, "Autoindica\xE7\xE3o n\xE3o permitida: este contato j\xE1 pertence ao indicador.");
      const id = randomUUID2();
      await store.sql.prepare(`INSERT INTO referral_applications (id, invite_id, candidate_name, contact_raw, contact_normalized, contact_kind, policy_accepted, state, submitted_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, 'pending', ?)`).run(id, String(row.id), candidateName, contactRaw, contactNormalized, contactKind, (/* @__PURE__ */ new Date()).toISOString());
      await store.sql.prepare("UPDATE referral_invites SET consumed_application_id = ? WHERE id = ?").run(id, String(row.id));
      await store.audit({ id: "public", name: candidateName }, "referral.application_submitted", id, String(row.referrer_name), null, { candidateName, contactKind, referrerId: String(row.referrer_id) });
      return { applicationId: id, state: "pending" };
    });
  }
  /** Atomic approval: revalidates application, invite, referrer and pilot, then creates
   *  the account, consumes the invite and fixes the link (escopo §3.4). A second approval
   *  returns the registered result instead of duplicating anything. */
  async approveReferralApplication(id, input, actor) {
    const data = this.adminFields(input ?? {});
    const accountKind = data.accountKind === void 0 || data.accountKind === "attendant" ? "attendant" : data.accountKind === "partner" ? "partner" : invalid("Tipo de conta inv\xE1lido.");
    let commissionBps = DEFAULT_COMMISSION_BPS;
    if (accountKind === "partner") commissionBps = 1e4;
    else if (data.commission !== void 0) {
      try {
        commissionBps = percentageToBps(String(data.commission));
      } catch (error) {
        return invalid(error.message);
      }
    }
    return this.withTransaction(async (store) => {
      const application = await store.sql.prepare("SELECT * FROM referral_applications WHERE id = ?").get(id);
      if (!application) throw new PortalError(404, "Solicita\xE7\xE3o n\xE3o encontrada.");
      if (application.state === "approved") {
        const referral = await store.sql.prepare("SELECT id, invitee_id FROM referrals WHERE application_id = ?").get(id);
        const invitee = referral ? await store.sql.prepare("SELECT name, account_kind FROM attendants WHERE id = ?").get(String(referral.invitee_id)) : null;
        return { accountId: String(referral ? referral.invitee_id : application.account_id), accountName: String(invitee?.name ?? application.candidate_name), accountKind: String(invitee?.account_kind ?? accountKind), token: null, referralId: String(referral?.id ?? ""), duplicate: true };
      }
      if (application.state !== "pending") throw new PortalError(409, "Solicita\xE7\xE3o j\xE1 recusada. Em novo cadastro, use um novo convite.");
      const invite = await store.sql.prepare("SELECT * FROM referral_invites WHERE id = ?").get(String(application.invite_id));
      if (!invite || invite.revoked_at != null || String(invite.consumed_application_id) !== id) throw new PortalError(409, "Convite inv\xE1lido para esta solicita\xE7\xE3o.");
      if (String(invite.expires_at) < (/* @__PURE__ */ new Date()).toISOString()) throw new PortalError(410, "O convite venceu antes da aprova\xE7\xE3o.");
      const referrer = await store.sql.prepare("SELECT id, name, active FROM attendants WHERE id = ?").get(String(invite.referrer_id));
      if (!referrer || referrer.active !== 1) throw new PortalError(409, "O indicador est\xE1 inativo. Reative a conta ou recuse a solicita\xE7\xE3o.");
      const pilot = await store.referralPilotState();
      if (!pilot.enabled) throw new PortalError(403, "O piloto de indica\xE7\xE3o est\xE1 desligado.");
      if (!pilot.accounts.some((item) => item.accountId === String(referrer.id) && item.enabled)) throw new PortalError(403, "O indicador n\xE3o est\xE1 habilitado no piloto.");
      if (!store.referralWindowOpen(pilot, String(referrer.id), saoPauloCivilDay((/* @__PURE__ */ new Date()).toISOString()))) throw new PortalError(403, "O indicador est\xE1 fora da janela do piloto de indica\xE7\xE3o. Reabra as datas do piloto para aprovar.");
      if (pilot.slotsPerReferrer > 0) {
        const used = await store.sql.prepare("SELECT COUNT(*) AS total FROM referrals WHERE referrer_id = ?").get(String(referrer.id));
        if (Number(used?.total ?? 0) >= pilot.slotsPerReferrer) throw new PortalError(409, `Vagas de indica\xE7\xE3o esgotadas para este indicador: limite de ${pilot.slotsPerReferrer}.`);
      }
      let ancestorId = String(referrer.id);
      const seen = /* @__PURE__ */ new Set();
      let cycle = false;
      while (ancestorId) {
        if (seen.has(ancestorId)) {
          cycle = true;
          break;
        }
        seen.add(ancestorId);
        const parent = await store.sql.prepare("SELECT referrer_id FROM referrals WHERE invitee_id = ?").get(ancestorId);
        ancestorId = parent ? String(parent.referrer_id) : null;
      }
      if (cycle) throw new PortalError(409, "Ciclo de indica\xE7\xE3o detectado na cadeia do indicador.");
      const contactKind = String(application.contact_kind) === "phone" ? "phone" : "email";
      const contactNormalized = String(application.contact_normalized);
      const duplicate = await store.sql.prepare(`SELECT a.id, a.name FROM attendants a WHERE a.id <> ? AND ((? = 'email' AND a.email <> '' AND LOWER(a.email) = ?) OR (? = 'phone' AND a.phone <> '' AND a.phone = ?))`).get(String(referrer.id), contactKind, contactNormalized, contactKind, contactNormalized);
      if (duplicate) throw new PortalError(409, "Contato j\xE1 cadastrado: " + String(duplicate.name) + ". Resolva a duplicidade antes de aprovar.");
      const otherPending = await store.sql.prepare("SELECT ap.id FROM referral_applications ap WHERE ap.id <> ? AND ap.state = 'pending' AND ap.contact_normalized = ?").get(id, contactNormalized);
      if (otherPending) throw new PortalError(409, "Outra solicita\xE7\xE3o pendente usa o mesmo contato. Resolva a duplicidade antes de aprovar.");
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const created = await store.insertAttendant(store, String(application.candidate_name), commissionBps, `${accountKind === "partner" ? "par" : "atd"}_${randomBytes(32).toString("base64url")}`, actor, accountKind, { kind: contactKind, normalized: contactNormalized });
      await store.sql.prepare("UPDATE referral_applications SET state = ?, decided_at = ?, decided_by = ?, decided_by_name = ?, reason = ?, account_id = ? WHERE id = ?").run("approved", now, actor.id, actor.name, "", created.id, id);
      const referralId = randomUUID2();
      await store.sql.prepare("INSERT INTO referrals (id, referrer_id, invitee_id, invite_id, application_id, activated_at, activated_by, activated_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(referralId, String(referrer.id), created.id, String(invite.id), id, now, actor.id, actor.name);
      await store.audit(actor, "referral.approved", id, String(application.candidate_name), { state: "pending" }, { state: "approved", accountId: created.id, referrerId: String(referrer.id), accountKind, commissionBps });
      return { accountId: created.id, accountName: String(application.candidate_name), accountKind, token: created.token, referralId, duplicate: false };
    });
  }
  async rejectReferralApplication(id, input, actor) {
    const data = this.adminFields(input);
    const reason = typeof data.reason === "string" ? data.reason.trim().slice(0, 500) : "";
    if (!reason) invalid("Informe o motivo da recusa.");
    return this.withTransaction(async (store) => {
      const application = await store.sql.prepare("SELECT id, state, candidate_name FROM referral_applications WHERE id = ?").get(id);
      if (!application) throw new PortalError(404, "Solicita\xE7\xE3o n\xE3o encontrada.");
      if (application.state === "rejected") return { rejected: true };
      if (application.state !== "pending") throw new PortalError(409, "Solicita\xE7\xE3o j\xE1 aprovada.");
      await store.sql.prepare("UPDATE referral_applications SET state = ?, decided_at = ?, decided_by = ?, decided_by_name = ?, reason = ? WHERE id = ?").run("rejected", (/* @__PURE__ */ new Date()).toISOString(), actor.id, actor.name, reason, id);
      await store.audit(actor, "referral.rejected", id, String(application.candidate_name), { state: "pending" }, { state: "rejected", reason });
      return { rejected: true };
    });
  }
  async referralApplications() {
    const rows2 = await this.sql.prepare(`SELECT ap.id, ap.invite_id, i.referrer_id, a.name AS referrer_name, ap.candidate_name, ap.contact_raw, ap.contact_kind,
      ap.policy_accepted, ap.state, ap.submitted_at, ap.decided_at, ap.decided_by_name, ap.reason, ap.account_id
      FROM referral_applications ap JOIN referral_invites i ON i.id = ap.invite_id JOIN attendants a ON a.id = i.referrer_id
      ORDER BY ap.submitted_at DESC`).all();
    return rows2.map((row) => ({ id: String(row.id), inviteId: String(row.invite_id), referrerId: String(row.referrer_id), referrerName: String(row.referrer_name), candidateName: String(row.candidate_name), contact: String(row.contact_raw), contactKind: row.contact_kind === "phone" ? "phone" : "email", policyAccepted: row.policy_accepted === 1, state: row.state, submittedAt: String(row.submitted_at), decidedAt: row.decided_at == null ? null : String(row.decided_at), decidedByName: row.decided_by_name == null ? null : String(row.decided_by_name), reason: String(row.reason ?? ""), accountId: row.account_id == null ? null : String(row.account_id) }));
  }
  async referralGridRows(where, params) {
    const rows2 = await this.sql.prepare(`SELECT r.referrer_id, ra.name AS referrer_name, r.invitee_id, ri.name AS invitee_name, ri.active, r.activated_at
      FROM referrals r JOIN attendants ra ON ra.id = r.referrer_id JOIN attendants ri ON ri.id = r.invitee_id
      ${where} ORDER BY r.activated_at DESC`).all(...params);
    return rows2.map((row) => ({ referrerId: String(row.referrer_id), referrerName: String(row.referrer_name), inviteeId: String(row.invitee_id), inviteeName: String(row.invitee_name), inviteeActive: row.active === 1, activatedAt: String(row.activated_at) }));
  }
  async referralAdminView(query) {
    const search = (query.get("q") ?? "").trim();
    const like = search ? `%${search.toLowerCase()}%` : "";
    const [pilot, applications, grid, invites, ruleState, payouts, settings, costCap, reconciliation, beneficiaryBalances] = await Promise.all([
      this.referralPilotState(),
      this.referralApplications(),
      search ? this.referralGridRows("WHERE LOWER(ra.name) LIKE ? OR LOWER(ri.name) LIKE ?", [like, like]) : this.referralGridRows("", []),
      this.referralInviteViews("", []),
      this.referralRuleState(),
      this.referralPayoutViews("", []),
      this.referralPayoutSettings(),
      this.referralCostSettings(),
      this.referralReconciliation(),
      this.referralBeneficiaryBalances()
    ]);
    return { pilot, applications, grid, invites, ruleState, payouts, settings, costCap, reconciliation, beneficiaryBalances };
  }
  async myReferrals(auth) {
    const pilot = await this.referralPilotState();
    const ruleState = await this.referralRuleState();
    const [invites, referrals, earnings, payouts, balances] = await Promise.all([
      this.listReferralInvites(auth),
      this.referralGridRows("WHERE r.referrer_id = ?", [auth.id]),
      this.referralEarnings("WHERE c.beneficiary_id = ?", [auth.id]),
      this.referralPayoutViews("WHERE p.beneficiary_id = ?", [auth.id]),
      this.referralBalances(auth.id)
    ]);
    const balanceCents = earnings.filter((item) => item.status === "credited").reduce((sum, item) => sum + item.amountCents, 0);
    return { pilotEnabled: pilot.enabled && pilot.accounts.some((item) => item.accountId === auth.id && item.enabled), invites, referrals, earnings, payouts, balances, balanceCents, currentRateBps: ruleState.currentRateBps, costFundedBy: (await this.referralCostSettings()).fundedBy };
  }
  async referralEarnings(where, params) {
    const rows2 = await this.sql.prepare(`SELECT c.id, c.sale_id, c.order_id, c.invitee_id, ri.name AS invitee_name, c.kind, c.amount_cents, c.base_cents, c.rate_bps, c.status, c.confirmed_at, c.created_at, c.note
      FROM referral_commissions c LEFT JOIN attendants ri ON ri.id = c.invitee_id ${where} ORDER BY c.created_at DESC, c.id DESC`).all(...params);
    return rows2.map((row) => ({ id: String(row.id), saleId: row.sale_id == null ? null : String(row.sale_id), orderId: row.order_id == null ? null : String(row.order_id), inviteeId: row.invitee_id == null ? null : String(row.invitee_id), inviteeName: row.invitee_name == null ? null : String(row.invitee_name), kind: row.kind, amountCents: Number(row.amount_cents), baseCents: row.base_cents == null ? null : Number(row.base_cents), rateBps: row.rate_bps == null ? null : Number(row.rate_bps), status: row.status, confirmedAt: row.confirmed_at == null ? null : String(row.confirmed_at), createdAt: String(row.created_at), note: String(row.note ?? "") }));
  }
  /** Regra vigente no dia civil (America/Sao_Paulo) do instante de confirmação (escopo §5). */
  async referralRuleAt(confirmedAt) {
    const row = await this.sql.prepare(`SELECT ${referralRuleColumns} FROM referral_rules WHERE valid_from <= ? ORDER BY valid_from DESC, created_at DESC LIMIT 1`).get(saoPauloCivilDay(confirmedAt));
    return row ? referralRuleFromRow(row) : null;
  }
  async referralRuleState() {
    const rows2 = await this.sql.prepare(`SELECT ${referralRuleColumns} FROM referral_rules ORDER BY valid_from DESC, created_at DESC`).all();
    const rules = rows2.map(referralRuleFromRow);
    const today = businessToday();
    const current = rules.find((rule) => rule.validFrom <= today) ?? null;
    return { rules, currentRateBps: current ? current.rateBps : null };
  }
  /** Publica uma nova versão da taxa global. Versões publicadas são imutáveis (escopo §4). */
  async publishReferralRule(input, actor = systemActor) {
    const data = this.adminFields(input);
    if (typeof data.rate !== "string") invalid("Informe o percentual da taxa de indica\xE7\xE3o, por exemplo 5.");
    let rateBps;
    try {
      rateBps = percentageToBps(data.rate);
    } catch (error) {
      return invalid(error.message);
    }
    if (rateBps < 0 || rateBps > 1e4) invalid("A taxa de indica\xE7\xE3o deve estar entre 0% e 100%.");
    const validFrom = typeof data.validFrom === "string" && validDate(data.validFrom) ? data.validFrom : businessToday();
    const calculationBase = data.calculationBase ?? "paid";
    if (calculationBase !== "paid" && calculationBase !== "after_checkout_fee") invalid("Base de c\xE1lculo da indica\xE7\xE3o inv\xE1lida.");
    const origins = data.checkoutOrigins ?? [];
    const allowedOrigins = Object.values(checkoutOrigins);
    if (!Array.isArray(origins) || origins.length > allowedOrigins.length || origins.some((origin) => !allowedOrigins.includes(origin))) invalid("Checkout eleg\xEDvel inv\xE1lido.");
    const eligibleOrigins = Array.isArray(origins) ? [...new Set(origins)] : [];
    const id = randomUUID2(), createdAt = (/* @__PURE__ */ new Date()).toISOString();
    await this.withTransaction(async (store) => {
      await store.sql.prepare("INSERT INTO referral_rules (id, rate_bps, valid_from, calculation_base, checkout_origins, actor_id, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, rateBps, validFrom, String(calculationBase), JSON.stringify(eligibleOrigins), actor.id, actor.name, createdAt);
      await store.audit(actor, "referral.rule_published", id, "Taxa de indica\xE7\xE3o", null, { rateBps, validFrom, calculationBase: String(calculationBase), checkoutOrigins: eligibleOrigins.join(", ") });
    });
    return this.referralRuleState();
  }
  /** Crédito de indicação na transação da venda: vínculo + regra vigente no instante de confirmação (escopo §5). */
  async recordReferralCredit(args) {
    const link = await this.sql.prepare("SELECT id, referrer_id, activated_at FROM referrals WHERE invitee_id = ?").get(args.accountId);
    if (!link) return;
    if (args.confirmedAt && Date.parse(args.confirmedAt) < Date.parse(String(link.activated_at))) return;
    const beneficiaryId = String(link.referrer_id), referralId = String(link.id);
    const idempotencyKey = `credit:${args.saleId}:${beneficiaryId}`;
    if (await this.sql.prepare("SELECT id FROM referral_commissions WHERE idempotency_key = ?").get(idempotencyKey)) return;
    if ((await this.referralPayoutSettings()).paused) {
      await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'credit', 0, 'review', ?, 'Piloto de indica\xE7\xE3o pausado: novo cr\xE9dito n\xE3o lan\xE7ado.', ?)`).run(randomUUID2(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, args.confirmedAt ?? null, args.amountCents, idempotencyKey, (/* @__PURE__ */ new Date()).toISOString());
      return;
    }
    if (args.confirmedAt != null && !this.referralWindowOpen(await this.referralPilotState(), beneficiaryId, saoPauloCivilDay(args.confirmedAt))) {
      await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'credit', 0, 'review', ?, 'Venda confirmada fora da janela do piloto de indica\xE7\xE3o.', ?)`).run(randomUUID2(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, args.confirmedAt, args.amountCents, idempotencyKey, (/* @__PURE__ */ new Date()).toISOString());
      return;
    }
    const rate = args.confirmedAt == null ? null : await this.referralRuleAt(args.confirmedAt);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const ineligibleOrigin = rate?.checkoutOrigins.length && !rate.checkoutOrigins.includes(args.checkoutOrigin ?? "");
    if (rate == null || ineligibleOrigin) {
      const reviewReason = ineligibleOrigin ? "Checkout sem origem comprovada ou fora da regra de indica\xE7\xE3o." : args.confirmedAt == null ? "Prova sem confirmedAt: elegibilidade da indica\xE7\xE3o em revis\xE3o." : "Venda anterior \xE0 regra vigente: fora do cr\xE9dito autom\xE1tico.";
      await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'credit', 0, 'review', ?, ?, ?)`).run(randomUUID2(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, args.confirmedAt ?? null, args.amountCents, idempotencyKey, reviewReason, now);
      return;
    }
    const baseCents = rate.calculationBase === "after_checkout_fee" ? Math.max(0, args.amountCents - args.feeCents) : args.amountCents;
    const creditCents = referralCreditCents(baseCents, rate.rateBps);
    const costCap = await this.referralCostSettings();
    if (costCap.capCents > 0) {
      const periodStartIso = `${saoPauloCivilDay(new Date(Date.now() - (costCap.periodDays - 1) * 864e5).toISOString())}T03:00:00.000Z`;
      const usedRow = await this.sql.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM referral_commissions WHERE kind = 'credit' AND status = 'credited' AND COALESCE(confirmed_at, created_at) >= ?").get(periodStartIso);
      if (Number(usedRow?.total ?? 0) + creditCents > costCap.capCents) {
        await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'credit', ?, 'review', ?, 'Teto de custo do per\xEDodo atingido: cr\xE9dito em revis\xE3o para decis\xE3o administrativa.', ?)`).run(randomUUID2(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, rate.id, args.confirmedAt ?? null, baseCents, rate.rateBps, creditCents, idempotencyKey, now);
        return;
      }
    }
    await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'credit', ?, 'credited', ?, ?, ?)`).run(randomUUID2(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, rate.id, args.confirmedAt ?? null, baseCents, rate.rateBps, creditCents, idempotencyKey, "Cr\xE9dito de indica\xE7\xE3o lan\xE7ado na confirma\xE7\xE3o da venda.", now);
    await this.audit({ id: "checkout-sites", name: "Checkout Lucro Certo Pay" }, "referral.credited", args.saleId, "", null, { saleId: args.saleId, beneficiaryId, creditCents, rateBps: rate.rateBps });
  }
  /** Reversão do crédito no cancelamento, limitada à comissão original e idempotente (escopo §6). */
  async recordReferralCancellation(saleId, actor) {
    const idempotencyKey = `cancel:${saleId}`;
    if (await this.sql.prepare("SELECT id FROM referral_commissions WHERE idempotency_key = ?").get(idempotencyKey)) return;
    const totals = await this.sql.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM referral_commissions WHERE sale_id = ? AND status = 'credited'").get(saleId);
    const currentTotal = Number(totals?.total ?? 0);
    if (currentTotal <= 0) return;
    const credit = await this.sql.prepare("SELECT referral_id, beneficiary_id, invitee_id, order_id FROM referral_commissions WHERE sale_id = ? AND kind = 'credit' AND status = 'credited' ORDER BY created_at LIMIT 1").get(saleId);
    if (!credit) return;
    await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'cancellation', ?, 'credited', ?, 'Cancelamento da venda: revers\xE3o limitada \xE0 comiss\xE3o original.', ?)`).run(randomUUID2(), saleId, credit.order_id == null ? null : String(credit.order_id), String(credit.referral_id), String(credit.beneficiary_id), credit.invitee_id == null ? null : String(credit.invitee_id), -currentTotal, idempotencyKey, (/* @__PURE__ */ new Date()).toISOString());
    await this.audit(actor, "referral.reversed", saleId, "", null, { saleId, reversalCents: -currentTotal });
  }
  /** Estornos ajustam os créditos vinculados à venda a partir das tarifas e regras já gravadas. */
  async refundSale(id, input, actor = systemActor) {
    const data = this.adminFields(input);
    if (typeof data.amount !== "string") invalid("Informe o valor estornado da venda.");
    let amountCents;
    try {
      amountCents = amountToCents(data.amount);
    } catch (error) {
      return invalid(error.message);
    }
    if (amountCents <= 0) invalid("O estorno deve ser maior que zero.");
    const note = typeof data.note === "string" ? data.note.trim().slice(0, 500) : "";
    const requestKey = typeof data.requestKey === "string" && data.requestKey.trim() ? data.requestKey.trim() : `refund:${id}:${amountCents}:${note}`;
    return this.withTransaction(async (store) => {
      const sale = await store.sql.prepare("SELECT id, amount_cents AS amountCents, status FROM sales WHERE id = ?").get(id);
      if (!sale) throw new PortalError(404, "Venda n\xE3o encontrada.");
      const previous = await store.sql.prepare(`SELECT sale_id, amount_cents AS refunded FROM partner_team_refunds WHERE request_key = ?
        UNION ALL SELECT sale_id, refund_cents AS refunded FROM referral_commissions WHERE idempotency_key = ? LIMIT 1`).get(requestKey, requestKey);
      if (previous) {
        if (previous.sale_id !== id || previous.refunded !== amountCents) throw new PortalError(409, "Este identificador j\xE1 foi usado em outro estorno.");
        return { refunded: true, duplicate: true };
      }
      if (sale.status !== "approved") throw new PortalError(409, "A venda precisa estar aprovada para registrar o estorno.");
      const credit = await store.sql.prepare("SELECT referral_id, beneficiary_id, invitee_id, rule_id, order_id, rate_bps, base_cents FROM referral_commissions WHERE sale_id = ? AND kind = 'credit' AND status = 'credited' ORDER BY created_at LIMIT 1").get(id);
      const team = await store.sql.prepare("SELECT * FROM partner_team_sales WHERE sale_id = ?").get(id);
      if (!team && (!credit || credit.rate_bps == null)) throw new PortalError(409, "Esta venda ainda n\xE3o tem margem de equipe ou cr\xE9dito de indica\xE7\xE3o confirmado para estornar.");
      if (team) {
        const refunded = Number(team.refunded_cents) + amountCents;
        if (refunded > Number(sale.amountCents)) invalid("O total de estornos n\xE3o pode ultrapassar o valor da venda.");
        const base = { feeBps: Number(team.base_fee_bps), fixedFeeCents: Number(team.base_fixed_fee_cents) };
        const tariff = { feeBps: Number(team.team_fee_bps), fixedFeeCents: Number(team.team_fixed_fee_cents) };
        const remainingMargin = Number(team.full_tariff) === 1 ? teamSaleMargin(Number(sale.amountCents) - refunded, base, tariff) : teamSaleMarginAfterRefund(Number(sale.amountCents), refunded, base, tariff);
        await store.sql.prepare("INSERT INTO partner_team_refunds (request_key, sale_id, amount_cents) VALUES (?, ?, ?)").run(requestKey, id, amountCents);
        const storedMargin = Math.max(0, remainingMargin);
        await store.sql.prepare("UPDATE partner_team_sales SET refunded_cents = ?, margin_cents = ? WHERE sale_id = ?").run(refunded, storedMargin, id);
        await store.audit(actor, "partner.team_margin_refunded", id, "", { marginCents: Number(team.margin_cents) }, { partnerId: String(team.partner_id), marginCents: storedMargin, amountCents, refundedCents: refunded, note });
      }
      if (!credit || credit.rate_bps == null) return { refunded: true, duplicate: false };
      const refundedRows = await store.sql.prepare("SELECT refund_cents FROM referral_commissions WHERE sale_id = ? AND kind = 'refund'").all(id);
      const refundedSoFar = refundedRows.reduce((sum, row) => sum + Number(row.refund_cents ?? 0), 0);
      const newBase = Math.max(0, Number(credit.base_cents ?? sale.amountCents) - refundedSoFar - amountCents);
      const rateBps = Number(credit.rate_bps);
      const newTotalCredit = referralCreditCents(newBase, rateBps);
      const currentRows = await store.sql.prepare("SELECT amount_cents FROM referral_commissions WHERE sale_id = ? AND status = 'credited'").all(id);
      const currentTotal = currentRows.reduce((sum, row) => sum + Number(row.amount_cents), 0);
      const adjustmentCents = newTotalCredit - currentTotal;
      await store.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, refund_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'refund', ?, ?, 'credited', ?, ?, ?)`).run(randomUUID2(), id, credit.order_id == null ? null : String(credit.order_id), String(credit.referral_id), String(credit.beneficiary_id), credit.invitee_id == null ? null : String(credit.invitee_id), credit.rule_id == null ? null : String(credit.rule_id), newBase, rateBps, adjustmentCents, amountCents, requestKey, note || "Estorno registrado pela administra\xE7\xE3o.", (/* @__PURE__ */ new Date()).toISOString());
      await store.audit(actor, "referral.refund_recorded", id, "", null, { saleId: id, amountCents, adjustmentCents, note });
      const reopened = await store.sql.prepare("UPDATE referral_payouts SET state = 'review', updated_by = ? WHERE beneficiary_id = ? AND state = 'reserved'").run(actor.name, String(credit.beneficiary_id));
      if (reopened.changes) await store.audit(actor, "referral.payout_reviewed", id, "", null, { saleId: id, beneficiaryId: String(credit.beneficiary_id), reopened: reopened.changes });
      return { refunded: true, duplicate: false };
    });
  }
  // ---- Sistema de Indicação BRAVUS (F4 — repasse, reserva e conciliação; escopo §6) ----
  async referralSettingValue(key) {
    const row = await this.sql.prepare("SELECT value FROM referral_settings WHERE key = ?").get(key);
    return row ? String(row.value) : null;
  }
  async referralPayoutSettings() {
    const retention = await this.referralSettingValue("retention_days");
    const parsed = retention == null ? NaN : Number(retention);
    const minimum = await this.referralSettingValue("minimum_cents");
    const minimumParsed = minimum == null ? NaN : Number(minimum);
    const period = await this.referralSettingValue("period_days");
    const periodParsed = period == null ? NaN : Number(period);
    return { retentionDays: Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0, paused: await this.referralSettingValue("paused") === "1", minimumCents: Number.isSafeInteger(minimumParsed) && minimumParsed >= 0 ? minimumParsed : 0, periodDays: Number.isSafeInteger(periodParsed) && periodParsed >= 0 ? periodParsed : 0 };
  }
  async setReferralPayoutSettings(input, actor = systemActor) {
    const data = this.adminFields(input);
    let retentionDays = null;
    if (data.retentionDays !== void 0) {
      const value = Number(data.retentionDays);
      if (!Number.isSafeInteger(value) || value < 0 || value > 3650) invalid("O prazo de reten\xE7\xE3o deve ser um n\xFAmero de dias entre 0 e 3650.");
      retentionDays = value;
    }
    let paused = null;
    if (data.paused !== void 0) {
      if (data.paused !== true && data.paused !== false) invalid("Informe o estado da pausa: ligado ou desligado.");
      paused = data.paused;
    }
    let minimumCents = null;
    if (data.minimumCents !== void 0) {
      const value = Number(data.minimumCents);
      if (!Number.isSafeInteger(value) || value < 0 || value > 1e7) invalid("O valor m\xEDnimo de repasse deve ser um n\xFAmero de centavos entre 0 e R$ 100.000,00.");
      minimumCents = value;
    }
    let periodDays = null;
    if (data.periodDays !== void 0) {
      const value = Number(data.periodDays);
      if (!Number.isSafeInteger(value) || value < 0 || value > 3650) invalid("A periodicidade de repasse deve ser um n\xFAmero de dias entre 0 e 3650.");
      periodDays = value;
    }
    if (retentionDays == null && paused == null && minimumCents == null && periodDays == null) invalid("Informe o prazo de reten\xE7\xE3o, a pausa, o valor m\xEDnimo ou a periodicidade do repasse.");
    const before = await this.referralPayoutSettings();
    return this.withTransaction(async (store) => {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const save = (key, value) => store.sql.prepare("INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(key, value, now, actor.name);
      if (retentionDays != null) await save("retention_days", String(retentionDays));
      if (paused != null) await save("paused", paused ? "1" : "0");
      if (minimumCents != null) await save("minimum_cents", String(minimumCents));
      if (periodDays != null) await save("period_days", String(periodDays));
      await store.audit(actor, "referral.payout_settings_updated", "payout-settings", "Repasse de indica\xE7\xE3o", { retentionDays: before.retentionDays, paused: before.paused, minimumCents: before.minimumCents, periodDays: before.periodDays }, { retentionDays: retentionDays ?? before.retentionDays, paused: paused ?? before.paused, minimumCents: minimumCents ?? before.minimumCents, periodDays: periodDays ?? before.periodDays });
      return store.referralPayoutSettings();
    });
  }
  /** Teto de custo do incentivo e financiador visível (F5): cap 0 = sem teto; período em dias. */
  async referralCostSettings() {
    const cap = await this.referralSettingValue("cost_cap_cents");
    const capParsed = cap == null ? NaN : Number(cap);
    const period = await this.referralSettingValue("cost_cap_period_days");
    const periodParsed = period == null ? NaN : Number(period);
    const funded = await this.referralSettingValue("cost_cap_funded_by");
    return { capCents: Number.isSafeInteger(capParsed) && capParsed >= 0 ? capParsed : 0, periodDays: Number.isSafeInteger(periodParsed) && periodParsed >= 1 ? periodParsed : 30, fundedBy: funded == null || funded === "" ? "BRAVUS \u2014 margem do produto" : String(funded) };
  }
  async setReferralCostSettings(input, actor = systemActor) {
    const data = this.adminFields(input);
    let capCents = null;
    if (data.capCents !== void 0) {
      const value = Number(data.capCents);
      if (!Number.isSafeInteger(value) || value < 0 || value > 1e7) invalid("O teto de custo deve ser um n\xFAmero de centavos entre 0 e R$ 100.000,00.");
      capCents = value;
    }
    let periodDays = null;
    if (data.periodDays !== void 0) {
      const value = Number(data.periodDays);
      if (!Number.isSafeInteger(value) || value < 1 || value > 3650) invalid("O per\xEDodo do teto de custo deve ser um n\xFAmero de dias entre 1 e 3650.");
      periodDays = value;
    }
    let fundedBy = null;
    if (data.fundedBy !== void 0) {
      const value = String(data.fundedBy).trim().slice(0, 120);
      if (!value) invalid("Informe quem financia o incentivo.");
      fundedBy = value;
    }
    if (capCents == null && periodDays == null && fundedBy == null) invalid("Informe o teto, o per\xEDodo ou o financiador do incentivo.");
    const before = await this.referralCostSettings();
    return this.withTransaction(async (store) => {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const save = (key, value) => store.sql.prepare("INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(key, value, now, actor.name);
      if (capCents != null) await save("cost_cap_cents", String(capCents));
      if (periodDays != null) await save("cost_cap_period_days", String(periodDays));
      if (fundedBy != null) await save("cost_cap_funded_by", fundedBy);
      await store.audit(actor, "referral.cost_cap_updated", "cost-cap", "Teto de custo do incentivo", { capCents: before.capCents, periodDays: before.periodDays, fundedBy: before.fundedBy }, { capCents: capCents ?? before.capCents, periodDays: periodDays ?? before.periodDays, fundedBy: fundedBy ?? before.fundedBy });
      return store.referralCostSettings();
    });
  }
  /** Saldos do indicador (escopo §6): retenção, disponível, reservado, pago e ajuste a compensar. */
  async referralBalances(beneficiaryId) {
    const { retentionDays } = await this.referralPayoutSettings();
    const now = Date.now();
    let netCredited = 0, retained = 0;
    for (const row of await this.sql.prepare("SELECT kind, status, amount_cents, confirmed_at, created_at FROM referral_commissions WHERE beneficiary_id = ?").all(beneficiaryId)) {
      if (row.status !== "credited") continue;
      const amount = Number(row.amount_cents ?? 0);
      netCredited += amount;
      if (row.kind === "credit" && amount > 0 && now < Date.parse(String(row.confirmed_at ?? row.created_at)) + retentionDays * 864e5) retained += amount;
    }
    let reserved = 0, paid = 0;
    for (const row of await this.sql.prepare("SELECT amount_cents, state FROM referral_payouts WHERE beneficiary_id = ?").all(beneficiaryId)) {
      if (row.state === "reserved" || row.state === "review") reserved += Number(row.amount_cents ?? 0);
      else if (row.state === "confirmed") paid += Number(row.amount_cents ?? 0);
    }
    let compensate = 0;
    const firstPaid = await this.sql.prepare("SELECT MIN(confirmed_at) AS first_paid_at FROM referral_payouts WHERE beneficiary_id = ? AND state = 'confirmed'").get(beneficiaryId);
    if (firstPaid && firstPaid.first_paid_at != null) {
      const refunds = await this.sql.prepare("SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total FROM referral_commissions WHERE beneficiary_id = ? AND kind IN ('refund','cancellation') AND created_at >= ?").get(beneficiaryId, String(firstPaid.first_paid_at));
      compensate = Number(refunds?.total ?? 0);
    }
    return { retainedCents: retained, availableCents: Math.max(0, netCredited - retained - reserved - paid), reservedCents: reserved, paidCents: paid, compensateCents: compensate, netCreditedCents: netCredited };
  }
  async referralPayoutViews(where, params) {
    const rows2 = await this.sql.prepare(`SELECT p.id, p.beneficiary_id, a.name AS beneficiary_name, p.amount_cents, p.state, p.external_reference, p.receipt_note, p.reserved_at, p.confirmed_at, p.cancelled_at, p.responsible, p.destination, p.batch_id, p.note
      FROM referral_payouts p JOIN attendants a ON a.id = p.beneficiary_id ${where} ORDER BY p.reserved_at DESC, p.id DESC`).all(...params);
    return rows2.map((row) => ({ id: String(row.id), beneficiaryId: String(row.beneficiary_id), beneficiaryName: String(row.beneficiary_name), amountCents: Number(row.amount_cents), state: row.state, externalReference: row.external_reference == null ? null : String(row.external_reference), receiptNote: String(row.receipt_note ?? ""), reservedAt: String(row.reserved_at), confirmedAt: row.confirmed_at == null ? null : String(row.confirmed_at), cancelledAt: row.cancelled_at == null ? null : String(row.cancelled_at), responsible: String(row.responsible ?? ""), destination: String(row.destination ?? ""), batchId: String(row.batch_id ?? ""), note: String(row.note ?? "") }));
  }
  async referralPayoutView(id) {
    const [view] = await this.referralPayoutViews("WHERE p.id = ?", [id]);
    if (!view) throw new PortalError(404, "Repasse de indica\xE7\xE3o n\xE3o encontrado.");
    return view;
  }
  async referralBeneficiaryBalances() {
    const result = [];
    for (const row of await this.sql.prepare("SELECT DISTINCT beneficiary_id FROM referral_commissions").all()) {
      const beneficiaryId = String(row.beneficiary_id);
      const attendant = await this.sql.prepare("SELECT name FROM attendants WHERE id = ?").get(beneficiaryId);
      result.push({ beneficiaryId, beneficiaryName: String(attendant?.name ?? beneficiaryId), balances: await this.referralBalances(beneficiaryId) });
    }
    return result.sort((a, b) => a.beneficiaryName.localeCompare(b.beneficiaryName, "pt-BR"));
  }
  /** Repasses de indicação para exportação CSV (gate §7 da F4). */
  async referralPayoutsForExport() {
    return this.referralPayoutViews("", []);
  }
  /** Conciliação por lote (F5): repasses confirmados agrupados pelo lote manual; sem lote = 'Sem lote'. */
  async referralReconciliation() {
    const rows2 = await this.sql.prepare("SELECT COALESCE(NULLIF(batch_id, ''), 'Sem lote') AS batch, COUNT(*) AS payout_count, COALESCE(SUM(amount_cents), 0) AS paid_cents, MIN(confirmed_at) AS first_confirmed_at, MAX(confirmed_at) AS last_confirmed_at FROM referral_payouts WHERE state = 'confirmed' GROUP BY COALESCE(NULLIF(batch_id, ''), 'Sem lote') ORDER BY MAX(confirmed_at) DESC").all();
    return rows2.map((row) => ({ batch: String(row.batch), payoutCount: Number(row.payout_count), paidCents: Number(row.paid_cents), firstConfirmedAt: row.first_confirmed_at == null ? null : String(row.first_confirmed_at), lastConfirmedAt: row.last_confirmed_at == null ? null : String(row.last_confirmed_at) }));
  }
  /** Reserva de repasse na mesma transação que confere o disponível; idempotente por requestKey (escopo §6). */
  async reserveReferralPayout(input, requestKey, actor = systemActor) {
    const data = this.adminFields(input);
    if (typeof data.beneficiaryId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(data.beneficiaryId)) invalid("Informe o indicador benefici\xE1rio do repasse.");
    if (typeof data.amount !== "string") invalid("Informe o valor da reserva.");
    let amountCents;
    try {
      amountCents = amountToCents(data.amount);
    } catch (error) {
      return invalid(error.message);
    }
    if (amountCents <= 0) invalid("A reserva deve ser maior que zero.");
    if (!/^[A-Za-z0-9_-]{6,160}$/.test(requestKey)) invalid("Identificador da reserva inv\xE1lido. Atualize a p\xE1gina e tente novamente.");
    const beneficiaryId = data.beneficiaryId;
    const idempotencyKey = `reserve:${beneficiaryId}:${amountCents}:${requestKey}`;
    return this.withTransaction(async (store) => {
      const existing = await store.sql.prepare("SELECT id FROM referral_payouts WHERE idempotency_key = ?").get(idempotencyKey);
      if (existing) return { payout: await store.referralPayoutView(String(existing.id)), duplicate: true };
      const beneficiary = await store.sql.prepare("SELECT name FROM attendants WHERE id = ?").get(beneficiaryId);
      if (!beneficiary) throw new PortalError(404, "Indicador benefici\xE1rio n\xE3o encontrado.");
      const { minimumCents } = await store.referralPayoutSettings();
      if (minimumCents > 0 && amountCents < minimumCents) invalid(`A reserva fica abaixo do valor m\xEDnimo de repasse: ${money(minimumCents)}.`);
      const balances = await store.referralBalances(beneficiaryId);
      if (balances.availableCents < amountCents) invalid(`Saldo dispon\xEDvel insuficiente para esta reserva: ${money(balances.availableCents)}.`);
      const id = randomUUID2(), now = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("INSERT INTO referral_payouts (id, beneficiary_id, amount_cents, state, reserved_at, idempotency_key, note, created_at, updated_by) VALUES (?, ?, ?, 'reserved', ?, ?, 'Reserva de repasse constitu\xEDda pela administra\xE7\xE3o.', ?, ?)").run(id, beneficiaryId, amountCents, now, idempotencyKey, now, actor.name);
      await store.audit(actor, "referral.payout_reserved", id, String(beneficiary.name), null, { beneficiaryId, amountCents, requestKey });
      return { payout: await store.referralPayoutView(id), duplicate: false };
    });
  }
  /** Confirmação administrativa: referência externa única + comprovante; repetir devolve o mesmo resultado (escopo §6). */
  async confirmReferralPayout(id, input, actor = systemActor) {
    const data = this.adminFields(input);
    const externalReference = typeof data.externalReference === "string" ? data.externalReference.trim() : "";
    if (!externalReference || externalReference.length > 120) invalid("Informe a refer\xEAncia externa \xFAnica do repasse.");
    const receiptNote = typeof data.receiptNote === "string" ? data.receiptNote.trim().slice(0, 500) : "";
    const responsible = typeof data.responsible === "string" ? data.responsible.trim().slice(0, 120) : "";
    const destination = typeof data.destination === "string" ? data.destination.trim().slice(0, 120) : "";
    const batchId = typeof data.batchId === "string" ? data.batchId.trim().slice(0, 40) : "";
    const note = typeof data.note === "string" ? data.note.trim().slice(0, 500) : "";
    return this.withTransaction(async (store) => {
      const row = await store.sql.prepare("SELECT p.state, p.external_reference, p.beneficiary_id, p.amount_cents, a.name FROM referral_payouts p JOIN attendants a ON a.id = p.beneficiary_id WHERE p.id = ?").get(id);
      if (!row) throw new PortalError(404, "Repasse de indica\xE7\xE3o n\xE3o encontrado.");
      const state = String(row.state), name = String(row.name);
      if (state === "confirmed") {
        if (String(row.external_reference) !== externalReference) throw new PortalError(409, "Este repasse j\xE1 foi confirmado com outra refer\xEAncia externa.");
        return { payout: await store.referralPayoutView(id), duplicate: true };
      }
      if (state === "cancelled") throw new PortalError(409, "A reserva foi cancelada. Crie uma nova reserva para repassar o saldo.");
      if (await store.sql.prepare("SELECT id FROM referral_payouts WHERE external_reference = ? AND id <> ?").get(externalReference, id)) throw new PortalError(409, "A refer\xEAncia externa j\xE1 foi usada em outro repasse.");
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("UPDATE referral_payouts SET state = 'confirmed', external_reference = ?, receipt_note = ?, confirmed_at = ?, note = ?, responsible = ?, destination = ?, batch_id = ?, updated_by = ? WHERE id = ?").run(externalReference, receiptNote, now, note || receiptNote || "Repasse confirmado pela administra\xE7\xE3o.", responsible, destination, batchId, actor.name, id);
      await store.audit(actor, "referral.payout_confirmed", id, name, { state }, { state: "confirmed", amountCents: Number(row.amount_cents), externalReference, receiptNote, responsible, destination, batchId });
      return { payout: await store.referralPayoutView(id), duplicate: false };
    });
  }
  /** Cancelamento de reserva: libera o saldo uma única vez; repetir devolve o mesmo resultado (escopo §6). */
  async cancelReferralPayout(id, actor = systemActor) {
    return this.withTransaction(async (store) => {
      const row = await store.sql.prepare("SELECT state FROM referral_payouts WHERE id = ?").get(id);
      if (!row) throw new PortalError(404, "Repasse de indica\xE7\xE3o n\xE3o encontrado.");
      const state = String(row.state);
      if (state === "cancelled") return { payout: await store.referralPayoutView(id), duplicate: true };
      if (state === "confirmed") throw new PortalError(409, "O repasse j\xE1 est\xE1 pago. Estorne a venda para ajustar cr\xE9ditos futuros.");
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await store.sql.prepare("UPDATE referral_payouts SET state = 'cancelled', cancelled_at = ?, updated_by = ? WHERE id = ?").run(now, actor.name, id);
      await store.audit(actor, "referral.payout_cancelled", id, "", { state }, { state: "cancelled" });
      return { payout: await store.referralPayoutView(id), duplicate: false };
    });
  }
};

// server/admin-controls.ts
async function readFinancialReport(store, start, end, attendantId = "") {
  try {
    validateDateRange(start, end);
  } catch (error) {
    throw new PortalError(400, error.message);
  }
  if (attendantId && !/^[a-zA-Z0-9_-]{1,100}$/.test(attendantId)) throw new PortalError(400, "Atendente inv\xE1lido.");
  return store.sql.transaction(async (db) => {
    const attendants = await db.prepare("SELECT id, name, account_kind AS accountKind FROM attendants WHERE (? = '' OR id = ?)").all(attendantId, attendantId);
    if (attendantId && !attendants.length) throw new PortalError(404, "Atendente n\xE3o encontrado.");
    const sales = await db.prepare(`SELECT s.attendant_id AS attendantId, s.date, s.status, s.amount_cents AS amountCents,
      s.fee_cents AS feeCents, s.gateway_cost_cents AS gatewayCostCents, s.attendant_fee_cents AS attendantFeeCents,
      s.commission_bps AS commissionBps, s.commission_mode AS commissionMode, m.margin_cents AS teamMarginCents
      FROM sales s LEFT JOIN partner_team_sales m ON m.sale_id = s.id
      WHERE s.date BETWEEN ? AND ? AND (? = '' OR s.attendant_id = ?)`).all(start, end, attendantId, attendantId);
    const costs = await db.prepare("SELECT attendant_id AS attendantId, date, ads_cents AS adsCents, withdrawal_fee_cents AS withdrawalFeeCents FROM costs WHERE date BETWEEN ? AND ? AND (? = '' OR attendant_id = ?)").all(start, end, attendantId, attendantId);
    const payouts = await db.prepare("SELECT attendant_id AS attendantId, status, amount_cents AS amountCents, withdrawal_fee_cents AS withdrawalFeeCents, gateway_fee_cents AS gatewayFeeCents, paid_at AS paidAt, requested_at AS requestedAt FROM payouts WHERE status = 'paid' AND (? = '' OR attendant_id = ?)").all(attendantId, attendantId);
    const partnerAds = await db.prepare("SELECT attendant_id AS attendantId, date, partner_ads_cents AS adsCents FROM costs WHERE partner_ads_cents > 0 AND date BETWEEN ? AND ? AND (? = '' OR attendant_id = ?)").all(start, end, attendantId, attendantId);
    const teamMargins = await readTeamMarginDays(db, attendantId, start, end);
    const gatewayWithdrawals = attendantId ? [] : await db.prepare(
      "SELECT created_at AS createdAt, amount_cents AS amountCents, fee_cents AS feeCents FROM gateway_withdrawals WHERE status = 'paid'"
    ).all();
    return financialReport({ attendants, sales, costs, payouts, partnerAds, teamMargins, gatewayWithdrawals }, start, end, attendantId);
  }, "read");
}
async function readAudit(store, parameters) {
  const start = parameters.get("start") ?? "", end = parameters.get("end") ?? "", action = parameters.get("action") ?? "", page = Number(parameters.get("page") ?? "1"), pageSize = 50;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1e6 || action && !Object.hasOwn(auditActions, action)) throw new PortalError(400, "Filtro do hist\xF3rico inv\xE1lido.");
  if (start || end) {
    try {
      validateDateRange(start, end);
    } catch (error) {
      throw new PortalError(400, error.message);
    }
  }
  const upper = end ? new Date((/* @__PURE__ */ new Date(end + "T03:00:00.000Z")).getTime() + 864e5).toISOString() : "";
  const where = "WHERE (? = '' OR created_at >= ?) AND (? = '' OR created_at < ?) AND (? = '' OR action = ?)";
  const args = [start, start ? start + "T03:00:00.000Z" : "", end, upper, action, action];
  return store.sql.transaction(async (db) => {
    const total = Number((await db.prepare("SELECT COUNT(*) AS count FROM audit_events " + where).get(...args)).count);
    const rows2 = await db.prepare(`SELECT id, created_at AS createdAt, actor_name AS actorName, action, target_id AS targetId, target_name AS targetName, before_json, after_json FROM audit_events ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
    const entries = rows2.map(({ before_json, after_json, ...row }) => ({ ...row, before: before_json === null ? null : JSON.parse(String(before_json)), after: after_json === null ? null : JSON.parse(String(after_json)) }));
    return { entries, total, page, pageSize };
  }, "read");
}

// server/checkout-sales.ts
var CHECKOUT_VERIFIER_PATH = "/api/integrations/checkout-sales/verify";
var ORIGIN_TIMEOUT_MS = 4e3;
var uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function parseCheckoutSaleProof(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2) return null;
  const { orderId, proof } = value;
  if (typeof orderId !== "string" || !uuidV4.test(orderId) || typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) return null;
  return { orderId, proof };
}
function parseVerifiedCheckoutSale(value, expectedOrderId) {
  if (!value || typeof value !== "object") return null;
  const { orderId, accountId, amountCents, provider, date, time, receipt, gatewayCostCents, confirmedAt, checkoutOrigin } = value;
  if (orderId !== expectedOrderId || accountId !== void 0 && (typeof accountId !== "string" || !uuidV4.test(accountId))) return null;
  if (typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CONFIRMED_CHECKOUT_CENTS) return null;
  if (typeof provider !== "string" || !/^[a-z0-9_]{1,40}$/.test(provider) || typeof date !== "string" || !validDate(date) || date > businessToday()) return null;
  if (gatewayCostCents !== void 0 && (!Number.isSafeInteger(gatewayCostCents) || Number(gatewayCostCents) < 0)) return null;
  if (confirmedAt !== void 0 && (typeof confirmedAt !== "string" || Number.isNaN(Date.parse(confirmedAt)))) return null;
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !receipt || typeof receipt !== "object") return null;
  const { name, mime, base64 } = receipt;
  if (typeof name !== "string" || mime !== "application/pdf" || typeof base64 !== "string") return null;
  const canonicalOrigin = Object.values(checkoutOrigins).find((origin) => checkoutOrigin === origin || checkoutOrigin === origin.replace("https://", "https://www."));
  return {
    orderId,
    accountId,
    amountCents,
    provider,
    date,
    time,
    ...gatewayCostCents === void 0 ? {} : { gatewayCostCents: Number(gatewayCostCents) },
    ...confirmedAt === void 0 ? {} : { confirmedAt },
    ...canonicalOrigin === void 0 ? {} : { checkoutOrigin: canonicalOrigin },
    receipt: { name, mime, base64 }
  };
}
async function verifyCheckoutSale(claim) {
  let definitiveMisses = 0;
  for (const origin of CHECKOUT_TRANSITION_ORIGINS) {
    try {
      const response = await fetch(`${origin}${CHECKOUT_VERIFIER_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(claim),
        redirect: "error",
        signal: AbortSignal.timeout(ORIGIN_TIMEOUT_MS)
      });
      if (response.status === 404) {
        definitiveMisses++;
        await response.body?.cancel();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      return response.json();
    } catch {
    }
  }
  if (definitiveMisses === CHECKOUT_TRANSITION_ORIGINS.length) return null;
  throw new Error("N\xE3o foi poss\xEDvel consultar o pagamento no checkout.");
}
async function wakeCheckoutSales() {
  const response = await fetch(`${CHECKOUT_ORIGIN}/checkout`, { redirect: "error", signal: AbortSignal.timeout(7e3) });
  await response.body?.cancel();
  if (!response.ok) throw new Error("N\xE3o foi poss\xEDvel acionar o checkout.");
}

// server/http.ts
var BODY_LIMIT = 12 * 1024 * 1024;
var json = (response, status, value) => {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
};
function readJson(request, limit = BODY_LIMIT) {
  const prepared = request.body;
  if (prepared !== void 0) {
    try {
      const text = Buffer.isBuffer(prepared) ? prepared.toString("utf8") : typeof prepared === "string" ? prepared : JSON.stringify(prepared);
      if (Buffer.byteLength(text) > limit) return Promise.reject(new PortalError(413, "O envio excede o limite. Envie menos vendas ou arquivos menores por vez."));
      return Promise.resolve(JSON.parse(text));
    } catch {
      return Promise.reject(new PortalError(400, "O corpo da solicita\xE7\xE3o deve ser um JSON v\xE1lido."));
    }
  }
  return new Promise((accept, reject) => {
    const parts = [];
    let size = 0, rejected = false;
    request.on("data", (part) => {
      size += part.length;
      if (size > limit) {
        if (!rejected) reject(new PortalError(413, "O envio excede o limite. Envie menos vendas ou arquivos menores por vez."));
        rejected = true;
        parts.length = 0;
        return;
      }
      if (!rejected) parts.push(part);
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        accept(JSON.parse(Buffer.concat(parts).toString("utf8")));
      } catch {
        reject(new PortalError(400, "O corpo da solicita\xE7\xE3o deve ser um JSON v\xE1lido."));
      }
    });
    request.on("error", () => reject(new PortalError(400, "N\xE3o foi poss\xEDvel receber os dados.")));
  });
}
function createPortalHandler(store, options = {}) {
  const failedAuth = /* @__PURE__ */ new Map();
  const adminHash = options.adminKey ? createHash2("sha256").update(options.adminKey).digest() : null;
  const manualSalesEnabled = options.manualSalesEnabled === true;
  return async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Frame-Options", "DENY");
    const url = new URL(request.url ?? "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) {
        const origin = request.headers.origin;
        const forwardedProtocol = request.headers["x-forwarded-proto"];
        const protocol = forwardedProtocol === "https" ? "https" : "http";
        const sameOrigin = origin === `${protocol}://${request.headers.host}`;
        if (origin && !sameOrigin && !options.allowedOrigins?.includes(origin)) throw new PortalError(403, "Origem n\xE3o permitida para este portal.");
        if (origin) {
          response.setHeader("Access-Control-Allow-Origin", origin);
          response.setHeader("Vary", "Origin");
        }
        if (request.method === "OPTIONS") {
          response.writeHead(204, { "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key", "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS", "Access-Control-Max-Age": "600" });
          response.end();
          return;
        }
        if (url.pathname !== "/api/health") await options.refreshGatewayConfig?.().catch(() => void 0);
        if (url.pathname === "/api/health" && request.method === "GET") {
          await store.health();
          json(response, 200, { status: "ok", push: options.push ? "enabled" : "disabled" });
          return;
        }
        if (url.pathname === "/api/integrations/checkout-sales") {
          if (request.method !== "POST") throw new PortalError(405, "M\xE9todo n\xE3o permitido.");
          const claim = parseCheckoutSaleProof(await readJson(request, 1024));
          if (!claim) throw new PortalError(400, "Identifica\xE7\xE3o do pagamento inv\xE1lida.");
          let verified;
          try {
            verified = await (options.verifyCheckoutSale ?? verifyCheckoutSale)(claim);
          } catch {
            throw new PortalError(503, "N\xE3o foi poss\xEDvel consultar o pagamento no checkout.");
          }
          if (verified === null) throw new PortalError(404, "Pagamento confirmado n\xE3o encontrado.");
          const sale = parseVerifiedCheckoutSale(verified, claim.orderId);
          if (!sale) throw new PortalError(503, "O checkout retornou uma confirma\xE7\xE3o inv\xE1lida.");
          const accountId = sale.accountId ?? (await store.authenticate(request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7) : "")).id;
          const registeredAt = /* @__PURE__ */ new Date();
          const result = await store.recordCheckoutSale({ ...sale, accountId }, url.searchParams.get("checkout") ?? "");
          if (!result.duplicate && options.push) await Promise.allSettled([
            ...adminHash ? [options.push.notifyAdminCheckoutSale(adminHash.toString("hex"), sale)] : [],
            options.push.notifyAttendantCheckoutSale(accountId, sale)
          ]);
          console.log(JSON.stringify({ timestamp: registeredAt.toISOString(), event: "checkout_sale_registered", orderId: sale.orderId, saleId: result.saleId, duplicate: result.duplicate, registeredAt: registeredAt.toISOString(), alertedAt: (/* @__PURE__ */ new Date()).toISOString() }));
          json(response, 200, result);
          return;
        }
        const checkoutAttendantsPath = "/api/public/checkout-attendants";
        if (url.pathname === checkoutAttendantsPath || url.pathname.startsWith(`${checkoutAttendantsPath}/`)) {
          const id = url.pathname.slice(checkoutAttendantsPath.length + 1);
          const notFound = "Checkout individual n\xE3o encontrado.";
          if (!isCheckoutAttendantId(id)) throw new PortalError(404, notFound);
          if (request.method !== "GET") throw new PortalError(405, "M\xE9todo n\xE3o permitido.");
          const attendant = await store.checkoutAttendant(id);
          if (!attendant) throw new PortalError(404, notFound);
          json(response, 200, attendant);
          return;
        }
        const referralInvitePath = "/api/referrals/invite/";
        if (url.pathname.startsWith(referralInvitePath)) {
          const token = url.pathname.slice(referralInvitePath.length);
          if (!new RegExp(`^[A-Za-z0-9_-]{${REFERRAL_INVITE_TOKEN_LENGTH}}$`).test(token)) throw new PortalError(404, "Convite de indica\xE7\xE3o n\xE3o encontrado.");
          if (request.method === "GET") {
            json(response, 200, await store.referralInviteByToken(token));
            return;
          }
          if (request.method === "POST") {
            json(response, 201, await store.submitReferralApplication(token, await readJson(request, 8192)));
            return;
          }
          throw new PortalError(405, "M\xE9todo n\xE3o permitido.");
        }
        const identity = request.socket.remoteAddress ?? "unknown";
        const now = Date.now();
        for (const [key, value] of failedAuth) if (now - value.started > 6e4) failedAuth.delete(key);
        if ((failedAuth.get(identity)?.count ?? 0) >= 30) throw new PortalError(429, "Muitas tentativas. Aguarde um minuto e tente novamente.");
        const authorization = request.headers.authorization ?? "";
        if (url.pathname === "/api/cron/backups" || url.pathname === "/api/cron/checkout-sales") {
          const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
          const bearerOk = Boolean(options.cronSecret && options.cronSecret.length >= 32 && timingSafeEqual(createHash2("sha256").update(supplied).digest(), createHash2("sha256").update(options.cronSecret).digest()));
          const vercelCronOk = String(request.headers["user-agent"] ?? "").startsWith("vercel-cron/") && Boolean(request.headers["x-vercel-cron-schedule"]);
          if (!bearerOk && !vercelCronOk) throw new PortalError(401, "Acesso n\xE3o autorizado.");
          if (request.method !== "GET") throw new PortalError(405, "M\xE9todo n\xE3o permitido.");
          if (url.pathname === "/api/cron/checkout-sales") {
            try {
              await wakeCheckoutSales();
            } catch {
              throw new PortalError(503, "N\xE3o foi poss\xEDvel acionar o checkout.");
            }
            json(response, 200, { triggered: true });
            return;
          }
          if (!options.backups) throw new PortalError(503, "Backups ainda n\xE3o configurados.");
          json(response, 200, await options.backups.run("daily"));
          return;
        }
        if (url.pathname.startsWith("/api/admin/")) {
          if (!adminHash) throw new PortalError(503, "A administra\xE7\xE3o ainda n\xE3o foi configurada neste servidor.");
          const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
          if (supplied.length < 32 || supplied.length > 256 || !timingSafeEqual(createHash2("sha256").update(supplied).digest(), adminHash)) {
            const count = failedAuth.get(identity);
            failedAuth.set(identity, { count: (count?.count ?? 0) + 1, started: count?.started ?? now });
            throw new PortalError(401, "Chave administrativa inv\xE1lida.");
          }
          const actor = { id: adminHash.toString("hex"), name: "Administrador" };
          const approveReferralRoute = url.pathname.match(/^\/api\/admin\/referrals\/applications\/([a-f0-9-]{36})\/approve$/);
          const rejectReferralRoute = url.pathname.match(/^\/api\/admin\/referrals\/applications\/([a-f0-9-]{36})\/reject$/);
          const referralPayoutRoute = url.pathname.match(/^\/api\/admin\/referrals\/payouts\/([a-f0-9-]{36})\/(confirm|cancel)$/);
          const withdrawalPath = "/api/admin/gateway-withdrawals";
          if (url.pathname === withdrawalPath || url.pathname.startsWith(withdrawalPath + "/")) {
            const withdrawals = options.gatewayWithdrawals;
            if (!withdrawals) throw new PortalError(503, "Saques ainda n\xE3o configurados.");
            const route2 = url.pathname.slice(withdrawalPath.length).match(/^\/([a-f0-9-]{36})\/(confirm|refresh)$/);
            if (url.pathname === withdrawalPath && request.method === "GET") json(response, 200, await withdrawals.view());
            else if (url.pathname === withdrawalPath && request.method === "POST") json(response, 201, await withdrawals.quote(await readJson(request, 2048)));
            else if (url.pathname === withdrawalPath + "/reconcile" && request.method === "POST")
              json(response, 200, await withdrawals.reconcile(await readJson(request, 1024), actor));
            else if (url.pathname === withdrawalPath + "/beehive-credentials" && request.method === "POST")
              json(response, 200, await withdrawals.saveBeehiveCredentials(await readJson(request, 4096)));
            else if (route2 && request.method === "POST") {
              if (route2[2] === "confirm") json(response, 200, await withdrawals.confirm(route2[1]));
              else json(response, 200, await withdrawals.refresh(route2[1], await readJson(request, 2048)));
            } else throw new PortalError(405, "M\xE9todo n\xE3o permitido.");
            return;
          }
          if (url.pathname === "/api/admin/audit" && request.method === "GET") {
            json(response, 200, await readAudit(store, url.searchParams));
            return;
          }
          if (/^\/api\/admin\/reports\/financial(?:\.csv)?$/.test(url.pathname) && request.method === "GET") {
            const report = await readFinancialReport(store, url.searchParams.get("start") ?? "", url.searchParams.get("end") ?? "", url.searchParams.get("attendantId") ?? "");
            if (url.pathname.endsWith(".csv")) {
              response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="bravus-fechamento-${report.start}-${report.end}.csv"`, "Cache-Control": "private, no-store" });
              response.end(financialCsv(report));
            } else json(response, 200, report);
            return;
          }
          if (url.pathname.startsWith("/api/admin/backups")) {
            if (!options.backups) throw new PortalError(503, "Backups ainda n\xE3o configurados.");
            if (url.pathname === "/api/admin/backups" && request.method === "GET") json(response, 200, await options.backups.status());
            else if (url.pathname === "/api/admin/backups" && request.method === "POST") json(response, 201, await options.backups.run("manual"));
            else if (/^\/api\/admin\/backups\/[a-zA-Z0-9-]+$/.test(url.pathname) && request.method === "GET") {
              const id = url.pathname.split("/").at(-1), privateUrl = await options.backups.downloadUrl(id);
              if (privateUrl) {
                response.writeHead(302, { Location: privateUrl, "Cache-Control": "private, no-store" });
                response.end();
                return;
              }
              const bytes = await options.backups.download(id);
              response.writeHead(200, { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="bravus-backup-${id}.json.gz"`, "Cache-Control": "private, no-store" });
              await pipeline(Readable.from([bytes]), response);
            } else throw new PortalError(404, "C\xF3pia n\xE3o encontrada.");
            return;
          }
          if (url.pathname.startsWith("/api/admin/push/")) {
            if (!options.push) throw new PortalError(503, "As notifica\xE7\xF5es push ainda n\xE3o est\xE3o dispon\xEDveis neste servidor.");
            const scope = adminHash.toString("hex");
            if (url.pathname === "/api/admin/push/config" && request.method === "GET") json(response, 200, await options.push.adminConfig(scope));
            else if (url.pathname === "/api/admin/push/subscriptions" && request.method === "POST") json(response, 201, await options.push.adminSubscribe(scope, await readJson(request, options.bodyLimit)));
            else if (url.pathname === "/api/admin/push/subscriptions" && request.method === "DELETE") json(response, 200, await options.push.adminUnsubscribe(scope, await readJson(request, options.bodyLimit)));
            else throw new PortalError(404, "Recurso administrativo n\xE3o encontrado.");
            return;
          }
          const route = url.pathname.match(/^\/api\/admin\/(attendants|payouts|checkouts|sales)\/([a-zA-Z0-9_-]+)(?:\/(token|costs|rate|routing|cancel))?$/);
          if (url.pathname === "/api/admin/dashboard" && request.method === "GET") {
            if (options.backups && url.searchParams.get("refresh") !== "1") await options.backups.run("daily").catch(() => void 0);
            json(response, 200, await store.adminDashboard());
          } else if (url.pathname === "/api/admin/sales" && request.method === "GET") json(response, 200, await store.adminSales(url.searchParams.get("status") ?? "pending", url.searchParams.get("attendantId") ?? "", url.searchParams.get("page") ?? "1"));
          else if (route?.[1] === "sales" && !route[3] && request.method === "PATCH") json(response, 200, await store.reviewSale(route[2], await readJson(request, options.bodyLimit), actor));
          else if (route?.[1] === "sales" && route[3] === "cancel" && request.method === "POST") json(response, 200, await store.cancelSale(route[2], await readJson(request, options.bodyLimit), actor));
          else if (url.pathname === "/api/admin/payouts" && request.method === "POST") json(response, 201, await store.recordManualPayout(await readJson(request, options.bodyLimit), String(request.headers["idempotency-key"] ?? ""), actor));
          else if (/^\/api\/admin\/receipts\/[a-zA-Z0-9-]+$/.test(url.pathname) && request.method === "GET") {
            const receipt = await store.adminReceipt(url.pathname.split("/").at(-1));
            response.writeHead(200, { "Content-Type": receipt.mime, "Content-Length": receipt.bytes.byteLength, "Cache-Control": "private, no-store", "Content-Disposition": `inline; filename="comprovante.${receiptExtension(receipt.mime)}"` });
            response.end(receipt.bytes);
          } else if (url.pathname === "/api/admin/attendants" && request.method === "POST") json(response, 201, await store.adminCreateAttendant(await readJson(request, options.bodyLimit), actor));
          else if (route?.[1] === "attendants" && route[3] === "token" && request.method === "POST") json(response, 200, await store.rotateToken(route[2], actor));
          else if (route?.[1] === "attendants" && route[3] === "costs" && request.method === "GET") {
            const date = url.searchParams.get("date") ?? "";
            json(response, 200, await store.adminCosts(route[2], date));
          } else if (route?.[1] === "attendants" && route[3] === "costs" && request.method === "POST") {
            await store.adminSetCosts(route[2], await readJson(request, options.bodyLimit), actor);
            json(response, 200, { saved: true });
          } else if (route?.[1] === "attendants" && route[3] === "rate" && request.method === "PATCH") json(response, 200, await store.adminSetRate(route[2], await readJson(request, options.bodyLimit), actor));
          else if (route?.[1] === "attendants" && route[3] === "routing" && request.method === "PATCH") json(response, 200, await store.adminSetRouting(route[2], await readJson(request, options.bodyLimit), actor));
          else if (route?.[1] === "attendants" && !route[3] && request.method === "PATCH") {
            await store.setAttendantActive(route[2], await readJson(request, options.bodyLimit), actor);
            json(response, 200, { saved: true });
          } else if (route?.[1] === "attendants" && !route[3] && request.method === "DELETE") json(response, 200, await store.deleteRevokedAccount(route[2], actor));
          else if (route?.[1] === "checkouts" && !route[3] && request.method === "PATCH") {
            await store.adminSetCheckout(route[2], await readJson(request, options.bodyLimit), actor);
            json(response, 200, { saved: true });
          } else if (route?.[1] === "payouts" && !route[3] && request.method === "PATCH") {
            const input = await readJson(request, options.bodyLimit);
            if (!input || typeof input.status !== "string" || typeof input.note !== "string") throw new PortalError(400, "Informe o status e a observa\xE7\xE3o do pagamento.");
            await store.markPayout(route[2], input.status, input.note, actor);
            json(response, 200, { saved: true });
          } else if (url.pathname.startsWith("/api/admin/referrals")) {
            if (url.pathname === "/api/admin/referrals" && request.method === "GET") json(response, 200, await store.referralAdminView(url.searchParams));
            else if (url.pathname === "/api/admin/referrals/pilot" && request.method === "POST") json(response, 200, await store.setReferralPilot(await readJson(request, 16384), actor));
            else if (url.pathname === "/api/admin/referrals/rules" && request.method === "POST") json(response, 200, await store.publishReferralRule(await readJson(request, 4096), actor));
            else if (approveReferralRoute && request.method === "POST") json(response, 200, await store.approveReferralApplication(approveReferralRoute[1], await readJson(request, 4096).catch(() => ({})), actor));
            else if (rejectReferralRoute && request.method === "POST") json(response, 200, await store.rejectReferralApplication(rejectReferralRoute[1], await readJson(request, 4096), actor));
            else if (url.pathname === "/api/admin/referrals/payouts" && request.method === "POST") {
              const body2 = await readJson(request, 4096);
              json(response, 201, await store.reserveReferralPayout(body2 ?? {}, String(request.headers["idempotency-key"] ?? (body2?.requestKey ?? "")), actor));
            } else if (referralPayoutRoute && request.method === "POST") {
              if (referralPayoutRoute[2] === "confirm") json(response, 200, await store.confirmReferralPayout(referralPayoutRoute[1], await readJson(request, 4096), actor));
              else json(response, 200, await store.cancelReferralPayout(referralPayoutRoute[1], actor));
            } else if (url.pathname === "/api/admin/referrals/settings" && request.method === "POST") json(response, 200, await store.setReferralPayoutSettings(await readJson(request, 4096), actor));
            else if (url.pathname === "/api/admin/referrals/cost-cap" && request.method === "POST") json(response, 200, await store.setReferralCostSettings(await readJson(request, 4096), actor));
            else if (url.pathname === "/api/admin/referrals/payouts.csv" && request.method === "GET") {
              response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="bravus-repasses-indicacao.csv"', "Cache-Control": "private, no-store" });
              response.end(referralPayoutsCsv(await store.referralPayoutsForExport()));
            } else throw new PortalError(404, "Recurso administrativo n\xE3o encontrado.");
          } else throw new PortalError(404, "Recurso administrativo n\xE3o encontrado.");
          return;
        }
        let auth;
        try {
          auth = await store.authenticate(authorization.startsWith("Bearer ") ? authorization.slice(7) : "");
        } catch (error) {
          const count = failedAuth.get(identity);
          failedAuth.set(identity, { count: (count?.count ?? 0) + 1, started: count?.started ?? now });
          throw error;
        }
        if (url.pathname === "/api/ranking" && request.method === "GET") {
          const period2 = url.searchParams.get("period") ?? "last30";
          if (!Object.hasOwn(periodLabels, period2) && period2 !== "last30" && period2 !== "custom") throw new PortalError(400, "Per\xEDodo do ranking inv\xE1lido.");
          json(response, 200, await store.ranking(auth, period2, url.searchParams.get("start") ?? "", url.searchParams.get("end") ?? ""));
          return;
        }
        const requestedPeriod = url.searchParams.get("period") ?? "today";
        if (!Object.hasOwn(periodLabels, requestedPeriod)) throw new PortalError(400, "Per\xEDodo inv\xE1lido.");
        const period = requestedPeriod;
        const teamRate = url.pathname.match(/^\/api\/partner\/team\/([a-f0-9-]{36})\/rate$/);
        if (url.pathname.startsWith("/api/push/")) {
          if (!options.push) throw new PortalError(503, "As notifica\xE7\xF5es push ainda n\xE3o est\xE3o dispon\xEDveis neste servidor.");
          if (url.pathname === "/api/push/config" && request.method === "GET") json(response, 200, await options.push.config(auth));
          else if (url.pathname === "/api/push/subscriptions" && request.method === "POST") json(response, 201, await options.push.subscribe(auth, await readJson(request, options.bodyLimit)));
          else if (url.pathname === "/api/push/subscriptions" && request.method === "DELETE") json(response, 200, await options.push.unsubscribe(auth, await readJson(request, options.bodyLimit)));
          else throw new PortalError(404, "Recurso n\xE3o encontrado.");
        } else if (url.pathname === "/api/portal" && request.method === "GET") json(response, 200, { ...await store.portal(auth, period), manualSales: manualSalesEnabled, maxRequestBytes: options.bodyLimit ?? BODY_LIMIT });
        else if (url.pathname === "/api/profile" && request.method === "PATCH") json(response, 200, await store.saveProfile(auth, await readJson(request, options.bodyLimit)));
        else if (url.pathname === "/api/partner/ads" && request.method === "GET") json(response, 200, await store.partnerAds(auth, url.searchParams.get("date") ?? ""));
        else if (url.pathname === "/api/partner/ads" && request.method === "POST") json(response, 200, await store.savePartnerAds(auth, await readJson(request, options.bodyLimit)));
        else if (url.pathname.startsWith("/api/partner/team/admin/")) {
          const path = url.pathname.slice("/api/partner/team/admin/".length);
          const member = path.match(/^members\/([a-f0-9-]{36})\/(access|token|pix)$/);
          const receiptRoute = path.match(/^receipts\/([a-f0-9-]{36})$/);
          const attendantId = url.searchParams.get("attendantId") ?? "";
          if (path === "dashboard" && request.method === "GET") json(response, 200, await store.partnerAdminDashboard(auth));
          else if (path === "sales" && request.method === "GET") json(response, 200, await store.adminSales(url.searchParams.get("status") ?? "all", attendantId, url.searchParams.get("page") ?? "1", auth));
          else if (path === "reports" && request.method === "GET") {
            json(response, 200, await store.partnerAdminReport(auth, url.searchParams.get("start") ?? "", url.searchParams.get("end") ?? "", attendantId));
          } else if (receiptRoute && request.method === "GET") {
            const receipt = await store.partnerTeamReceipt(auth, receiptRoute[1]);
            response.writeHead(200, { "Content-Type": receipt.mime, "Content-Length": receipt.bytes.byteLength, "Cache-Control": "private, no-store", "Content-Disposition": `inline; filename="comprovante.${receiptExtension(receipt.mime)}"` });
            response.end(receipt.bytes);
          } else if (path === "payouts" && request.method === "POST") {
            const payout = await store.recordManualPayout(await readJson(request, 4096), String(request.headers["idempotency-key"] ?? ""), void 0, auth);
            json(response, payout.duplicate ? 200 : 201, payout);
          } else if (member?.[2] === "pix" && request.method === "GET") json(response, 200, await store.partnerTeamPix(auth, member[1]));
          else if (member?.[2] === "access" && request.method === "PATCH") {
            await store.setAttendantActive(member[1], await readJson(request, 4096), void 0, auth);
            json(response, 200, { saved: true });
          } else if (member?.[2] === "token" && request.method === "POST") json(response, 200, await store.rotateToken(member[1], void 0, auth));
          else throw new PortalError(404, "Recurso da equipe n\xE3o encontrado.");
        } else if (url.pathname === "/api/partner/team" && request.method === "GET") {
          json(response, 200, url.searchParams.get("summary") === "1" ? await store.partnerTeamView(auth) : await store.partnerTeam(auth));
        } else if (url.pathname === "/api/partner/team" && request.method === "POST") {
          const result = await store.createPartnerTeamMember(auth, await readJson(request, 4096), String(request.headers["idempotency-key"] ?? ""));
          json(response, result.token ? 201 : 200, result);
        } else if (teamRate && request.method === "PATCH") json(response, 200, await store.setPartnerTeamMemberRate(auth, teamRate[1], await readJson(request, 4096)));
        else if (url.pathname === "/api/sales" && request.method === "POST") {
          if (!manualSalesEnabled) throw new PortalError(410, "O lan\xE7amento manual de vendas foi desativado. As vendas s\xE3o aprovadas automaticamente pelo checkout.");
          const batch = await readJson(request, options.bodyLimit), result = await store.recordSales(auth, batch, String(request.headers["idempotency-key"] ?? ""));
          if (!result.duplicate && options.push) await Promise.allSettled([
            options.push.notifySale(auth, batch),
            ...adminHash ? [options.push.notifyAdminSale(adminHash.toString("hex"), auth, batch)] : []
          ]);
          json(response, 200, result);
        } else if (url.pathname === "/api/payouts" && request.method === "POST") throw new PortalError(410, "As solicita\xE7\xF5es de repasse foram desativadas. Os pagamentos s\xE3o registrados manualmente pela administra\xE7\xE3o.");
        else if (/^\/api\/receipts\/[a-zA-Z0-9-]+$/.test(url.pathname) && request.method === "GET") {
          const receipt = await store.receipt(auth, url.pathname.split("/").at(-1));
          response.writeHead(200, { "Content-Type": receipt.mime, "Content-Length": receipt.bytes.byteLength, "Cache-Control": "private, no-store", "Content-Disposition": `inline; filename="comprovante.${receiptExtension(receipt.mime)}"` });
          response.end(receipt.bytes);
        } else if (url.pathname.startsWith("/api/referrals/")) {
          const revokeRoute = url.pathname.match(/^\/api\/referrals\/invites\/([a-f0-9-]{36})\/revoke$/);
          if (url.pathname === "/api/referrals/me" && request.method === "GET") json(response, 200, await store.myReferrals(auth));
          else if (url.pathname === "/api/referrals/invites" && request.method === "GET") json(response, 200, { invites: await store.listReferralInvites(auth) });
          else if (url.pathname === "/api/referrals/invites" && request.method === "POST") json(response, 201, await store.createReferralInvite(auth));
          else if (revokeRoute && request.method === "POST") json(response, 200, await store.revokeReferralInvite(auth, revokeRoute[1]));
          else throw new PortalError(404, "Recurso n\xE3o encontrado.");
        } else throw new PortalError(404, "Recurso n\xE3o encontrado.");
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") throw new PortalError(405, "M\xE9todo n\xE3o permitido.");
      if (!options.staticDir) throw new PortalError(404, "Interface n\xE3o dispon\xEDvel. Execute npm run build.");
      const root = resolve(options.staticDir);
      const requested = resolve(root, "." + decodeURIComponent(/^\/parceiro\/?$/.test(url.pathname) ? "/parceiro.html" : url.pathname));
      if (requested !== root && !requested.startsWith(root + sep)) throw new PortalError(404, "P\xE1gina n\xE3o encontrada.");
      let filename = requested;
      try {
        if (!(await stat(filename)).isFile()) filename = resolve(root, "index.html");
      } catch {
        filename = resolve(root, "index.html");
      }
      const body = await readFile(filename);
      const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
      const revalidate = extname(filename) === ".webmanifest" || filename === resolve(root, "notifications-worker.js");
      response.writeHead(200, { "Content-Type": types[extname(filename)] ?? "application/octet-stream", "Cache-Control": extname(filename) === ".html" ? "no-store" : revalidate ? "public, max-age=0, must-revalidate" : "public, max-age=3600" });
      response.end(request.method === "HEAD" ? void 0 : body);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status = error instanceof PortalError ? error.status : 500;
      json(response, status, {
        error: status === 500 ? "N\xE3o foi poss\xEDvel concluir a solicita\xE7\xE3o. Tente novamente." : error.message,
        ...error instanceof PortalError && error.code ? { code: error.code } : {}
      });
    }
  };
}

// server/admin-key.ts
import { randomBytes as randomBytes2 } from "node:crypto";
import { mkdirSync as mkdirSync2, readFileSync, writeFileSync, chmodSync as chmodSync2 } from "node:fs";
import { dirname as dirname2 } from "node:path";
function loadAdminKey(filename, configured) {
  if (configured !== void 0) {
    if (configured.length < 32 || configured.length > 256) throw new Error("BRAVUS_ADMIN_KEY deve ter entre 32 e 256 caracteres.");
    return configured;
  }
  mkdirSync2(dirname2(filename), { recursive: true, mode: 448 });
  try {
    writeFileSync(filename, randomBytes2(32).toString("base64url"), { flag: "wx", mode: 384 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  chmodSync2(filename, 384);
  const key = readFileSync(filename, "utf8").trim();
  if (key.length < 32 || key.length > 256) throw new Error("Arquivo da chave administrativa inv\xE1lido; preserve-o e configure BRAVUS_ADMIN_KEY para recuperar o acesso.");
  return key;
}

// server/push.ts
import webpush from "web-push";
import { createHash as createHash3, createECDH, ECDH, randomUUID as randomUUID3 } from "node:crypto";
import { chmodSync as chmodSync3, mkdirSync as mkdirSync3, readFileSync as readFileSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname3 } from "node:path";
var PUSH_DELIVERY_TIMEOUT_MS = 1e4;
function validatePushKeys(keys) {
  try {
    if (typeof keys.publicKey !== "string" || typeof keys.privateKey !== "string" || !/^[\w-]{87}$/.test(keys.publicKey) || !/^[\w-]{43}$/.test(keys.privateKey)) throw new Error();
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(keys.privateKey, "base64url"));
    if (!ecdh.getPublicKey().equals(Buffer.from(keys.publicKey, "base64url"))) throw new Error();
    return keys;
  } catch {
    throw new Error("Chaves de Web Push inv\xE1lidas. Preserve o arquivo privado e configure um par de chaves v\xE1lido no servidor.");
  }
}
function loadPushKeys(filename, environment = process.env) {
  const publicKey = environment.BRAVUS_PUSH_PUBLIC_KEY, privateKey = environment.BRAVUS_PUSH_PRIVATE_KEY;
  if (publicKey || privateKey) {
    if (!publicKey || !privateKey) throw new Error("Configure a chave p\xFAblica e a chave privada do Web Push.");
    return validatePushKeys({ publicKey, privateKey });
  }
  mkdirSync3(dirname3(filename), { recursive: true, mode: 448 });
  try {
    writeFileSync2(filename, JSON.stringify(webpush.generateVAPIDKeys()), { flag: "wx", mode: 384 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  chmodSync3(filename, 384);
  return validatePushKeys(JSON.parse(readFileSync2(filename, "utf8")));
}
async function loadDatabasePushKeys(store, environment = process.env) {
  if (environment.BRAVUS_PUSH_PUBLIC_KEY || environment.BRAVUS_PUSH_PRIVATE_KEY) return loadPushKeys("", environment);
  return store.sql.transaction(async (database) => {
    await database.exec("CREATE TABLE IF NOT EXISTS push_server_keys (id INTEGER PRIMARY KEY CHECK(id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL)");
    const saved = await database.prepare("SELECT public_key, private_key FROM push_server_keys WHERE id = 1").get();
    if (saved) return validatePushKeys({ publicKey: String(saved.public_key), privateKey: String(saved.private_key) });
    const keys = validatePushKeys(webpush.generateVAPIDKeys());
    await database.prepare("INSERT INTO push_server_keys (id, public_key, private_key) VALUES (1, ?, ?)").run(keys.publicKey, keys.privateKey);
    return keys;
  });
}
function subscriptionTable(target) {
  return target.role === "admin" ? { table: "admin_push_subscriptions", column: "admin_scope" } : { table: "push_subscriptions", column: "attendant_id" };
}
function validateSubscription(input) {
  if (!input || typeof input !== "object") throw new PortalError(400, "Inscri\xE7\xE3o de notifica\xE7\xF5es inv\xE1lida.");
  const data = input;
  try {
    if (typeof data.endpoint !== "string" || data.endpoint.length > 4096) throw new Error();
    const url = new URL(data.endpoint);
    const allowed = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(url.hostname) || url.hostname.endsWith(".notify.windows.com");
    if (url.protocol !== "https:" || url.username || url.password || url.port || !allowed) throw new Error();
    if (!data.keys || typeof data.keys.p256dh !== "string" || typeof data.keys.auth !== "string" || !/^[\w-]{87}$/.test(data.keys.p256dh) || !/^[\w-]{22}$/.test(data.keys.auth) || Buffer.from(data.keys.auth, "base64url").length !== 16 || Buffer.from(data.keys.p256dh, "base64url").length !== 65) throw new Error();
    ECDH.convertKey(Buffer.from(data.keys.p256dh, "base64url"), "prime256v1");
  } catch {
    throw new PortalError(400, "Use uma inscri\xE7\xE3o v\xE1lida do servi\xE7o de notifica\xE7\xF5es do navegador.");
  }
  return { endpoint: data.endpoint, keys: { p256dh: data.keys.p256dh, auth: data.keys.auth } };
}
var PushService = class {
  store;
  keys;
  sender;
  constructor(store, keys, sender = webpush.sendNotification) {
    this.store = store;
    this.keys = keys;
    this.sender = sender;
  }
  async configFor(target) {
    const { table, column } = subscriptionTable(target);
    const subscriptionIds = (await this.store.sql.prepare(`SELECT endpoint_hash FROM ${table} WHERE ${column} = ?`).all(target.id)).map((row) => String(row.endpoint_hash));
    return { publicKey: this.keys.publicKey, subscriptionIds };
  }
  async subscribeFor(target, input) {
    const data = validateSubscription(input), { table, column } = subscriptionTable(target);
    const id = createHash3("sha256").update(data.endpoint).digest("hex");
    return this.store.sql.transaction(async (database) => {
      const exists = await database.prepare(`SELECT endpoint_hash FROM ${table} WHERE endpoint_hash = ? AND ${column} = ?`).get(id, target.id);
      const count = Number((await database.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`).get(target.id)).count);
      if (!exists && count >= 5) throw new PortalError(400, "O limite \xE9 de cinco aparelhos por acesso.");
      await database.prepare(`INSERT INTO ${table} (endpoint_hash, ${column}, subscription) VALUES (?, ?, ?) ON CONFLICT(endpoint_hash) DO UPDATE SET ${column} = excluded.${column}, subscription = excluded.subscription`).run(id, target.id, JSON.stringify(data));
      return { id };
    });
  }
  async unsubscribeFor(target, input) {
    const { table, column } = subscriptionTable(target);
    const id = input?.id;
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new PortalError(400, "Inscri\xE7\xE3o inv\xE1lida.");
    await this.store.sql.prepare(`DELETE FROM ${table} WHERE endpoint_hash = ? AND ${column} = ?`).run(id, target.id);
    return { saved: true };
  }
  config(auth) {
    return this.configFor({ role: "attendant", id: auth.id });
  }
  subscribe(auth, input) {
    return this.subscribeFor({ role: "attendant", id: auth.id }, input);
  }
  unsubscribe(auth, input) {
    return this.unsubscribeFor({ role: "attendant", id: auth.id }, input);
  }
  adminConfig(scope) {
    return this.configFor({ role: "admin", id: scope });
  }
  adminSubscribe(scope, input) {
    return this.subscribeFor({ role: "admin", id: scope }, input);
  }
  adminUnsubscribe(scope, input) {
    return this.unsubscribeFor({ role: "admin", id: scope }, input);
  }
  async notifySale(auth, batch) {
    const active = await this.store.sql.prepare("SELECT id FROM attendants WHERE id = ? AND active = 1").get(auth.id);
    if (!active) return;
    const profile = await this.store.profile(auth), amount = batch.sales.reduce((sum, sale) => sum + amountToCents(sale.amount), 0);
    await this.sendTo({ role: "attendant", id: auth.id }, { title: "Lucro Certo Pay \xB7 Nova venda aprovada", body: renderSaleAlert(profile.saleAlertTemplate, amount, batch.sales.length, profile.name) });
  }
  async notifyAdminSale(scope, auth, batch) {
    const amount = batch.sales.reduce((sum, sale) => sum + amountToCents(sale.amount), 0);
    await this.notifyAdminAmount(scope, amount);
  }
  async notifyAdminCheckoutSale(scope, sale) {
    if (!Number.isSafeInteger(sale.amountCents) || sale.amountCents <= 0) return;
    await this.notifyAdminAmount(scope, sale.amountCents);
  }
  /** Alerta para a conta vinculada ao pagamento (atendente ou parceiro ativo). */
  async notifyAttendantCheckoutSale(accountId, sale) {
    if (!Number.isSafeInteger(sale.amountCents) || sale.amountCents <= 0) return;
    const active = await this.store.sql.prepare("SELECT id FROM attendants WHERE id = ? AND active = 1").get(String(accountId));
    if (!active) return;
    const profile = await this.store.profile({ id: String(accountId) }).catch(() => null);
    const startedAt = Date.now();
    const sent = await this.sendTo({ role: "attendant", id: String(accountId) }, { title: "Lucro Certo Pay \xB7 Nova venda aprovada", body: renderSaleAlert(profile?.saleAlertTemplate ?? DEFAULT_SALE_ALERT, sale.amountCents, 1, profile?.name ?? ""), tag: `bravus-venda-${randomUUID3()}` });
    console.log(JSON.stringify({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), event: "checkout_sale_push", target: "attendant", accountId: String(accountId).substring(0, 8), tried: sent.tried, ok: sent.ok, ms: Date.now() - startedAt }));
  }
  async notifyAdminAmount(scope, amount) {
    await this.sendTo({ role: "admin", id: scope }, { title: "Lucro Certo Pay \xB7 Nova venda aprovada", body: `Voc\xEA recebeu ${money(amount)}`, target: "admin", tag: `bravus-admin-venda-${randomUUID3()}` });
  }
  async sendTo(target, message) {
    const { table, column } = subscriptionTable(target), payload = JSON.stringify(message);
    const rows2 = await this.store.sql.prepare(`SELECT endpoint_hash, subscription FROM ${table} WHERE ${column} = ?`).all(target.id);
    const results = await Promise.allSettled(rows2.map(async (row) => {
      try {
        const delivery = this.sender(JSON.parse(String(row.subscription)), payload, { vapidDetails: { ...this.keys, subject: process.env.BRAVUS_PUSH_SUBJECT ?? "https://github.com/luizesantos777/BRAVUS" }, TTL: 600, timeout: 5e3, ...process.env.HTTPS_PROXY ? { proxy: process.env.HTTPS_PROXY } : {} });
        delivery.catch(() => void 0);
        await Promise.race([delivery, new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Entrega de notifica\xE7\xE3o expirada.")), PUSH_DELIVERY_TIMEOUT_MS);
          timer.unref();
        })]);
        return true;
      } catch (error) {
        if ([404, 410].includes(error.statusCode ?? 0)) await this.store.sql.prepare(`DELETE FROM ${table} WHERE endpoint_hash = ? AND ${column} = ?`).run(String(row.endpoint_hash), target.id);
        return false;
      }
    }));
    return { tried: rows2.length, ok: results.filter((result) => result.status === "fulfilled" && result.value).length };
  }
};

// server/backups.ts
import { createHash as createHash4, randomUUID as randomUUID4 } from "node:crypto";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { get, put, del, issueSignedToken, presignUrl } from "@vercel/blob";
var compress = promisify(gzip);
var decompress = promisify(gunzip);
var MAX_BYTES = 128 * 1024 * 1024;
var TABLES = ["attendants", "partner_team_members", "checkouts", "schema_migrations", "batches", "receipts", "sales", "partner_team_sales", "partner_team_refunds", "costs", "payouts", "gateway_withdrawals", "push_subscriptions", "admin_push_subscriptions", "push_server_keys", "backup_runs", "audit_events"];
var TABLES_ADDED_AFTER_FIRST_BACKUP = /* @__PURE__ */ new Set(["gateway_withdrawals", "partner_team_members", "partner_team_sales", "partner_team_refunds"]);
var hash = (bytes) => createHash4("sha256").update(bytes).digest("hex");
var pathFor = (id) => {
  if (!/^(daily-\d{4}-\d{2}-\d{2}(?:-[a-f0-9-]{36})?|manual-[a-f0-9-]{36})$/.test(id)) throw new PortalError(400, "Identificador do backup inv\xE1lido.");
  return `bravus-backups/${id}.json.gz`;
};
async function createArchive(store, backupId) {
  const archive = await store.sql.transaction(async (db) => {
    const tables = [];
    let size = 0;
    for (const name of TABLES) {
      const columns = (await db.prepare(`PRAGMA table_info(${name})`).all()).map((column) => String(column.name));
      const rows2 = (await db.prepare(`SELECT * FROM ${name}`).all()).map((row) => columns.map((column) => {
        const value = row[column];
        if (value instanceof Uint8Array) return { binary: Buffer.from(value).toString("base64") };
        if (value === null || typeof value === "string" || typeof value === "number" && Number.isSafeInteger(value)) return value;
        throw new Error("Unsupported backup value");
      }));
      const table = { name, columns, rows: rows2 };
      size += Buffer.byteLength(JSON.stringify(table));
      if (size > MAX_BYTES) throw new PortalError(413, "A c\xF3pia ultrapassou o limite de 128 MB. O armazenamento precisa ser ampliado.");
      tables.push(table);
    }
    return { format: "bravus-backup", version: 1, createdAt: (/* @__PURE__ */ new Date()).toISOString(), ...backupId ? { backupId } : {}, tables };
  }, "read");
  return compress(Buffer.from(JSON.stringify(archive)));
}
async function decodeArchive(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error("Invalid backup size");
  const archive = JSON.parse((await decompress(bytes, { maxOutputLength: MAX_BYTES + 1024 * 1024 })).toString("utf8"));
  if (archive.format !== "bravus-backup" || archive.version !== 1 || !Array.isArray(archive.tables)) throw new Error("Invalid backup format");
  const names = new Set(archive.tables.map((table) => table.name));
  const knownNames = new Set(TABLES);
  if (names.size !== archive.tables.length || [...names].some((name) => !knownNames.has(name)) || TABLES.some((name) => !TABLES_ADDED_AFTER_FIRST_BACKUP.has(name) && !names.has(name))) throw new Error("Invalid backup format");
  return archive;
}
async function importArchive(db, archive) {
  const occupied = await db.prepare("SELECT EXISTS(SELECT 1 FROM attendants) OR EXISTS(SELECT 1 FROM audit_events) OR EXISTS(SELECT 1 FROM gateway_withdrawals) AS occupied").get();
  if (Number(occupied?.occupied)) throw new Error("Recovery requires an empty database");
  await db.transaction(async (connection) => {
    for (const name of [...TABLES].reverse()) if (name !== "audit_events") await connection.prepare(`DELETE FROM ${name}`).run();
    for (const name of TABLES) {
      const table = archive.tables.find((item) => item.name === name);
      if (!table) continue;
      const expected = (await connection.prepare(`PRAGMA table_info(${name})`).all()).map((column) => String(column.name));
      const optional = name === "attendants" ? ["account_kind", "partner_fee_rules", "checkout_domain", "checkout_domain_extension", "gateway_provider", "gateway_provider_extension"] : name === "costs" ? ["partner_ads_cents"] : name === "sales" ? ["gateway_cost_cents"] : name === "partner_team_sales" ? ["full_tariff"] : [];
      const required = Array.isArray(table.columns) ? expected.filter((column) => !optional.includes(column) || table.columns.includes(column)) : expected;
      if (!Array.isArray(table.columns) || table.columns.length !== required.length || new Set(table.columns).size !== required.length || table.columns.some((column) => !required.includes(column)) || !Array.isArray(table.rows)) throw new Error("Invalid backup columns");
      const statement = connection.prepare(`INSERT INTO ${name} (${table.columns.map((column) => '"' + column + '"').join(",")}) VALUES (${table.columns.map(() => "?").join(",")})`);
      for (const row of table.rows) {
        if (!Array.isArray(row) || row.length !== table.columns.length) throw new Error("Invalid backup row");
        const values = row.map((value) => {
          if (value === null || typeof value === "string" || typeof value === "number" && Number.isSafeInteger(value)) return value;
          if (value && typeof value === "object" && Object.keys(value).length === 1 && typeof value.binary === "string" && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.binary)) return Buffer.from(value.binary, "base64");
          throw new Error("Invalid backup value");
        });
        await statement.run(...values);
      }
      if (Number((await connection.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get()).count) !== table.rows.length) throw new Error("Backup row count mismatch");
    }
    if ((await connection.prepare("PRAGMA foreign_key_check").all()).length || (await connection.prepare("PRAGMA quick_check").all()).some((row) => Object.values(row)[0] !== "ok")) throw new Error("Backup integrity check failed");
  });
}
async function restoreArchive(bytes, destination) {
  const archive = await decodeArchive(bytes);
  if (archive.backupId) pathFor(archive.backupId);
  await importArchive(destination.sql, archive);
  if (archive.backupId) await destination.sql.prepare("UPDATE backup_runs SET status = 'verified', verified_at = ?, size_bytes = ?, sha256 = ?, error = '' WHERE id = ?").run((/* @__PURE__ */ new Date()).toISOString(), bytes.length, hash(bytes), archive.backupId);
}
async function verifyArchive(bytes) {
  const copy = await PortalStore.open(":memory:");
  try {
    await restoreArchive(bytes, copy);
  } finally {
    copy.close();
  }
}
function privateBlob(token, signing = { issue: issueSignedToken, url: presignUrl }) {
  return {
    destination: "private-blob",
    async write(id, bytes) {
      await put(pathFor(id), bytes, { access: "private", token, addRandomSuffix: false, allowOverwrite: false, contentType: "application/gzip", cacheControlMaxAge: 60 });
    },
    async read(id) {
      const result = await get(pathFor(id), { access: "private", token });
      if (!result || result.statusCode !== 200) throw new Error("Backup not found");
      const reader = result.stream.getReader(), parts = [];
      let size = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > MAX_BYTES) throw new Error("Backup exceeds size limit");
          parts.push(Buffer.from(next.value));
        }
      } finally {
        await reader.cancel().catch(() => void 0);
      }
      return Buffer.concat(parts);
    },
    async remove(id) {
      await del(pathFor(id), { token });
    },
    async downloadUrl(id) {
      const pathname = pathFor(id), validUntil = Date.now() + 2 * 6e4;
      const signed = await signing.issue({ token, pathname, operations: ["get"], validUntil });
      const options = { operation: "get", pathname, access: "private", validUntil, useCache: false };
      return (await signing.url(signed, options)).presignedUrl;
    }
  };
}
var BackupService = class {
  store;
  storage;
  scheduled;
  constructor(store, storage, scheduled = false) {
    this.store = store;
    this.storage = storage;
    this.scheduled = scheduled;
  }
  async status() {
    const records = await this.store.sql.prepare("SELECT id, kind, status, started_at AS startedAt, verified_at AS verifiedAt, size_bytes AS sizeBytes, error FROM backup_runs ORDER BY started_at DESC LIMIT 50").all();
    return { configured: this.storage !== null, destination: this.storage?.destination ?? "unconfigured", scheduled: this.scheduled, automatic: !this.storage ? "Aguardando armazenamento privado" : this.scheduled ? "Todos os dias, \xE0s 03h de Bras\xEDlia" : "Uma c\xF3pia por dia ao abrir o painel", retentionDays: 30, records };
  }
  async run(kind, now = /* @__PURE__ */ new Date()) {
    if (!this.storage) throw new PortalError(503, "Conecte um armazenamento Blob privado ao projeto na Vercel para ativar os backups.");
    const day = kind === "daily" ? businessToday(now) : null;
    let id = kind === "daily" ? "daily-" + day + "-" + randomUUID4() : "manual-" + randomUUID4();
    const startedAt = now.toISOString();
    const existing = await this.store.sql.transaction(async (db) => {
      const previous = day ? await db.prepare("SELECT id FROM backup_runs WHERE day_key = ? AND status = 'verified'").get(day) : void 0;
      if (previous) {
        id = String(previous.id);
        return true;
      }
      if (await db.prepare("SELECT id FROM backup_runs WHERE status = 'running' AND started_at > ?").get(new Date(now.getTime() - 10 * 6e4).toISOString())) throw new PortalError(409, "Uma c\xF3pia de seguran\xE7a j\xE1 est\xE1 em andamento. Aguarde a conclus\xE3o.");
      await db.prepare("UPDATE backup_runs SET status = 'failed', error = 'A c\xF3pia foi interrompida. Tente novamente.' WHERE status = 'running'").run();
      await db.prepare("INSERT INTO backup_runs (id, kind, status, started_at, day_key) VALUES (?, ?, 'running', ?, ?)").run(id, kind, startedAt, day);
      return false;
    });
    if (!existing) {
      try {
        const archive = await createArchive(this.store, id), checksum = hash(archive);
        await this.storage.write(id, archive);
        const downloaded = await this.storage.read(id);
        if (hash(downloaded) !== checksum) throw new Error("Backup checksum mismatch");
        await verifyArchive(downloaded);
        await this.store.sql.prepare("UPDATE backup_runs SET status = 'verified', verified_at = ?, size_bytes = ?, sha256 = ? WHERE id = ?").run((/* @__PURE__ */ new Date()).toISOString(), downloaded.length, checksum, id);
      } catch {
        const message = "N\xE3o foi poss\xEDvel criar e verificar esta c\xF3pia. O \xFAltimo backup v\xE1lido foi preservado.";
        await this.store.sql.prepare("UPDATE backup_runs SET status = 'failed', error = ? WHERE id = ?").run(message, id);
        throw new PortalError(503, message);
      }
      const cutoff = new Date(now.getTime() - 30 * 864e5).toISOString();
      for (const record of await this.store.sql.prepare("SELECT id FROM backup_runs WHERE started_at < ? AND id <> ?").all(cutoff, id)) {
        try {
          await this.storage.remove(String(record.id));
          await this.store.sql.prepare("DELETE FROM backup_runs WHERE id = ?").run(String(record.id));
        } catch {
        }
      }
    }
    return await this.store.sql.prepare("SELECT id, kind, status, started_at AS startedAt, verified_at AS verifiedAt, size_bytes AS sizeBytes, error FROM backup_runs WHERE id = ?").get(id);
  }
  async download(id) {
    pathFor(id);
    const record = await this.store.sql.prepare("SELECT sha256 FROM backup_runs WHERE id = ? AND status = 'verified'").get(id);
    if (!this.storage || !record) throw new PortalError(404, "C\xF3pia verificada n\xE3o encontrada.");
    try {
      const bytes = await this.storage.read(id);
      if (hash(bytes) !== record.sha256) throw new Error("Backup checksum mismatch");
      return bytes;
    } catch {
      throw new PortalError(503, "N\xE3o foi poss\xEDvel conferir a integridade desta c\xF3pia. Tente novamente ou use outra c\xF3pia verificada.");
    }
  }
  async downloadUrl(id) {
    pathFor(id);
    if (!this.storage?.downloadUrl) return null;
    if (!await this.store.sql.prepare("SELECT id FROM backup_runs WHERE id = ? AND status = 'verified'").get(id)) throw new PortalError(404, "C\xF3pia verificada n\xE3o encontrada.");
    try {
      const url = new URL(await this.storage.downloadUrl(id));
      if (url.protocol !== "https:" || !url.hostname.endsWith(".blob.vercel-storage.com") || url.username || url.password) throw new Error("Invalid private download");
      return url.href;
    } catch {
      throw new PortalError(503, "N\xE3o foi poss\xEDvel autorizar o download privado. Tente novamente.");
    }
  }
};

// server/gateway-sync.ts
function gatewaySyncView(config, status) {
  const active = config?.active;
  const pix = active?.amountLimits?.pix ?? null;
  return {
    ...status,
    activeProvider: active?.provider ?? null,
    activeCost: active?.cost ?? null,
    activeMinAmountCents: pix?.minCents ?? null,
    activeMaxAmountCents: pix?.maxCents ?? null,
    fallback: config ? { enabled: config.fallback.enabled, autoSwitch: config.fallback.autoSwitch, order: config.fallback.order } : null
  };
}
var isIntegerOrNull = (value) => value === null || Number.isSafeInteger(value);
var MIN_SYNC_TOKEN_LENGTH = 32;
function cost(value) {
  if (value === null || value === void 0) return null;
  if (!value || typeof value !== "object") throw new Error("Custo de gateway invalido.");
  const item = value;
  if (!Number.isSafeInteger(item.basisPoints) || Number(item.basisPoints) < 0 || Number(item.basisPoints) > 1e4 || !Number.isSafeInteger(item.fixedCents) || Number(item.fixedCents) < 0 || Number(item.fixedCents) > 1e8 || item.rounding !== "nearest" && item.rounding !== "up") throw new Error("Custo de gateway invalido.");
  return { basisPoints: Number(item.basisPoints), fixedCents: Number(item.fixedCents), rounding: item.rounding };
}
function limits(value) {
  if (!value || typeof value !== "object") throw new Error("Limites de gateway invalidos.");
  const source = value;
  const read = (raw) => {
    if (raw === null) return null;
    if (!raw || typeof raw !== "object") throw new Error("Limites de gateway invalidos.");
    const item = raw;
    if (!isIntegerOrNull(item.minCents) || !isIntegerOrNull(item.maxCents) || item.minCents !== null && Number(item.minCents) < 0 || item.maxCents !== null && Number(item.maxCents) < 0 || item.minCents !== null && item.maxCents !== null && Number(item.minCents) > Number(item.maxCents)) {
      throw new Error("Limites de gateway invalidos.");
    }
    return { minCents: item.minCents === null ? null : Number(item.minCents), maxCents: item.maxCents === null ? null : Number(item.maxCents) };
  };
  return { pix: read(source.pix), credit_card: read(source.credit_card) };
}
function parseGatewayConfig(value) {
  if (!value || typeof value !== "object") throw new Error("Configuracao de gateway invalida.");
  const source = value;
  const active = source.active;
  const fallback = source.fallback;
  if (source.schema !== 1 || !Number.isSafeInteger(source.generatedAt) || typeof source.revision !== "string" || !source.revision || !active || typeof active !== "object" || !fallback || typeof fallback !== "object" || !Array.isArray(source.providers)) {
    throw new Error("Configuracao de gateway invalida.");
  }
  const activeValue = active;
  const fallbackValue = fallback;
  if (!isGatewayProviderId(activeValue.provider) || typeof activeValue.suspended !== "boolean" || typeof activeValue.configured !== "boolean" || typeof activeValue.excluded !== "boolean" || !Array.isArray(fallbackValue.order) || typeof fallbackValue.enabled !== "boolean" || typeof fallbackValue.autoSwitch !== "boolean" || !fallbackValue.ticketRouting || typeof fallbackValue.ticketRouting !== "object") throw new Error("Configuracao de gateway invalida.");
  const order = fallbackValue.order.map((id) => {
    if (!isGatewayProviderId(id)) throw new Error("Configuracao de gateway invalida.");
    return id;
  });
  const providers = source.providers.map((raw) => {
    if (!raw || typeof raw !== "object") throw new Error("Gateway invalida.");
    const item = raw;
    if (!isGatewayProviderId(item.id) || typeof item.configured !== "boolean" || typeof item.excluded !== "boolean" || item.pausedUntil !== null && !Number.isSafeInteger(item.pausedUntil)) throw new Error("Gateway invalida.");
    return { id: item.id, configured: item.configured, excluded: item.excluded, cost: cost(item.cost), amountLimits: limits(item.amountLimits), pausedUntil: item.pausedUntil === null ? null : Number(item.pausedUntil) };
  });
  const ticketRouting = fallbackValue.ticketRouting;
  if (typeof ticketRouting.enabled !== "boolean" || !Array.isArray(ticketRouting.rules)) throw new Error("Roteamento de gateway invalido.");
  const rules = ticketRouting.rules.map((raw) => {
    if (!raw || typeof raw !== "object") throw new Error("Roteamento de gateway invalido.");
    const item = raw;
    if (!Number.isSafeInteger(item.aboveCents) || !isGatewayProviderId(item.gateway)) throw new Error("Roteamento de gateway invalido.");
    return { aboveCents: Number(item.aboveCents), gateway: item.gateway };
  });
  return { schema: 1, generatedAt: Number(source.generatedAt), revision: source.revision, active: { provider: activeValue.provider, suspended: activeValue.suspended, configured: activeValue.configured, excluded: activeValue.excluded, cost: cost(activeValue.cost), amountLimits: activeValue.amountLimits === null ? null : limits(activeValue.amountLimits) }, providers, fallback: { enabled: fallbackValue.enabled, autoSwitch: fallbackValue.autoSwitch, order, ticketRouting: { enabled: ticketRouting.enabled, rules } } };
}
var GatewayConfigSync = class {
  url;
  token;
  apply;
  running = null;
  nextAttempt = 0;
  snapshot = null;
  lastError = null;
  fetchedAt = null;
  constructor(url, token, apply) {
    this.url = url;
    this.token = token;
    this.apply = apply;
  }
  status() {
    if (!this.url || this.token.length < MIN_SYNC_TOKEN_LENGTH) return { configured: false, state: "not_configured", revision: this.snapshot?.revision ?? null, fetchedAt: this.fetchedAt, error: null };
    return { configured: true, state: this.lastError ? this.snapshot ? "stale" : "error" : "synced", revision: this.snapshot?.revision ?? null, fetchedAt: this.fetchedAt, error: this.lastError };
  }
  view() {
    return gatewaySyncView(this.snapshot, this.status());
  }
  async refresh() {
    if (!this.url || this.token.length < MIN_SYNC_TOKEN_LENGTH) return;
    if (this.running) return this.running;
    if (Date.now() < this.nextAttempt) return;
    this.nextAttempt = Date.now() + 3e4;
    this.running = (async () => {
      try {
        const response = await fetch(this.url, { headers: { Authorization: "Bearer " + this.token, Accept: "application/json" }, signal: AbortSignal.timeout(5e3), cache: "no-store" });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const config = parseGatewayConfig(await response.json());
        if (this.snapshot?.revision === config.revision) {
          this.lastError = null;
          this.fetchedAt = (/* @__PURE__ */ new Date()).toISOString();
          return;
        }
        await this.apply(config);
        this.snapshot = config;
        this.lastError = null;
        this.fetchedAt = (/* @__PURE__ */ new Date()).toISOString();
      } catch (error) {
        this.lastError = error instanceof Error ? error.message.slice(0, 160) : "Falha de sincronizacao.";
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }
};

// server/gateway-withdrawals.ts
import { createHash as createHash5, randomUUID as randomUUID5 } from "node:crypto";
var checkoutBeehiveUrl = "https://pagamento.bravuspix.shop/api/integrations/omega-beehive";
var quoteLifetime = 10 * 6e4;
var confirmId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
var maxCents = 2147483647;
var credentialErrors = /* @__PURE__ */ new Set([
  "BEEHIVE_SECRET_FORMAT",
  "BEEHIVE_PUBLIC_FORMAT",
  "BEEHIVE_KEY_REJECTED",
  "BEEHIVE_COMPANY_UNCONFIRMED",
  "BEEHIVE_COMPANY_BLOCKED",
  "BEEHIVE_VALIDATION_UNAVAILABLE",
  "BEEHIVE_SAVE_UNAVAILABLE"
]);
var digits = (value) => typeof value === "string" ? value.replace(/\D/g, "") : "";
var positive = (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
var cents = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maxCents;
var fields = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
function validBank(value, document) {
  const bank = fields(value);
  if (bank.isActive !== true || !positive(bank.id) || digits(bank.documentNumber) !== document) return null;
  const { id, bankCode, agencyNumber, accountNumber, accountDigit, type, legalName, documentType } = bank;
  if (typeof bankCode !== "string" || !/^\d{1,8}$/.test(bankCode) || typeof agencyNumber !== "string" || !/^\d{1,12}$/.test(agencyNumber) || typeof accountNumber !== "string" || !/^\d{1,20}$/.test(accountNumber) || typeof accountDigit !== "string" || !/^[0-9A-Za-z]{1,4}$/.test(accountDigit) || type !== "conta_corrente" && type !== "conta_poupanca" || typeof legalName !== "string" || !legalName.trim() || legalName.length > 150 || documentType !== "cpf" && documentType !== "cnpj") return null;
  return {
    summary: { id: String(id), label: `Banco ${bankCode} \xB7 conta \u2022\u2022\u2022\u2022${accountNumber.slice(-4)}-${accountDigit}`, holder: legalName },
    payload: { bankCode, agencyNumber, accountNumber, accountDigit, type, legalName, documentNumber: document, documentType }
  };
}
function display(row) {
  return {
    id: String(row.id),
    provider: row.provider,
    amountCents: Number(row.amount_cents),
    feeCents: row.fee_cents == null ? null : Number(row.fee_cents),
    bank: JSON.parse(String(row.bank_summary)),
    status: row.status,
    providerId: row.provider_id == null ? null : String(row.provider_id),
    createdAt: String(row.created_at)
  };
}
var BeehiveResponseError = class extends Error {
  httpStatus;
  code;
  constructor(httpStatus, code, message) {
    super(message ?? "Beehive response error");
    this.httpStatus = httpStatus;
    this.code = code;
  }
};
var GatewayWithdrawals = class {
  db;
  env;
  transport;
  constructor(db, env, transport = fetch) {
    this.db = db;
    this.env = env;
    this.transport = transport;
  }
  async saveBeehiveCredentials(input) {
    const { publicKey, secretKey } = fields(input);
    try {
      const result = fields(await this.checkoutRequest({ action: "save", publicKey, secretKey }));
      if (result.configured !== true) throw new Error("Checkout response not confirmed");
    } catch (error) {
      if (error instanceof BeehiveResponseError && error.code && credentialErrors.has(error.code) && [400, 422, 503].includes(error.httpStatus))
        throw new PortalError(error.httpStatus, error.message, error.code);
      if (error instanceof BeehiveResponseError && error.httpStatus === 400)
        throw new PortalError(400, "Informe as chaves p\xFAblica e secreta da Beehive.");
      if (error instanceof BeehiveResponseError && error.httpStatus === 422)
        throw new PortalError(422, "A Beehive n\xE3o confirmou a chave secreta ou a empresa. Confira a chave e as permiss\xF5es.");
      throw new PortalError(503, "N\xE3o foi poss\xEDvel confirmar a atualiza\xE7\xE3o das chaves no Checkout.");
    }
    return { configured: true };
  }
  async checkoutRequest(body) {
    const token = this.env.CHECKOUT_BEEHIVE_TOKEN ?? "";
    if (token.length < 32) throw new PortalError(503, "A integra\xE7\xE3o da Beehive com o Checkout est\xE1 indispon\xEDvel.");
    const response = await this.transport(checkoutBeehiveUrl, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(42e3),
      headers: { Accept: "application/json", Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      const error = fields(await response.json().catch(() => null));
      throw new BeehiveResponseError(
        response.status,
        typeof error.code === "string" ? error.code : void 0,
        typeof error.error === "string" ? error.error : void 0
      );
    }
    return response.json();
  }
  async account() {
    try {
      const view = fields(await this.checkoutRequest({ action: "account" }));
      const company = fields(view.company), balance = fields(view.balance), recipient = fields(company.defaultRecipient);
      const document = digits(fields(recipient.document).number);
      if (!positive(company.id) || !positive(recipient.id) || recipient.id !== balance.recipientId || !cents(balance.amount) || ![11, 14].includes(document.length) || typeof view.revision !== "string" || !/^[a-f0-9]{64}$/.test(view.revision) || !Array.isArray(view.banks)) throw Error("Unexpected account data");
      const permission = fields(company.permissions);
      const banks = view.banks.map((bank) => validBank(bank, document)).filter((bank) => bank !== null);
      let reason;
      if (company.blocked === true || company.apiBlocked === true || permission.transferEnabled !== true || permission.transferWithSecretEnabled !== true)
        reason = "A Beehive n\xE3o liberou saques com a chave da API desta conta.";
      else if (!cents(permission.transferPriceCents) || (permission.transferPricePercent ?? 0) !== 0 || !positive(permission.maxTransferAmount))
        reason = "A Beehive n\xE3o retornou uma tarifa fixa e um limite confirmados.";
      else if (!banks.length) reason = "A Beehive n\xE3o retornou uma conta banc\xE1ria ativa de mesma titularidade.";
      return {
        revision: view.revision,
        companyId: company.id,
        recipientId: recipient.id,
        balanceCents: balance.amount,
        feeCents: cents(permission.transferPriceCents) ? permission.transferPriceCents : 0,
        maxAmount: positive(permission.maxTransferAmount) ? permission.maxTransferAmount : 0,
        banks,
        reason
      };
    } catch (error) {
      if (error instanceof BeehiveResponseError && error.code === "BEEHIVE_KEY_REJECTED")
        throw new PortalError(503, "A Beehive recusou a chave compartilhada. Atualize as credenciais em um dos pain\xE9is.");
      if (error instanceof BeehiveResponseError && error.code === "BEEHIVE_ACCOUNT_SCOPE")
        throw new PortalError(503, "A chave compartilhada precisa de permiss\xE3o da Beehive para consultar saldo e contas banc\xE1rias.");
      throw new PortalError(503, "N\xE3o foi poss\xEDvel verificar o saldo e o destino na Beehive.");
    }
  }
  async beehiveView() {
    try {
      const a = await this.account();
      return { balanceCents: a.balanceCents, available: !a.reason, reason: a.reason, banks: a.banks.map((bank) => bank.summary) };
    } catch (cause) {
      return { balanceCents: null, available: false, banks: [], reason: cause.message };
    }
  }
  async view() {
    const [history, beehive] = await Promise.all([
      this.db.prepare("SELECT * FROM gateway_withdrawals WHERE status <> 'draft' ORDER BY created_at DESC LIMIT 25").all(),
      this.beehiveView()
    ]);
    return { accounts: {
      beehive,
      poseidon: { balanceCents: null, available: false, banks: [], reason: "Saque pendente de valida\xE7\xE3o com a API da Poseidon." }
    }, history: history.map(display) };
  }
  async eligible(amount, bankId) {
    const a = await this.account();
    if (a.reason) throw new PortalError(409, a.reason);
    const bank = a.banks.find((option) => option.summary.id === bankId);
    if (!bank) throw new PortalError(409, "Selecione uma conta banc\xE1ria ativa da empresa.");
    if (amount > a.maxAmount || amount + a.feeCents > a.balanceCents) throw new PortalError(400, "O valor com a taxa excede o saldo ou o limite do saque.");
    const fingerprint = createHash5("sha256").update(JSON.stringify([a.revision, a.companyId, a.recipientId, bank.payload])).digest("hex");
    return { a, bank, fingerprint };
  }
  async quote(input) {
    const value = fields(input);
    if (value.provider !== "beehive") throw new PortalError(409, "Saque indispon\xEDvel para este gateway.");
    if (typeof value.amount !== "string" || typeof value.bankId !== "string" || !/^\d{1,16}$/.test(value.bankId))
      throw new PortalError(400, "Informe o valor e a conta banc\xE1ria cadastrada.");
    let amount;
    try {
      amount = amountToCents(value.amount);
    } catch {
      throw new PortalError(400, "Informe um valor v\xE1lido em reais.");
    }
    if (!cents(amount) || amount === 0) throw new PortalError(400, "Informe um valor v\xE1lido em reais.");
    const { a, bank, fingerprint } = await this.eligible(amount, value.bankId);
    const id = randomUUID5(), createdAt = (/* @__PURE__ */ new Date()).toISOString();
    await this.db.prepare(`INSERT INTO gateway_withdrawals
      (id, provider, amount_cents, fee_cents, bank_summary, destination_hash, created_at, status)
      VALUES (?, 'beehive', ?, ?, ?, ?, ?, 'draft')`).run(id, amount, a.feeCents, JSON.stringify(bank.summary), fingerprint, createdAt);
    return { id, provider: "beehive", amountCents: amount, feeCents: a.feeCents, bank: bank.summary, status: "draft", providerId: null, createdAt };
  }
  async row(id) {
    if (!confirmId.test(id)) throw new PortalError(404, "Saque n\xE3o encontrado.");
    const row = await this.db.prepare("SELECT * FROM gateway_withdrawals WHERE id=?").get(id);
    if (!row) throw new PortalError(404, "Saque n\xE3o encontrado.");
    return row;
  }
  async copyResult(id, amount, value, expectedProviderId) {
    const x = fields(value);
    if (!positive(x.id) || expectedProviderId !== void 0 && String(x.id) !== expectedProviderId || x.externalRef !== id || x.amount !== amount || !cents(x.fee) || typeof x.status !== "string") throw Error("Transfer identity mismatch");
    const states = { pending: "pending", bank_processing: "pending", success: "paid", failed: "failed" };
    const status = states[x.status];
    if (typeof status !== "string") throw Error("Unsupported transfer status");
    await this.db.prepare("UPDATE gateway_withdrawals SET provider_id=?,fee_cents=?,status=? WHERE id=? AND status IN ('sending','pending','unknown')").run(String(x.id), x.fee, status, id);
  }
  async confirm(id) {
    const row = await this.row(id), accepted = display(row);
    if (accepted.status !== "draft") return accepted;
    if (accepted.provider !== "beehive") throw new PortalError(409, "Saque indispon\xEDvel para este gateway.");
    if (Date.now() - Date.parse(accepted.createdAt) > quoteLifetime) throw new PortalError(409, "A pr\xE9via expirou. Confira novamente o valor e o destino.");
    const { a, bank, fingerprint } = await this.eligible(accepted.amountCents, accepted.bank.id);
    if (a.feeCents !== accepted.feeCents || fingerprint !== row.destination_hash)
      throw new PortalError(409, "A taxa ou a conta mudou. Gere uma nova pr\xE9via.");
    const claimed = await this.db.prepare(`UPDATE gateway_withdrawals SET status='sending'
      WHERE id=? AND status='draft'
      AND NOT EXISTS (SELECT 1 FROM gateway_withdrawals WHERE provider='beehive' AND status IN ('sending','unknown'))`).run(id);
    if (!claimed.changes) {
      const existing = display(await this.row(id));
      if (existing.status !== "draft") return existing;
      throw new PortalError(409, "Aguarde a confirma\xE7\xE3o do saque anterior antes de solicitar outro.");
    }
    try {
      const value = await this.checkoutRequest({
        action: "transfer",
        revision: a.revision,
        transfer: { amount: accepted.amountCents, recipientId: a.recipientId, externalRef: id, bankAccount: bank.payload }
      });
      await this.copyResult(id, accepted.amountCents, value);
    } catch (error) {
      if (error instanceof BeehiveResponseError && error.httpStatus === 409 && error.code === "BEEHIVE_ROTATED") {
        await this.db.prepare("UPDATE gateway_withdrawals SET status='draft' WHERE id=? AND status='sending'").run(id);
        throw new PortalError(409, "As chaves da Beehive mudaram. Gere uma nova pr\xE9via.");
      }
      const refused = error instanceof BeehiveResponseError && [400, 401, 403, 422].includes(error.httpStatus);
      await this.db.prepare("UPDATE gateway_withdrawals SET status=? WHERE id=? AND status='sending'").run(refused ? "failed" : "unknown", id);
    }
    return display(await this.row(id));
  }
  /** Only query the provider. This flow cannot quote, create or send a transfer. */
  async reconcile(input, actor) {
    const { providerId, debitCents, date } = fields(input);
    if (typeof providerId !== "string" || !/^[1-9]\d{0,15}$/.test(providerId) || !Number.isSafeInteger(Number(providerId)) || !cents(debitCents) || debitCents === 0 || typeof date !== "string" || !validDate(date) || date > businessToday())
      throw new PortalError(400, "Confira a refer\xEAncia, o d\xE9bito e a data do extrato.");
    const matches = (amount2, fee2) => debitCents === amount2 || debitCents === amount2 + fee2;
    const local = await this.db.prepare("SELECT amount_cents, fee_cents, created_at FROM gateway_withdrawals WHERE provider='beehive' AND provider_id=? AND status='paid'").get(providerId);
    if (local && local.fee_cents != null) {
      const fee2 = Number(local.fee_cents);
      return matches(Number(local.amount_cents), fee2) && businessToday(new Date(String(local.created_at))) === date ? { outcome: "existing", feeCents: fee2 } : { outcome: "unverified" };
    }
    let transfer;
    try {
      transfer = fields(await this.checkoutRequest({ action: "transferStatus", id: providerId }));
    } catch (cause) {
      if (cause instanceof BeehiveResponseError && cause.httpStatus === 404) return { outcome: "notFound" };
      throw new PortalError(503, "Consulta da Beehive indispon\xEDvel. A concilia\xE7\xE3o pode ser retomada.");
    }
    const { id, status, amount, fee, createdAt, recipientId, externalRef } = transfer;
    if (String(id) !== providerId || !positive(recipientId) || !cents(amount) || !amount || typeof createdAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(createdAt) || !Number.isFinite(Date.parse(createdAt)) || businessToday(new Date(createdAt)) !== date)
      return { outcome: "unverified" };
    if (status === "failed") return { outcome: "failed" };
    if (status === "pending" || status === "bank_processing" || status === "processed") return { outcome: "pending" };
    if (status !== "success" && status !== "transferred") return { outcome: "unverified" };
    if (fee == null) return { outcome: "missingFee" };
    if (!cents(fee) || !matches(amount, fee)) return { outcome: "unverified" };
    const account = await this.account();
    if (account.recipientId !== recipientId) return { outcome: "unverified" };
    const reference = typeof externalRef === "string" && confirmId.test(externalRef) ? externalRef : "";
    return this.db.transaction(async (db) => {
      const rows2 = await db.prepare("SELECT * FROM gateway_withdrawals WHERE provider='beehive' AND (provider_id=? OR id=?)").all(providerId, reference);
      if (rows2.length > 1) return { outcome: "unverified" };
      const prior = rows2[0];
      const key = prior ? String(prior.id) : randomUUID5();
      if (prior) {
        if (prior.provider_id != null && String(prior.provider_id) !== providerId || Number(prior.amount_cents) !== amount || businessToday(new Date(String(prior.created_at))) !== date)
          return { outcome: "unverified" };
        if (prior.status === "paid" && prior.fee_cents != null)
          return Number(prior.fee_cents) === fee ? { outcome: "existing", feeCents: fee } : { outcome: "unverified" };
        if (prior.status !== "paid" && (!["pending", "unknown", "sending"].includes(String(prior.status)) || reference !== key))
          return { outcome: "unverified" };
        await db.prepare("UPDATE gateway_withdrawals SET status='paid', provider_id=?, fee_cents=? WHERE id=?").run(providerId, fee, key);
      } else {
        const bank = { id: "", label: "Extrato Beehive", holder: "" };
        await db.prepare(`INSERT INTO gateway_withdrawals
          (id,provider,amount_cents,fee_cents,bank_summary,destination_hash,created_at,status,provider_id)
          VALUES (?,'beehive',?,?,?,'external',?,'paid',?)`).run(key, amount, fee, JSON.stringify(bank), new Date(createdAt).toISOString(), providerId);
      }
      await appendAudit(
        db,
        actor,
        "gateway.reconciled",
        key,
        "Saque Beehive",
        prior ? { status: String(prior.status) } : null,
        { status: "paid", amountCents: amount, feeCents: fee, date }
      );
      return { outcome: "imported", feeCents: fee };
    });
  }
  async refresh(id, input) {
    const current = display(await this.row(id));
    if (current.provider !== "beehive" || !["pending", "sending", "unknown"].includes(current.status)) return current;
    const providerId = current.providerId ?? fields(input).providerId;
    if (typeof providerId !== "string" || !/^[1-9]\d{0,15}$/.test(providerId))
      throw new PortalError(400, "Informe o identificador da transfer\xEAncia na Beehive.");
    try {
      const result = await this.checkoutRequest({ action: "transferStatus", id: providerId });
      await this.copyResult(id, current.amountCents, result, providerId);
      return display(await this.row(id));
    } catch {
      throw new PortalError(503, "A Beehive n\xE3o confirmou o status do saque. Tente atualizar mais tarde.");
    }
  }
};

// server/vercel.ts
var BODY_LIMIT2 = 4 * 1024 * 1024;
var StartupError = class extends Error {
  issue;
  databaseCode;
  constructor(issue, error) {
    super(issue);
    this.issue = issue;
    if (issue !== "database_initialization_failed") return;
    const known = /* @__PURE__ */ new Set(["SQLITE_ERROR", "SQLITE_BUSY", "SQLITE_BUSY_TIMEOUT", "SQLITE_AUTH", "SQLITE_READONLY", "SQLITE_CONSTRAINT", "SERVER_ERROR", "HRANA_PROTO_ERROR", "HRANA_CLOSED_ERROR", "TRANSACTION_CLOSED", "PROTOCOL_VERSION_ERROR", "ERR_INVALID_URL", "ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT"]);
    let current = error;
    for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
      const detail = current;
      if (detail.status === 401 || detail.status === 403) {
        this.databaseCode = "DATABASE_AUTH_FAILED";
        break;
      }
      if (typeof detail.code === "string" && known.has(detail.code)) this.databaseCode = detail.code;
      current = detail.cause;
    }
  }
};
function createVercelHandler(options = {}) {
  let initialized;
  const environment = options.environment ?? (() => process.env);
  const openStore = options.openStore ?? ((connection) => PortalStore.open(connection));
  async function initialize() {
    const env = environment(), url = env.TURSO_DATABASE_URL, authToken = env.TURSO_AUTH_TOKEN, key = env.BRAVUS_ADMIN_KEY;
    if (!url || !authToken || !key) throw new Error("SETUP_REQUIRED");
    let adminKey;
    try {
      adminKey = loadAdminKey("", key);
    } catch {
      throw new StartupError("admin_key_invalid");
    }
    let store;
    try {
      store = await openStore({ url, authToken });
    } catch (error) {
      throw new StartupError("database_initialization_failed", error);
    }
    try {
      const push = new PushService(store, await loadDatabasePushKeys(store, env));
      const allowedOrigins = (env.BRAVUS_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
      const backups = new BackupService(store, env.BLOB_READ_WRITE_TOKEN ? privateBlob(env.BLOB_READ_WRITE_TOKEN) : null, (env.CRON_SECRET?.length ?? 0) >= 32);
      const configUrl = env.CHECKOUT_CONFIG_URL ?? "https://bravus-atendimento-v2.luizlucrocerto.chatgpt.site/api/integrations/portal-config";
      const gatewaySync = new GatewayConfigSync(configUrl, env.CHECKOUT_CONFIG_TOKEN ?? "", (config) => store.setGatewayConfig(config));
      store.setGatewaySyncView(gatewaySync.view());
      const refreshGatewayConfig = async () => {
        await gatewaySync.refresh();
        store.setGatewaySyncView(gatewaySync.view());
      };
      const gatewayWithdrawals = new GatewayWithdrawals(store.sql, env);
      return createPortalHandler(store, { adminKey, allowedOrigins, push, backups, gatewayWithdrawals, cronSecret: env.CRON_SECRET, bodyLimit: BODY_LIMIT2, refreshGatewayConfig, manualSalesEnabled: options.manualSalesEnabled === true || env.BRAVUS_MANUAL_SALES === "1" });
    } catch {
      store.close();
      throw new StartupError("configuration_invalid");
    }
  }
  return async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const routed = url.searchParams.get("__bravus_path");
      if (routed !== null) {
        if (!/^[a-zA-Z0-9_/-]+(?:\.csv)?$/.test(routed)) {
          response.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          response.end(JSON.stringify({ error: "Recurso n\xE3o encontrado." }));
          return;
        }
        url.pathname = "/api/" + routed;
        url.searchParams.delete("__bravus_path");
        request.url = url.pathname + url.search;
      }
      if (!initialized) initialized = initialize().catch((error) => {
        initialized = void 0;
        throw error;
      });
      const handler = await initialized;
      await handler(request, response);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const env = environment();
      const missingVariables = ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN", "BRAVUS_ADMIN_KEY"].filter((name) => !env[name]);
      const missing = missingVariables.length > 0;
      response.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Retry-After": "30" });
      const diagnostics = error instanceof StartupError ? { setupIssue: error.issue, ...error.databaseCode ? { databaseCode: error.databaseCode } : {} } : {};
      response.end(JSON.stringify({ status: missing ? "configuration_required" : "unavailable", ...missing ? { missingVariables } : diagnostics, error: missing ? "A API precisa da conex\xE3o com o banco e da chave administrativa configuradas na hospedagem." : error instanceof StartupError && error.issue === "admin_key_invalid" ? "BRAVUS_ADMIN_KEY deve ter entre 32 e 256 caracteres." : "O servi\xE7o de atendentes n\xE3o conseguiu acessar sua configura\xE7\xE3o ou o banco de dados. Tente novamente em instantes." }));
    }
  };
}
var vercel_default = createVercelHandler();
export {
  createVercelHandler,
  vercel_default as default
};
