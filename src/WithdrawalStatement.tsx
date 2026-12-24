import { useEffect, useRef, useState } from 'react';
import { businessToday, dateLabel, money } from './domain.ts';
import { readStatementRows, readSummary } from './beehive-statement.ts';
import type { Statement } from './beehive-statement.ts';
import type { ReconciliationResult } from './gateway-withdrawal-domain.ts';
import type { AdminClient } from './admin-client.ts';

const labels = {
  imported: 'Confirmado', existing: 'Já contabilizado', pending: 'Em processamento',
  failed: 'Recusado', unverified: 'Dados não conferem', missingFee: 'Sem tarifa informada', notFound: 'Referência não localizada'
};
type Props = { client: AdminClient; refresh: (start: string, end: string) => void };
export default function WithdrawalStatement({ client, refresh }: Props) {
  const [statement, setStatement] = useState<Statement>({ days: {}, transfers: [] });
  const [results, setResults] = useState<Map<string, ReconciliationResult>>(new Map());
  const [loading, setLoading] = useState(false), [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const stop = useRef(false), mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stop.current = true; };
  }, []);
  const dates = Object.keys(statement.days).sort();
  const first = dates[0], last = dates[dates.length - 1];
  const totals = [0,0,0,0,0,0];
  for (const row of Object.values(statement.days)) row.forEach((n,i) => { totals[i] += n; });
  const [count, debits, manual, withdrawals, credits, refunds] = totals;
  const { transfers } = statement;
  const verified = [...results.values()].filter(row => 'feeCents' in row);
  const finished = results.size === transfers.length;

  async function load(file: File) {
    setLoading(true); setError(''); setStatement({ days: {}, transfers: [] }); setResults(new Map());
    try {
      if (file.size > 5000000) throw Error();
      const data = file.name.toLowerCase().endsWith('.xlsx')
        ? readStatementRows(await (await import('read-excel-file/browser')).readSheet(file))
        : readSummary(JSON.parse(await file.text()));
      if (Object.keys(data.days).some(date => date > businessToday())) throw Error();
      setStatement(data);
    } catch { setError('Confira o formato, as datas e os débitos do extrato da Beehive. Use um XLSX ou JSON de até 5 MB.'); }
    finally { setLoading(false); }
  }

  async function reconcile() {
    if (running || loading || client.isDemo) return;
    stop.current = false;
    setRunning(true); setError('');
    const completed = new Map(results);
    try {
      for (const debit of transfers) {
        if (stop.current) break;
        const prior = completed.get(debit.providerId);
        if (prior && (!finished || 'feeCents' in prior || prior.outcome === 'failed')) continue;
        const result = await client.reconcileWithdrawal(debit);
        if (!mounted.current) return;
        completed.set(debit.providerId, result);
        setResults(new Map(completed));
      }
    } catch (cause) {
      if (mounted.current) setError((cause as Error).message);
    } finally {
      if (mounted.current) {
        setRunning(false);
        if (completed.size) refresh(first, last);
      }
    }
  }

  return <details className="panel beehive-statement" open={new URLSearchParams(window.location.search).get('aba') === 'conciliar-beehive'}>
    <summary>Conferir extrato da Beehive</summary>
    <p>Escolha o extrato da Beehive (XLSX) ou o resumo em JSON. O arquivo é lido nesta aba.</p>
    <input disabled={running || loading} type="file" accept=".xlsx,.json" aria-label="Extrato da Beehive" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''; if (file) void load(file);
    }} />
    {loading && <p role="status">Lendo extrato…</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {!!dates.length && <>
      <h3>Extrato de {dateLabel(first)} a {dateLabel(last)}</h3>
      <div className="financial-metrics">
        <div><span>Débitos com referência ({count})</span><strong>{money(debits)}</strong></div>
        <div><span>Saques manuais sem ID ({manual})</span><strong>{money(withdrawals)}</strong></div>
        <div><span>Créditos ({credits})</span><strong>{money(refunds)}</strong></div>
        <div><span>Saída líquida do extrato</span><strong>{money(debits + withdrawals - refunds)}</strong></div>
      </div>
      {!!transfers.length && !client.isDemo ? <>
        <p>A consulta envia apenas a referência, o dia e o débito ao servidor. Só entram no fechamento saques pagos com tarifa confirmada. O período do relatório será ajustado ao extrato. Nenhuma transferência será iniciada.</p>
        {running ? <button type="button" className="button secondary" onClick={() => { stop.current = true; }}>Pausar após esta consulta</button>
          : <button type="button" className="button primary" disabled={finished && [...results.values()].every(row => 'feeCents' in row || row.outcome === 'failed')} onClick={() => void reconcile()}>
            {finished ? 'Rever pendências' : results.size ? 'Retomar conferência' : 'Consultar e conciliar na Beehive'}
          </button>}
        {(running || results.size > 0) && <>
          <p role="status">{results.size} de {transfers.length} consultas · {verified.length} saques conferidos · Tarifas confirmadas de {money(verified.reduce((sum,row) => sum + row.feeCents,0))}</p>
          <progress max={transfers.length} value={results.size} aria-label="Consultas concluídas" />
          <div className="table-scroll"><table className="financial-table"><caption>Conferência das transferências</caption>
            <thead><tr><th>Data</th><th>Referência</th><th>Débito</th><th>Situação</th><th>Tarifa</th></tr></thead>
            <tbody>{transfers.map(row => {
              const result = results.get(row.providerId);
              return <tr key={row.providerId}><td>{dateLabel(row.date)}</td><td>{row.providerId}</td><td>{money(row.debitCents)}</td>
                <td>{result ? labels[result.outcome] : 'A consultar'}</td><td>{result && 'feeCents' in result ? money(result.feeCents) : '—'}</td></tr>;
            })}</tbody>
          </table></div>
        </>}
      </> : <p>Prévia local. Para conciliar, use um extrato com referências no painel de produção.</p>}
    </>}
  </details>;
}
