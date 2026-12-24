import { useState } from 'react';
import { money, validDate } from './domain.ts';

type Days = Record<string, number[]>;
export default function WithdrawalStatement({ start, end }: {start: string; end: string}) {
  const [days, setDays] = useState<Days>({});
  const [error, setError] = useState('');
  async function load(file: File) {
    setDays({}); setError('');
    try {
      if (file.size > 1000000) throw Error();
      const data = JSON.parse(await file.text());
      if (!Object.keys(data).length || !Object.entries(data).every(([day, row]) =>
        validDate(day) && Array.isArray(row) && row.length === 6 &&
        row.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1e11))) throw Error();
      setDays(data);
    } catch { setError('Selecione o arquivo JSON de conferência diária da Beehive.'); }
  }
  const totals = [0,0,0,0,0,0];
  for (const [day, row] of Object.entries(days)) {
    if (day >= start && day <= end) row.forEach((n,i) => { totals[i] += n; });
  }
  const [pending, debits, manual, withdrawals, credits, refunds] = totals;
  return <details className="panel">
    <summary>Conferir extrato da Beehive</summary>
    <p>Carregue o resumo diário em JSON. Os dados ficam nesta aba e seguem o período consultado.</p>
    <input type="file" accept=".json" aria-label="Resumo diário da Beehive" onChange={event => {
      const file = event.target.files?.[0]; if (file) void load(file);
    }} />
    {error && <p role="alert">{error}</p>}
    {!!Object.keys(days).length && <>
      <div className="financial-metrics">
        <div><span>Em processamento ({pending})</span><strong>{money(debits)}</strong></div>
        <div><span>Saques manuais ({manual})</span><strong>{money(withdrawals)}</strong></div>
        <div><span>Créditos ({credits})</span><strong>{money(refunds)}</strong></div>
        <div><span>Saída líquida no extrato</span><strong>{money(debits + withdrawals - refunds)}</strong></div>
      </div>
      <p>O extrato não confirma a liquidação nem discrimina as tarifas. Estes valores não alteram o lucro ou o caixa.</p>
    </>}
  </details>;
}
