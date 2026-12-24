import { createHash, randomUUID } from 'node:crypto';
import { appendAudit } from './controls-schema.ts';
import type { ReconciliationResult } from '../src/gateway-withdrawal-domain.ts';
import { amountToCents, businessToday, validDate } from '../src/domain.ts';
import type { GatewayBank, GatewayWithdrawal, GatewayWithdrawalAccount, GatewayWithdrawalsView } from '../src/gateway-withdrawal-domain.ts';
import type { SqlDatabase, SqlRow } from './database.ts';
import { PortalError } from './store.ts';

const checkoutBeehiveUrl = 'https://pagamento.bravuspix.shop/api/integrations/omega-beehive';
const quoteLifetime = 10 * 60_000;
const confirmId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxCents = 2_147_483_647;
const credentialErrors = new Set([
  'BEEHIVE_SECRET_FORMAT', 'BEEHIVE_PUBLIC_FORMAT', 'BEEHIVE_KEY_REJECTED',
  'BEEHIVE_COMPANY_UNCONFIRMED', 'BEEHIVE_COMPANY_BLOCKED',
  'BEEHIVE_VALIDATION_UNAVAILABLE', 'BEEHIVE_SAVE_UNAVAILABLE',
]);
const digits = (value: unknown) => typeof value === 'string' ? value.replace(/\D/g, '') : '';
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const cents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maxCents;
const fields = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

type Bank = { summary: GatewayBank; payload: Record<string, string> };
type BeehiveAccount = {
  revision: string;
  companyId: number;
  recipientId: number;
  balanceCents: number;
  feeCents: number;
  maxAmount: number;
  reason?: string;
  banks: Bank[];
};

function validBank(value: unknown, document: string): Bank | null {
  const bank = fields(value);
  if (bank.isActive !== true || !positive(bank.id) || digits(bank.documentNumber) !== document) return null;
  const { id, bankCode, agencyNumber, accountNumber, accountDigit, type, legalName, documentType } = bank;
  if (typeof bankCode !== 'string' || !/^\d{1,8}$/.test(bankCode) || typeof agencyNumber !== 'string' || !/^\d{1,12}$/.test(agencyNumber) ||
    typeof accountNumber !== 'string' || !/^\d{1,20}$/.test(accountNumber) || typeof accountDigit !== 'string' || !/^[0-9A-Za-z]{1,4}$/.test(accountDigit) ||
    (type !== 'conta_corrente' && type !== 'conta_poupanca') || typeof legalName !== 'string' || !legalName.trim() || legalName.length > 150 ||
    (documentType !== 'cpf' && documentType !== 'cnpj')) return null;
  return {
    summary: { id: String(id), label: `Banco ${bankCode} · conta ••••${accountNumber.slice(-4)}-${accountDigit}`, holder: legalName },
    payload: { bankCode, agencyNumber, accountNumber, accountDigit, type, legalName, documentNumber: document, documentType },
  };
}

function display(row: SqlRow): GatewayWithdrawal {
  return {
    id: String(row.id), provider: row.provider as GatewayWithdrawal['provider'],
    amountCents: Number(row.amount_cents), feeCents: row.fee_cents == null ? null : Number(row.fee_cents),
    bank: JSON.parse(String(row.bank_summary)), status: row.status as GatewayWithdrawal['status'],
    providerId: row.provider_id == null ? null : String(row.provider_id), createdAt: String(row.created_at),
  };
}

