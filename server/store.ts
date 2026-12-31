import { correctThaysHistory, applyThaysCurrentTariff } from './thays-history-tariff.ts';
import { recalculateBeehiveCosts } from './beehive-cost-migration.ts';
import { calculatePartnerBusiness, partnerGatewayCost, PARTNER_PROVIDER_FEE_BPS, PARTNER_PROVIDER_FIXED_FEE_CENTS } from '../src/partner-business.ts';
import type { GatewayConfigSnapshot } from './gateway-sync.ts';
import { inRankingRange, rankingRange } from '../src/ranking-domain.ts';
import type { RankingPeriod } from '../src/ranking-domain.ts';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './database.ts';
import type { SqlDatabase, SqlValue, TursoConnection } from './database.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { accountCheckouts, allocatedSaleFee, partnerTariffAt, defaultCheckoutDomain, isGatewayProviderId, PARTNER_CHECKOUT, amountToCents, businessToday, calculateFinance, calculateMarketing, checkoutFee, checkoutTariffFee, BUCKPAY_TARIFF, CHECKOUT_PIX_TARIFF, DEFAULT_SALE_ALERT, DEFAULT_COMMISSION_BPS, inPeriod, money, MANUAL_PIX_TARIFF, MAX_RECEIPT_BYTES, percentageToBps, saleEarnings, validateProfile, validateSaleCancellation, validateSaleReview, validatePayoutAmount, validDate } from '../src/domain.ts';
import type { AccountKind, AdminAttendant, AdminCost, AdminDashboard, AdminSale, AdminSalesPage, AdminPayout, Checkout, CheckoutDomain, DailyCost, GatewayProviderId, GatewaySyncView, Invitation, PartnerAdsCost, PartnerFeeRule, Period, Portal, Profile, Payout, RankingEntry, ReceiptInput, Sale, SaleBatch } from '../src/domain.ts';
import type { PartnerTeamMember, PartnerTeamRegistration } from '../src/domain.ts';
import type { AuditAction, AuditValues } from '../src/admin-domain.ts';
import { validateDateRange } from '../src/admin-domain.ts';
import { appendAudit, controlsSchema } from './controls-schema.ts';
import { commissionPolicyStart } from './commission-policy.ts';
import { exclusiveCheckoutId, isExclusiveCheckout, PARTNER_GATEWAY_SEED } from './partner-checkouts.ts';
import { applyRequestedPartnerTariff } from './partner-tariff-migration.ts';
import { isPdfReceipt } from '../src/receipt-types.ts';
import type { VerifiedCheckoutSale } from './checkout-sales.ts';
import { checkoutOrigins } from '../src/checkout-link.ts';
import { commissionShare, manualSaleUsesNetCommission, saleTariffAmount, teamPercentageMinimum } from '../src/domain.ts';
import type { PartnerTeamView, SaleTariff, TeamPercentageTariff } from '../src/domain.ts';
import { effectiveTeamTariff, readTeamMarginDays, teamMarginSchema, teamSaleMargin, teamSaleMarginAfterRefund, teamTariffFloor } from './team-margins.ts';
import { readPartnerAdminDashboard, readPartnerAdminReport } from './partner-admin.ts';
import { normalizeReferralContact, referralCreditCents, REFERRAL_INVITE_TTL_DAYS, REFERRAL_INVITE_TOKEN_LENGTH, saoPauloCivilDay } from '../src/referral-domain.ts';
import type { ReferralAdminView, ReferralApplicationView, ReferralApproval, ReferralEarningView, ReferralGridRow, ReferralInviteCreated, ReferralInviteState, ReferralInviteView, ReferralMyView, ReferralPilotState, ReferralPublicInvite, ReferralRuleState, ReferralRuleView, ReferralBalances, ReferralBeneficiaryBalance, ReferralPayoutSettings, ReferralPayoutView, ReferralCostSettings, ReferralReconciliationRow } from '../src/referral-domain.ts';

export class PortalError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export interface Authenticated { id: string }
export interface AuditActor { id: string; name: string }
const systemActor: AuditActor = { id: 'system', name: 'Sistema / terminal' };
const referralRuleColumns = 'id, rate_bps, valid_from, calculation_base, checkout_origins, actor_name, created_at';
const teamMemberColumns = 'a.id, a.name, a.active, a.commission_bps AS commissionBps, a.partner_fee_rules AS partnerFeeRules';
type AttendantRateChange = { commissionBps?: number; tariff?: SaleTariff & { teamPercentage?: TeamPercentageTariff } };

function readAttendantRate(data: Record<string, unknown>): AttendantRateChange {
  const { commission, fee, fixedFee } = data;
  if (commission !== undefined && typeof commission !== 'string') invalid('Informe a comissão do atendente como percentual.');
  const hasTariff = fee !== undefined || fixedFee !== undefined;
  if (hasTariff && (typeof fee !== 'string' || typeof fixedFee !== 'string')) invalid('Informe o percentual e o valor fixo da taxa da venda.');
  try {
    const commissionBps = typeof commission === 'string' ? percentageToBps(commission) : undefined;
    const tariff = typeof fee === 'string' && typeof fixedFee === 'string' ? {
      feeBps: percentageToBps(fee),
      fixedFeeCents: /^0+(?:[.,]0{1,2})?$/.test(fixedFee.trim()) ? 0 : amountToCents(fixedFee),
    } : undefined;
    return { commissionBps, tariff };
  } catch (error) {
    return invalid((error as Error).message);
  }
}

function readTeamAttendantRate(data: Record<string, unknown>, minimum: SaleTariff, teamPercentage?: TeamPercentageTariff): AttendantRateChange {
  const percentage = (value: unknown) => typeof value === 'string' ? value.trim().replace(/\s*%$/, '') : value;
  const base = teamPercentage?.partnerTariff ?? minimum;
  const tariff = data.fee === undefined ? {} : { fee: percentage(data.fee), fixedFee: teamPercentage ? '0' : (minimum.fixedFeeCents / 100).toFixed(2) };
  const change = readAttendantRate({ commission: percentage(data.commission), ...tariff });
  if (change.tariff && change.tariff.feeBps < base.feeBps) {
    invalid(`A taxa do atendente deve ser de pelo menos ${new Intl.NumberFormat('pt-BR').format(base.feeBps / 100)}%, o percentual vigente do parceiro.`);
  }
  if (change.tariff && teamPercentage) {
    if (teamPercentageMinimum(change.tariff.feeBps, base) == null) {
      invalid('A taxa do atendente precisa superar o percentual do parceiro para cobrir a taxa fixa da venda.');
    }
    change.tariff.teamPercentage = teamPercentage;
  }
  return change;
}

function teamMember(row: Record<string, unknown>, fixedFeeCents: number): PartnerTeamMember {
  const { feeBps, effectiveFrom, teamPercentage } = partnerTariffAt(JSON.parse(String(row.partnerFeeRules)));
  return {
    id: String(row.id), name: String(row.name), active: row.active === 1,
    commissionBps: Number(row.commissionBps), tariff: effectiveFrom ? { feeBps, fixedFeeCents: teamPercentage ? 0 : fixedFeeCents } : null,
    ...(teamPercentage && { teamPercentage }),
  };
}

function referralRuleFromRow(row: Record<string, unknown>): ReferralRuleView {
  return {
    id: String(row.id), rateBps: Number(row.rate_bps), validFrom: String(row.valid_from),
    calculationBase: row.calculation_base === 'after_checkout_fee' ? 'after_checkout_fee' : 'paid',
    checkoutOrigins: JSON.parse(String(row.checkout_origins)),
    actorName: String(row.actor_name), createdAt: String(row.created_at),
  };
}
// Used in both the dashboard and the deletion transaction. Any record protects history,
// even a rejected sale, a cancelled payout, a zero cost or a submitted batch without sales.
const accountHistorySql = [
  ...['sales', 'costs', 'payouts', 'batches', 'receipts'].map(table => `EXISTS (SELECT 1 FROM ${table} WHERE attendant_id = a.id)`),
  'EXISTS (SELECT 1 FROM partner_team_members WHERE partner_id = a.id)',
].join(' OR ');
// Referral records protect history too (escopo §4): invites, links and created accounts.
const referralHistorySql = `(EXISTS (SELECT 1 FROM referral_invites WHERE referrer_id = a.id) OR EXISTS (SELECT 1 FROM referrals WHERE referrer_id = a.id OR invitee_id = a.id) OR EXISTS (SELECT 1 FROM referral_applications WHERE account_id = a.id))`;
interface AttendantRow { partner_fee_rules: string; id: string; name: string; account_kind: AccountKind; checkout_domain: CheckoutDomain | null; gateway_provider: GatewayProviderId | null; email: string; phone: string; pix_type: Profile['pixType']; pix_key: string; pix_owner: string; commission_bps: number; photo_url: string; sale_alert_template: string }
interface RecordedSale {
  gatewayCostCents?: number;
  provider?: VerifiedCheckoutSale['provider'];
  confirmedAt?: string;
  profile: Profile;
  batchId: string;
  date: string;
  time: string;
  checkout: Checkout;
  amountCents: number;
  feeCents: number;
  note: string;
  receipt: { name: string; mime: string; bytes: Buffer };
  createdAt: string;
  approved?: boolean;
  commissionPolicyStart?: string | null;
}
const approvalNote = 'Pagamento confirmado automaticamente pelo checkout.';
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const payoutDestinationVersion = (type: string, key: string, owner: string) =>
  createHash('sha256').update(JSON.stringify([type, key, owner])).digest('hex');
const invalid = (message: string): never => { throw new PortalError(400, message); };

