import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PortalClient } from './client.ts';
import { dateLabel, money, saleStatusLabel } from './domain.ts';
import type { AdminSalesPage } from './domain.ts';

export default function PartnerTeamTransactions({ client, attendantId, refreshKey }: {
  client: Pick<PortalClient, 'teamAdminSales'>;
  attendantId: string;
  refreshKey: unknown;
}) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<AdminSalesPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError('');
    client.teamAdminSales('all', attendantId, page).then(value => {
      if (cancelled) return;
      const lastPage = Math.max(1, Math.ceil(value.total / value.pageSize));
      if (page > lastPage) setPage(lastPage);
      else setResult(value);
    }).catch(cause => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : 'Não foi possível consultar as transações.');
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [client, attendantId, page, refreshKey, retry]);

  return <section className="team-transactions" aria-labelledby="team-transactions-title" aria-busy={busy}>
    <div className="team-transactions-heading">
      <div><h3 id="team-transactions-title">Transações da equipe</h3><p>O ganho é a margem registrada nas vendas aprovadas.</p></div>
      {!error && result?.teamMarginTotalCents != null && <div className="team-transactions-total"><span>Ganho total do parceiro</span><strong>{money(result.teamMarginTotalCents)}</strong></div>}
    </div>
    {error ? <div className="form-error" role="alert">
      <span>{error}</span><button type="button" className="button secondary" onClick={() => setRetry(value => value + 1)}>Tentar novamente</button>
    </div> : busy && !result ? <p role="status">Carregando transações…</p> : result?.sales.length ? <>
      <div className="table-scroll" role="region" aria-label="Lista de transações" tabIndex={0}>
        <table className="team-transactions-table">
          <thead><tr><th scope="col">Data e hora</th><th scope="col">Atendente</th><th scope="col">Valor da venda</th><th scope="col">Ganho do parceiro</th><th scope="col">Situação</th></tr></thead>
          <tbody>{result.sales.map(sale => <tr key={sale.id}>
            <td>{dateLabel(sale.date)} às {sale.time}<small>{sale.checkoutName}</small></td>
            <td>{sale.attendantName}</td>
            <td>{money(sale.amountCents)}</td>
            <td className="team-transaction-margin">{sale.status === 'approved' ? money(sale.teamMarginCents ?? 0) : '—'}</td>
            <td><span className={`sale-status ${sale.status}`}>{saleStatusLabel(sale)}</span></td>
          </tr>)}</tbody>
        </table>
      </div>
      {result.total > result.pageSize && <div className="review-pagination">
        <button type="button" className="button secondary" disabled={busy || result.page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={14} />Anterior</button>
        <span>Página {result.page} de {Math.ceil(result.total / result.pageSize)}</span>
        <button type="button" className="button secondary" disabled={busy || result.page * result.pageSize >= result.total} onClick={() => setPage(page + 1)}>Próxima<ChevronRight size={14} /></button>
      </div>}
    </> : <p>Nenhuma transação para este filtro.</p>}
  </section>;
}