class BeehiveResponseError extends Error {
  readonly httpStatus: number;
  readonly code?: string;
  constructor(httpStatus: number, code?: string, message?: string) {
    super(message ?? 'Beehive response error');
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export class GatewayWithdrawals {
  private readonly db: SqlDatabase;
  private readonly env: Record<string, string | undefined>;
  private readonly transport: typeof fetch;

  constructor(db: SqlDatabase, env: Record<string, string | undefined>, transport: typeof fetch = fetch) {
    this.db = db;
    this.env = env;
    this.transport = transport;
  }

  async saveBeehiveCredentials(input: unknown): Promise<{ configured: true }> {
    const { publicKey, secretKey } = fields(input);
    try {
      const result = fields(await this.checkoutRequest({ action: 'save', publicKey, secretKey }));
      if (result.configured !== true) throw new Error('Checkout response not confirmed');
    } catch (error) {
      if (error instanceof BeehiveResponseError && error.code && credentialErrors.has(error.code) &&
        [400, 422, 503].includes(error.httpStatus))
        throw new PortalError(error.httpStatus, error.message, error.code);
      if (error instanceof BeehiveResponseError && error.httpStatus === 400)
        throw new PortalError(400, 'Informe as chaves pública e secreta da Beehive.');
      if (error instanceof BeehiveResponseError && error.httpStatus === 422)
        throw new PortalError(422, 'A Beehive não confirmou a chave secreta ou a empresa. Confira a chave e as permissões.');
      throw new PortalError(503, 'Não foi possível confirmar a atualização das chaves no Checkout.');
    }
    return { configured: true };
  }

  private async checkoutRequest(body: Record<string, unknown>): Promise<unknown> {
    const token = this.env.CHECKOUT_BEEHIVE_TOKEN ?? '';
    if (token.length < 32) throw new PortalError(503, 'A integração da Beehive com o Checkout está indisponível.');
    const response = await this.transport(checkoutBeehiveUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(42_000),
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const error = fields(await response.json().catch(() => null));
      throw new BeehiveResponseError(
        response.status,
        typeof error.code === 'string' ? error.code : undefined,
        typeof error.error === 'string' ? error.error : undefined,
      );
    }
    return response.json();
  }

  private async account(): Promise<BeehiveAccount> {
    try {
      const view = fields(await this.checkoutRequest({ action: 'account' }));
      const company = fields(view.company), balance = fields(view.balance), recipient = fields(company.defaultRecipient);
      const document = digits(fields(recipient.document).number);
      if (!positive(company.id) || !positive(recipient.id) || recipient.id !== balance.recipientId ||
        !cents(balance.amount) || ![11, 14].includes(document.length) || typeof view.revision !== 'string' ||
        !/^[a-f0-9]{64}$/.test(view.revision) || !Array.isArray(view.banks)) throw Error('Unexpected account data');
      const permission = fields(company.permissions);
      const banks = view.banks.map(bank => validBank(bank, document)).filter((bank): bank is Bank => bank !== null);
      let reason: string | undefined;
      if (company.blocked === true || company.apiBlocked === true || permission.transferEnabled !== true || permission.transferWithSecretEnabled !== true)
        reason = 'A Beehive não liberou saques com a chave da API desta conta.';
      else if (!cents(permission.transferPriceCents) || (permission.transferPricePercent ?? 0) !== 0 || !positive(permission.maxTransferAmount))
        reason = 'A Beehive não retornou uma tarifa fixa e um limite confirmados.';
      else if (!banks.length) reason = 'A Beehive não retornou uma conta bancária ativa de mesma titularidade.';
      return {
        revision: view.revision, companyId: company.id, recipientId: recipient.id, balanceCents: balance.amount,
        feeCents: cents(permission.transferPriceCents) ? permission.transferPriceCents : 0,
        maxAmount: positive(permission.maxTransferAmount) ? permission.maxTransferAmount : 0, banks, reason,
      };
    } catch (error) {
      if (error instanceof BeehiveResponseError && error.code === 'BEEHIVE_KEY_REJECTED')
        throw new PortalError(503, 'A Beehive recusou a chave compartilhada. Atualize as credenciais em um dos painéis.');
      if (error instanceof BeehiveResponseError && error.code === 'BEEHIVE_ACCOUNT_SCOPE')
        throw new PortalError(503, 'A chave compartilhada precisa de permissão da Beehive para consultar saldo e contas bancárias.');
      throw new PortalError(503, 'Não foi possível verificar o saldo e o destino na Beehive.');
    }
  }

  private async beehiveView(): Promise<GatewayWithdrawalAccount> {
    try {
      const a = await this.account();
      return { balanceCents: a.balanceCents, available: !a.reason, reason: a.reason, banks: a.banks.map(bank => bank.summary) };
    } catch (cause) {
      return { balanceCents: null, available: false, banks: [], reason: (cause as PortalError).message };
    }
  }

  async view(): Promise<GatewayWithdrawalsView> {
    const [history, beehive] = await Promise.all([
      this.db.prepare("SELECT * FROM gateway_withdrawals WHERE status <> 'draft' ORDER BY created_at DESC LIMIT 25").all(),
      this.beehiveView(),
    ]);
    return { accounts: {
      beehive,
      poseidon: { balanceCents: null, available: false, banks: [], reason: 'Saque pendente de validação com a API da Poseidon.' },
    }, history: history.map(display) };
  }

  private async eligible(amount: number, bankId: string) {
    const a = await this.account();
    if (a.reason) throw new PortalError(409, a.reason);
    const bank = a.banks.find(option => option.summary.id === bankId);
    if (!bank) throw new PortalError(409, 'Selecione uma conta bancária ativa da empresa.');
    if (amount > a.maxAmount || amount + a.feeCents > a.balanceCents) throw new PortalError(400, 'O valor com a taxa excede o saldo ou o limite do saque.');
    const fingerprint = createHash('sha256').update(JSON.stringify([a.revision, a.companyId, a.recipientId, bank.payload])).digest('hex');
    return { a, bank, fingerprint };
  }

  async quote(input: unknown): Promise<GatewayWithdrawal> {
    const value = fields(input);
    if (value.provider !== 'beehive') throw new PortalError(409, 'Saque indisponível para este gateway.');
    if (typeof value.amount !== 'string' || typeof value.bankId !== 'string' || !/^\d{1,16}$/.test(value.bankId))
      throw new PortalError(400, 'Informe o valor e a conta bancária cadastrada.');
    let amount: number;
    try { amount = amountToCents(value.amount); } catch { throw new PortalError(400, 'Informe um valor válido em reais.'); }
    if (!cents(amount) || amount === 0) throw new PortalError(400, 'Informe um valor válido em reais.');
    const { a, bank, fingerprint } = await this.eligible(amount, value.bankId);
    const id = randomUUID(), createdAt = new Date().toISOString();
    await this.db.prepare(`INSERT INTO gateway_withdrawals
      (id, provider, amount_cents, fee_cents, bank_summary, destination_hash, created_at, status)
      VALUES (?, 'beehive', ?, ?, ?, ?, ?, 'draft')`).run(id, amount, a.feeCents, JSON.stringify(bank.summary), fingerprint, createdAt);
    return { id, provider: 'beehive', amountCents: amount, feeCents: a.feeCents, bank: bank.summary, status: 'draft', providerId: null, createdAt };
  }

  private async row(id: string) {
    if (!confirmId.test(id)) throw new PortalError(404, 'Saque não encontrado.');
    const row = await this.db.prepare('SELECT * FROM gateway_withdrawals WHERE id=?').get(id);
    if (!row) throw new PortalError(404, 'Saque não encontrado.');
    return row;
  }

  private async copyResult(id: string, amount: number, value: unknown, expectedProviderId?: string) {
    const x = fields(value);
    if (!positive(x.id) || (expectedProviderId !== undefined && String(x.id) !== expectedProviderId) ||
      x.externalRef !== id || x.amount !== amount || !cents(x.fee) || typeof x.status !== 'string') throw Error('Transfer identity mismatch');
    const states: Record<string, 'pending' | 'paid' | 'failed'> = { pending: 'pending', bank_processing: 'pending', success: 'paid', failed: 'failed' };
    const status = states[x.status];
    if (typeof status !== 'string') throw Error('Unsupported transfer status');
    await this.db.prepare("UPDATE gateway_withdrawals SET provider_id=?,fee_cents=?,status=? WHERE id=? AND status IN ('sending','pending','unknown')")
      .run(String(x.id), x.fee, status, id);
  }

  async confirm(id: string): Promise<GatewayWithdrawal> {
    const row = await this.row(id), accepted = display(row);
    if (accepted.status !== 'draft') return accepted;
    if (accepted.provider !== 'beehive') throw new PortalError(409, 'Saque indisponível para este gateway.');
    if (Date.now() - Date.parse(accepted.createdAt) > quoteLifetime) throw new PortalError(409, 'A prévia expirou. Confira novamente o valor e o destino.');
    const { a, bank, fingerprint } = await this.eligible(accepted.amountCents, accepted.bank.id);
    if (a.feeCents !== accepted.feeCents || fingerprint !== row.destination_hash)
      throw new PortalError(409, 'A taxa ou a conta mudou. Gere uma nova prévia.');
    const claimed = await this.db.prepare(`UPDATE gateway_withdrawals SET status='sending'
      WHERE id=? AND status='draft'
      AND NOT EXISTS (SELECT 1 FROM gateway_withdrawals WHERE provider='beehive' AND status IN ('sending','unknown'))`).run(id);
    if (!claimed.changes) {
      const existing = display(await this.row(id));
      if (existing.status !== 'draft') return existing;
      throw new PortalError(409, 'Aguarde a confirmação do saque anterior antes de solicitar outro.');
    }
    try {
      const value = await this.checkoutRequest({
        action: 'transfer', revision: a.revision,
        transfer: { amount: accepted.amountCents, recipientId: a.recipientId, externalRef: id, bankAccount: bank.payload },
      });
      await this.copyResult(id, accepted.amountCents, value);
    } catch (error) {
      if (error instanceof BeehiveResponseError && error.httpStatus === 409 && error.code === 'BEEHIVE_ROTATED') {
        await this.db.prepare("UPDATE gateway_withdrawals SET status='draft' WHERE id=? AND status='sending'").run(id);
        throw new PortalError(409, 'As chaves da Beehive mudaram. Gere uma nova prévia.');
      }
      const refused = error instanceof BeehiveResponseError && [400, 401, 403, 422].includes(error.httpStatus);
      await this.db.prepare("UPDATE gateway_withdrawals SET status=? WHERE id=? AND status='sending'").run(refused ? 'failed' : 'unknown', id);
    }
    return display(await this.row(id));
  }

  /** Only query the provider. This flow cannot quote, create or send a transfer. */
  async reconcile(input: unknown, actor: { id: string; name: string }): Promise<ReconciliationResult> {
    const { providerId, debitCents, date } = fields(input);
    if (typeof providerId !== 'string' || !/^[1-9]\d{0,15}$/.test(providerId) || !Number.isSafeInteger(Number(providerId)) ||
        !cents(debitCents) || debitCents === 0 || typeof date !== 'string' || !validDate(date) || date > businessToday())
      throw new PortalError(400, 'Confira a referência, o débito e a data do extrato.');

    const matches = (amount: number, fee: number) => debitCents === amount || debitCents === amount + fee;
    const local = await this.db.prepare("SELECT amount_cents, fee_cents, created_at FROM gateway_withdrawals WHERE provider='beehive' AND provider_id=? AND status='paid'").get(providerId);
    if (local && local.fee_cents != null) {
      const fee = Number(local.fee_cents);
      return matches(Number(local.amount_cents), fee) && businessToday(new Date(String(local.created_at))) === date
        ? { outcome: 'existing', feeCents: fee } : { outcome: 'unverified' };
    }

    let transfer: Record<string, unknown>;
    try {
      transfer = fields(await this.checkoutRequest({ action: 'transferStatus', id: providerId }));
    } catch (cause) {
      if (cause instanceof BeehiveResponseError && cause.httpStatus === 404) return { outcome: 'notFound' };
      throw new PortalError(503, 'Consulta da Beehive indisponível. A conciliação pode ser retomada.');
    }
    const { id, status, amount, fee, createdAt, recipientId, externalRef } = transfer;
    if (String(id) !== providerId || !positive(recipientId) || !cents(amount) || !amount ||
        typeof createdAt !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(createdAt) ||
        !Number.isFinite(Date.parse(createdAt)) || businessToday(new Date(createdAt)) !== date)
      return { outcome: 'unverified' };
    if (status === 'failed') return { outcome: 'failed' };
    if (status === 'pending' || status === 'bank_processing' || status === 'processed') return { outcome: 'pending' };
    if (status !== 'success' && status !== 'transferred') return { outcome: 'unverified' };
    if (fee == null) return { outcome: 'missingFee' };
    if (!cents(fee) || !matches(amount, fee)) return { outcome: 'unverified' };
    const account = await this.account();
    if (account.recipientId !== recipientId) return { outcome: 'unverified' };

    // Re-check under a write lock, including a portal submission that lost its response.
    const reference = typeof externalRef === 'string' && confirmId.test(externalRef) ? externalRef : '';
    return this.db.transaction<ReconciliationResult>(async db => {
      const rows = await db.prepare("SELECT * FROM gateway_withdrawals WHERE provider='beehive' AND (provider_id=? OR id=?)").all(providerId, reference);
      if (rows.length > 1) return { outcome: 'unverified' };
      const prior = rows[0];
      const key = prior ? String(prior.id) : randomUUID();
      if (prior) {
        if ((prior.provider_id != null && String(prior.provider_id) !== providerId) ||
            Number(prior.amount_cents) !== amount || businessToday(new Date(String(prior.created_at))) !== date)
          return { outcome: 'unverified' };
        if (prior.status === 'paid' && prior.fee_cents != null)
          return Number(prior.fee_cents) === fee ? { outcome: 'existing', feeCents: fee } : { outcome: 'unverified' };
        if (prior.status !== 'paid' && (!['pending', 'unknown', 'sending'].includes(String(prior.status)) || reference !== key))
          return { outcome: 'unverified' };
        await db.prepare("UPDATE gateway_withdrawals SET status='paid', provider_id=?, fee_cents=? WHERE id=?").run(providerId, fee, key);
      } else {
        const bank = { id: '', label: 'Extrato Beehive', holder: '' };
        await db.prepare(`INSERT INTO gateway_withdrawals
          (id,provider,amount_cents,fee_cents,bank_summary,destination_hash,created_at,status,provider_id)
          VALUES (?,'beehive',?,?,?,'external',?,'paid',?)`)
          .run(key, amount, fee, JSON.stringify(bank), new Date(createdAt).toISOString(), providerId);
      }
      await appendAudit(db, actor, 'gateway.reconciled', key, 'Saque Beehive',
        prior ? { status: String(prior.status) } : null, { status: 'paid', amountCents: amount, feeCents: fee, date });
      return { outcome: 'imported', feeCents: fee };
    });
  }

  async refresh(id: string, input: unknown): Promise<GatewayWithdrawal> {
    const current = display(await this.row(id));
    if (current.provider !== 'beehive' || !['pending', 'sending', 'unknown'].includes(current.status)) return current;
    const providerId = current.providerId ?? fields(input).providerId;
    if (typeof providerId !== 'string' || !/^[1-9]\d{0,15}$/.test(providerId))
      throw new PortalError(400, 'Informe o identificador da transferência na Beehive.');
    try {
      const result = await this.checkoutRequest({ action: 'transferStatus', id: providerId });
      await this.copyResult(id, current.amountCents, result, providerId);
      return display(await this.row(id));
    } catch { throw new PortalError(503, 'A Beehive não confirmou o status do saque. Tente atualizar mais tarde.'); }
  }
}