export class PortalStore {
  sql: SqlDatabase;
  private gatewayConfig: GatewayConfigSnapshot | null = null;
  private gatewaySyncView: GatewaySyncView | undefined;
  private constructor(database: SqlDatabase, gatewayConfig: GatewayConfigSnapshot | null = null, gatewaySyncView?: GatewaySyncView) {
    this.sql = database;
    this.gatewayConfig = gatewayConfig;
    this.gatewaySyncView = gatewaySyncView;
  }
  static async open(source: string | TursoConnection | SqlDatabase): Promise<PortalStore> {
    const database = typeof source === 'object' && 'prepare' in source ? source : await openDatabase(source);
    const store = new PortalStore(database);
    for (let attempt = 0; ; attempt++) {
      try { await store.initialize(); return store; }
      catch (error) {
        const busy = String((error as { code?: unknown }).code ?? '').startsWith('SQLITE_BUSY');
        if (!busy || attempt >= 3) { database.close(); throw error; }
        // Only schema initialization is replayed after rollback; financial operations are never replayed here.
        await new Promise(resolve => setTimeout(resolve, 40 * 2 ** attempt));
      }
    }
  }
  get db(): DatabaseSync {
    if (!this.sql.native) throw new Error('Esta operação exige um banco SQLite local. Use a administração HTTP para o banco remoto.');
    return this.sql.native;
  }
  private withTransaction<T>(work: (store: PortalStore) => Promise<T>): Promise<T> {
    return this.sql.transaction(connection => work(new PortalStore(connection, this.gatewayConfig, this.gatewaySyncView)));
  }
  async setGatewayConfig(config: GatewayConfigSnapshot) {
    if (this.gatewayConfig?.revision === config.revision) return;
    this.gatewayConfig = config;
    const limits = config.active.amountLimits?.pix;
    if (!limits) return;
    // The checkout UI is shared by attendants and partners. Keep every
    // displayed link aligned with the active PIX gateway, including legacy
    // rows created before the automatic checkout flow was enabled.
    await this.sql.prepare('UPDATE checkouts SET min_amount_cents = ?, max_amount_cents = ?')
      .run(Math.max(600, Number(limits.minCents ?? 600)), limits.maxCents);
  }
  setGatewaySyncView(view: GatewaySyncView) { this.gatewaySyncView = view; }
  gatewayConfigSnapshot() { return this.gatewayConfig; }
  async health() { await this.sql.prepare('SELECT 1').get(); }
  private async audit(actor: AuditActor, action: AuditAction, targetId: string, targetName: string, before: AuditValues | null, after: AuditValues | null) {
    await appendAudit(this.sql, actor, action, targetId, targetName, before, after);
  }
  private async initialize() {
    await this.withTransaction(async store => {
    (await store.sql.exec(`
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
    `));
      await store.sql.exec(controlsSchema);
      const costColumns = new Set((await store.sql.prepare('PRAGMA table_info(costs)').all()).map(column => column.name));
      if (!costColumns.has('partner_ads_cents')) await store.sql.exec('ALTER TABLE costs ADD COLUMN partner_ads_cents INTEGER NOT NULL DEFAULT 0 CHECK(partner_ads_cents BETWEEN 0 AND 100000000)');
      if (!costColumns.has('ads_commission_bps')) await store.sql.exec('ALTER TABLE costs ADD COLUMN ads_commission_bps INTEGER CHECK(ads_commission_bps BETWEEN 0 AND 10000)');
      const saleColumns = new Set((await store.sql.prepare('PRAGMA table_info(sales)').all()).map(column => column.name));
      if (!saleColumns.has('status')) (await store.sql.exec("ALTER TABLE sales ADD COLUMN status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('pending','approved','rejected'))"));
      if (!saleColumns.has('review_note')) (await store.sql.exec("ALTER TABLE sales ADD COLUMN review_note TEXT NOT NULL DEFAULT ''"));
      if (!saleColumns.has('reviewed_at')) (await store.sql.exec('ALTER TABLE sales ADD COLUMN reviewed_at TEXT'));
      (await store.sql.exec('CREATE INDEX IF NOT EXISTS sales_status_created ON sales(status, created_at)'));
      if (!saleColumns.has('commission_mode')) (await store.sql.exec("ALTER TABLE sales ADD COLUMN commission_mode TEXT NOT NULL DEFAULT 'net-share' CHECK(commission_mode IN ('net-share','gross-share-less-fees'))"));
      if (!saleColumns.has('attendant_fee_cents')) (await store.sql.exec('ALTER TABLE sales ADD COLUMN attendant_fee_cents INTEGER CHECK(attendant_fee_cents IS NULL OR attendant_fee_cents >= 0 AND attendant_fee_cents <= fee_cents)'));
      if (!saleColumns.has('gateway_cost_cents')) await store.sql.exec('ALTER TABLE sales ADD COLUMN gateway_cost_cents INTEGER CHECK(gateway_cost_cents IS NULL OR gateway_cost_cents >= 0)');
      if (!saleColumns.has('commission_after_ads')) await store.sql.exec('ALTER TABLE sales ADD COLUMN commission_after_ads INTEGER NOT NULL DEFAULT 0 CHECK(commission_after_ads IN (0, 1))');
      const payoutColumns = new Set((await store.sql.prepare('PRAGMA table_info(payouts)').all()).map(column => column.name));
      if (!payoutColumns.has('withdrawal_fee_cents')) (await store.sql.exec('ALTER TABLE payouts ADD COLUMN withdrawal_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK(withdrawal_fee_cents >= 0 AND withdrawal_fee_cents < amount_cents)'));
      if (!payoutColumns.has('gateway_fee_cents')) {
        (await store.sql.exec('ALTER TABLE payouts ADD COLUMN gateway_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK(gateway_fee_cents >= 0)'));
        (await store.sql.exec("UPDATE payouts SET gateway_fee_cents = withdrawal_fee_cents WHERE status = 'paid'"));
      }
      const profileColumns = new Set((await store.sql.prepare('PRAGMA table_info(attendants)').all()).map(column => column.name));
      if (!profileColumns.has('partner_fee_rules')) await store.sql.exec("ALTER TABLE attendants ADD COLUMN partner_fee_rules TEXT NOT NULL DEFAULT '[]'");
      if (!profileColumns.has('account_kind')) (await store.sql.exec("ALTER TABLE attendants ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'attendant' CHECK(account_kind IN ('attendant','partner'))"));
      if (!profileColumns.has('photo_url')) (await store.sql.exec("ALTER TABLE attendants ADD COLUMN photo_url TEXT NOT NULL DEFAULT ''"));
      if (!profileColumns.has('sale_alert_template')) (await store.sql.exec("ALTER TABLE attendants ADD COLUMN sale_alert_template TEXT NOT NULL DEFAULT '✅ Venda de {valor} lançada com sucesso!'"));
      if (!profileColumns.has('checkout_domain_extension')) await store.sql.exec("ALTER TABLE attendants ADD COLUMN checkout_domain_extension TEXT CHECK(checkout_domain_extension IS NULL OR checkout_domain_extension = 'atlas')");
      if (!profileColumns.has('checkout_domain')) await store.sql.exec("ALTER TABLE attendants ADD COLUMN checkout_domain TEXT CHECK(checkout_domain IS NULL OR checkout_domain IN ('bravus','biotwo','raizbruta'))");
      if (!profileColumns.has('gateway_provider_extension')) await store.sql.exec("ALTER TABLE attendants ADD COLUMN gateway_provider_extension TEXT CHECK(gateway_provider_extension IS NULL OR gateway_provider_extension = 'horizon')");
      if (!profileColumns.has('gateway_provider')) await store.sql.exec("ALTER TABLE attendants ADD COLUMN gateway_provider TEXT CHECK(gateway_provider IS NULL OR gateway_provider IN ('gestao','poseidon','beehive'))");
      await store.sql.exec(`CREATE TABLE IF NOT EXISTS partner_team_members (
        attendant_id TEXT PRIMARY KEY NOT NULL REFERENCES attendants(id) ON DELETE CASCADE,
        partner_id TEXT NOT NULL REFERENCES attendants(id),
        request_key TEXT NOT NULL,
        registered_name TEXT NOT NULL,
        CHECK (attendant_id <> partner_id),
        UNIQUE (partner_id, request_key)
      );`);
      await store.sql.exec(teamMarginSchema);
      const teamSaleColumns = new Set((await store.sql.prepare('PRAGMA table_info(partner_team_sales)').all()).map(column => column.name));
      if (!teamSaleColumns.has('full_tariff')) await store.sql.exec('ALTER TABLE partner_team_sales ADD COLUMN full_tariff INTEGER NOT NULL DEFAULT 0 CHECK (full_tariff IN (0, 1))');
      (await store.sql.exec('CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint_hash TEXT PRIMARY KEY, attendant_id TEXT NOT NULL REFERENCES attendants(id), subscription TEXT NOT NULL)'));
      (await store.sql.exec('CREATE TABLE IF NOT EXISTS admin_push_subscriptions (endpoint_hash TEXT PRIMARY KEY, admin_scope TEXT NOT NULL, subscription TEXT NOT NULL)'));
      // Sistema de Indicação BRAVUS (escopo §4): additive, repeatable tables.
      (await store.sql.exec(`CREATE TABLE IF NOT EXISTS referral_invites (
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
      CREATE INDEX IF NOT EXISTS referral_payouts_beneficiary ON referral_payouts(beneficiary_id, reserved_at);`));
      const referralRuleFields = new Set((await store.sql.prepare('PRAGMA table_info(referral_rules)').all()).map(column => column.name));
      if (!referralRuleFields.has('calculation_base')) await store.sql.exec("ALTER TABLE referral_rules ADD COLUMN calculation_base TEXT NOT NULL DEFAULT 'paid' CHECK(calculation_base IN ('paid','after_checkout_fee'))");
      if (!referralRuleFields.has('checkout_origins')) await store.sql.exec("ALTER TABLE referral_rules ADD COLUMN checkout_origins TEXT NOT NULL DEFAULT '[]'");
      // Migração aditiva (F5): responsável, destino e lote do repasse manual.
      const referralPayoutColumns = new Set((await store.sql.prepare('PRAGMA table_info(referral_payouts)').all()).map(column => column.name));
      if (!referralPayoutColumns.has('responsible')) (await store.sql.exec("ALTER TABLE referral_payouts ADD COLUMN responsible TEXT NOT NULL DEFAULT ''"));
      if (!referralPayoutColumns.has('destination')) (await store.sql.exec("ALTER TABLE referral_payouts ADD COLUMN destination TEXT NOT NULL DEFAULT ''"));
      if (!referralPayoutColumns.has('batch_id')) (await store.sql.exec("ALTER TABLE referral_payouts ADD COLUMN batch_id TEXT NOT NULL DEFAULT ''"));
      const columns = new Set((await store.sql.prepare('PRAGMA table_info(checkouts)').all()).map(column => column.name));
      if (!columns.has('fixed_fee_cents')) (await store.sql.exec('ALTER TABLE checkouts ADD COLUMN fixed_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK(fixed_fee_cents >= 0)'));
      if (!columns.has('min_amount_cents')) (await store.sql.exec('ALTER TABLE checkouts ADD COLUMN min_amount_cents INTEGER NOT NULL DEFAULT 1 CHECK(min_amount_cents > 0)'));
      if (!columns.has('tier_above_cents')) (await store.sql.exec('ALTER TABLE checkouts ADD COLUMN tier_above_cents INTEGER CHECK(tier_above_cents IS NULL OR tier_above_cents > 0)'));
      if (!columns.has('tier_fee_bps')) (await store.sql.exec('ALTER TABLE checkouts ADD COLUMN tier_fee_bps INTEGER CHECK(tier_fee_bps IS NULL OR tier_fee_bps BETWEEN 0 AND 10000)'));
      if (!columns.has('tier_fixed_fee_cents')) (await store.sql.exec('ALTER TABLE checkouts ADD COLUMN tier_fixed_fee_cents INTEGER CHECK(tier_fixed_fee_cents IS NULL OR tier_fixed_fee_cents >= 0)'));
      if (!columns.has('max_amount_cents')) (await store.sql.exec('ALTER TABLE checkouts ADD COLUMN max_amount_cents INTEGER CHECK(max_amount_cents IS NULL OR max_amount_cents > 0)'));
      (await store.sql.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY)'));
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('manual-pix-tariff-v1'))) {
        (await store.sql.prepare('UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = ?, min_amount_cents = ? WHERE id = ?').run(MANUAL_PIX_TARIFF.feeBps, MANUAL_PIX_TARIFF.fixedFeeCents, MANUAL_PIX_TARIFF.minAmountCents, 'pix'));
        (await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('manual-pix-tariff-v1'));
      }
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('checkout-pix-tiered-tariff-v1'))) {
        const tariff = CHECKOUT_PIX_TARIFF;
        (await store.sql.prepare('UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = ?, min_amount_cents = ? WHERE id = ?').run(tariff.feeBps, tariff.fixedFeeCents, tariff.minAmountCents, 'main'));
        (await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('checkout-pix-tiered-tariff-v1'));
      }
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('checkout-maximum-3000-v2'))) {
        (await store.sql.prepare('UPDATE checkouts SET max_amount_cents = ?, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL WHERE id = ?').run(CHECKOUT_PIX_TARIFF.maxAmountCents, 'main'));
        (await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('checkout-maximum-3000-v2'));
      }
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('checkout-buckpay-v1'))) {
        await store.sql.prepare('INSERT OR IGNORE INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run('buckpay', 'Checkout Buckpay', BUCKPAY_TARIFF.feeBps, BUCKPAY_TARIFF.fixedFeeCents, BUCKPAY_TARIFF.minAmountCents, BUCKPAY_TARIFF.maxAmountCents);
        await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('checkout-buckpay-v1');
      }
      await store.sql.prepare('INSERT OR IGNORE INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)').run(PARTNER_CHECKOUT.id, PARTNER_CHECKOUT.name, PARTNER_CHECKOUT.feeBps, PARTNER_CHECKOUT.fixedFeeCents, PARTNER_CHECKOUT.minAmountCents, PARTNER_CHECKOUT.maxAmountCents);
      if (!await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(PARTNER_GATEWAY_SEED.migration)) {
        const partner = await store.sql.prepare('SELECT id, name FROM attendants WHERE token_hash = ?').get(PARTNER_GATEWAY_SEED.tokenHash);
        if (partner) {
          const id = exclusiveCheckoutId(String(partner.id));
          const before = await store.sql.prepare('SELECT fee_bps AS feeBps, fixed_fee_cents AS fixedFeeCents, tier_above_cents AS aboveAmountCents, tier_fee_bps AS aboveFeeBps, tier_fixed_fee_cents AS aboveFixedFeeCents FROM checkouts WHERE id = ?').get(id);
          await store.sql.prepare(`INSERT INTO checkouts (id, name, fee_bps, fixed_fee_cents, min_amount_cents, max_amount_cents) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET fee_bps = excluded.fee_bps, fixed_fee_cents = excluded.fixed_fee_cents, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL`).run(id, 'Gateway exclusivo', PARTNER_GATEWAY_SEED.feeBps, PARTNER_GATEWAY_SEED.fixedFeeCents, CHECKOUT_PIX_TARIFF.minAmountCents, PARTNER_GATEWAY_SEED.maxAmountCents);
          await store.audit(systemActor, 'checkout.updated', id, 'Gateway exclusivo · ' + String(partner.name), before ? { feeBps: Number(before.feeBps), fixedFeeCents: Number(before.fixedFeeCents), aboveAmountCents: before.aboveAmountCents == null ? null : Number(before.aboveAmountCents), aboveFeeBps: before.aboveFeeBps == null ? null : Number(before.aboveFeeBps), aboveFixedFeeCents: before.aboveFixedFeeCents == null ? null : Number(before.aboveFixedFeeCents) } : null, { attendantId: String(partner.id), exclusive: true, feeBps: PARTNER_GATEWAY_SEED.feeBps, fixedFeeCents: PARTNER_GATEWAY_SEED.fixedFeeCents, aboveAmountCents: null, aboveFeeBps: null, aboveFixedFeeCents: null });
          await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(PARTNER_GATEWAY_SEED.migration);
        }
      }
      if (!await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(PARTNER_GATEWAY_SEED.limitMigration)) {
        const checkout = await store.sql.prepare("SELECT c.id, c.max_amount_cents, a.name FROM attendants a JOIN checkouts c ON c.id = 'exclusive_' || a.id WHERE a.token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (checkout) {
          if (checkout.max_amount_cents !== PARTNER_GATEWAY_SEED.maxAmountCents) {
            await store.sql.prepare('UPDATE checkouts SET max_amount_cents = ? WHERE id = ?').run(PARTNER_GATEWAY_SEED.maxAmountCents, String(checkout.id));
            await store.audit(systemActor, 'checkout.updated', String(checkout.id), 'Gateway exclusivo · ' + String(checkout.name), { maxAmountCents: checkout.max_amount_cents == null ? null : Number(checkout.max_amount_cents) }, { maxAmountCents: PARTNER_GATEWAY_SEED.maxAmountCents });
          }
          await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(PARTNER_GATEWAY_SEED.limitMigration);
        }
      }
      if (!await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(PARTNER_GATEWAY_SEED.feeMigration)) {
        const checkout = await store.sql.prepare("SELECT c.*, a.name AS attendant_name FROM attendants a JOIN checkouts c ON c.id = 'exclusive_' || a.id WHERE a.token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (checkout) {
          if (Number(checkout.fee_bps) !== PARTNER_GATEWAY_SEED.feeBps || Number(checkout.fixed_fee_cents) !== 0 || checkout.tier_above_cents != null) {
            await store.sql.prepare('UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = 0, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL WHERE id = ?').run(PARTNER_GATEWAY_SEED.feeBps, String(checkout.id));
            await store.audit(systemActor, 'checkout.updated', String(checkout.id), 'Gateway exclusivo · ' + String(checkout.attendant_name), { feeBps: Number(checkout.fee_bps), fixedFeeCents: Number(checkout.fixed_fee_cents), aboveAmountCents: checkout.tier_above_cents == null ? null : Number(checkout.tier_above_cents) }, { feeBps: PARTNER_GATEWAY_SEED.feeBps, fixedFeeCents: 0, aboveAmountCents: null });
          }
          await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(PARTNER_GATEWAY_SEED.feeMigration);
        }
      }
      // Normalize every legacy link to the public PIX contract. A later
      // checkout sync may raise the active Poseidon ceiling to R$ 10.000,00.
      if (!await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('checkout-amount-contract-v1')) {
        await store.sql.prepare('UPDATE checkouts SET min_amount_cents = ?, max_amount_cents = ?, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL').run(CHECKOUT_PIX_TARIFF.minAmountCents, CHECKOUT_PIX_TARIFF.maxAmountCents);
        await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('checkout-amount-contract-v1');
      }
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('attendant-gross-share-50-v1'))) {
        (await store.sql.prepare("UPDATE attendants SET commission_bps = ? WHERE account_kind = 'attendant'").run(DEFAULT_COMMISSION_BPS));
        (await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('attendant-gross-share-50-v1'));
      }
      if (!await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(PARTNER_GATEWAY_SEED.settlementMigration)) {
        const partner = await store.sql.prepare("SELECT a.id, a.name, a.account_kind, a.commission_bps FROM attendants a JOIN checkouts c ON c.id = 'exclusive_' || a.id WHERE a.token_hash = ?").get(PARTNER_GATEWAY_SEED.tokenHash);
        if (partner) {
          await store.sql.prepare("UPDATE attendants SET account_kind = 'partner', commission_bps = 10000 WHERE id = ?").run(String(partner.id));
          await store.audit(systemActor, 'attendant.rule_updated', String(partner.id), String(partner.name), { accountKind: String(partner.account_kind), commissionBps: Number(partner.commission_bps) }, { accountKind: 'partner', commissionBps: 10000 });
          await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(PARTNER_GATEWAY_SEED.settlementMigration);
        }
      }
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('payout-fee-on-payment-v1'))) {
        (await store.sql.exec("UPDATE payouts SET withdrawal_fee_cents = 0 WHERE status IN ('pending','cancelled')"));
        (await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('payout-fee-on-payment-v1'));
      }
      if (!(await store.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get('admin-manual-payouts-v1'))) {
        const pending = await store.sql.prepare("SELECT p.id, p.amount_cents, p.note, a.name FROM payouts p JOIN attendants a ON a.id = p.attendant_id WHERE p.status = 'pending'").all();
        for (const item of pending) {
          const reason = 'Solicitação cancelada: repasses agora são registrados manualmente pela administração.';
          const note = (String(item.note) ? (String(item.note) + ' · ').slice(0, 500 - reason.length) : '') + reason;
          await store.sql.prepare("UPDATE payouts SET status = 'cancelled', withdrawal_fee_cents = 0, gateway_fee_cents = 0, note = ? WHERE id = ? AND status = 'pending'").run(note, String(item.id));
          await store.audit(systemActor, 'payout.cancelled', String(item.id), String(item.name), { status: 'pending', amountCents: Number(item.amount_cents), note: String(item.note) }, { status: 'cancelled', amountCents: Number(item.amount_cents), withdrawalFeeCents: 0, gatewayFeeCents: 0, note });
        }
        await store.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run('admin-manual-payouts-v1');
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
  private async applyPartnerTerms() {
    const migration = 'partners-twelve-percent-history-2026-11-11-v1';
    if (await this.sql.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(migration)) return;
    const accounts = await this.sql.prepare("SELECT id, name, account_kind, commission_bps FROM attendants a WHERE account_kind = 'partner' OR EXISTS (SELECT 1 FROM checkouts c WHERE c.id = 'exclusive_' || a.id)").all();
    for (const account of accounts) {
      if (account.account_kind !== 'partner' || Number(account.commission_bps) !== 10000) {
        await this.sql.prepare("UPDATE attendants SET account_kind = 'partner', commission_bps = 10000 WHERE id = ?").run(String(account.id));
        await this.audit(systemActor, 'attendant.rule_updated', String(account.id), String(account.name), { accountKind: String(account.account_kind), commissionBps: Number(account.commission_bps) }, { accountKind: 'partner', commissionBps: 10000 });
      }
    }
    // Each old snapshot is recorded before a single bulk update. No receipts,
    // sale decisions, payments, ADS, tokens or original checkout IDs are rewritten.
    const fee = `CAST((amount_cents * ${PARTNER_CHECKOUT.feeBps} + 5000) / 10000 AS INTEGER)`;
    const changed = `attendant_id IN (SELECT id FROM attendants WHERE account_kind = 'partner') AND (fee_cents <> ${fee} OR attendant_fee_cents IS NULL OR attendant_fee_cents <> ${fee} OR commission_bps <> 10000 OR commission_mode <> 'gross-share-less-fees')`;
    await this.sql.prepare(`INSERT INTO audit_events (id, created_at, actor_id, actor_name, action, target_id, target_name, before_json, after_json)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, 'partner.sale_repriced', id, (SELECT a.name FROM attendants a WHERE a.id = sales.attendant_id),
        json_object('amountCents', amount_cents, 'feeCents', fee_cents, 'attendantFeeCents', attendant_fee_cents, 'commissionBps', commission_bps, 'commissionMode', commission_mode),
        json_object('amountCents', amount_cents, 'feeCents', ${fee}, 'attendantFeeCents', ${fee}, 'commissionBps', 10000, 'commissionMode', 'gross-share-less-fees')
      FROM sales WHERE ${changed}`).run(new Date().toISOString(), systemActor.id, systemActor.name);
    await this.sql.exec(`UPDATE sales SET fee_cents = ${fee}, attendant_fee_cents = ${fee}, commission_bps = 10000, commission_mode = 'gross-share-less-fees' WHERE ${changed}`);
    const dedicated = await this.sql.prepare("SELECT c.*, a.name AS owner_name FROM checkouts c JOIN attendants a ON c.id = 'exclusive_' || a.id WHERE a.account_kind = 'partner'").all();
    for (const checkout of dedicated) {
      if (Number(checkout.fee_bps) === PARTNER_CHECKOUT.feeBps && Number(checkout.fixed_fee_cents) === 0 && checkout.tier_above_cents == null) continue;
      await this.sql.prepare('UPDATE checkouts SET fee_bps = ?, fixed_fee_cents = 0, tier_above_cents = NULL, tier_fee_bps = NULL, tier_fixed_fee_cents = NULL WHERE id = ?').run(PARTNER_CHECKOUT.feeBps, String(checkout.id));
      await this.audit(systemActor, 'checkout.updated', String(checkout.id), String(checkout.owner_name), { feeBps: Number(checkout.fee_bps), fixedFeeCents: Number(checkout.fixed_fee_cents), aboveAmountCents: checkout.tier_above_cents == null ? null : Number(checkout.tier_above_cents) }, { feeBps: PARTNER_CHECKOUT.feeBps, fixedFeeCents: 0, aboveAmountCents: null });
    }
    await this.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(migration);
  }
  private async recordPartnerGatewayCosts() {
    const migration = 'partner-provider-cost-300-100-2026-11-24-v1';
    if (await this.sql.prepare('SELECT id FROM schema_migrations WHERE id=?').get(migration)) return;
    const fee = `CAST((amount_cents * ${PARTNER_PROVIDER_FEE_BPS} + 5000) / 10000 AS INTEGER) + ${PARTNER_PROVIDER_FIXED_FEE_CENTS}`;
    const where = "gateway_cost_cents IS NULL AND attendant_id IN (SELECT id FROM attendants WHERE account_kind='partner')";
    await this.sql.prepare(`INSERT INTO audit_events (id,created_at,actor_id,actor_name,action,target_id,target_name,before_json,after_json)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, 'partner.gateway_cost_recorded', id, (SELECT a.name FROM attendants a WHERE a.id=sales.attendant_id),
      json_object('gatewayCostCents',NULL), json_object('gatewayCostCents',${fee},'feeBps',${PARTNER_PROVIDER_FEE_BPS},'fixedFeeCents',${PARTNER_PROVIDER_FIXED_FEE_CENTS}) FROM sales WHERE ${where}`).run(new Date().toISOString(), systemActor.id, systemActor.name);
    await this.sql.exec(`UPDATE sales SET gateway_cost_cents=${fee} WHERE ${where}`);
    await this.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(migration);
  }
  /** Partner-only repricing: snapshots, audit and marker commit together. */
  private async applyPartnerFixedFee() {
    const migration = 'partners-twelve-percent-plus-two-history-2026-11-12-v1';
    if (await this.sql.prepare('SELECT id FROM schema_migrations WHERE id=?').get(migration)) return;
    const fee = `(CAST((amount_cents * ${PARTNER_CHECKOUT.feeBps} + 5000) / 10000 AS INTEGER) + ${PARTNER_CHECKOUT.fixedFeeCents})`;
    const changed = `attendant_id IN (SELECT id FROM attendants WHERE account_kind='partner') AND (fee_cents <> ${fee} OR attendant_fee_cents IS NULL OR attendant_fee_cents <> ${fee} OR commission_bps <> 10000 OR commission_mode <> 'gross-share-less-fees')`;
    await this.sql.prepare(`INSERT INTO audit_events (id,created_at,actor_id,actor_name,action,target_id,target_name,before_json,after_json)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, 'partner.sale_tariff_updated', id, (SELECT a.name FROM attendants a WHERE a.id=sales.attendant_id),
      json_object('amountCents',amount_cents,'feeCents',fee_cents,'attendantFeeCents',attendant_fee_cents,'commissionBps',commission_bps,'commissionMode',commission_mode),
      json_object('amountCents',amount_cents,'feeCents',${fee},'attendantFeeCents',${fee},'commissionBps',10000,'commissionMode','gross-share-less-fees') FROM sales WHERE ${changed}`).run(new Date().toISOString(), systemActor.id, systemActor.name);
    // No status filter: pending, rejected and cancelled partner sales retain the
    // same tariff as approved ones. Paid PIX and actual provider costs stay intact.
    await this.sql.exec(`UPDATE sales SET fee_cents=${fee}, attendant_fee_cents=${fee}, commission_bps=10000, commission_mode='gross-share-less-fees' WHERE ${changed}`);
    const checkouts = await this.sql.prepare("SELECT c.* FROM checkouts c WHERE c.id=? OR EXISTS (SELECT 1 FROM attendants a WHERE a.account_kind='partner' AND c.id='exclusive_' || a.id)").all(PARTNER_CHECKOUT.id);
    for (const checkout of checkouts) {
      if (Number(checkout.fee_bps) === PARTNER_CHECKOUT.feeBps && Number(checkout.fixed_fee_cents) === PARTNER_CHECKOUT.fixedFeeCents && checkout.tier_above_cents == null) continue;
      await this.sql.prepare('UPDATE checkouts SET fee_bps=?, fixed_fee_cents=?, tier_above_cents=NULL, tier_fee_bps=NULL, tier_fixed_fee_cents=NULL WHERE id=?').run(PARTNER_CHECKOUT.feeBps, PARTNER_CHECKOUT.fixedFeeCents, String(checkout.id));
      await this.audit(systemActor, 'checkout.updated', String(checkout.id), String(checkout.name), { feeBps: Number(checkout.fee_bps), fixedFeeCents: Number(checkout.fixed_fee_cents), aboveAmountCents: checkout.tier_above_cents == null ? null : Number(checkout.tier_above_cents) }, { feeBps: PARTNER_CHECKOUT.feeBps, fixedFeeCents: PARTNER_CHECKOUT.fixedFeeCents, aboveAmountCents: null });
    }
    await this.sql.prepare('INSERT INTO schema_migrations VALUES (?)').run(migration);
  }
  close() { this.sql.close(); }
  async adminDashboard(): Promise<AdminDashboard> {
    return this.sql.transaction(async db => {
      const rows = await db.prepare(`SELECT id, name, account_kind AS accountKind, COALESCE(checkout_domain_extension,checkout_domain) AS checkoutDomain, COALESCE(gateway_provider_extension,gateway_provider) AS gatewayProvider, partner_fee_rules AS partnerFeeRules, active, pix_type AS pixType, pix_key AS pixKey, pix_owner AS pixOwner, commission_bps AS commissionBps, created_at AS createdAt, active = 0 AND NOT ((${accountHistorySql}) OR ${referralHistorySql}) AS canDelete FROM attendants a ORDER BY created_at DESC`).all();
      // Read all financial records together. Display pagination must never truncate balances.
      const sales = await db.prepare('SELECT attendant_id AS attendantId, date, status, amount_cents AS amountCents, fee_cents AS feeCents, gateway_cost_cents AS gatewayCostCents, attendant_fee_cents AS attendantFeeCents, commission_bps AS commissionBps, commission_mode AS commissionMode, commission_after_ads AS commissionAfterAds FROM sales').all() as unknown as AdminSale[];
      const payouts = await db.prepare(`SELECT p.id, p.attendant_id AS attendantId, a.name AS attendantName, p.amount_cents AS amountCents, p.withdrawal_fee_cents AS withdrawalFeeCents, p.gateway_fee_cents AS gatewayFeeCents, p.status, p.requested_at AS requestedAt, p.paid_at AS paidAt, p.note, p.pix_type AS pixType, p.pix_key AS pixKey, p.pix_owner AS pixOwner FROM payouts p JOIN attendants a ON a.id = p.attendant_id ORDER BY p.requested_at DESC`).all() as unknown as AdminPayout[];
      const costs = await db.prepare('SELECT c.attendant_id AS attendantId, a.name AS attendantName, c.date, c.ads_cents AS adsCents, c.withdrawal_fee_cents AS withdrawalFeeCents, c.ads_commission_bps AS adsCommissionBps FROM costs c JOIN attendants a ON a.id = c.attendant_id ORDER BY c.date DESC, a.name').all() as unknown as AdminCost[];
      const partnerAds = await db.prepare('SELECT attendant_id AS attendantId, date, partner_ads_cents AS adsCents FROM costs WHERE partner_ads_cents > 0').all() as unknown as (PartnerAdsCost & { attendantId: string })[];
      const ownerRules = await db.prepare(`SELECT m.attendant_id, a.partner_fee_rules FROM partner_team_members m
        JOIN attendants a ON a.id = m.partner_id WHERE a.account_kind = 'partner'`).all();
      const minimumByMember = new Map(ownerRules.map(row => [String(row.attendant_id), teamTariffFloor(JSON.parse(String(row.partner_fee_rules)))]));
      function byAttendant<T extends { attendantId: string }>(records: T[]) {
        const grouped = new Map<string, T[]>();
        for (const record of records) { const group = grouped.get(record.attendantId); if (group) group.push(record); else grouped.set(record.attendantId, [record]); }
        return grouped;
      }
      const teamMargins = byAttendant((await readTeamMarginDays(db)).map(margin => ({ ...margin, attendantId: margin.partnerId })));
      const ownSales = byAttendant(sales), ownCosts = byAttendant(costs), ownPayouts = byAttendant(payouts), ownPartnerAds = byAttendant(partnerAds), today = businessToday();
      const attendants = rows.map(row => {
        const records = ownSales.get(String(row.id)) ?? [];
        const rules = JSON.parse(String(row.partnerFeeRules)) as PartnerFeeRule[];
        const sharedAds = partnerTariffAt(rules).sharedAds;
        const finance = calculateFinance(records, ownCosts.get(String(row.id)) ?? [], ownPayouts.get(String(row.id)) ?? [], 'all', today, row.accountKind as AccountKind, teamMargins.get(String(row.id)), sharedAds);
        const historicalTariffCheck = row.accountKind === 'partner' && String(row.name).trim().toLowerCase() === 'thays' ? records.filter(s => s.status === 'approved').reduce((r,s) => ({count:r.count+1,grossCents:r.grossCents+s.amountCents,actualFeeCents:r.actualFeeCents+s.feeCents,expectedFeeCents:r.expectedFeeCents+Math.floor((s.amountCents*(s.date >= '2026-12-13' ? 2000 : 1500)+5000)/10000)+300}), {count:0,grossCents:0,actualFeeCents:0,expectedFeeCents:0}) : undefined;
        const teamRateMinimum = minimumByMember.get(String(row.id));
        return { ...row, ...(historicalTariffCheck ? { historicalTariffCheck } : {}), ...(teamRateMinimum ? { teamRateMinimum } : {}), checkoutDomain: row.checkoutDomain ?? defaultCheckoutDomain(row.accountKind as AccountKind), gatewayProvider: row.gatewayProvider === null || isGatewayProviderId(row.gatewayProvider) ? row.gatewayProvider : null, partnerFeeRules: JSON.parse(String(row.partnerFeeRules)), active: row.active === 1, canDelete: row.canDelete === 1, salesCount: records.length, grossCents: records.reduce((sum, sale) => sum + sale.amountCents, 0), finance, ...(row.accountKind === 'partner' ? { marketing: calculateMarketing(finance, ownPartnerAds.get(String(row.id)) ?? [], 'all', today), business: calculatePartnerBusiness(records, 'all', today) } : {}) };
      }) as unknown as AdminAttendant[];
      return { attendants, payouts, checkouts: await new PortalStore(db, this.gatewayConfig, this.gatewaySyncView).checkouts(), costs: costs.slice(0, 100), pendingSalesCount: sales.filter(sale => sale.status === 'pending').length, todayAdsCents: costs.filter(cost => cost.date === today).reduce((sum, cost) => sum + cost.adsCents, 0), commissionPolicyEffectiveAt: await commissionPolicyStart(db), ...(this.gatewaySyncView ? { gatewaySync: this.gatewaySyncView } : {}), ...(this.gatewayConfig ? { gatewayProviders: this.gatewayConfig.providers.map(({ id, configured, excluded, pausedUntil }) => ({ id, configured, excluded, pausedUntil })) } : {}) };
    }, 'read');
  }
  async adminSales(status = 'pending', attendantId = '', pageValue = '1', team?: Authenticated): Promise<AdminSalesPage> {
    if (!['pending', 'approved', 'rejected', 'all'].includes(status) || !/^\d{1,6}$/.test(pageValue) || Number(pageValue) < 1 || attendantId.length > 100) invalid('Filtro de vendas inválido.');
    const page = Number(pageValue), pageSize = 50;
    const teamFilter = team ? " AND EXISTS (SELECT 1 FROM partner_team_members m JOIN attendants member ON member.id = m.attendant_id WHERE m.attendant_id = s.attendant_id AND m.partner_id = ? AND member.account_kind = 'attendant')" : '';
    const where = "WHERE (? = 'all' OR s.status = ?) AND (? = '' OR s.attendant_id = ?)" + teamFilter;
    const args = [status, status, attendantId, attendantId, ...(team ? [team.id] : [])];
    return this.sql.transaction(async database => {
      if (team) {
        const scoped = new PortalStore(database);
        if (attendantId) await scoped.requireTeamMember(team, attendantId);
        else await scoped.teamPartner(team);
      }
      const tariffJoin = 'LEFT JOIN partner_team_sales tariff ON tariff.sale_id = s.id' + (team ? ' AND tariff.partner_id = ?' : '');
      const saleArgs = team ? [team.id, ...args] : args;
      const totals = team
        ? await database.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN s.status = 'approved' THEN tariff.margin_cents END), 0) AS margin
          FROM sales s ${tariffJoin} ${where}`).get(...saleArgs)
        : await database.prepare('SELECT COUNT(*) AS count FROM sales s ' + where).get(...args);
      const total = Number(totals!.count);
      const gatewayCost = team ? '' : 's.gateway_cost_cents AS gatewayCostCents,';
      const sales = (await database.prepare(`SELECT s.id, s.attendant_id AS attendantId, a.name AS attendantName, a.account_kind AS accountKind, s.date, s.time, s.checkout_id AS checkoutId, s.checkout_name AS checkoutName, s.amount_cents AS amountCents, s.fee_cents AS feeCents, ${gatewayCost} s.attendant_fee_cents AS attendantFeeCents, s.commission_bps AS commissionBps, s.commission_mode AS commissionMode, s.commission_after_ads AS commissionAfterAds, s.note, s.receipt_id AS receiptId, s.created_at AS createdAt, s.status, s.review_note AS reviewNote, s.reviewed_at AS reviewedAt,
        tariff.team_fee_bps AS teamFeeBps, tariff.team_fixed_fee_cents AS teamFixedFeeCents,
        tariff.base_fee_bps AS teamBaseFeeBps, tariff.base_fixed_fee_cents AS teamBaseFixedFeeCents,
        tariff.margin_cents AS teamMarginCents, tariff.full_tariff AS teamPaysFullTariff,
        (SELECT e.created_at FROM audit_events e WHERE e.target_id = s.id AND e.action = 'sale.cancelled' LIMIT 1) AS cancelledAt
        FROM sales s JOIN attendants a ON a.id = s.attendant_id
        ${tariffJoin}
        ${where} ORDER BY s.created_at DESC, s.id LIMIT ? OFFSET ?`).all(...saleArgs, pageSize, (page - 1) * pageSize)) as unknown as AdminSale[];
      // The compact expression index narrows candidates; the full bytes must also
      // match. Names, amounts, MIME labels and image prefixes alone never flag a sale.
      if (sales.length && !team) {
        const matches = await database.prepare(`WITH receipt_matches AS (
          SELECT source.id AS sourceSaleId, related.id, owner.name AS attendantName, related.date, related.time, related.amount_cents AS amountCents, related.status,
            COUNT(*) OVER (PARTITION BY source.id) AS total,
            ROW_NUMBER() OVER (PARTITION BY source.id ORDER BY (related.status = 'approved') DESC, related.created_at DESC, related.id) AS position
          FROM sales source JOIN receipts original ON original.id = source.receipt_id
          JOIN receipts candidate ON length(candidate.bytes) = length(original.bytes) AND substr(candidate.bytes, 1, 64) = substr(original.bytes, 1, 64) AND substr(candidate.bytes, -64) = substr(original.bytes, -64) AND candidate.bytes = original.bytes
          JOIN sales related ON related.receipt_id = candidate.id JOIN attendants owner ON owner.id = related.attendant_id
          WHERE source.id IN (${sales.map(() => '?').join(',')}) AND related.id <> source.id
        ) SELECT *, (SELECT e.created_at FROM audit_events e WHERE e.target_id = receipt_matches.id AND e.action = 'sale.cancelled' LIMIT 1) AS cancelledAt
        FROM receipt_matches WHERE position <= 5 ORDER BY sourceSaleId, position`).all(...sales.map(sale => sale.id));
        const groups = new Map<string, NonNullable<AdminSale['receiptDuplicates']>>();
        for (const row of matches) {
          const { sourceSaleId, total, position: _position, ...match } = row;
          const id = String(sourceSaleId), group = groups.get(id) ?? { total: Number(total), matches: [] };
          group.matches.push(match as unknown as NonNullable<AdminSale['receiptDuplicates']>['matches'][number]); groups.set(id, group);
        }
        for (const sale of sales) if (groups.has(sale.id)) sale.receiptDuplicates = groups.get(sale.id);
      }
      return { sales, total, page, pageSize, ...(team && { teamMarginTotalCents: Number(totals!.margin) }) };
    }, 'read');
  }
  async reviewSale(id: string, input: unknown, actor = systemActor) {
    let review: ReturnType<typeof validateSaleReview>;
    try { review = validateSaleReview(input); } catch (error) { return invalid((error as Error).message); }
    return this.withTransaction(async store => {
    const before = await store.sql.prepare('SELECT s.status, s.review_note, a.name FROM sales s JOIN attendants a ON a.id = s.attendant_id WHERE s.id = ?').get(id);
    const result = (await store.sql.prepare("UPDATE sales SET status = ?, review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'").run(review.status, review.note, new Date().toISOString(), id));
    if (!result.changes) {
      if (!before) throw new PortalError(404, 'Venda não encontrada.');
      throw new PortalError(409, 'Esta venda já foi analisada. Atualize a lista para conferir a decisão.');
    }
    await store.audit(actor, review.status === 'approved' ? 'sale.approved' : 'sale.rejected', id, String(before!.name), { status: String(before!.status), note: String(before!.review_note) }, { status: review.status, note: review.note });
    return { saved: true };
    });
  }
  async adminReceipt(id: string) {
    const row = (await this.sql.prepare('SELECT mime, bytes FROM receipts WHERE id = ?').get(id));
    if (!row) throw new PortalError(404, 'Comprovante não encontrado.');
    return { mime: String(row.mime), bytes: row.bytes as Uint8Array };
  }
  async cancelSale(id: string, input: unknown, actor = systemActor) {
    let note: string;
    try { note = validateSaleCancellation(input); } catch (error) { return invalid((error as Error).message); }
    return this.withTransaction(async store => {
      const before = await store.sql.prepare('SELECT s.status, s.review_note, s.reviewed_at, s.amount_cents AS amountCents, s.fee_cents AS feeCents, s.attendant_fee_cents AS attendantFeeCents, s.commission_bps AS commissionBps, s.commission_mode AS commissionMode, a.name FROM sales s JOIN attendants a ON a.id = s.attendant_id WHERE s.id = ?').get(id);
      if (!before) throw new PortalError(404, 'Venda não encontrada.');
      const cancelledAt = new Date().toISOString();
      const result = await store.sql.prepare("UPDATE sales SET status = 'rejected', review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'approved'").run(note, cancelledAt, id);
      if (!result.changes) throw new PortalError(409, 'Somente uma venda aprovada pode ser cancelada. Atualize a lista para conferir a situação.');
      const commissionCents = saleEarnings({ amountCents: Number(before.amountCents), feeCents: Number(before.feeCents), attendantFeeCents: before.attendantFeeCents == null ? null : Number(before.attendantFeeCents), commissionBps: Number(before.commissionBps), commissionMode: before.commissionMode as Sale['commissionMode'] });
      // Keep the sale, receipt and original fee snapshot. The audit record identifies
      // cancellation separately from an initial rejection without rewriting the sales schema.
      await store.audit(actor, 'sale.cancelled', id, String(before.name), { status: String(before.status), note: String(before.review_note), reviewedAt: before.reviewed_at == null ? null : String(before.reviewed_at), amountCents: Number(before.amountCents), commissionCents }, { status: 'rejected', note, cancelledAt, amountCents: Number(before.amountCents), commissionCents: 0 });
      await store.recordReferralCancellation(id, actor);
      return { saved: true };
    });
  }
  async adminCreateAttendant(input: unknown, actor = systemActor): Promise<Invitation> {
    const data: Record<string, unknown> = { commission: String(DEFAULT_COMMISSION_BPS / 100), ...this.adminFields(input) };
    const accountKind = data.accountKind === undefined ? 'attendant' : data.accountKind;
    if (accountKind !== 'attendant' && accountKind !== 'partner') return invalid('Tipo de conta inválido.');
    if (typeof data.name !== 'string') invalid('Informe o nome da conta.');
    let commission = 10000;
    if (accountKind === 'attendant') {
      if (typeof data.commission !== 'string') invalid('Informe nome e comissão.');
      try { commission = percentageToBps(data.commission as string); }
      catch (error) { return invalid((error as Error).message); }
    }
    const name = (data.name as string).trim();
    if (data.token !== undefined && typeof data.token !== 'string') invalid('Informe um token válido.');
    const chosenToken = typeof data.token === 'string' ? data.token.trim() : '';
    if (chosenToken && !/^[A-Za-z0-9_-]{32,160}$/.test(chosenToken)) invalid('O token deve ter de 32 a 160 letras, números, hífen ou sublinhado.');
    const { id, token } = (await this.createAttendant(name, commission, chosenToken || undefined, actor, accountKind));
    return { attendantId: id, name, token, accountKind };
  }
  private adminFields(input: unknown): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Dados inválidos.');
    return input as Record<string, unknown>;
  }
  async rotateToken(id: string, actor = systemActor, team?: Authenticated): Promise<Invitation> {
    return this.withTransaction(async store => {
    const author = team ? await store.requireTeamMember(team, id) : actor;
    const row = (await store.sql.prepare('SELECT name, active, account_kind FROM attendants WHERE id = ?').get(id));
    if (!row) throw new PortalError(404, 'Atendente não encontrado.');
    if (row.active !== 1) invalid('Reative o atendente antes de gerar um novo token.');
    const accountKind: AccountKind = row.account_kind === 'partner' ? 'partner' : 'attendant';
    const token = `${accountKind === 'partner' ? 'par' : 'atd'}_${randomBytes(32).toString('base64url')}`;
    (await store.sql.prepare('UPDATE attendants SET token_hash = ? WHERE id = ?').run(tokenHash(token), id));
    (await store.sql.prepare('DELETE FROM push_subscriptions WHERE attendant_id = ?').run(id));
    await store.audit(author, 'attendant.token_rotated', id, String(row.name), null, { renewed: true });
    return { attendantId: id, name: String(row.name), token, accountKind };
    });
  }
  async setAttendantActive(id: string, input: unknown, actor = systemActor, team?: Authenticated) {
    const data = this.adminFields(input);
    if (typeof data.active !== 'boolean') invalid('Informe se o acesso deve ficar ativo ou revogado.');
    return this.withTransaction(async store => {
    const author = team ? await store.requireTeamMember(team, id) : actor;
    const before = await store.sql.prepare('SELECT name, active FROM attendants WHERE id = ?').get(id);
    if (team && before) {
      if ((before.active === 1) === data.active) return;
      if (data.active) {
        const restriction = await store.sql.prepare(`SELECT actor_id FROM audit_events WHERE target_id = ?
          AND action = 'attendant.access_changed' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(id);
        if (restriction?.actor_id !== author.id) throw new PortalError(403, 'A administração da Omega precisa reativar este acesso.');
      }
    }
    const result = (await store.sql.prepare('UPDATE attendants SET active = ? WHERE id = ?').run(data.active ? 1 : 0, id));
    if (!result.changes) throw new PortalError(404, 'Atendente não encontrado.');
    if (!data.active) (await store.sql.prepare('DELETE FROM push_subscriptions WHERE attendant_id = ?').run(id));
    await store.audit(author, 'attendant.access_changed', id, String(before!.name), { active: before!.active === 1 }, { active: data.active as boolean });
    });
  }
  async deleteRevokedAccount(id: string, actor = systemActor) {
    return this.withTransaction(async store => {
      const before = await store.sql.prepare(`SELECT name, active, account_kind, (((${accountHistorySql}) OR ${referralHistorySql})) AS hasHistory FROM attendants a WHERE id = ?`).get(id);
      if (!before) throw new PortalError(404, 'Cadastro não encontrado.');
      if (before.active !== 0) throw new PortalError(409, 'Revogue o acesso antes de excluir o cadastro.');
      if (before.hasHistory) throw new PortalError(409, 'Este cadastro possui vendas, custos, repasses, comprovantes, indicações ou atendentes vinculados. A exclusão não é permitida para preservar o histórico.');
      await store.sql.prepare('DELETE FROM push_subscriptions WHERE attendant_id = ?').run(id);
      await store.sql.prepare('DELETE FROM attendants WHERE id = ? AND active = 0').run(id);
      await store.sql.prepare('DELETE FROM checkouts WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sales WHERE checkout_id = checkouts.id)').run(exclusiveCheckoutId(id));
      await store.audit(actor, 'attendant.deleted', id, String(before.name), { exists: true, active: false, accountKind: String(before.account_kind) }, { exists: false });
      return { deleted: true };
    });
  }
  async adminSetCosts(id: string, input: unknown, actor = systemActor) {
    const data = this.adminFields(input);
    if (!(await this.sql.prepare('SELECT id FROM attendants WHERE id = ?').get(id))) throw new PortalError(404, 'Atendente não encontrado.');
    if (typeof data.date !== 'string' || typeof data.ads !== 'string' || typeof data.withdrawalFee !== 'string') invalid('Informe data, custo ADS e ajustes adicionais.');
    const amount = (value: string) => /^0+(?:[.,]0{1,2})?$/.test(value.trim()) ? 0 : amountToCents(value);
    try { (await this.setCosts(id, data.date as string, amount(data.ads as string), amount(data.withdrawalFee as string), actor)); }
    catch (error) { if (error instanceof PortalError) throw error; invalid((error as Error).message); }
  }
  async adminCosts(id: string, date: string): Promise<DailyCost> {
    if (!validDate(date)) invalid('Informe uma data válida.');
    if (!(await this.sql.prepare('SELECT id FROM attendants WHERE id = ?').get(id))) throw new PortalError(404, 'Atendente não encontrado.');
    const cost = await this.sql.prepare('SELECT ads_cents AS adsCents, withdrawal_fee_cents AS withdrawalFeeCents FROM costs WHERE attendant_id = ? AND date = ?').get(id, date);
    return { date, adsCents: Number(cost?.adsCents ?? 0), withdrawalFeeCents: Number(cost?.withdrawalFeeCents ?? 0) };
  }
  async adminSetRate(id: string, input: unknown, actor = systemActor) {
    const data = this.adminFields(input);
    return this.withTransaction(async store => {
      const current = await store.sql.prepare('SELECT id, name, account_kind AS accountKind, commission_bps AS commissionBps, partner_fee_rules AS partnerFeeRules FROM attendants WHERE id = ?').get(id);
      if (!current) throw new PortalError(404, 'Atendente não encontrado.');
      if (current.accountKind === 'partner') {
        const fee = typeof data.fee === 'string' ? data.fee : invalid('Informe o percentual e a taxa fixa do parceiro.');
        const fixedFee = typeof data.fixedFee === 'string' ? data.fixedFee : invalid('Informe o percentual e a taxa fixa do parceiro.');
        let feeBps: number, fixedFeeCents: number;
        try {
          feeBps = percentageToBps(fee);
          fixedFeeCents = /^0+(?:[.,]0{1,2})?$/.test(fixedFee.trim()) ? 0 : amountToCents(fixedFee);
        } catch (error) { return invalid((error as Error).message); }
        const effectiveFrom = businessToday();
        const previousRules = JSON.parse(String(current.partnerFeeRules)) as PartnerFeeRule[];
        const rules = previousRules.filter(rule => rule.effectiveFrom !== effectiveFrom);
        rules.push({ effectiveFrom, feeBps, fixedFeeCents });
        rules.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
        const serializedRules = JSON.stringify(rules);
        await store.sql.prepare('UPDATE attendants SET partner_fee_rules = ? WHERE id = ?').run(serializedRules, id);
        await store.audit(actor, 'partner.tariff_changed', id, String(current.name), { rules: String(current.partnerFeeRules) }, { rules: serializedRules, effectiveFrom, feeBps, fixedFeeCents });
        return { saved: true };
      }
      const commission = typeof data.commission === 'string' ? data.commission : undefined;
      const tariff = typeof data.fee === 'string' && typeof data.fixedFee === 'string' ? { fee: data.fee, fixedFee: data.fixedFee } : {};
      const owner = await store.teamOwner(id);
      const change = owner
        ? readTeamAttendantRate({ commission, fee: data.fee }, teamTariffFloor(owner.rules), partnerTariffAt(JSON.parse(String(current.partnerFeeRules))).teamPercentage)
        : readAttendantRate({ commission, ...tariff });
      if (change.commissionBps === undefined && !change.tariff) invalid('Informe a comissão ou a tarifa da venda (percentual e taxa fixa).');
      await store.writeAttendantRate(current, change, actor, !!owner);
      return { saved: true };
    });
  }
  private async writeAttendantRate(current: Record<string, unknown>, change: AttendantRateChange, actor: AuditActor, team = false) {
    const id = String(current.id);
    const { commissionBps, tariff } = change;
    if (commissionBps === undefined && !tariff) invalid('Informe a comissão ou a taxa da venda.');
    const before = { commissionBps: Number(current.commissionBps), tariff: String(current.partnerFeeRules) };
    const after: AuditValues = {};
    let rulesJson = before.tariff;
    if (commissionBps !== undefined) {
      await this.sql.prepare('UPDATE attendants SET commission_bps = ? WHERE id = ?').run(commissionBps, id);
      after.commissionBps = commissionBps;
    }
    if (tariff) {
      const now = new Date();
      const effectiveFrom = businessToday(now);
      const previousRules = JSON.parse(before.tariff) as PartnerFeeRule[];
      const currentTariff = partnerTariffAt(previousRules);
      const commissionAfterFees = !team && currentTariff.commissionAfterFees;
      const sharedAds = !team && currentTariff.sharedAds;
      const effectiveAt = team || commissionAfterFees ? now.toISOString() : undefined;
      const rules = previousRules.filter(rule => effectiveAt
        ? rule.effectiveAt !== effectiveAt
        : rule.effectiveFrom !== effectiveFrom);
      rules.push({ effectiveFrom, ...tariff, ...(effectiveAt && { effectiveAt }), ...(commissionAfterFees && { commissionAfterFees }), ...(sharedAds && { sharedAds }) });
      rules.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      rulesJson = JSON.stringify(rules);
      await this.sql.prepare('UPDATE attendants SET partner_fee_rules = ? WHERE id = ?').run(rulesJson, id);
      Object.assign(after, tariff, { tariff: rulesJson });
    }
    await this.audit(actor, 'attendant.rule_updated', id, String(current.name), before, after);
    return { ...current, commissionBps: commissionBps ?? before.commissionBps, partnerFeeRules: rulesJson };
  }
  async adminSetRouting(id: string, input: unknown, actor = systemActor) {
    const data = this.adminFields(input);
    return this.withTransaction(async store => {
      const current = await store.sql.prepare('SELECT id, name, account_kind AS accountKind, COALESCE(checkout_domain_extension,checkout_domain) AS checkoutDomain, COALESCE(gateway_provider_extension,gateway_provider) AS gatewayProvider FROM attendants WHERE id = ?').get(id);
      if (!current) throw new PortalError(404, 'Atendente não encontrado.');
      const checkoutDomain: CheckoutDomain = data.checkoutDomain === 'bravus' || data.checkoutDomain === 'biotwo' || data.checkoutDomain === 'raizbruta' || data.checkoutDomain === 'atlas'
        ? data.checkoutDomain
        : invalid('Escolha um checkout válido.');
      const selectedGateway = data.gatewayProvider;
      const gatewayProvider: GatewayProviderId | null = selectedGateway === '' || selectedGateway === null
        ? null
        : isGatewayProviderId(selectedGateway)
          ? selectedGateway
          : invalid('Escolha uma gateway válida ou use a gateway global.');
      const previousDomain: CheckoutDomain = current.checkoutDomain === 'bravus' || current.checkoutDomain === 'biotwo' || current.checkoutDomain === 'raizbruta' || current.checkoutDomain === 'atlas'
        ? current.checkoutDomain
        : defaultCheckoutDomain(current.accountKind as AccountKind);
      const before = {
        checkoutDomain: previousDomain,
        gatewayProvider: isGatewayProviderId(current.gatewayProvider) ? current.gatewayProvider : null,
      };
      const after = { checkoutDomain, gatewayProvider };
      const update = await store.sql.prepare('UPDATE attendants SET checkout_domain = ?, checkout_domain_extension = ?, gateway_provider = ?, gateway_provider_extension = ? WHERE id = ?').run(checkoutDomain === 'atlas' ? null : checkoutDomain, checkoutDomain === 'atlas' ? 'atlas' : null, gatewayProvider === 'horizon' ? null : gatewayProvider, gatewayProvider === 'horizon' ? 'horizon' : null, id);
      if (update.changes !== 1) throw new PortalError(409, 'Não foi possível atualizar o checkout e a gateway desta conta.');
      const saved = await store.sql.prepare('SELECT COALESCE(checkout_domain_extension,checkout_domain) AS checkoutDomain, COALESCE(gateway_provider_extension,gateway_provider) AS gatewayProvider FROM attendants WHERE id = ?').get(id);
      if (saved?.checkoutDomain !== checkoutDomain || saved.gatewayProvider !== gatewayProvider) {
        throw new PortalError(500, 'A gateway selecionada não foi persistida. Tente novamente.');
      }
      await store.audit(actor, 'attendant.routing_updated', id, String(current.name), before, after);
      return { saved: true, checkoutDomain, gatewayProvider };
    });
  }
  async adminSetCheckout(id: string, input: unknown, actor = systemActor) {
    const data = this.adminFields(input);
    return this.withTransaction(async store => {
    const current = (await store.checkouts()).find(checkout => checkout.id === id);
    if (!current) throw new PortalError(404, 'Checkout não encontrado.');
    if (id === PARTNER_CHECKOUT.id || isExclusiveCheckout(id)) invalid('A taxa dos parceiros é padrão de 12% + R$ 2,00 por venda. Não é necessário escolher checkout.');
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 100 || typeof data.fee !== 'string') invalid('Informe nome e percentual de taxa.');
    if (data.fixedFee !== undefined && typeof data.fixedFee !== 'string' || data.minimum !== undefined && typeof data.minimum !== 'string') invalid('Informe valores válidos para a taxa fixa e o mínimo por venda.');
    let fee: number, fixedFee: number, minimum: number, higherTier = current.higherTier;
    try {
      fee = percentageToBps(data.fee as string);
      fixedFee = data.fixedFee === undefined ? current.fixedFeeCents : /^0+(?:[.,]0{1,2})?$/.test((data.fixedFee as string).trim()) ? 0 : amountToCents(data.fixedFee as string);
      minimum = data.minimum === undefined ? current.minAmountCents : amountToCents(data.minimum as string);
      if (data.higherTier !== undefined) {
        if (data.higherTier === null) higherTier = null;
        else {
          const tier = this.adminFields(data.higherTier);
          if (typeof tier.aboveAmount !== 'string' || typeof tier.fee !== 'string' || typeof tier.fixedFee !== 'string') throw new Error('Preencha o limite, o percentual e a taxa fixa da faixa superior.');
          higherTier = { aboveAmountCents: amountToCents(tier.aboveAmount as string), feeBps: percentageToBps(tier.fee as string), fixedFeeCents: /^0+(?:[.,]0{1,2})?$/.test((tier.fixedFee as string).trim()) ? 0 : amountToCents(tier.fixedFee as string) };
        }
      }
      if (higherTier && higherTier.aboveAmountCents < minimum) throw new Error('O limite da faixa inicial deve ser maior ou igual ao mínimo por venda.');
      if (current.maxAmountCents !== null && minimum > current.maxAmountCents) throw new Error('O mínimo não pode ultrapassar o limite de recebimento do checkout.');
      if (higherTier && current.maxAmountCents !== null && higherTier.aboveAmountCents >= current.maxAmountCents) throw new Error('A faixa superior deve começar abaixo do limite de recebimento do checkout.');
    } catch (error) { return invalid((error as Error).message); }
    (await store.sql.prepare('UPDATE checkouts SET name = ?, fee_bps = ?, fixed_fee_cents = ?, min_amount_cents = ?, tier_above_cents = ?, tier_fee_bps = ?, tier_fixed_fee_cents = ? WHERE id = ?').run((data.name as string).trim(), fee, fixedFee, minimum, higherTier?.aboveAmountCents ?? null, higherTier?.feeBps ?? null, higherTier?.fixedFeeCents ?? null, id));
    const values = (checkout: Checkout): AuditValues => ({ name: checkout.name, feeBps: checkout.feeBps, fixedFeeCents: checkout.fixedFeeCents, minAmountCents: checkout.minAmountCents, aboveAmountCents: checkout.higherTier?.aboveAmountCents ?? null, aboveFeeBps: checkout.higherTier?.feeBps ?? null, aboveFixedFeeCents: checkout.higherTier?.fixedFeeCents ?? null });
    await store.audit(actor, 'checkout.updated', id, current.name, values(current), values({ ...current, name: (data.name as string).trim(), feeBps: fee, fixedFeeCents: fixedFee, minAmountCents: minimum, higherTier }));
    });
  }
  /** Core account creation shared by the admin flow and referral approval (escopo §3.4). */
  private async insertAttendant(store: PortalStore, name: string, commissionBps: number, token: string, actor: AuditActor, accountKind: AccountKind, contact?: { kind: 'email' | 'phone'; normalized: string } | null) {
    if ((await store.sql.prepare('SELECT id FROM attendants WHERE token_hash = ?').get(tokenHash(token)))) throw new PortalError(409, 'Esse token já está em uso. Defina outro token para este atendente.');
    const id = randomUUID();
    // Legacy goal columns stay in SQLite to preserve existing databases; they are no longer read or applied.
    (await store.sql.prepare('INSERT INTO attendants (id, token_hash, name, commission_bps, daily_goal_cents, created_at, account_kind) VALUES (?, ?, ?, ?, 1, ?, ?)').run(id, tokenHash(token), name.trim(), commissionBps, new Date().toISOString(), accountKind));
    if (contact) await store.sql.prepare(contact.kind === 'email' ? 'UPDATE attendants SET email = ? WHERE id = ?' : 'UPDATE attendants SET phone = ? WHERE id = ?').run(contact.normalized, id);
    await store.audit(actor, 'attendant.created', id, name.trim(), null, { name: name.trim(), accountKind, commissionBps, active: true });
    return { id, token };
  }
  async createAttendant(name: string, commissionBps: number, providedToken?: string, actor = systemActor, accountKind: AccountKind = 'attendant') {
    if (accountKind !== 'attendant' && accountKind !== 'partner') invalid('Tipo de conta inválido.');
    if (accountKind === 'partner') commissionBps = 10000;
    if (!name.trim() || name.length > 120 || !Number.isInteger(commissionBps) || commissionBps < 0 || commissionBps > 10000) invalid('Nome e comissão são obrigatórios e devem ser válidos.');
    const token = providedToken ?? `${accountKind === 'partner' ? 'par' : 'atd'}_${randomBytes(32).toString('base64url')}`;
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(token)) invalid('Token inválido.');
    return this.withTransaction(async store => this.insertAttendant(store, name, commissionBps, token, actor, accountKind));
  }
  async createPartner(name: string, providedToken?: string, actor = systemActor) {
    return this.createAttendant(name, 10000, providedToken, actor, 'partner');
  }
  private async teamPartner(auth: Authenticated): Promise<AuditActor & { rules: PartnerFeeRule[] }> {
    const row = await this.sql.prepare("SELECT name, partner_fee_rules FROM attendants WHERE id = ? AND active = 1 AND account_kind = 'partner'").get(auth.id);
    if (!row) throw new PortalError(403, 'A gestão da equipe é exclusiva de parceiros ativos.');
    return { id: auth.id, name: String(row.name), rules: JSON.parse(String(row.partner_fee_rules)) };
  }
  private async requireTeamMember(auth: Authenticated, id: string): Promise<AuditActor> {
    const partner = await this.teamPartner(auth);
    const member = await this.sql.prepare(`SELECT 1 FROM partner_team_members m JOIN attendants a ON a.id = m.attendant_id
      WHERE m.partner_id = ? AND m.attendant_id = ? AND a.account_kind = 'attendant'`).get(partner.id, id);
    if (!member) throw new PortalError(404, 'Atendente não encontrado na sua equipe.');
    return partner;
  }
  async partnerTeamPix(auth: Authenticated, id: string) {
    return this.sql.transaction(async db => {
      const store = new PortalStore(db);
      await store.requireTeamMember(auth, id);
      const { pixType, pixKey, pixOwner } = await store.profile({ id });
      return pixKey && pixOwner ? { pixType, pixKey, pixOwner, version: payoutDestinationVersion(pixType, pixKey, pixOwner) } : null;
    }, 'read');
  }
  async partnerAdminDashboard(auth: Authenticated) {
    return this.sql.transaction(async db => {
      const partner = await new PortalStore(db).teamPartner(auth);
      return readPartnerAdminDashboard(db, partner.id, teamTariffFloor(partner.rules));
    }, 'read');
  }
  async partnerAdminReport(auth: Authenticated, start: string, end: string, attendantId = '') {
    try { validateDateRange(start, end); } catch (error) { return invalid((error as Error).message); }
    return this.sql.transaction(async db => {
      const store = new PortalStore(db);
      const partner = attendantId ? await store.requireTeamMember(auth, attendantId) : await store.teamPartner(auth);
      return readPartnerAdminReport(db, partner.id, start, end, attendantId);
    }, 'read');
  }
  async partnerTeamReceipt(auth: Authenticated, id: string) {
    return this.sql.transaction(async db => {
      const partner = await new PortalStore(db).teamPartner(auth);
      const row = await db.prepare(`SELECT r.mime, r.bytes FROM receipts r JOIN partner_team_members m ON m.attendant_id = r.attendant_id
        JOIN attendants a ON a.id = r.attendant_id WHERE r.id = ? AND m.partner_id = ? AND a.account_kind = 'attendant'`).get(id, partner.id);
      if (!row) throw new PortalError(404, 'Comprovante não encontrado.');
      return { mime: String(row.mime), bytes: row.bytes as Uint8Array };
    }, 'read');
  }
  private async teamOwner(attendantId: string): Promise<{ id: string; rules: PartnerFeeRule[] } | null> {
    const row = await this.sql.prepare(`SELECT a.id, a.partner_fee_rules FROM partner_team_members m
      JOIN attendants a ON a.id = m.partner_id WHERE m.attendant_id = ? AND a.account_kind = 'partner'`).get(attendantId);
    return row ? { id: String(row.id), rules: JSON.parse(String(row.partner_fee_rules)) } : null;
  }
  async partnerTeam(auth: Authenticated): Promise<PartnerTeamMember[]> {
    const partner = await this.teamPartner(auth);
    return this.listPartnerTeamMembers(partner.id, teamTariffFloor(partner.rules).fixedFeeCents);
  }
  private async listPartnerTeamMembers(partnerId: string, fixedFeeCents: number): Promise<PartnerTeamMember[]> {
    const rows = await this.sql.prepare(`SELECT ${teamMemberColumns} FROM partner_team_members m
      JOIN attendants a ON a.id = m.attendant_id WHERE m.partner_id = ?
      ORDER BY a.created_at DESC, a.id`).all(partnerId);
    return rows.map(row => teamMember(row, fixedFeeCents));
  }
  async partnerTeamView(auth: Authenticated): Promise<PartnerTeamView> {
    const partner = await this.teamPartner(auth);
    const minimum = teamTariffFloor(partner.rules);
    const members = await this.listPartnerTeamMembers(partner.id, minimum.fixedFeeCents);
    const rows = await this.sql.prepare(`SELECT s.attendant_id AS attendantId, SUM(m.margin_cents) AS amountCents
      FROM partner_team_sales m JOIN sales s ON s.id = m.sale_id
      WHERE m.partner_id = ? AND s.status = 'approved' GROUP BY s.attendant_id`).all(partner.id);
    const margins = new Map(rows.map(row => [String(row.attendantId), Number(row.amountCents)]));
    const beehive = teamTariffFloor(partner.rules, undefined, 'beehive');
    return {
      minimum,
      ...(beehive.feeBps !== minimum.feeBps || beehive.fixedFeeCents !== minimum.fixedFeeCents ? { beehiveMinimum: beehive } : {}),
      members: members.map(member => ({ ...member, marginCents: margins.get(member.id) ?? 0 })),
    };
  }
  async setPartnerTeamMemberRate(auth: Authenticated, id: string, input: unknown): Promise<PartnerTeamMember> {
    const data = this.adminFields(input);
    return this.withTransaction(async store => {
      const partner = await store.teamPartner(auth);
      const row = await store.sql.prepare(`SELECT ${teamMemberColumns} FROM partner_team_members m
        JOIN attendants a ON a.id = m.attendant_id WHERE m.partner_id = ? AND m.attendant_id = ? AND a.account_kind = 'attendant'`).get(partner.id, id);
      if (!row) throw new PortalError(404, 'Atendente não encontrado na sua equipe.');
      const minimum = teamTariffFloor(partner.rules);
      const change = readTeamAttendantRate(data, minimum, partnerTariffAt(JSON.parse(String(row.partnerFeeRules))).teamPercentage);
      return teamMember(await store.writeAttendantRate(row, change, partner, true), minimum.fixedFeeCents);
    });
  }
  async createPartnerTeamMember(auth: Authenticated, input: unknown, requestKey: string): Promise<PartnerTeamRegistration> {
    const data = this.adminFields(input);
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 120) invalid('Informe o nome do atendente com até 120 caracteres.');
    if (!/^[A-Za-z0-9_-]{12,100}$/.test(requestKey)) invalid('Identificador de cadastro inválido. Atualize a página e tente novamente.');
    return this.withTransaction(async store => {
      const partner = await store.teamPartner(auth);
      const minimum = teamTariffFloor(partner.rules);
      const previous = await store.sql.prepare(`SELECT m.registered_name, ${teamMemberColumns} FROM partner_team_members m
        JOIN attendants a ON a.id = m.attendant_id WHERE m.partner_id = ? AND m.request_key = ?`).get(partner.id, requestKey);
      if (previous) {
        if (previous.registered_name !== name) throw new PortalError(409, 'Este envio já foi usado para cadastrar outro atendente.');
        return { member: teamMember(previous, minimum.fixedFeeCents), token: null };
      }
      const { commissionBps = DEFAULT_COMMISSION_BPS, tariff } = readTeamAttendantRate(data, minimum);
      const token = 'atd_' + randomBytes(32).toString('base64url');
      const { id } = await store.insertAttendant(store, name, commissionBps, token, partner, 'attendant');
      await store.sql.prepare('INSERT INTO partner_team_members (attendant_id, partner_id, request_key, registered_name) VALUES (?, ?, ?, ?)').run(id, partner.id, requestKey, name);
      const row = { id, name, active: 1, commissionBps, partnerFeeRules: '[]' };
      return { member: teamMember(tariff ? await store.writeAttendantRate(row, { tariff }, partner, true) : row, minimum.fixedFeeCents), token };
    });
  }
  async authenticate(token: string): Promise<Authenticated> {
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(token)) throw new PortalError(401, 'Atendente não encontrado pelo token informado.');
    const row = (await this.sql.prepare('SELECT id FROM attendants WHERE token_hash = ? AND active = 1').get(tokenHash(token)));
    if (!row) throw new PortalError(401, 'Atendente não encontrado pelo token informado.');
    return { id: String(row.id) };
  }
  async profile(auth: Authenticated): Promise<Profile> {
    const row = (await this.sql.prepare('SELECT id, name, account_kind, COALESCE(checkout_domain_extension,checkout_domain) AS checkout_domain, COALESCE(gateway_provider_extension,gateway_provider) AS gateway_provider, partner_fee_rules, email, phone, pix_type, pix_key, pix_owner, commission_bps, photo_url, sale_alert_template FROM attendants WHERE id = ?').get(auth.id)) as unknown as AttendantRow;
    if (!row) throw new PortalError(401, 'Atendente não encontrado pelo token informado.');
    return { id: row.id, name: row.name, accountKind: row.account_kind, checkoutDomain: row.checkout_domain ?? defaultCheckoutDomain(row.account_kind), gatewayProvider: row.gateway_provider, partnerFeeRules: JSON.parse(row.partner_fee_rules), email: row.email, phone: row.phone, pixType: row.pix_type, pixKey: row.pix_key, pixOwner: row.pix_owner, commissionBps: row.commission_bps, photoUrl: row.photo_url, saleAlertTemplate: row.sale_alert_template || DEFAULT_SALE_ALERT };
  }
  async checkoutAttendant(id: string): Promise<{ name: string; kind: AccountKind; checkoutDomain: CheckoutDomain; gatewayProvider: GatewayProviderId | null; minAmountCents?: number } | null> {
    const row = await this.sql.prepare('SELECT name, account_kind, partner_fee_rules, COALESCE(checkout_domain_extension,checkout_domain) AS checkout_domain, COALESCE(gateway_provider_extension,gateway_provider) AS gateway_provider FROM attendants WHERE id = ? AND active = 1').get(id);
    if (!row) return null;
    const tariff = partnerTariffAt(JSON.parse(String(row.partner_fee_rules)));
    const minAmountCents = tariff.teamPercentage && row.account_kind === 'attendant' && await this.teamOwner(id)
      ? teamPercentageMinimum(tariff.feeBps, tariff.teamPercentage.partnerTariff) : null;
    return {
      name: String(row.name),
      kind: row.account_kind === 'partner' ? 'partner' : 'attendant',
      checkoutDomain: row.checkout_domain === 'bravus' || row.checkout_domain === 'biotwo' || row.checkout_domain === 'raizbruta' || row.checkout_domain === 'atlas' ? row.checkout_domain : defaultCheckoutDomain(row.account_kind === 'partner' ? 'partner' : 'attendant'),
      gatewayProvider: isGatewayProviderId(row.gateway_provider) ? row.gateway_provider : null,
      ...(minAmountCents != null && { minAmountCents }),
    };
  }
  async checkouts(): Promise<Checkout[]> {
    return (await this.sql.prepare('SELECT * FROM checkouts ORDER BY rowid').all()).map(row => ({ id: String(row.id), name: String(row.name), feeBps: Number(row.fee_bps), fixedFeeCents: Number(row.fixed_fee_cents), minAmountCents: Number(row.min_amount_cents), maxAmountCents: row.max_amount_cents == null ? null : Number(row.max_amount_cents), higherTier: row.tier_above_cents == null ? null : { aboveAmountCents: Number(row.tier_above_cents), feeBps: Number(row.tier_fee_bps), fixedFeeCents: Number(row.tier_fixed_fee_cents) } }));
  }
  async checkoutsFor(auth: Authenticated): Promise<Checkout[]> {
    const checkouts = await this.checkouts(), exclusive = checkouts.find(checkout => checkout.id === exclusiveCheckoutId(auth.id));
    return exclusive ? [exclusive] : checkouts.filter(checkout => !isExclusiveCheckout(checkout.id) && checkout.id !== PARTNER_CHECKOUT.id);
  }
  async sales(auth: Authenticated): Promise<Sale[]> { return (await this.sql.prepare(`SELECT id, date, time, checkout_id AS checkoutId, checkout_name AS checkoutName, amount_cents AS amountCents, fee_cents AS feeCents, attendant_fee_cents AS attendantFeeCents, commission_bps AS commissionBps, commission_mode AS commissionMode, commission_after_ads AS commissionAfterAds, note, receipt_id AS receiptId, created_at AS createdAt, status, review_note AS reviewNote, reviewed_at AS reviewedAt, (SELECT e.created_at FROM audit_events e WHERE e.target_id = s.id AND e.action = 'sale.cancelled' LIMIT 1) AS cancelledAt FROM sales s WHERE attendant_id = ? ORDER BY date DESC, time DESC, created_at DESC`).all(auth.id)) as unknown as Sale[]; }
  async costs(auth: Authenticated): Promise<DailyCost[]> { return (await this.sql.prepare('SELECT date, ads_cents AS adsCents, withdrawal_fee_cents AS withdrawalFeeCents, ads_commission_bps AS adsCommissionBps FROM costs WHERE attendant_id = ?').all(auth.id)) as unknown as DailyCost[]; }
  async payouts(auth: Authenticated): Promise<Payout[]> { return (await this.sql.prepare('SELECT id, amount_cents AS amountCents, withdrawal_fee_cents AS withdrawalFeeCents, gateway_fee_cents AS gatewayFeeCents, status, requested_at AS requestedAt, paid_at AS paidAt, note FROM payouts WHERE attendant_id = ? ORDER BY requested_at DESC').all(auth.id)) as unknown as Payout[]; }
  async portal(auth: Authenticated, period: Period = 'today'): Promise<Portal> {
    const profile = (await this.profile(auth)), sales = (await this.sales(auth)), costs = (await this.costs(auth)), payouts = (await this.payouts(auth)), today = businessToday();
    const teamMargins = profile.accountKind === 'partner' ? await readTeamMarginDays(this.sql, auth.id) : [];
    const sharedAds = partnerTariffAt(profile.partnerFeeRules).sharedAds;
    const checkouts = accountCheckouts(await this.checkoutsFor(auth), profile.accountKind, profile.partnerFeeRules, today), finance = calculateFinance(sales, costs, payouts, period, today, profile.accountKind, teamMargins, sharedAds);
    const partner = profile.accountKind === 'partner' || checkouts.some(checkout => checkout.id === exclusiveCheckoutId(auth.id));
    const ownAds = partner ? (await this.sql.prepare('SELECT date, partner_ads_cents AS adsCents FROM costs WHERE attendant_id = ? AND partner_ads_cents > 0').all(auth.id)).map(row => ({ date: String(row.date), adsCents: Number(row.adsCents) })) : [];
    const commissionPolicyEffectiveAt = profile.accountKind === 'attendant' ? await commissionPolicyStart(this.sql) : null;
    return { profile, checkouts, sales: sales.filter(sale => inPeriod(sale.date, period, today)).slice(0, 100), payouts, finance, ...(partner ? { marketing: calculateMarketing(finance, ownAds, period, today) } : {}), today, commissionPolicyEffectiveAt };
  }
  private async requirePartner(auth: Authenticated): Promise<Profile> {
    const profile = await this.profile(auth);
    if (profile.accountKind !== 'partner' && !await this.sql.prepare('SELECT id FROM checkouts WHERE id = ?').get(exclusiveCheckoutId(auth.id))) throw new PortalError(403, 'O lançamento de ADS próprio está disponível apenas no portal do parceiro.');
    return profile;
  }
  async partnerAds(auth: Authenticated, date: string): Promise<PartnerAdsCost> {
    await this.requirePartner(auth);
    if (!validDate(date) || date > businessToday()) invalid('Informe uma data válida, até hoje.');
    const row = await this.sql.prepare('SELECT date, partner_ads_cents AS adsCents FROM costs WHERE attendant_id = ? AND date = ?').get(auth.id, date);
    return { date, adsCents: row ? Number(row.adsCents) : 0 };
  }
  async savePartnerAds(auth: Authenticated, input: unknown): Promise<PartnerAdsCost> {
    const data = this.adminFields(input);
    await this.requirePartner(auth);
    if (Object.keys(data).some(key => key !== 'date' && key !== 'ads') || typeof data.date !== 'string' || !validDate(data.date) || data.date > businessToday() || typeof data.ads !== 'string') invalid('Informe somente a data e o total de ADS pago por você.');
    let adsCents: number;
    try { adsCents = /^0+(?:[.,]0{1,2})?$/.test((data.ads as string).trim()) ? 0 : amountToCents(data.ads as string); }
    catch (error) { return invalid((error as Error).message); }
    if (adsCents > 100000000) invalid('O custo de ADS deve ser de até R$ 1.000.000,00 por dia.');
    const date = data.date as string;
    return this.withTransaction(async store => {
      const profile = await store.requirePartner(auth), before = await store.partnerAds(auth, date);
      await store.sql.prepare('INSERT INTO costs (attendant_id, date, ads_cents, withdrawal_fee_cents, partner_ads_cents) VALUES (?, ?, 0, 0, ?) ON CONFLICT(attendant_id,date) DO UPDATE SET partner_ads_cents = excluded.partner_ads_cents').run(auth.id, date, adsCents);
      await store.audit({ id: auth.id, name: profile.name }, 'partner.ads_updated', auth.id, profile.name, { date, partnerAdsCents: before.adsCents }, { date, partnerAdsCents: adsCents });
      return { date, adsCents };
    });
  }
  async saveProfile(auth: Authenticated, input: unknown): Promise<Profile> {
    let fields: ReturnType<typeof validateProfile>;
    try { fields = validateProfile(input); } catch (error) { return invalid((error as Error).message); }
    const current = (await this.profile(auth));
    (await this.sql.prepare('UPDATE attendants SET name = ?, email = ?, phone = ?, pix_type = ?, pix_key = ?, pix_owner = ?, photo_url = ?, sale_alert_template = ? WHERE id = ?').run(fields.name, fields.email, fields.phone, fields.pixType, fields.pixKey, fields.pixOwner, fields.photoUrl ?? current.photoUrl, fields.saleAlertTemplate ?? current.saleAlertTemplate, auth.id));
    return (await this.profile(auth));
  }
  receiptInput(value: unknown): { name: string; mime: string; bytes: Buffer } {
    if (!value || typeof value !== 'object') return invalid('Anexe uma imagem ou PDF como comprovante de cada venda.');
    const receipt = value as ReceiptInput;
    if (typeof receipt.name !== 'string' || !receipt.name || receipt.name.length > 180 || typeof receipt.base64 !== 'string' || receipt.base64.length > Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(receipt.base64)) return invalid('O comprovante deve ser uma imagem ou PDF válido de até 2 MB.');
    const bytes = Buffer.from(receipt.base64, 'base64');
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp = bytes.length > 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
    if (!bytes.length || bytes.length > MAX_RECEIPT_BYTES || !(receipt.mime === 'image/png' && png || receipt.mime === 'image/jpeg' && jpeg || receipt.mime === 'image/webp' && webp || receipt.mime === 'application/pdf' && isPdfReceipt(bytes))) return invalid('Use um print PNG, JPG ou WEBP, ou um PDF válido, de até 2 MB.');
    return { name: receipt.name, mime: receipt.mime, bytes };
  }
  private async insertRecordedSale(sale: RecordedSale): Promise<{ id: string; feeCents: number }> {
    const { profile, batchId, date, time, checkout, amountCents, note, receipt, createdAt, approved } = sale;
    let feeCents = sale.feeCents;
    let attendantFeeCents = allocatedSaleFee(feeCents, profile.accountKind);
    const owner = profile.accountKind === 'attendant' ? await this.teamOwner(profile.id) : null;
    // A equipe usa a tarifa vigente na confirmação. Comprovantes antigos podem trazer somente o dia do pedido.
    const confirmed = sale.confirmedAt ? new Date(sale.confirmedAt) : null;
    const confirmedAt = confirmed?.toISOString();
    const confirmationDate = confirmed ? businessToday(confirmed) : date;
    let configured = partnerTariffAt(profile.partnerFeeRules, confirmationDate, confirmedAt);
    let percentage = owner ? configured.teamPercentage : undefined;
    if (percentage) {
      const minimum = teamPercentageMinimum(configured.feeBps, percentage.partnerTariff);
      // Already paid orders below the new checkout minimum keep the preceding tariff structure.
      if (minimum == null || amountCents < minimum) {
        configured = partnerTariffAt(profile.partnerFeeRules?.filter(rule => !rule.teamPercentage), confirmationDate, confirmedAt);
        percentage = undefined;
      }
    }
    const base = owner ? percentage?.partnerTariff ?? teamTariffFloor(owner.rules, confirmationDate, sale.provider) : null;
    const teamTariff = percentage ? { feeBps: configured.feeBps, fixedFeeCents: 0 }
      : base ? effectiveTeamTariff(base, configured.effectiveFrom ? configured.feeBps : undefined) : null;
    let marginCents = 0;
    if (base && teamTariff) {
      feeCents = saleTariffAmount(amountCents, teamTariff);
      marginCents = teamSaleMargin(amountCents, base, teamTariff);
      attendantFeeCents = percentage ? feeCents : allocatedSaleFee(feeCents - marginCents, profile.accountKind) + marginCents;
    }
    const policyStart = sale.commissionPolicyStart;
    // Manual and older checkout records only carry the sale's civil time in Brasília.
    const commissionAfterAds = profile.accountKind === 'attendant' && policyStart != null && createdAt >= policyStart
      && (confirmedAt ? confirmedAt >= policyStart : manualSaleUsesNetCommission(policyStart, date, time));
    const individualNetCommission = profile.accountKind === 'attendant' && !owner
      && partnerTariffAt(profile.partnerFeeRules, confirmationDate, confirmedAt ?? createdAt).commissionAfterFees;
    const commissionAfterFees = commissionAfterAds || individualNetCommission;
    const commissionMode = commissionAfterFees ? 'net-share' : 'gross-share-less-fees';
    if (commissionAfterFees) {
      attendantFeeCents = commissionShare(amountCents, profile.commissionBps) - commissionShare(amountCents - feeCents, profile.commissionBps);
    }
    const receiptId = randomUUID(), id = randomUUID();
    await this.sql.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?, ?)').run(receiptId, profile.id, receipt.name, receipt.mime, receipt.bytes);
    await this.sql.prepare('INSERT INTO sales (id, attendant_id, batch_id, date, time, checkout_id, checkout_name, amount_cents, fee_cents, commission_bps, goal_cents, note, receipt_id, created_at, status, review_note, reviewed_at, commission_mode, attendant_fee_cents, gateway_cost_cents, commission_after_ads) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, profile.id, batchId, date, time, checkout.id, checkout.name, amountCents, feeCents, profile.commissionBps, 0, note, receiptId, createdAt, approved ? 'approved' : 'pending', approved ? approvalNote : '', approved ? createdAt : null, commissionMode, attendantFeeCents, profile.accountKind === 'partner' ? sale.gatewayCostCents ?? partnerGatewayCost(amountCents, this.gatewayConfig?.active.cost) : null, Number(commissionAfterAds));
    if (owner && base && teamTariff) await this.sql.prepare(`INSERT INTO partner_team_sales
      (sale_id, partner_id, base_fee_bps, base_fixed_fee_cents, team_fee_bps, team_fixed_fee_cents, margin_cents, full_tariff)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, owner.id, base.feeBps, base.fixedFeeCents, teamTariff.feeBps, teamTariff.fixedFeeCents, marginCents, percentage ? 1 : 0);
    return { id, feeCents };
  }
  async recordCheckoutSale(sale: VerifiedCheckoutSale & { accountId: string }, requestedCheckoutId = ''): Promise<{ processed: true; duplicate: boolean; saleId: string }> {
    // The manual submission API does not accept the colon used in this namespace.
    const requestKey = `sites:${sale.orderId}`;
    const payloadHash = createHash('sha256').update(JSON.stringify([sale.accountId, sale.amountCents, sale.provider, sale.date, sale.time])).digest('hex');
    return this.withTransaction(async store => {
      const previous = await store.sql.prepare("SELECT b.payload_hash, s.id AS sale_id FROM batches b JOIN sales s ON s.batch_id = b.id WHERE b.request_key = ? AND b.request_key GLOB 'sites:*'").get(requestKey);
      if (previous) {
        if (previous.payload_hash !== payloadHash) throw new PortalError(409, 'Este pagamento já foi recebido com outros dados.');
        return { processed: true, duplicate: true, saleId: String(previous.sale_id) };
      }
      const legacySales = await store.sql.prepare(`SELECT s.id, s.date, s.time, s.amount_cents AS amountCents, s.fee_cents AS feeCents, s.status, s.review_note AS reviewNote
        FROM batches b JOIN sales s ON s.batch_id = b.id
        WHERE b.attendant_id = ? AND b.request_key = ?`).all(sale.accountId, sale.orderId);
      if (legacySales.length) {
        if (legacySales.length !== 1) throw new PortalError(409, 'O pedido já está associado a mais de uma venda no portal.');
        const existing = legacySales[0];
        if (existing.date !== sale.date || existing.time !== sale.time || Number(existing.amountCents) !== sale.amountCents) {
          throw new PortalError(409, 'O pagamento confirmado não corresponde aos dados da venda existente.');
        }
        if (existing.status === 'rejected') throw new PortalError(409, 'A venda existente foi recusada ou cancelada. Revise-a manualmente antes de sincronizar novamente.');
        if (existing.status === 'pending') {
          const reviewedAt = new Date().toISOString();
          const updated = await store.sql.prepare("UPDATE sales SET status = 'approved', review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'").run(approvalNote, reviewedAt, String(existing.id));
          if (!updated.changes) throw new PortalError(409, 'A venda foi analisada em outra sessão. Atualize a lista antes de sincronizar novamente.');
          const owner = await store.sql.prepare('SELECT name FROM attendants WHERE id = ?').get(sale.accountId);
          await store.audit({ id: 'checkout-sites', name: 'Checkout Lucro Certo Pay' }, 'sale.approved', String(existing.id), String(owner?.name ?? ''), { status: 'pending', note: String(existing.reviewNote) }, { status: 'approved', note: approvalNote, orderId: sale.orderId, provider: sale.provider });
          await store.recordReferralCredit({ ...sale, saleId: String(existing.id), feeCents: Number(existing.feeCents) });
        }
        return { processed: true, duplicate: true, saleId: String(existing.id) };
      }

      // A payment already attributed by the checkout belongs to that account even after revocation.
      const auth = { id: sale.accountId };
      const profile = await store.profile(auth).catch(error => {
        if (error instanceof PortalError && error.status === 401) throw new PortalError(404, 'Conta do pagamento não encontrada.');
        throw error;
      });
      const checkouts = accountCheckouts(await store.checkoutsFor(auth), profile.accountKind, profile.partnerFeeRules, sale.date);
      const checkout = profile.accountKind === 'partner' || checkouts.length === 1 && isExclusiveCheckout(checkouts[0].id)
        ? checkouts[0]
        : requestedCheckoutId
          ? checkouts.find(item => item.id === requestedCheckoutId)
          : checkouts.find(item => item.id === (sale.provider === 'buckpay' ? 'buckpay' : 'main'));
      if (!checkout) throw new PortalError(503, 'Tarifa do checkout indisponível.');
      // The trusted checkout has already charged this amount. A manual-entry ceiling does not apply to imports.
      const hasIndividualTariff = Boolean(partnerTariffAt(profile.partnerFeeRules, sale.date).effectiveFrom);
      const feeCents = checkoutTariffFee(sale.amountCents, checkout, sale.provider, hasIndividualTariff);
      const receipt = store.receiptInput(sale.receipt);
      const batchId = randomUUID(), createdAt = new Date().toISOString();
      await store.sql.prepare('INSERT INTO batches VALUES (?, ?, ?, ?)').run(batchId, profile.id, requestKey, payloadHash);
      const policyStart = profile.accountKind === 'attendant' ? await commissionPolicyStart(store.sql) : null;
      const recorded = await store.insertRecordedSale({ profile, batchId, date: sale.date, time: sale.time, checkout, amountCents: sale.amountCents, feeCents, note: `Pagamento do checkout ${sale.orderId}.`, receipt, createdAt, approved: true, provider: sale.provider, confirmedAt: sale.confirmedAt, commissionPolicyStart: policyStart, gatewayCostCents: sale.gatewayCostCents ?? partnerGatewayCost(sale.amountCents, store.gatewayConfig?.providers.find(p => p.id === (sale.provider === 'beehive_card' ? 'beehive' : sale.provider))?.cost) });
      const saleId = recorded.id;
      const actor = { id: 'checkout-sites', name: 'Checkout Lucro Certo Pay' };
      await store.audit(actor, 'sales.submitted', batchId, profile.name, null, { count: 1, amountCents: sale.amountCents, date: sale.date });
      await store.audit(actor, 'sale.approved', saleId, profile.name, null, { status: 'approved', note: approvalNote, orderId: sale.orderId, provider: sale.provider });
      await store.recordReferralCredit({ ...sale, saleId, feeCents: recorded.feeCents });
      return { processed: true, duplicate: false, saleId };
    });
  }
  async recordSales(auth: Authenticated, input: unknown, requestKey: string): Promise<{ duplicate: boolean; count: number }> {
    if (!/^[A-Za-z0-9_-]{12,100}$/.test(requestKey)) invalid('Identificador de envio inválido. Atualize a página.');
    if (!input || typeof input !== 'object') invalid('Lançamento inválido.');
    const payloadHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const received = await this.sql.prepare('SELECT b.payload_hash, (SELECT COUNT(*) FROM sales s WHERE s.batch_id = b.id) AS count FROM batches b WHERE b.attendant_id = ? AND b.request_key = ?').get(auth.id, requestKey);
    if (received) {
      if (received.payload_hash !== payloadHash) throw new PortalError(409, 'Este envio já foi registrado com outros dados. Confira o histórico e atualize a página antes de lançar novas vendas.');
      return { duplicate: true, count: Number(received.count) };
    }
    const batch = input as SaleBatch;
    if (typeof batch.date !== 'string' || !validDate(batch.date) || batch.date > businessToday()) invalid('Informe uma data válida, até hoje.');
    if (!Array.isArray(batch.sales) || !batch.sales.length || batch.sales.length > 10) invalid('Envie entre 1 e 10 vendas por vez.');
    const profile = (await this.profile(auth)), checkouts = accountCheckouts(await this.checkoutsFor(auth), profile.accountKind, profile.partnerFeeRules, batch.date);
    const normalized = batch.sales.map(row => {
      if (!row || typeof row !== 'object' || typeof row.amount !== 'string' || typeof row.note !== 'string' || row.note.length > 500 || typeof row.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.time)) return invalid('Confira o valor, o horário e a observação de cada venda.');
      const checkout = profile.accountKind === 'partner' ? checkouts[0] : checkouts.find(item => item.id === row.checkoutId);
      if (!checkout) return invalid('Selecione um checkout válido para cada venda.');
      let amountCents: number;
      try { amountCents = amountToCents(row.amount); } catch (error) { return invalid((error as Error).message); }
      let feeCents: number;
      try { feeCents = checkoutFee(amountCents, checkout); } catch (error) { return invalid((error as Error).message); }
      return { amountCents, feeCents, checkout, time: row.time, note: row.note.trim(), receipt: this.receiptInput(row.receipt) };
    });
    return this.withTransaction(async store => {
    const existing = (await store.sql.prepare('SELECT id, payload_hash FROM batches WHERE attendant_id = ? AND request_key = ?').get(auth.id, requestKey));
    if (existing) {
      if (existing.payload_hash !== payloadHash) throw new PortalError(409, 'Este envio já foi registrado com outros dados. Confira o histórico e atualize a página antes de lançar novas vendas.');
      return { duplicate: true, count: normalized.length };
    }
      // Read the dated settlement rule under the same lock as the recorded sale.
      const settlementProfile = await store.profile(auth);
      const policyStart = settlementProfile.accountKind === 'attendant' ? await commissionPolicyStart(store.sql) : null;
      const reprice = settlementProfile.accountKind === 'partner' || partnerTariffAt(settlementProfile.partnerFeeRules, batch.date).commissionAfterFees;
      const settlementCheckouts = reprice
        ? accountCheckouts(await store.checkoutsFor(auth), settlementProfile.accountKind, settlementProfile.partnerFeeRules, batch.date)
        : null;
      const batchId = randomUUID(), createdAt = new Date().toISOString();
      (await store.sql.prepare('INSERT INTO batches VALUES (?, ?, ?, ?)').run(batchId, auth.id, requestKey, payloadHash));
      for (const row of normalized) {
        const checkout = settlementCheckouts
          ? settlementProfile.accountKind === 'partner' ? settlementCheckouts[0] : settlementCheckouts.find(item => item.id === row.checkout.id)
          : row.checkout;
        if (!checkout) return invalid('Selecione um checkout válido para cada venda.');
        let feeCents = row.feeCents;
        if (settlementCheckouts) {
          try { feeCents = checkoutFee(row.amountCents, checkout); } catch (error) { return invalid((error as Error).message); }
        }
        await store.insertRecordedSale({ ...row, profile: settlementProfile, batchId, date: batch.date, checkout, feeCents, createdAt, commissionPolicyStart: policyStart });
      }
    await store.audit({ id: auth.id, name: profile.name }, 'sales.submitted', batchId, profile.name, null, { count: normalized.length, amountCents: normalized.reduce((sum, row) => sum + row.amountCents, 0), date: batch.date });
    return { duplicate: false, count: normalized.length };
    });
  }
  async receipt(auth: Authenticated, id: string) {
    const row = (await this.sql.prepare('SELECT mime, bytes FROM receipts WHERE id = ? AND attendant_id = ?').get(id, auth.id));
    if (!row) throw new PortalError(404, 'Comprovante não encontrado.');
    return { mime: String(row.mime), bytes: row.bytes as Uint8Array };
  }
  async ranking(auth: Authenticated, period: RankingPeriod = 'last30', start = '', end = ''): Promise<RankingEntry[]> {
    let range: ReturnType<typeof rankingRange>;
    try { range = rankingRange(period, businessToday(), start, end); } catch (error) { return invalid((error as Error).message); }
    await this.profile(auth);
    const attendants = (await this.sql.prepare('SELECT id, name, photo_url FROM attendants WHERE active = 1').all());
    return (await Promise.all(attendants.map(async attendant => {
      const sales = (await this.sales({ id: String(attendant.id) })).filter(sale => sale.status === 'approved' && inRankingRange(sale.date, range));
      return { id: String(attendant.id), name: String(attendant.name), photoUrl: String(attendant.photo_url), grossCents: sales.reduce((sum, sale) => sum + sale.amountCents, 0), count: sales.length, mine: attendant.id === auth.id };
    }))).filter(item => item.count > 0).sort((a, b) => b.grossCents - a.grossCents || b.count - a.count || a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  }
  /** Historical ledger support; attendants cannot create requests through the API. */
  async requestPayout(auth: Authenticated, input: unknown): Promise<Payout> {
    if (!input || typeof input !== 'object' || typeof (input as { amount?: unknown }).amount !== 'string') invalid('Informe o valor do repasse.');
    let amountCents: number;
    try { amountCents = amountToCents((input as { amount: string }).amount); } catch (error) { return invalid((error as Error).message); }
    return this.withTransaction(async store => {
      const profile = (await store.profile(auth)), portal = (await store.portal(auth, 'all'));
      if (!profile.pixKey || !profile.pixOwner) invalid('Cadastre sua chave PIX e o titular antes de solicitar um repasse.');
      try { validatePayoutAmount(amountCents, portal.finance.availableCents); } catch (error) { return invalid((error as Error).message); }
      const id = randomUUID(), requestedAt = new Date().toISOString();
      (await store.sql.prepare('INSERT INTO payouts (id, attendant_id, amount_cents, status, requested_at, paid_at, note, pix_type, pix_key, pix_owner, withdrawal_fee_cents, gateway_fee_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, auth.id, amountCents, 'pending', requestedAt, null, '', profile.pixType, profile.pixKey, profile.pixOwner, 0, 0));
      return { id, amountCents, withdrawalFeeCents: 0, gatewayFeeCents: 0, status: 'pending', requestedAt, paidAt: null, note: '' };
    });
  }
  async setCosts(attendantId: string, date: string, adsCents: number, withdrawalFeeCents: number, actor = systemActor) {
    if (!validDate(date) || ![adsCents, withdrawalFeeCents].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000)) invalid('Custos ou data inválidos.');
    return this.withTransaction(async store => {
    const attendant = await store.sql.prepare('SELECT name, account_kind, commission_bps FROM attendants WHERE id = ?').get(attendantId);
    if (!attendant) throw new PortalError(404, 'Atendente não encontrado.');
    const before = await store.adminCosts(attendantId, date);
    const policyStart = attendant.account_kind === 'attendant' ? await commissionPolicyStart(store.sql) : null;
    const adsCommissionBps = policyStart && date >= businessToday(new Date(policyStart)) ? Number(attendant.commission_bps) : null;
    await store.sql.prepare(`INSERT INTO costs (attendant_id, date, ads_cents, withdrawal_fee_cents, ads_commission_bps) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(attendant_id,date) DO UPDATE SET ads_cents=excluded.ads_cents, withdrawal_fee_cents=excluded.withdrawal_fee_cents,
      ads_commission_bps=CASE WHEN costs.ads_cents=0 THEN COALESCE(costs.ads_commission_bps,excluded.ads_commission_bps) ELSE costs.ads_commission_bps END`).run(attendantId, date, adsCents, withdrawalFeeCents, adsCommissionBps);
    await store.audit(actor, 'costs.updated', attendantId, String(attendant.name), { date, adsCents: before.adsCents, withdrawalFeeCents: before.withdrawalFeeCents }, { date, adsCents, withdrawalFeeCents });
    });
  }
  async markPayout(id: string, status: 'paid' | 'cancelled', note: string, actor = systemActor) {
    if (!['paid', 'cancelled'].includes(status) || note.length > 500) invalid('Status ou observação inválidos.');
    return this.withTransaction(async store => {
    const before = await store.sql.prepare("SELECT p.status, p.attendant_id, p.amount_cents, p.withdrawal_fee_cents, p.gateway_fee_cents, p.note, a.name FROM payouts p JOIN attendants a ON a.id = p.attendant_id WHERE p.id = ? AND p.status = 'pending'").get(id);
    if (!before) return invalid('Repasse pendente não encontrado.');
    if (status === 'paid' && (await store.portal({ id: String(before.attendant_id) }, 'all')).finance.availableCents < 0) invalid('Saldo insuficiente após alterações nas vendas ou nos custos. Confira o saldo e cancele os pedidos de repasse sem cobertura antes de confirmar pagamentos.');
    const result = await store.sql.prepare("UPDATE payouts SET status = ?, paid_at = ?, note = ?, withdrawal_fee_cents = 0, gateway_fee_cents = 0 WHERE id = ? AND status = 'pending'").run(status, status === 'paid' ? new Date().toISOString() : null, note, id);
    if (!result.changes) invalid('Repasse pendente não encontrado.');
    await store.audit(actor, status === 'paid' ? 'payout.paid' : 'payout.cancelled', id, String(before.name), { status: String(before.status), amountCents: Number(before.amount_cents), withdrawalFeeCents: Number(before.withdrawal_fee_cents), gatewayFeeCents: Number(before.gateway_fee_cents), note: String(before.note) }, { status, amountCents: Number(before.amount_cents), withdrawalFeeCents: 0, gatewayFeeCents: 0, note });
    });
  }
  async recordManualPayout(input: unknown, requestKey: string, actor = systemActor, team?: Authenticated) {
    const data = this.adminFields(input);
    if (typeof data.attendantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(data.attendantId) || typeof data.amount !== 'string' || typeof data.note !== 'string' || !data.note.trim() || data.note.length > 500) invalid('Informe atendente, valor e observação do pagamento.');
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(requestKey)) invalid('Identificador do pagamento inválido. Atualize a página e tente novamente.');
    const destinationVersion = data.destinationVersion;
    if (team && (typeof destinationVersion !== 'string' || !/^[a-f0-9]{64}$/.test(destinationVersion))) invalid('Consulte os dados PIX antes de dar baixa.');
    let amountCents: number;
    try { amountCents = amountToCents(data.amount as string); } catch (error) { return invalid((error as Error).message); }
    const attendantId = data.attendantId as string, note = (data.note as string).trim();
    // A deterministic private-operation ID makes retries atomic without adding
    // columns to the ledger or breaking recovery of existing backup archives.
    const operation = team ? 'bravus-team-payout-v1\0' + team.id + '\0' + requestKey : 'bravus-manual-payout-v1\0' + requestKey;
    const id = (team ? 'manual_team_' : 'manual_') + createHash('sha256').update(operation).digest('hex');
    return this.withTransaction(async store => {
      const author = team ? await store.requireTeamMember(team, attendantId) : actor;
      const existing = await store.sql.prepare('SELECT attendant_id, amount_cents, note, status, pix_type, pix_key, pix_owner FROM payouts WHERE id = ?').get(id);
      if (existing) {
        const sameDestination = !team || destinationVersion === payoutDestinationVersion(String(existing.pix_type), String(existing.pix_key), String(existing.pix_owner));
        if (existing.attendant_id !== attendantId || Number(existing.amount_cents) !== amountCents || existing.note !== note || existing.status !== 'paid' || !sameDestination) throw new PortalError(409, 'Este pagamento já foi registrado com outros dados. Confira o histórico antes de registrar outro.');
        return { id, duplicate: true };
      }
      if (!team && !await store.sql.prepare('SELECT id FROM attendants WHERE id = ?').get(attendantId)) throw new PortalError(404, 'Atendente não encontrado.');
      const portal = await store.portal({ id: attendantId }, 'all'), profile = portal.profile;
      if (team && destinationVersion !== payoutDestinationVersion(profile.pixType, profile.pixKey, profile.pixOwner)) {
        throw new PortalError(409, 'Os dados PIX mudaram. Se você já pagou, peça à administração da Omega para conferir o comprovante antes de dar baixa.');
      }
      if (!profile.pixKey || !profile.pixOwner) invalid('O atendente precisa cadastrar sua chave PIX e o titular antes de registrar o pagamento.');
      try { validatePayoutAmount(amountCents, portal.finance.availableCents); } catch (error) { return invalid((error as Error).message); }
      const paidAt = new Date().toISOString();
      await store.sql.prepare("INSERT INTO payouts (id, attendant_id, amount_cents, status, requested_at, paid_at, note, pix_type, pix_key, pix_owner, withdrawal_fee_cents, gateway_fee_cents) VALUES (?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, 0, 0)").run(id, attendantId, amountCents, paidAt, paidAt, note, profile.pixType, profile.pixKey, profile.pixOwner);
      await store.audit(author, 'payout.paid', id, profile.name, null, { status: 'paid', amountCents, pixNetCents: amountCents, withdrawalFeeCents: 0, gatewayFeeCents: 0, note });
      return { id, duplicate: false };
    });
  }
  // ---- Sistema de Indicação BRAVUS (F2 — escopo §3-§4) ----
  private async referralPilotEnabledValue(store: PortalStore): Promise<boolean> {
    const row = await store.sql.prepare("SELECT value FROM referral_settings WHERE key = 'pilot_enabled'").get();
    return row ? row.value === '1' : false;
  }
  async referralPilotState(): Promise<ReferralPilotState> {
    const enabled = await this.referralPilotEnabledValue(this);
    const slots = await this.referralSettingValue('slots_per_referrer');
    const slotsParsed = slots == null ? NaN : Number(slots);
    const accounts = (await this.sql.prepare('SELECT p.account_id, a.name, p.enabled, p.valid_from, p.valid_to FROM referral_pilot_accounts p JOIN attendants a ON a.id = p.account_id ORDER BY a.name').all()).map(row => ({ accountId: String(row.account_id), name: String(row.name), enabled: row.enabled === 1, validFrom: row.valid_from == null ? null : String(row.valid_from), validTo: row.valid_to == null ? null : String(row.valid_to) }));
    return { enabled, accounts, slotsPerReferrer: Number.isSafeInteger(slotsParsed) && slotsParsed >= 0 ? slotsParsed : 0 };
  }
  async setReferralPilot(input: unknown, actor: AuditActor = systemActor): Promise<ReferralPilotState> {
    const data = this.adminFields(input);
    const pilotEnabled = typeof data.enabled === 'boolean' ? data.enabled : invalid('Informe o estado do piloto: ligado ou desligado.');
    if (data.accounts != null && !Array.isArray(data.accounts)) invalid('Lista de contas do piloto inválida.');
    const accounts = (data.accounts ?? []) as Array<Record<string, unknown>>;
    const before = await this.referralPilotState();
    return this.withTransaction(async store => {
      const now = new Date().toISOString();
      await store.sql.prepare("INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES ('pilot_enabled', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(pilotEnabled ? '1' : '0', now, actor.name);
      for (const item of accounts) {
        if (!item || typeof item !== 'object') invalid('Conta do piloto inválida.');
        const accountId = String((item as { accountId?: unknown }).accountId ?? '');
        const enabledValue = (item as { enabled?: unknown }).enabled;
        if (enabledValue !== true && enabledValue !== false) invalid('Informe ligado ou desligado para cada conta do piloto.');
        if (!accountId || !await store.sql.prepare('SELECT id FROM attendants WHERE id = ?').get(accountId)) throw new PortalError(404, 'Conta do piloto não encontrada.');
        // Janela opcional da conta (F5): sem datas a conta vale sempre; com datas, o dia
        // civil de São Paulo precisa estar dentro do intervalo ao criar convites e aprovar.
        const rawFrom = (item as { validFrom?: unknown }).validFrom;
        const rawTo = (item as { validTo?: unknown }).validTo;
        const validFrom = rawFrom == null || rawFrom === '' ? null : typeof rawFrom === 'string' && validDate(rawFrom) ? rawFrom : invalid('Data inicial do piloto inválida. Use o formato AAAA-MM-DD.');
        const validTo = rawTo == null || rawTo === '' ? null : typeof rawTo === 'string' && validDate(rawTo) ? rawTo : invalid('Data final do piloto inválida. Use o formato AAAA-MM-DD.');
        if (validFrom != null && validTo != null && validFrom > validTo) invalid('A janela do piloto precisa começar antes do fim.');
        await store.sql.prepare('INSERT INTO referral_pilot_accounts (account_id, enabled, valid_from, valid_to, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET enabled = excluded.enabled, valid_from = excluded.valid_from, valid_to = excluded.valid_to, updated_at = excluded.updated_at, updated_by = excluded.updated_by').run(accountId, enabledValue ? 1 : 0, validFrom, validTo, now, actor.name);
      }
      let slotsPerReferrer: number | null = null;
      if (data.slotsPerReferrer !== undefined) {
        const value = Number(data.slotsPerReferrer);
        if (!Number.isSafeInteger(value) || value < 0 || value > 10000) invalid('O limite de vagas por indicador deve ser um número inteiro entre 0 e 10000.');
        slotsPerReferrer = value;
      }
      if (slotsPerReferrer != null) await store.sql.prepare("INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES ('slots_per_referrer', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(String(slotsPerReferrer), now, actor.name);
      await store.audit(actor, 'referral.pilot_updated', 'pilot', 'Piloto de indicação', { enabled: before.enabled, accounts: before.accounts.length, slotsPerReferrer: before.slotsPerReferrer }, { enabled: pilotEnabled, accounts: accounts.length, slotsPerReferrer: slotsPerReferrer ?? before.slotsPerReferrer });
      return store.referralPilotState();
    });
  }
  /** Janela do piloto por conta (F5): sem datas a conta vale sempre; com datas, o dia civil de São Paulo deve estar dentro. */
  private referralWindowOpen(pilot: ReferralPilotState, accountId: string, day: string): boolean {
    const account = pilot.accounts.find(item => item.accountId === accountId);
    if (!account || !account.enabled) return false;
    if (account.validFrom != null && day < account.validFrom) return false;
    if (account.validTo != null && day > account.validTo) return false;
    return true;
  }
  async createReferralInvite(auth: Authenticated): Promise<ReferralInviteCreated> {
    const profile = await this.profile(auth);
    if ((await this.referralPayoutSettings()).paused) throw new PortalError(403, 'O piloto de indicação está pausado. A administração precisa retomá-lo para criar convites.');
    const pilot = await this.referralPilotState();
    if (!pilot.enabled) throw new PortalError(403, 'O piloto de indicação está desligado. A administração precisa ligá-lo para criar convites.');
    if (!pilot.accounts.some(item => item.accountId === auth.id && item.enabled)) throw new PortalError(403, 'Esta conta ainda não está habilitada no piloto de indicação.');
    if (!this.referralWindowOpen(pilot, auth.id, saoPauloCivilDay(new Date().toISOString()))) throw new PortalError(403, 'A janela do piloto desta conta está fechada hoje. A administração precisa reabrir as datas do piloto.');
    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + REFERRAL_INVITE_TTL_DAYS * 86_400_000).toISOString();
    const id = randomUUID();
    const actor: AuditActor = { id: auth.id, name: profile.name };
    await this.withTransaction(async store => {
      await store.sql.prepare('INSERT INTO referral_invites (id, token_hash, referrer_id, created_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(id, tokenHash(token), auth.id, createdAt.toISOString(), expiresAt, profile.name);
      await store.audit(actor, 'referral.invite_created', id, profile.name, null, { referrerId: auth.id, expiresAt });
    });
    return { id, token, expiresAt };
  }
  private async referralInviteViews(where: string, params: SqlValue[]): Promise<ReferralInviteView[]> {
    const rows = await this.sql.prepare(`SELECT i.id, i.referrer_id, a.name AS referrer_name, i.created_at, i.expires_at, i.revoked_at, i.consumed_application_id,
      ap.submitted_at AS consumed_at, ap.id AS application_id, ap.state AS application_state, ap.candidate_name
      FROM referral_invites i JOIN attendants a ON a.id = i.referrer_id
      LEFT JOIN referral_applications ap ON ap.invite_id = i.id ${where} ORDER BY i.created_at DESC`).all(...params);
    const now = new Date().toISOString();
    return rows.map(row => {
      const consumed = row.consumed_application_id != null;
      const revoked = row.revoked_at != null;
      const expired = !consumed && !revoked && String(row.expires_at) < now;
      const state: ReferralInviteState = revoked ? 'revoked' : consumed ? 'used' : expired ? 'expired' : 'active';
      return { id: String(row.id), referrerId: String(row.referrer_id), referrerName: String(row.referrer_name), createdAt: String(row.created_at), expiresAt: String(row.expires_at), revokedAt: row.revoked_at == null ? null : String(row.revoked_at), consumedAt: consumed && row.consumed_at != null ? String(row.consumed_at) : null, state, applicationId: row.application_id == null ? null : String(row.application_id), applicationState: row.application_state == null ? null : row.application_state as ReferralInviteView['applicationState'], candidateName: row.candidate_name == null ? null : String(row.candidate_name) };
    });
  }
  async listReferralInvites(auth: Authenticated): Promise<ReferralInviteView[]> {
    return this.referralInviteViews('WHERE i.referrer_id = ?', [auth.id]);
  }
  async revokeReferralInvite(auth: Authenticated, id: string): Promise<{ revoked: true }> {
    const profile = await this.profile(auth);
    return this.withTransaction(async store => {
      const row = await store.sql.prepare('SELECT id, referrer_id, revoked_at, consumed_application_id FROM referral_invites WHERE id = ?').get(id);
      if (!row || String(row.referrer_id) !== auth.id) throw new PortalError(404, 'Convite não encontrado.');
      if (row.revoked_at != null) return { revoked: true };
      if (row.consumed_application_id != null) throw new PortalError(409, 'O convite já foi usado por uma solicitação e não pode ser revogado.');
      const revokedAt = new Date().toISOString();
      await store.sql.prepare('UPDATE referral_invites SET revoked_at = ? WHERE id = ?').run(revokedAt, id);
      await store.audit({ id: auth.id, name: profile.name }, 'referral.invite_revoked', id, profile.name, { revokedAt: null }, { revokedAt });
      return { revoked: true };
    });
  }
  /** Public validation: format, size, validity and single submission (escopo §3). */
  async referralInviteByToken(token: string): Promise<ReferralPublicInvite> {
    const invalidView: ReferralPublicInvite = { state: 'invalid', referrerName: null, expiresAt: null, applicationState: null, candidateName: null, pilotEnabled: false };
    if (!new RegExp(`^[A-Za-z0-9_-]{${REFERRAL_INVITE_TOKEN_LENGTH}}$`).test(token)) return invalidView;
    const row = await this.sql.prepare(`SELECT i.referrer_id, a.name AS referrer_name, i.expires_at, i.revoked_at, i.consumed_application_id,
      ap.state AS application_state, ap.candidate_name
      FROM referral_invites i JOIN attendants a ON a.id = i.referrer_id
      LEFT JOIN referral_applications ap ON ap.invite_id = i.id WHERE i.token_hash = ?`).get(tokenHash(token));
    if (!row) return invalidView;
    const pilotEnabled = await this.referralPilotEnabledValue(this);
    const base = { referrerName: String(row.referrer_name), expiresAt: String(row.expires_at), applicationState: row.application_state == null ? null : row.application_state as ReferralPublicInvite['applicationState'], candidateName: row.candidate_name == null ? null : String(row.candidate_name), pilotEnabled };
    if (row.revoked_at != null) return { ...base, state: 'revoked' };
    if (row.consumed_application_id != null) return { ...base, state: 'used' };
    if (String(row.expires_at) < new Date().toISOString()) return { ...base, state: 'expired' };
    return { ...base, state: 'active' };
  }
  async submitReferralApplication(token: string, input: unknown): Promise<{ applicationId: string; state: 'pending' }> {
    const data = this.adminFields(input);
    if (!new RegExp(`^[A-Za-z0-9_-]{${REFERRAL_INVITE_TOKEN_LENGTH}}$`).test(token)) invalid('Convite de indicação inválido.');
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 120) invalid('Informe o nome completo do candidato.');
    if (typeof data.contact !== 'string') invalid('Informe o contato do candidato.');
    const contactRaw = data.contact as string;
    const contact = normalizeReferralContact(contactRaw) ?? invalid('Contato inválido: informe um e-mail ou um telefone com 8 a 15 dígitos.');
    if (data.policyAccepted !== true) invalid('Confirme o aceite das condições de uso e de repasse.');
    const contactKind = contact.kind, contactNormalized = contact.normalized;
    const candidateName = (data.name as string).trim();
    return this.withTransaction(async store => {
      const row = await store.sql.prepare(`SELECT i.id, i.referrer_id, i.expires_at, i.revoked_at, i.consumed_application_id, a.name AS referrer_name, a.email, a.phone
        FROM referral_invites i JOIN attendants a ON a.id = i.referrer_id WHERE i.token_hash = ?`).get(tokenHash(token));
      if (!row) throw new PortalError(404, 'Convite de indicação não encontrado.');
      if (row.revoked_at != null) throw new PortalError(409, 'Este convite foi revogado. Peça um novo convite ao indicador.');
      if (row.consumed_application_id != null) throw new PortalError(409, 'Este convite já foi usado. Em novo cadastro, use um novo convite.');
      if (String(row.expires_at) < new Date().toISOString()) throw new PortalError(410, 'Este convite venceu. Peça um novo convite ao indicador.');
      const referrerContact = [String(row.email ?? ''), String(row.phone ?? '')].map(value => normalizeReferralContact(value)).find(Boolean);
      if (referrerContact && referrerContact.normalized === contactNormalized) throw new PortalError(409, 'Autoindicação não permitida: este contato já pertence ao indicador.');
      const id = randomUUID();
      await store.sql.prepare(`INSERT INTO referral_applications (id, invite_id, candidate_name, contact_raw, contact_normalized, contact_kind, policy_accepted, state, submitted_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, 'pending', ?)`).run(id, String(row.id), candidateName, contactRaw, contactNormalized, contactKind, new Date().toISOString());
      await store.sql.prepare('UPDATE referral_invites SET consumed_application_id = ? WHERE id = ?').run(id, String(row.id));
      await store.audit({ id: 'public', name: candidateName }, 'referral.application_submitted', id, String(row.referrer_name), null, { candidateName, contactKind, referrerId: String(row.referrer_id) });
      return { applicationId: id, state: 'pending' as const };
    });
  }
  /** Atomic approval: revalidates application, invite, referrer and pilot, then creates
   *  the account, consumes the invite and fixes the link (escopo §3.4). A second approval
   *  returns the registered result instead of duplicating anything. */
  async approveReferralApplication(id: string, input: unknown, actor: AuditActor): Promise<ReferralApproval> {
    const data = this.adminFields(input ?? {});
    const accountKind = data.accountKind === undefined || data.accountKind === 'attendant' ? 'attendant' as const : data.accountKind === 'partner' ? 'partner' as const : invalid('Tipo de conta inválido.');
    let commissionBps = DEFAULT_COMMISSION_BPS;
    if (accountKind === 'partner') commissionBps = 10000;
    else if (data.commission !== undefined) { try { commissionBps = percentageToBps(String(data.commission)); } catch (error) { return invalid((error as Error).message); } }
    return this.withTransaction(async store => {
      const application = await store.sql.prepare('SELECT * FROM referral_applications WHERE id = ?').get(id);
      if (!application) throw new PortalError(404, 'Solicitação não encontrada.');
      if (application.state === 'approved') {
        const referral = await store.sql.prepare('SELECT id, invitee_id FROM referrals WHERE application_id = ?').get(id);
        const invitee = referral ? await store.sql.prepare('SELECT name, account_kind FROM attendants WHERE id = ?').get(String(referral.invitee_id)) : null;
        return { accountId: String(referral ? referral.invitee_id : application.account_id), accountName: String(invitee?.name ?? application.candidate_name), accountKind: String(invitee?.account_kind ?? accountKind), token: null, referralId: String(referral?.id ?? ''), duplicate: true };
      }
      if (application.state !== 'pending') throw new PortalError(409, 'Solicitação já recusada. Em novo cadastro, use um novo convite.');
      const invite = await store.sql.prepare('SELECT * FROM referral_invites WHERE id = ?').get(String(application.invite_id));
      if (!invite || invite.revoked_at != null || String(invite.consumed_application_id) !== id) throw new PortalError(409, 'Convite inválido para esta solicitação.');
      if (String(invite.expires_at) < new Date().toISOString()) throw new PortalError(410, 'O convite venceu antes da aprovação.');
      const referrer = await store.sql.prepare('SELECT id, name, active FROM attendants WHERE id = ?').get(String(invite.referrer_id));
      if (!referrer || referrer.active !== 1) throw new PortalError(409, 'O indicador está inativo. Reative a conta ou recuse a solicitação.');
      const pilot = await store.referralPilotState();
      if (!pilot.enabled) throw new PortalError(403, 'O piloto de indicação está desligado.');
      if (!pilot.accounts.some(item => item.accountId === String(referrer.id) && item.enabled)) throw new PortalError(403, 'O indicador não está habilitado no piloto.');
      if (!store.referralWindowOpen(pilot, String(referrer.id), saoPauloCivilDay(new Date().toISOString()))) throw new PortalError(403, 'O indicador está fora da janela do piloto de indicação. Reabra as datas do piloto para aprovar.');
      // Limite de vagas por indicador (F5): vínculos aprovados consomem vaga; convites
      // criados e solicitações pendentes não contam. 0 = ilimitado. A corrida pela
      // última vaga é resolvida pela transação serializada abaixo.
      if (pilot.slotsPerReferrer > 0) {
        const used = await store.sql.prepare('SELECT COUNT(*) AS total FROM referrals WHERE referrer_id = ?').get(String(referrer.id));
        if (Number(used?.total ?? 0) >= pilot.slotsPerReferrer) throw new PortalError(409, `Vagas de indicação esgotadas para este indicador: limite de ${pilot.slotsPerReferrer}.`);
      }
      // Cycles are impossible while the invitee is a new account, but the chain check
      // keeps the rule enforced if a link is ever corrected manually (escopo §3.5).
      let ancestorId: string | null = String(referrer.id);
      const seen = new Set<string>();
      let cycle = false;
      while (ancestorId) {
        if (seen.has(ancestorId)) { cycle = true; break; }
        seen.add(ancestorId);
        const parent = await store.sql.prepare('SELECT referrer_id FROM referrals WHERE invitee_id = ?').get(ancestorId);
        ancestorId = parent ? String(parent.referrer_id) : null;
      }
      if (cycle) throw new PortalError(409, 'Ciclo de indicação detectado na cadeia do indicador.');
      const contactKind = String(application.contact_kind) === 'phone' ? 'phone' as const : 'email' as const;
      const contactNormalized = String(application.contact_normalized);
      const duplicate = await store.sql.prepare(`SELECT a.id, a.name FROM attendants a WHERE a.id <> ? AND ((? = 'email' AND a.email <> '' AND LOWER(a.email) = ?) OR (? = 'phone' AND a.phone <> '' AND a.phone = ?))`).get(String(referrer.id), contactKind, contactNormalized, contactKind, contactNormalized);
      if (duplicate) throw new PortalError(409, 'Contato já cadastrado: ' + String(duplicate.name) + '. Resolva a duplicidade antes de aprovar.');
      const otherPending = await store.sql.prepare("SELECT ap.id FROM referral_applications ap WHERE ap.id <> ? AND ap.state = 'pending' AND ap.contact_normalized = ?").get(id, contactNormalized);
      if (otherPending) throw new PortalError(409, 'Outra solicitação pendente usa o mesmo contato. Resolva a duplicidade antes de aprovar.');
      const now = new Date().toISOString();
      const created = await store.insertAttendant(store, String(application.candidate_name), commissionBps, `${accountKind === 'partner' ? 'par' : 'atd'}_${randomBytes(32).toString('base64url')}`, actor, accountKind, { kind: contactKind, normalized: contactNormalized });
      await store.sql.prepare('UPDATE referral_applications SET state = ?, decided_at = ?, decided_by = ?, decided_by_name = ?, reason = ?, account_id = ? WHERE id = ?').run('approved', now, actor.id, actor.name, '', created.id, id);
      const referralId = randomUUID();
      await store.sql.prepare('INSERT INTO referrals (id, referrer_id, invitee_id, invite_id, application_id, activated_at, activated_by, activated_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(referralId, String(referrer.id), created.id, String(invite.id), id, now, actor.id, actor.name);
      await store.audit(actor, 'referral.approved', id, String(application.candidate_name), { state: 'pending' }, { state: 'approved', accountId: created.id, referrerId: String(referrer.id), accountKind, commissionBps });
      return { accountId: created.id, accountName: String(application.candidate_name), accountKind, token: created.token, referralId, duplicate: false };
    });
  }
  async rejectReferralApplication(id: string, input: unknown, actor: AuditActor): Promise<{ rejected: true }> {
    const data = this.adminFields(input);
    const reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 500) : '';
    if (!reason) invalid('Informe o motivo da recusa.');
    return this.withTransaction(async store => {
      const application = await store.sql.prepare('SELECT id, state, candidate_name FROM referral_applications WHERE id = ?').get(id);
      if (!application) throw new PortalError(404, 'Solicitação não encontrada.');
      if (application.state === 'rejected') return { rejected: true };
      if (application.state !== 'pending') throw new PortalError(409, 'Solicitação já aprovada.');
      await store.sql.prepare('UPDATE referral_applications SET state = ?, decided_at = ?, decided_by = ?, decided_by_name = ?, reason = ? WHERE id = ?').run('rejected', new Date().toISOString(), actor.id, actor.name, reason, id);
      await store.audit(actor, 'referral.rejected', id, String(application.candidate_name), { state: 'pending' }, { state: 'rejected', reason });
      return { rejected: true };
    });
  }
  private async referralApplications(): Promise<ReferralApplicationView[]> {
    const rows = await this.sql.prepare(`SELECT ap.id, ap.invite_id, i.referrer_id, a.name AS referrer_name, ap.candidate_name, ap.contact_raw, ap.contact_kind,
      ap.policy_accepted, ap.state, ap.submitted_at, ap.decided_at, ap.decided_by_name, ap.reason, ap.account_id
      FROM referral_applications ap JOIN referral_invites i ON i.id = ap.invite_id JOIN attendants a ON a.id = i.referrer_id
      ORDER BY ap.submitted_at DESC`).all();
    return rows.map(row => ({ id: String(row.id), inviteId: String(row.invite_id), referrerId: String(row.referrer_id), referrerName: String(row.referrer_name), candidateName: String(row.candidate_name), contact: String(row.contact_raw), contactKind: row.contact_kind === 'phone' ? 'phone' as const : 'email' as const, policyAccepted: row.policy_accepted === 1, state: row.state as ReferralApplicationView['state'], submittedAt: String(row.submitted_at), decidedAt: row.decided_at == null ? null : String(row.decided_at), decidedByName: row.decided_by_name == null ? null : String(row.decided_by_name), reason: String(row.reason ?? ''), accountId: row.account_id == null ? null : String(row.account_id) }));
  }
  private async referralGridRows(where: string, params: SqlValue[]): Promise<ReferralGridRow[]> {
    const rows = await this.sql.prepare(`SELECT r.referrer_id, ra.name AS referrer_name, r.invitee_id, ri.name AS invitee_name, ri.active, r.activated_at
      FROM referrals r JOIN attendants ra ON ra.id = r.referrer_id JOIN attendants ri ON ri.id = r.invitee_id
      ${where} ORDER BY r.activated_at DESC`).all(...params);
    return rows.map(row => ({ referrerId: String(row.referrer_id), referrerName: String(row.referrer_name), inviteeId: String(row.invitee_id), inviteeName: String(row.invitee_name), inviteeActive: row.active === 1, activatedAt: String(row.activated_at) }));
  }
  async referralAdminView(query: URLSearchParams): Promise<ReferralAdminView> {
    const search = (query.get('q') ?? '').trim();
    const like = search ? `%${search.toLowerCase()}%` : '';
    const [pilot, applications, grid, invites, ruleState, payouts, settings, costCap, reconciliation, beneficiaryBalances] = await Promise.all([
      this.referralPilotState(),
      this.referralApplications(),
      search ? this.referralGridRows('WHERE LOWER(ra.name) LIKE ? OR LOWER(ri.name) LIKE ?', [like, like]) : this.referralGridRows('', []),
      this.referralInviteViews('', []),
      this.referralRuleState(),
      this.referralPayoutViews('', []),
      this.referralPayoutSettings(),
      this.referralCostSettings(),
      this.referralReconciliation(),
      this.referralBeneficiaryBalances(),
    ]);
    return { pilot, applications, grid, invites, ruleState, payouts, settings, costCap, reconciliation, beneficiaryBalances };
  }
  async myReferrals(auth: Authenticated): Promise<ReferralMyView> {
    const pilot = await this.referralPilotState();
    const ruleState = await this.referralRuleState();
    const [invites, referrals, earnings, payouts, balances] = await Promise.all([
      this.listReferralInvites(auth),
      this.referralGridRows('WHERE r.referrer_id = ?', [auth.id]),
      this.referralEarnings('WHERE c.beneficiary_id = ?', [auth.id]),
      this.referralPayoutViews('WHERE p.beneficiary_id = ?', [auth.id]),
      this.referralBalances(auth.id),
    ]);
    const balanceCents = earnings.filter(item => item.status === 'credited').reduce((sum, item) => sum + item.amountCents, 0);
    return { pilotEnabled: pilot.enabled && pilot.accounts.some(item => item.accountId === auth.id && item.enabled), invites, referrals, earnings, payouts, balances, balanceCents, currentRateBps: ruleState.currentRateBps, costFundedBy: (await this.referralCostSettings()).fundedBy };
  }
  private async referralEarnings(where: string, params: SqlValue[]): Promise<ReferralEarningView[]> {
    const rows = await this.sql.prepare(`SELECT c.id, c.sale_id, c.order_id, c.invitee_id, ri.name AS invitee_name, c.kind, c.amount_cents, c.base_cents, c.rate_bps, c.status, c.confirmed_at, c.created_at, c.note
      FROM referral_commissions c LEFT JOIN attendants ri ON ri.id = c.invitee_id ${where} ORDER BY c.created_at DESC, c.id DESC`).all(...params);
    return rows.map(row => ({ id: String(row.id), saleId: row.sale_id == null ? null : String(row.sale_id), orderId: row.order_id == null ? null : String(row.order_id), inviteeId: row.invitee_id == null ? null : String(row.invitee_id), inviteeName: row.invitee_name == null ? null : String(row.invitee_name), kind: row.kind as ReferralEarningView['kind'], amountCents: Number(row.amount_cents), baseCents: row.base_cents == null ? null : Number(row.base_cents), rateBps: row.rate_bps == null ? null : Number(row.rate_bps), status: row.status as ReferralEarningView['status'], confirmedAt: row.confirmed_at == null ? null : String(row.confirmed_at), createdAt: String(row.created_at), note: String(row.note ?? '') }));
  }
  /** Regra vigente no dia civil (America/Sao_Paulo) do instante de confirmação (escopo §5). */
  private async referralRuleAt(confirmedAt: string): Promise<ReferralRuleView | null> {
    const row = await this.sql.prepare(`SELECT ${referralRuleColumns} FROM referral_rules WHERE valid_from <= ? ORDER BY valid_from DESC, created_at DESC LIMIT 1`).get(saoPauloCivilDay(confirmedAt));
    return row ? referralRuleFromRow(row) : null;
  }
  async referralRuleState(): Promise<ReferralRuleState> {
    const rows = await this.sql.prepare(`SELECT ${referralRuleColumns} FROM referral_rules ORDER BY valid_from DESC, created_at DESC`).all();
    const rules = rows.map(referralRuleFromRow);
    const today = businessToday();
    const current = rules.find(rule => rule.validFrom <= today) ?? null;
    return { rules, currentRateBps: current ? current.rateBps : null };
  }
  /** Publica uma nova versão da taxa global. Versões publicadas são imutáveis (escopo §4). */
  async publishReferralRule(input: unknown, actor: AuditActor = systemActor): Promise<ReferralRuleState> {
    const data = this.adminFields(input);
    if (typeof data.rate !== 'string') invalid('Informe o percentual da taxa de indicação, por exemplo 5.');
    let rateBps: number;
    try { rateBps = percentageToBps(data.rate as string); } catch (error) { return invalid((error as Error).message); }
    if (rateBps < 0 || rateBps > 10000) invalid('A taxa de indicação deve estar entre 0% e 100%.');
    const validFrom = typeof data.validFrom === 'string' && validDate(data.validFrom) ? data.validFrom : businessToday();
    const calculationBase = data.calculationBase ?? 'paid';
    if (calculationBase !== 'paid' && calculationBase !== 'after_checkout_fee') invalid('Base de cálculo da indicação inválida.');
    const origins = data.checkoutOrigins ?? [];
    const allowedOrigins = Object.values(checkoutOrigins);
    if (!Array.isArray(origins) || origins.length > allowedOrigins.length || origins.some(origin => !allowedOrigins.includes(origin))) invalid('Checkout elegível inválido.');
    const eligibleOrigins = Array.isArray(origins) ? [...new Set(origins)] : [];
    const id = randomUUID(), createdAt = new Date().toISOString();
    await this.withTransaction(async store => {
      await store.sql.prepare('INSERT INTO referral_rules (id, rate_bps, valid_from, calculation_base, checkout_origins, actor_id, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, rateBps, validFrom, String(calculationBase), JSON.stringify(eligibleOrigins), actor.id, actor.name, createdAt);
      await store.audit(actor, 'referral.rule_published', id, 'Taxa de indicação', null, { rateBps, validFrom, calculationBase: String(calculationBase), checkoutOrigins: eligibleOrigins.join(', ') });
    });
    return this.referralRuleState();
  }
  /** Crédito de indicação na transação da venda: vínculo + regra vigente no instante de confirmação (escopo §5). */
  private async recordReferralCredit(args: Pick<VerifiedCheckoutSale, 'orderId' | 'amountCents' | 'confirmedAt' | 'checkoutOrigin'> & { saleId: string; accountId: string; feeCents: number }): Promise<void> {
    const link = await this.sql.prepare('SELECT id, referrer_id, activated_at FROM referrals WHERE invitee_id = ?').get(args.accountId);
    if (!link) return;
    if (args.confirmedAt && Date.parse(args.confirmedAt) < Date.parse(String(link.activated_at))) return;
    const beneficiaryId = String(link.referrer_id), referralId = String(link.id);
    const idempotencyKey = `credit:${args.saleId}:${beneficiaryId}`;
    if (await this.sql.prepare('SELECT id FROM referral_commissions WHERE idempotency_key = ?').get(idempotencyKey)) return;
    if ((await this.referralPayoutSettings()).paused) {
      await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'credit', 0, 'review', ?, 'Piloto de indicação pausado: novo crédito não lançado.', ?)`)
        .run(randomUUID(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, args.confirmedAt ?? null, args.amountCents, idempotencyKey, new Date().toISOString());
      return;
    }
    // Janela do piloto decidida pelo confirmedAt (F5): venda confirmada dentro da janela
    // continua elegível mesmo quando a prova chega depois do encerramento.
    if (args.confirmedAt != null && !this.referralWindowOpen(await this.referralPilotState(), beneficiaryId, saoPauloCivilDay(args.confirmedAt))) {
      await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'credit', 0, 'review', ?, 'Venda confirmada fora da janela do piloto de indicação.', ?)`)
        .run(randomUUID(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, args.confirmedAt, args.amountCents, idempotencyKey, new Date().toISOString());
      return;
    }
    const rate = args.confirmedAt == null ? null : await this.referralRuleAt(args.confirmedAt);
    const now = new Date().toISOString();
    const ineligibleOrigin = rate?.checkoutOrigins.length && !rate.checkoutOrigins.includes(args.checkoutOrigin ?? '');
    if (rate == null || ineligibleOrigin) {
      const reviewReason = ineligibleOrigin
        ? 'Checkout sem origem comprovada ou fora da regra de indicação.'
        : args.confirmedAt == null ? 'Prova sem confirmedAt: elegibilidade da indicação em revisão.' : 'Venda anterior à regra vigente: fora do crédito automático.';
      await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'credit', 0, 'review', ?, ?, ?)`)
        .run(randomUUID(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, args.confirmedAt ?? null, args.amountCents, idempotencyKey, reviewReason, now);
      return;
    }
    const baseCents = rate.calculationBase === 'after_checkout_fee' ? Math.max(0, args.amountCents - args.feeCents) : args.amountCents;
    const creditCents = referralCreditCents(baseCents, rate.rateBps);
    // Teto de custo do incentivo (F5): créditos do período que ultrapassam o teto entram
    // em revisão com o motivo registrado; o financiador fica visível nas telas.
    const costCap = await this.referralCostSettings();
    if (costCap.capCents > 0) {
      const periodStartIso = `${saoPauloCivilDay(new Date(Date.now() - (costCap.periodDays - 1) * 86_400_000).toISOString())}T03:00:00.000Z`;
      const usedRow = await this.sql.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM referral_commissions WHERE kind = 'credit' AND status = 'credited' AND COALESCE(confirmed_at, created_at) >= ?").get(periodStartIso);
      if (Number(usedRow?.total ?? 0) + creditCents > costCap.capCents) {
        await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'credit', ?, 'review', ?, 'Teto de custo do período atingido: crédito em revisão para decisão administrativa.', ?)`)
          .run(randomUUID(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, rate.id, args.confirmedAt ?? null, baseCents, rate.rateBps, creditCents, idempotencyKey, now);
        return;
      }
    }
    await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'credit', ?, 'credited', ?, ?, ?)`)
      .run(randomUUID(), args.saleId, args.orderId, referralId, beneficiaryId, args.accountId, rate.id, args.confirmedAt ?? null, baseCents, rate.rateBps, creditCents, idempotencyKey, 'Crédito de indicação lançado na confirmação da venda.', now);
    await this.audit({ id: 'checkout-sites', name: 'Checkout Lucro Certo Pay' }, 'referral.credited', args.saleId, '', null, { saleId: args.saleId, beneficiaryId, creditCents, rateBps: rate.rateBps });
  }
  /** Reversão do crédito no cancelamento, limitada à comissão original e idempotente (escopo §6). */
  private async recordReferralCancellation(saleId: string, actor: AuditActor): Promise<void> {
    const idempotencyKey = `cancel:${saleId}`;
    if (await this.sql.prepare('SELECT id FROM referral_commissions WHERE idempotency_key = ?').get(idempotencyKey)) return;
    const totals = await this.sql.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM referral_commissions WHERE sale_id = ? AND status = 'credited'").get(saleId);
    const currentTotal = Number(totals?.total ?? 0);
    if (currentTotal <= 0) return;
    const credit = await this.sql.prepare("SELECT referral_id, beneficiary_id, invitee_id, order_id FROM referral_commissions WHERE sale_id = ? AND kind = 'credit' AND status = 'credited' ORDER BY created_at LIMIT 1").get(saleId);
    if (!credit) return;
    await this.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'cancellation', ?, 'credited', ?, 'Cancelamento da venda: reversão limitada à comissão original.', ?)`).run(randomUUID(), saleId, credit.order_id == null ? null : String(credit.order_id), String(credit.referral_id), String(credit.beneficiary_id), credit.invitee_id == null ? null : String(credit.invitee_id), -currentTotal, idempotencyKey, new Date().toISOString());
    await this.audit(actor, 'referral.reversed', saleId, '', null, { saleId, reversalCents: -currentTotal });
  }
  /** Estornos ajustam os créditos vinculados à venda a partir das tarifas e regras já gravadas. */
  async refundSale(id: string, input: unknown, actor: AuditActor = systemActor): Promise<{ refunded: true; duplicate: boolean }> {
    const data = this.adminFields(input);
    if (typeof data.amount !== 'string') invalid('Informe o valor estornado da venda.');
    let amountCents: number;
    try { amountCents = amountToCents(data.amount as string); } catch (error) { return invalid((error as Error).message); }
    if (amountCents <= 0) invalid('O estorno deve ser maior que zero.');
    const note = typeof data.note === 'string' ? data.note.trim().slice(0, 500) : '';
    const requestKey = typeof data.requestKey === 'string' && data.requestKey.trim() ? data.requestKey.trim() : `refund:${id}:${amountCents}:${note}`;
    return this.withTransaction(async store => {
      const sale = await store.sql.prepare('SELECT id, amount_cents AS amountCents, status FROM sales WHERE id = ?').get(id);
      if (!sale) throw new PortalError(404, 'Venda não encontrada.');
      const previous = await store.sql.prepare(`SELECT sale_id, amount_cents AS refunded FROM partner_team_refunds WHERE request_key = ?
        UNION ALL SELECT sale_id, refund_cents AS refunded FROM referral_commissions WHERE idempotency_key = ? LIMIT 1`).get(requestKey, requestKey);
      if (previous) {
        if (previous.sale_id !== id || previous.refunded !== amountCents) throw new PortalError(409, 'Este identificador já foi usado em outro estorno.');
        return { refunded: true, duplicate: true };
      }
      if (sale.status !== 'approved') throw new PortalError(409, 'A venda precisa estar aprovada para registrar o estorno.');
      const credit = await store.sql.prepare("SELECT referral_id, beneficiary_id, invitee_id, rule_id, order_id, rate_bps, base_cents FROM referral_commissions WHERE sale_id = ? AND kind = 'credit' AND status = 'credited' ORDER BY created_at LIMIT 1").get(id);
      const team = await store.sql.prepare('SELECT * FROM partner_team_sales WHERE sale_id = ?').get(id);
      if (!team && (!credit || credit.rate_bps == null)) throw new PortalError(409, 'Esta venda ainda não tem margem de equipe ou crédito de indicação confirmado para estornar.');
      if (team) {
        const refunded = Number(team.refunded_cents) + amountCents;
        if (refunded > Number(sale.amountCents)) invalid('O total de estornos não pode ultrapassar o valor da venda.');
        const base = { feeBps: Number(team.base_fee_bps), fixedFeeCents: Number(team.base_fixed_fee_cents) };
        const tariff = { feeBps: Number(team.team_fee_bps), fixedFeeCents: Number(team.team_fixed_fee_cents) };
        const remainingMargin = Number(team.full_tariff) === 1
          ? teamSaleMargin(Number(sale.amountCents) - refunded, base, tariff)
          : teamSaleMarginAfterRefund(Number(sale.amountCents), refunded, base, tariff);
        await store.sql.prepare('INSERT INTO partner_team_refunds (request_key, sale_id, amount_cents) VALUES (?, ?, ?)').run(requestKey, id, amountCents);
        const storedMargin = Math.max(0, remainingMargin);
        await store.sql.prepare('UPDATE partner_team_sales SET refunded_cents = ?, margin_cents = ? WHERE sale_id = ?').run(refunded, storedMargin, id);
        await store.audit(actor, 'partner.team_margin_refunded', id, '', { marginCents: Number(team.margin_cents) }, { partnerId: String(team.partner_id), marginCents: storedMargin, amountCents, refundedCents: refunded, note });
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
      await store.sql.prepare(`INSERT INTO referral_commissions (id, sale_id, order_id, referral_id, beneficiary_id, invitee_id, rule_id, confirmed_at, base_cents, rate_bps, kind, amount_cents, refund_cents, status, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'refund', ?, ?, 'credited', ?, ?, ?)`).run(randomUUID(), id, credit.order_id == null ? null : String(credit.order_id), String(credit.referral_id), String(credit.beneficiary_id), credit.invitee_id == null ? null : String(credit.invitee_id), credit.rule_id == null ? null : String(credit.rule_id), newBase, rateBps, adjustmentCents, amountCents, requestKey, note || 'Estorno registrado pela administração.', new Date().toISOString());
      await store.audit(actor, 'referral.refund_recorded', id, '', null, { saleId: id, amountCents, adjustmentCents, note });
      // Estorno antes da confirmação: devolve a reserva aberta do beneficiário à revisão (escopo §6).
      const reopened = await store.sql.prepare("UPDATE referral_payouts SET state = 'review', updated_by = ? WHERE beneficiary_id = ? AND state = 'reserved'").run(actor.name, String(credit.beneficiary_id));
      if (reopened.changes) await store.audit(actor, 'referral.payout_reviewed', id, '', null, { saleId: id, beneficiaryId: String(credit.beneficiary_id), reopened: reopened.changes });
      return { refunded: true, duplicate: false };
    });
  }
  // ---- Sistema de Indicação BRAVUS (F4 — repasse, reserva e conciliação; escopo §6) ----
  private async referralSettingValue(key: string): Promise<string | null> {
    const row = await this.sql.prepare('SELECT value FROM referral_settings WHERE key = ?').get(key);
    return row ? String(row.value) : null;
  }
  async referralPayoutSettings(): Promise<ReferralPayoutSettings> {
    const retention = await this.referralSettingValue('retention_days');
    const parsed = retention == null ? NaN : Number(retention);
    const minimum = await this.referralSettingValue('minimum_cents');
    const minimumParsed = minimum == null ? NaN : Number(minimum);
    const period = await this.referralSettingValue('period_days');
    const periodParsed = period == null ? NaN : Number(period);
    return { retentionDays: Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0, paused: (await this.referralSettingValue('paused')) === '1', minimumCents: Number.isSafeInteger(minimumParsed) && minimumParsed >= 0 ? minimumParsed : 0, periodDays: Number.isSafeInteger(periodParsed) && periodParsed >= 0 ? periodParsed : 0 };
  }
  async setReferralPayoutSettings(input: unknown, actor: AuditActor = systemActor): Promise<ReferralPayoutSettings> {
    const data = this.adminFields(input);
    let retentionDays: number | null = null;
    if (data.retentionDays !== undefined) {
      const value = Number(data.retentionDays);
      if (!Number.isSafeInteger(value) || value < 0 || value > 3650) invalid('O prazo de retenção deve ser um número de dias entre 0 e 3650.');
      retentionDays = value;
    }
    let paused: boolean | null = null;
    if (data.paused !== undefined) {
      if (data.paused !== true && data.paused !== false) invalid('Informe o estado da pausa: ligado ou desligado.');
      paused = data.paused as boolean;
    }
    let minimumCents: number | null = null;
    if (data.minimumCents !== undefined) {
      const value = Number(data.minimumCents);
      if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) invalid('O valor mínimo de repasse deve ser um número de centavos entre 0 e R$ 100.000,00.');
      minimumCents = value;
    }
    let periodDays: number | null = null;
    if (data.periodDays !== undefined) {
      const value = Number(data.periodDays);
      if (!Number.isSafeInteger(value) || value < 0 || value > 3650) invalid('A periodicidade de repasse deve ser um número de dias entre 0 e 3650.');
      periodDays = value;
    }
    if (retentionDays == null && paused == null && minimumCents == null && periodDays == null) invalid('Informe o prazo de retenção, a pausa, o valor mínimo ou a periodicidade do repasse.');
    const before = await this.referralPayoutSettings();
    return this.withTransaction(async store => {
      const now = new Date().toISOString();
      const save = (key: string, value: string) => store.sql.prepare('INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by').run(key, value, now, actor.name);
      if (retentionDays != null) await save('retention_days', String(retentionDays));
      if (paused != null) await save('paused', paused ? '1' : '0');
      if (minimumCents != null) await save('minimum_cents', String(minimumCents));
      if (periodDays != null) await save('period_days', String(periodDays));
      await store.audit(actor, 'referral.payout_settings_updated', 'payout-settings', 'Repasse de indicação', { retentionDays: before.retentionDays, paused: before.paused, minimumCents: before.minimumCents, periodDays: before.periodDays }, { retentionDays: retentionDays ?? before.retentionDays, paused: paused ?? before.paused, minimumCents: minimumCents ?? before.minimumCents, periodDays: periodDays ?? before.periodDays });
      return store.referralPayoutSettings();
    });
  }
  /** Teto de custo do incentivo e financiador visível (F5): cap 0 = sem teto; período em dias. */
  async referralCostSettings(): Promise<ReferralCostSettings> {
    const cap = await this.referralSettingValue('cost_cap_cents');
    const capParsed = cap == null ? NaN : Number(cap);
    const period = await this.referralSettingValue('cost_cap_period_days');
    const periodParsed = period == null ? NaN : Number(period);
    const funded = await this.referralSettingValue('cost_cap_funded_by');
    return { capCents: Number.isSafeInteger(capParsed) && capParsed >= 0 ? capParsed : 0, periodDays: Number.isSafeInteger(periodParsed) && periodParsed >= 1 ? periodParsed : 30, fundedBy: funded == null || funded === '' ? 'BRAVUS — margem do produto' : String(funded) };
  }
  async setReferralCostSettings(input: unknown, actor: AuditActor = systemActor): Promise<ReferralCostSettings> {
    const data = this.adminFields(input);
    let capCents: number | null = null;
    if (data.capCents !== undefined) {
      const value = Number(data.capCents);
      if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) invalid('O teto de custo deve ser um número de centavos entre 0 e R$ 100.000,00.');
      capCents = value;
    }
    let periodDays: number | null = null;
    if (data.periodDays !== undefined) {
      const value = Number(data.periodDays);
      if (!Number.isSafeInteger(value) || value < 1 || value > 3650) invalid('O período do teto de custo deve ser um número de dias entre 1 e 3650.');
      periodDays = value;
    }
    let fundedBy: string | null = null;
    if (data.fundedBy !== undefined) {
      const value = String(data.fundedBy).trim().slice(0, 120);
      if (!value) invalid('Informe quem financia o incentivo.');
      fundedBy = value;
    }
    if (capCents == null && periodDays == null && fundedBy == null) invalid('Informe o teto, o período ou o financiador do incentivo.');
    const before = await this.referralCostSettings();
    return this.withTransaction(async store => {
      const now = new Date().toISOString();
      const save = (key: string, value: string) => store.sql.prepare('INSERT INTO referral_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by').run(key, value, now, actor.name);
      if (capCents != null) await save('cost_cap_cents', String(capCents));
      if (periodDays != null) await save('cost_cap_period_days', String(periodDays));
      if (fundedBy != null) await save('cost_cap_funded_by', fundedBy);
      await store.audit(actor, 'referral.cost_cap_updated', 'cost-cap', 'Teto de custo do incentivo', { capCents: before.capCents, periodDays: before.periodDays, fundedBy: before.fundedBy }, { capCents: capCents ?? before.capCents, periodDays: periodDays ?? before.periodDays, fundedBy: fundedBy ?? before.fundedBy });
      return store.referralCostSettings();
    });
  }
  /** Saldos do indicador (escopo §6): retenção, disponível, reservado, pago e ajuste a compensar. */
  async referralBalances(beneficiaryId: string): Promise<ReferralBalances> {
    const { retentionDays } = await this.referralPayoutSettings();
    const now = Date.now();
    let netCredited = 0, retained = 0;
    for (const row of await this.sql.prepare("SELECT kind, status, amount_cents, confirmed_at, created_at FROM referral_commissions WHERE beneficiary_id = ?").all(beneficiaryId)) {
      if (row.status !== 'credited') continue;
      const amount = Number(row.amount_cents ?? 0);
      netCredited += amount;
      if (row.kind === 'credit' && amount > 0 && now < Date.parse(String(row.confirmed_at ?? row.created_at)) + retentionDays * 86_400_000) retained += amount;
    }
    let reserved = 0, paid = 0;
    for (const row of await this.sql.prepare('SELECT amount_cents, state FROM referral_payouts WHERE beneficiary_id = ?').all(beneficiaryId)) {
      if (row.state === 'reserved' || row.state === 'review') reserved += Number(row.amount_cents ?? 0);
      else if (row.state === 'confirmed') paid += Number(row.amount_cents ?? 0);
    }
    // Ajuste a compensar: estornos e reversões lançados depois do primeiro repasse confirmado.
    let compensate = 0;
    const firstPaid = await this.sql.prepare("SELECT MIN(confirmed_at) AS first_paid_at FROM referral_payouts WHERE beneficiary_id = ? AND state = 'confirmed'").get(beneficiaryId);
    if (firstPaid && firstPaid.first_paid_at != null) {
      const refunds = await this.sql.prepare("SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total FROM referral_commissions WHERE beneficiary_id = ? AND kind IN ('refund','cancellation') AND created_at >= ?").get(beneficiaryId, String(firstPaid.first_paid_at));
      compensate = Number(refunds?.total ?? 0);
    }
    return { retainedCents: retained, availableCents: Math.max(0, netCredited - retained - reserved - paid), reservedCents: reserved, paidCents: paid, compensateCents: compensate, netCreditedCents: netCredited };
  }
  private async referralPayoutViews(where: string, params: SqlValue[]): Promise<ReferralPayoutView[]> {
    const rows = await this.sql.prepare(`SELECT p.id, p.beneficiary_id, a.name AS beneficiary_name, p.amount_cents, p.state, p.external_reference, p.receipt_note, p.reserved_at, p.confirmed_at, p.cancelled_at, p.responsible, p.destination, p.batch_id, p.note
      FROM referral_payouts p JOIN attendants a ON a.id = p.beneficiary_id ${where} ORDER BY p.reserved_at DESC, p.id DESC`).all(...params);
    return rows.map(row => ({ id: String(row.id), beneficiaryId: String(row.beneficiary_id), beneficiaryName: String(row.beneficiary_name), amountCents: Number(row.amount_cents), state: row.state as ReferralPayoutView['state'], externalReference: row.external_reference == null ? null : String(row.external_reference), receiptNote: String(row.receipt_note ?? ''), reservedAt: String(row.reserved_at), confirmedAt: row.confirmed_at == null ? null : String(row.confirmed_at), cancelledAt: row.cancelled_at == null ? null : String(row.cancelled_at), responsible: String(row.responsible ?? ''), destination: String(row.destination ?? ''), batchId: String(row.batch_id ?? ''), note: String(row.note ?? '') }));
  }
  private async referralPayoutView(id: string): Promise<ReferralPayoutView> {
    const [view] = await this.referralPayoutViews('WHERE p.id = ?', [id]);
    if (!view) throw new PortalError(404, 'Repasse de indicação não encontrado.');
    return view;
  }
  private async referralBeneficiaryBalances(): Promise<ReferralBeneficiaryBalance[]> {
    const result: ReferralBeneficiaryBalance[] = [];
    for (const row of await this.sql.prepare('SELECT DISTINCT beneficiary_id FROM referral_commissions').all()) {
      const beneficiaryId = String(row.beneficiary_id);
      const attendant = await this.sql.prepare('SELECT name FROM attendants WHERE id = ?').get(beneficiaryId);
      result.push({ beneficiaryId, beneficiaryName: String(attendant?.name ?? beneficiaryId), balances: await this.referralBalances(beneficiaryId) });
    }
    return result.sort((a, b) => a.beneficiaryName.localeCompare(b.beneficiaryName, 'pt-BR'));
  }
  /** Repasses de indicação para exportação CSV (gate §7 da F4). */
  async referralPayoutsForExport(): Promise<ReferralPayoutView[]> { return this.referralPayoutViews('', []); }
  /** Conciliação por lote (F5): repasses confirmados agrupados pelo lote manual; sem lote = 'Sem lote'. */
  async referralReconciliation(): Promise<ReferralReconciliationRow[]> {
    const rows = await this.sql.prepare("SELECT COALESCE(NULLIF(batch_id, ''), 'Sem lote') AS batch, COUNT(*) AS payout_count, COALESCE(SUM(amount_cents), 0) AS paid_cents, MIN(confirmed_at) AS first_confirmed_at, MAX(confirmed_at) AS last_confirmed_at FROM referral_payouts WHERE state = 'confirmed' GROUP BY COALESCE(NULLIF(batch_id, ''), 'Sem lote') ORDER BY MAX(confirmed_at) DESC").all();
    return rows.map(row => ({ batch: String(row.batch), payoutCount: Number(row.payout_count), paidCents: Number(row.paid_cents), firstConfirmedAt: row.first_confirmed_at == null ? null : String(row.first_confirmed_at), lastConfirmedAt: row.last_confirmed_at == null ? null : String(row.last_confirmed_at) }));
  }
  /** Reserva de repasse na mesma transação que confere o disponível; idempotente por requestKey (escopo §6). */
  async reserveReferralPayout(input: unknown, requestKey: string, actor: AuditActor = systemActor): Promise<{ payout: ReferralPayoutView; duplicate: boolean }> {
    const data = this.adminFields(input);
    if (typeof data.beneficiaryId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(data.beneficiaryId)) invalid('Informe o indicador beneficiário do repasse.');
    if (typeof data.amount !== 'string') invalid('Informe o valor da reserva.');
    let amountCents: number;
    try { amountCents = amountToCents(data.amount as string); } catch (error) { return invalid((error as Error).message); }
    if (amountCents <= 0) invalid('A reserva deve ser maior que zero.');
    if (!/^[A-Za-z0-9_-]{6,160}$/.test(requestKey)) invalid('Identificador da reserva inválido. Atualize a página e tente novamente.');
    const beneficiaryId = data.beneficiaryId as string;
    const idempotencyKey = `reserve:${beneficiaryId}:${amountCents}:${requestKey}`;
    return this.withTransaction(async store => {
      const existing = await store.sql.prepare('SELECT id FROM referral_payouts WHERE idempotency_key = ?').get(idempotencyKey);
      if (existing) return { payout: await store.referralPayoutView(String(existing.id)), duplicate: true };
      const beneficiary = await store.sql.prepare('SELECT name FROM attendants WHERE id = ?').get(beneficiaryId);
      if (!beneficiary) throw new PortalError(404, 'Indicador beneficiário não encontrado.');
      // F5: valor mínimo de repasse como configuração administrativa; 0 desativa a regra.
      const { minimumCents } = await store.referralPayoutSettings();
      if (minimumCents > 0 && amountCents < minimumCents) invalid(`A reserva fica abaixo do valor mínimo de repasse: ${money(minimumCents)}.`);
      const balances = await store.referralBalances(beneficiaryId);
      if (balances.availableCents < amountCents) invalid(`Saldo disponível insuficiente para esta reserva: ${money(balances.availableCents)}.`);
      const id = randomUUID(), now = new Date().toISOString();
      await store.sql.prepare("INSERT INTO referral_payouts (id, beneficiary_id, amount_cents, state, reserved_at, idempotency_key, note, created_at, updated_by) VALUES (?, ?, ?, 'reserved', ?, ?, 'Reserva de repasse constituída pela administração.', ?, ?)").run(id, beneficiaryId, amountCents, now, idempotencyKey, now, actor.name);
      await store.audit(actor, 'referral.payout_reserved', id, String(beneficiary.name), null, { beneficiaryId, amountCents, requestKey });
      return { payout: await store.referralPayoutView(id), duplicate: false };
    });
  }
  /** Confirmação administrativa: referência externa única + comprovante; repetir devolve o mesmo resultado (escopo §6). */
  async confirmReferralPayout(id: string, input: unknown, actor: AuditActor = systemActor): Promise<{ payout: ReferralPayoutView; duplicate: boolean }> {
    const data = this.adminFields(input);
    const externalReference = typeof data.externalReference === 'string' ? data.externalReference.trim() : '';
    if (!externalReference || externalReference.length > 120) invalid('Informe a referência externa única do repasse.');
    const receiptNote = typeof data.receiptNote === 'string' ? data.receiptNote.trim().slice(0, 500) : '';
    const responsible = typeof data.responsible === 'string' ? data.responsible.trim().slice(0, 120) : '';
    const destination = typeof data.destination === 'string' ? data.destination.trim().slice(0, 120) : '';
    const batchId = typeof data.batchId === 'string' ? data.batchId.trim().slice(0, 40) : '';
    const note = typeof data.note === 'string' ? data.note.trim().slice(0, 500) : '';
    return this.withTransaction(async store => {
      const row = await store.sql.prepare('SELECT p.state, p.external_reference, p.beneficiary_id, p.amount_cents, a.name FROM referral_payouts p JOIN attendants a ON a.id = p.beneficiary_id WHERE p.id = ?').get(id);
      if (!row) throw new PortalError(404, 'Repasse de indicação não encontrado.');
      const state = String(row.state), name = String(row.name);
      if (state === 'confirmed') {
        if (String(row.external_reference) !== externalReference) throw new PortalError(409, 'Este repasse já foi confirmado com outra referência externa.');
        return { payout: await store.referralPayoutView(id), duplicate: true };
      }
      if (state === 'cancelled') throw new PortalError(409, 'A reserva foi cancelada. Crie uma nova reserva para repassar o saldo.');
      if (await store.sql.prepare('SELECT id FROM referral_payouts WHERE external_reference = ? AND id <> ?').get(externalReference, id)) throw new PortalError(409, 'A referência externa já foi usada em outro repasse.');
      const now = new Date().toISOString();
      await store.sql.prepare("UPDATE referral_payouts SET state = 'confirmed', external_reference = ?, receipt_note = ?, confirmed_at = ?, note = ?, responsible = ?, destination = ?, batch_id = ?, updated_by = ? WHERE id = ?").run(externalReference, receiptNote, now, note || receiptNote || 'Repasse confirmado pela administração.', responsible, destination, batchId, actor.name, id);
      await store.audit(actor, 'referral.payout_confirmed', id, name, { state }, { state: 'confirmed', amountCents: Number(row.amount_cents), externalReference, receiptNote, responsible, destination, batchId });
      return { payout: await store.referralPayoutView(id), duplicate: false };
    });
  }
  /** Cancelamento de reserva: libera o saldo uma única vez; repetir devolve o mesmo resultado (escopo §6). */
  async cancelReferralPayout(id: string, actor: AuditActor = systemActor): Promise<{ payout: ReferralPayoutView; duplicate: boolean }> {
    return this.withTransaction(async store => {
      const row = await store.sql.prepare('SELECT state FROM referral_payouts WHERE id = ?').get(id);
      if (!row) throw new PortalError(404, 'Repasse de indicação não encontrado.');
      const state = String(row.state);
      if (state === 'cancelled') return { payout: await store.referralPayoutView(id), duplicate: true };
      if (state === 'confirmed') throw new PortalError(409, 'O repasse já está pago. Estorne a venda para ajustar créditos futuros.');
      const now = new Date().toISOString();
      await store.sql.prepare("UPDATE referral_payouts SET state = 'cancelled', cancelled_at = ?, updated_by = ? WHERE id = ?").run(now, actor.name, id);
      await store.audit(actor, 'referral.payout_cancelled', id, '', { state }, { state: 'cancelled' });
      return { payout: await store.referralPayoutView(id), duplicate: false };
    });
  }
}
