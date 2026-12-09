import { defaultCheckoutDomain } from './domain.ts';
import type { AccountKind, CheckoutDomain } from './domain.ts';

export const CHECKOUT_ORIGIN = 'https://pagamento.bravuspix.shop';
export const BIOTWO_CHECKOUT_ORIGIN = 'https://biotwoconfeccoes.online';
export const RAIZBRUTA_CHECKOUT_ORIGIN = 'https://raizbruta.shop';
export const ATLAS_CHECKOUT_ORIGIN = 'https://atlasuniformes.online';
export const checkoutOrigins: Record<CheckoutDomain, string> = {
  bravus: CHECKOUT_ORIGIN,
  biotwo: BIOTWO_CHECKOUT_ORIGIN,
  raizbruta: RAIZBRUTA_CHECKOUT_ORIGIN,
  atlas: ATLAS_CHECKOUT_ORIGIN,
};

/**
 * Origens oficiais fixas do verificador em transição Sites → Vercel: um domínio
 * pode ainda servir o ambiente antigo enquanto outro já aponta para o Vercel.
 * Lista de código (não configurável por ambiente) — nunca aceitar origem externa.
 */
export const CHECKOUT_TRANSITION_ORIGINS = [CHECKOUT_ORIGIN, BIOTWO_CHECKOUT_ORIGIN, RAIZBRUTA_CHECKOUT_ORIGIN];
export const GENERAL_CHECKOUT_URL = `${CHECKOUT_ORIGIN}/checkout`;
export const isCheckoutAttendantId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

export function attendantCheckoutUrl(id: string, accountKind: AccountKind = 'attendant', domain: CheckoutDomain = defaultCheckoutDomain(accountKind)): string | null {
  return isCheckoutAttendantId(id) ? `${checkoutOrigins[domain]}/a/${id}` : null;
}
