import { validDate } from './domain.ts';
import type { StatementDebit } from './gateway-withdrawal-domain.ts';

type Days = Record<string, number[]>;
export type Statement = { days: Days; transfers: StatementDebit[] };
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));

/** Accept the original daily summary as a preview, never as evidence of a paid transfer. */
export function readSummary(value: unknown): Statement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
  const days = 'days' in value ? value.days : value;
  if (!days || typeof days !== 'object' || !Object.keys(days).length ||
    !Object.entries(days).every(([date, row]) => validDate(date) && Array.isArray(row) &&
      row.length === 6 && row.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1e11))) throw Error();
  if (!('transfers' in value)) return { days: days as Days, transfers: [] };
  if (!Array.isArray(value.transfers)) throw Error();
  const ids = new Set<string>();
  const totals = new Map<string, [number, number]>();
  const transfers = value.transfers.map(({ date, debitCents, providerId }) => {
    if (!validId(providerId) || ids.has(providerId) || !Number.isSafeInteger(debitCents) || debitCents < 1 ||
        debitCents > 2147483647 || typeof date !== 'string' || !Object.hasOwn(days, date)) throw Error();
    ids.add(providerId);
    const [count, total] = totals.get(date) ?? [0, 0];
    totals.set(date, [count + 1, total + debitCents]);
    return { date, debitCents, providerId };
  });
  for (const [day, row] of Object.entries(days)) {
    const [count, total] = totals.get(day) ?? [0, 0];
    if (row[0] !== count || row[1] !== total) throw Error();
  }
  return { days: days as Days, transfers };
}

/** Only the debit date, amount and transfer reference leave the local spreadsheet reader. */
export function readStatementRows([head, ...rows]: unknown[][]): Statement {
  const columns = ['Operação', 'Valor Final', 'Descrição', 'Data', 'ID Transferência'].map(field => head.indexOf(field));
  if (columns.some(i => i < 0 || head.lastIndexOf(head[i]) !== i)) throw Error();
  const days: Days = {}, transfers: StatementDebit[] = [];
  const seen = new Map<string, StatementDebit>();
  for (const row of rows) {
    const [operation, value, note, timestamp, id] = columns.map(i => row[i]);
    if (operation !== 'Saldo manual') continue;
    const match = String(timestamp).match(/^(\d{2})\/(\d{2})\/(\d{4})(?: \d\d:\d\d(?::\d\d)?)?$/);
    if (!match || typeof value !== 'number' || !Number.isFinite(value) || !value) throw Error();
    const date = match[3] + '-' + match[2] + '-' + match[1];
    const debitCents = Math.round(Math.abs(value) * 100);
    if (!validDate(date) || Math.abs(debitCents - Math.abs(value) * 100) > 0.00001) throw Error();
    const description = String(note).trim();
    const ref = description.match(/^Transfer[eê]ncia em processamento\s+#(\d+)$/i)?.[1];
    const providerId = id == null || id === '' ? ref : String(id);
    let offset: number;
    if (value < 0 && providerId) {
      if (!validId(providerId) || (ref && ref !== providerId)) throw Error();
      const previous = seen.get(providerId);
      if (previous) {
        if (previous.date !== date || previous.debitCents !== debitCents) throw Error();
        continue;
      }
      const debit = { providerId, date, debitCents };
      seen.set(providerId, debit);
      transfers.push(debit);
      offset = 0;
    } else if (value < 0 && /^saque manual$/i.test(description)) offset = 2;
    else if (value > 0 && /^verifique seus dados bancários$/i.test(description)) offset = 4;
    else throw Error();
    const day = days[date] ??= [0, 0, 0, 0, 0, 0];
    day[offset]++;
    day[offset + 1] += debitCents;
  }
  return readSummary({ days, transfers });
}
