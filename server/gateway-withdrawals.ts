import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { amountToCents } from '../src/domain.ts';
import type { GatewayBank, GatewayWithdrawal, GatewayWithdrawalAccount, GatewayWithdrawalsView } from '../src/gateway-withdrawal-domain.ts';
import type { SqlDatabase, SqlRow } from './database.ts';
import { PortalError } from './store.ts';

const origin = 'https://api.paybeehive.com.br/v1';
const legacyOrigin = 'https://api.conta.paybeehive.com.br/v1';
const quoteLifetime = 10 * 60_000;
const confirmId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxCents = 2_147_483_647;
const digits = (value: unknown) => typeof value === 'string' ? value.replace(/\D/g, '') : '';
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const cents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maxCents;
const fields = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

type Bank = { summary: GatewayBank; payload: Record<string, string> };
type BeehiveAccess = { origin: string; secret: string };
type BeehiveAccount = {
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
  constructor(httpStatus: number) {
    super('Beehive response error');
    this.httpStatus = httpStatus;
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

  private credentialKey() {
    const encoded = this.env.BEEHIVE_CREDENTIALS_KEY ?? '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(encoded))
      throw new PortalError(503, 'O cofre de credenciais da Beehive está indisponível.');
    return Buffer.from(encoded, 'base64url');
  }

  private async access(): Promise<BeehiveAccess> {
    const stored = await this.db.prepare("SELECT encrypted FROM gateway_credentials WHERE provider='beehive'").get();
    if (stored) {
      try {
        const encrypted = Buffer.from(String(stored.encrypted), 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', this.credentialKey(), encrypted.subarray(0, 12));
        decipher.setAuthTag(encrypted.subarray(12, 28));
        const data = Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
        const { secret } = JSON.parse(data.toString('utf8'));
        if (typeof secret === 'string' && secret) return { origin, secret };
      } catch {
        throw new PortalError(503, 'Não foi possível abrir as credenciais da Beehive.');
      }
      throw new PortalError(503, 'Credencial de saque da Beehive indisponível.');
    }
    const secret = this.env.BEEHIVE_CASHOUT_SECRET;
    if (!secret) throw new PortalError(503, 'Credencial de saque da Beehive indisponível.');
    return { origin: legacyOrigin, secret };
  }

  async saveBeehiveCredentials(input: unknown): Promise<{ configured: true }> {
    const value = fields(input);
    const publicKey = typeof value.publicKey === 'string' ? value.publicKey.trim() : '';
    const secret = typeof value.secretKey === 'string' ? value.secretKey.trim() : '';
    if (!/^[\x21-\x7e]{8,1024}$/.test(publicKey) || !/^[\x21-\x7e]{10,1024}$/.test(secret) ||
      secret.startsWith('pk_') || secret.includes(':') || publicKey === secret)
      throw new PortalError(400, 'Informe as chaves pública e secreta da Beehive.');
    const key = this.credentialKey();
    let company;
    try {
      company = fields(await this.request({ origin, secret }, '/company'));
    } catch (error) {
      if (error instanceof BeehiveResponseError && [401, 403].includes(error.httpStatus))
        throw new PortalError(422, 'A Beehive recusou a chave secreta. Confira a chave e as permissões.');
      throw new PortalError(503, 'Não foi possível validar a chave na Beehive. Tente novamente.');
    }
    if (!positive(company.id) || company.blocked === true || company.apiBlocked === true)
      throw new PortalError(422, 'A Beehive não confirmou uma conta ativa para esta chave.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ publicKey, secret }), 'utf8'), cipher.final()]);
    const encrypted = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
    await this.db.prepare(`INSERT INTO gateway_credentials (provider, encrypted) VALUES ('beehive', ?)
      ON CONFLICT(provider) DO UPDATE SET encrypted=excluded.encrypted`).run(encrypted);
    return { configured: true };
  }

  private async request(access: BeehiveAccess, path: string, body?: unknown): Promise<unknown> {
    const response = await this.transport(access.origin + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(access.secret + ':x').toString('base64'), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) { await response.body?.cancel(); throw new BeehiveResponseError(response.status); }
    const result = await response.json();
    if (fields(result).success === false || fields(result).error) throw Error('Inconsistent Beehive response');
    return fields(result).data ?? result;
  }

  private async account(access: BeehiveAccess): Promise<BeehiveAccount> {
    try {
      const [companyValue, balanceValue] = await Promise.all([this.request(access, '/company'), this.request(access, '/balance/available')]);
      const company = fields(companyValue), balance = fields(balanceValue), recipient = fields(company.defaultRecipient);
      const document = digits(fields(recipient.document).number);
      if (!positive(company.id) || !positive(recipient.id) || recipient.id !== balance.recipientId ||
        !cents(balance.amount) || ![11, 14].includes(document.length)) throw Error('Unexpected account data');
      const permission = fields(company.permissions);
      const listed = await this.request(access, '/recipients/' + recipient.id + '/bank-accounts');
      if (!Array.isArray(listed)) throw Error('Unexpected account list');
      const banks = listed.map(bank => validBank(bank, document)).filter((bank): bank is Bank => bank !== null);
      let reason: string | undefined;
      if (company.blocked === true || company.apiBlocked === true || permission.transferEnabled !== true || permission.transferWithSecretEnabled !== true)
        reason = 'A Beehive não liberou saques com a chave da API desta conta.';
      else if (!cents(permission.transferPriceCents) || (permission.transferPricePercent ?? 0) !== 0 || !positive(permission.maxTransferAmount))
        reason = 'A Beehive não retornou uma tarifa fixa e um limite confirmados.';
      else if (!banks.length) reason = 'A Beehive não retornou uma conta bancária ativa de mesma titularidade.';
      return {
        companyId: company.id, recipientId: recipient.id, balanceCents: balance.amount,
        feeCents: cents(permission.transferPriceCents) ? permission.transferPriceCents : 0,
        maxAmount: positive(permission.maxTransferAmount) ? permission.maxTransferAmount : 0, banks, reason,
      };
    } catch {
      throw new PortalError(503, 'Não foi possível verificar o saldo e o destino na Beehive.');
    }
  }

  private async beehiveView(): Promise<GatewayWithdrawalAccount> {
    try {
      const a = await this.account(await this.access());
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
    const access = await this.access();
    const a = await this.account(access);
    if (a.reason) throw new PortalError(409, a.reason);
    const bank = a.banks.find(option => option.summary.id === bankId);
    if (!bank) throw new PortalError(409, 'Selecione uma conta bancária ativa da empresa.');
    if (amount > a.maxAmount || amount + a.feeCents > a.balanceCents) throw new PortalError(400, 'O valor com a taxa excede o saldo ou o limite do saque.');
    const fingerprint = createHash('sha256').update(JSON.stringify([a.companyId, a.recipientId, bank.payload])).digest('hex');
    return { a, bank, fingerprint, access };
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
    const { a, bank, fingerprint, access } = await this.eligible(accepted.amountCents, accepted.bank.id);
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
      const value = await this.request(access, '/transfers', {
        amount: accepted.amountCents, recipientId: a.recipientId, externalRef: id, bankAccount: bank.payload,
      });
      await this.copyResult(id, accepted.amountCents, value);
    } catch (error) {
      const refused = error instanceof BeehiveResponseError && [400, 401, 403, 422].includes(error.httpStatus);
      await this.db.prepare("UPDATE gateway_withdrawals SET status=? WHERE id=? AND status='sending'").run(refused ? 'failed' : 'unknown', id);
    }
    return display(await this.row(id));
  }

  async refresh(id: string, input: unknown): Promise<GatewayWithdrawal> {
    const current = display(await this.row(id));
    if (current.provider !== 'beehive' || !['pending', 'sending', 'unknown'].includes(current.status)) return current;
    const providerId = current.providerId ?? fields(input).providerId;
    if (typeof providerId !== 'string' || !/^[1-9]\d{0,15}$/.test(providerId))
      throw new PortalError(400, 'Informe o identificador da transferência na Beehive.');
    try {
      const result = await this.request(await this.access(), '/transfers/' + providerId);
      await this.copyResult(id, current.amountCents, result, providerId);
      return display(await this.row(id));
    } catch { throw new PortalError(503, 'A Beehive não confirmou o status do saque. Tente atualizar mais tarde.'); }
  }
}
