import { CHECKOUT_ORIGIN, CHECKOUT_TRANSITION_ORIGINS, checkoutOrigins } from '../src/checkout-link.ts';
import { businessToday, MAX_CONFIRMED_CHECKOUT_CENTS, validDate } from '../src/domain.ts';
import type { ReceiptInput } from '../src/domain.ts';

const CHECKOUT_VERIFIER_PATH = '/api/integrations/checkout-sales/verify';
// Transição Sites → Vercel: 4 s por origem oficial; o prazo total da entrega no
// checkout (45 s) cobre a sincronização de configuração do Omega (~5 s) + as três
// consultas em sequência + a gravação no portal + os alertas.
const ORIGIN_TIMEOUT_MS = 4_000;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type CheckoutSaleProof = { orderId: string; proof: string };
export type VerifiedCheckoutSale = {
  orderId: string;
  accountId?: string;
  amountCents: number;
  provider: string;
  gatewayCostCents?: number;
  date: string;
  time: string;
  confirmedAt?: string;
  checkoutOrigin?: string;
  receipt: ReceiptInput;
};
export type CheckoutSaleVerifier = (claim: CheckoutSaleProof) => Promise<unknown>;

export function parseCheckoutSaleProof(value: unknown): CheckoutSaleProof | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) return null;
  const { orderId, proof } = value as Record<string, unknown>;
  if (typeof orderId !== 'string' || !uuidV4.test(orderId) || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return null;
  return { orderId, proof };
}

export function parseVerifiedCheckoutSale(value: unknown, expectedOrderId: string): VerifiedCheckoutSale | null {
  if (!value || typeof value !== 'object') return null;
  const { orderId, accountId, amountCents, provider, date, time, receipt, gatewayCostCents, confirmedAt, checkoutOrigin } = value as Record<string, unknown>;
  if (orderId !== expectedOrderId || accountId !== undefined && (typeof accountId !== 'string' || !uuidV4.test(accountId))) return null;
  if (typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CONFIRMED_CHECKOUT_CENTS) return null;
  if (typeof provider !== 'string' || !/^[a-z0-9_]{1,40}$/.test(provider) || typeof date !== 'string' || !validDate(date) || date > businessToday()) return null;
  if (gatewayCostCents !== undefined && (!Number.isSafeInteger(gatewayCostCents) || Number(gatewayCostCents) < 0)) return null;
  if (confirmedAt !== undefined && (typeof confirmedAt !== 'string' || Number.isNaN(Date.parse(confirmedAt)))) return null;
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !receipt || typeof receipt !== 'object') return null;
  const { name, mime, base64 } = receipt as Record<string, unknown>;
  if (typeof name !== 'string' || mime !== 'application/pdf' || typeof base64 !== 'string') return null;
  const canonicalOrigin = Object.values(checkoutOrigins).find(origin => checkoutOrigin === origin || checkoutOrigin === origin.replace('https://', 'https://www.'));
  return {
    orderId, accountId, amountCents, provider, date, time,
    ...(gatewayCostCents === undefined ? {} : { gatewayCostCents: Number(gatewayCostCents) }),
    ...(confirmedAt === undefined ? {} : { confirmedAt }),
    ...(canonicalOrigin === undefined ? {} : { checkoutOrigin: canonicalOrigin }),
    receipt: { name, mime, base64 },
  };
}

/**
 * Transição Sites → Vercel: consulta as origens oficiais fixas em sequência.
 * "Não encontrado" (404) em uma origem permite seguir para a próxima, pois o
 * pedido pode ter sido criado no outro ambiente. Só retorna ausência quando
 * todas as origens respondem 404; qualquer falha temporária mantém a operação
 * repetível. O payload 200 é validado integralmente pelo chamador.
 */
export async function verifyCheckoutSale(claim: CheckoutSaleProof): Promise<unknown> {
  let definitiveMisses = 0;
  for (const origin of CHECKOUT_TRANSITION_ORIGINS) {
    try {
      const response = await fetch(`${origin}${CHECKOUT_VERIFIER_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(claim),
        redirect: 'error',
        signal: AbortSignal.timeout(ORIGIN_TIMEOUT_MS),
      });
      if (response.status === 404) { definitiveMisses++; await response.body?.cancel(); continue; }
      if (!response.ok) { await response.body?.cancel(); continue; }
      return response.json();
    } catch { /* origem indisponível nesta transição — tenta a próxima */ }
  }
  if (definitiveMisses === CHECKOUT_TRANSITION_ORIGINS.length) return null;
  throw new Error('Não foi possível consultar o pagamento no checkout.');
}

export async function wakeCheckoutSales(): Promise<void> {
  const response = await fetch(`${CHECKOUT_ORIGIN}/checkout`, { redirect: 'error', signal: AbortSignal.timeout(7000) });
  await response.body?.cancel();
  if (!response.ok) throw new Error('Não foi possível acionar o checkout.');
}
