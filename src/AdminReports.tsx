import WithdrawalStatement from './WithdrawalStatement.tsx';
import { partnerGatewayCostLabel } from './partner-business.ts';
import PartnerAdsNotice from './PartnerAdsNotice.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { businessToday, money } from './domain.ts';
import type { AdminAttendant } from './domain.ts';
import type { FinancialReport } from './admin-domain.ts';
import type { AdminClient } from './admin-client.ts';

export default function AdminReports({ client, attendants, refreshKey }: { client: AdminClient; attendants: AdminAttendant[]; refreshKey?: unknown }) {
  const today = businessToday(), [start, setStart] = useState(today.slice(0, 8) + '01'), [end, setEnd] = useState(today), [attendant, setAttendant] = useState('');
  const [filter, setFilter] = useState({ start, end, attendant, refresh: 0 }), [report, setReport] = useState<FinancialReport | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const generation = useRef(0), running = useRef(false), reloadPending = useRef(false), loadRef = useRef<() => Promise<void>>(async () => undefined), initialRefresh = useRef(true);
  const load = useCallback(async () => {
    if (running.current) { reloadPending.current = true; return; }
    const version = generation.current; running.current = true; setBusy(true); setError('');
    try { const value = await client.financial(filter.start, filter.end, filter.attendant); if (version === generation.current) setReport(value); }
    catch (cause) { if (version === generation.current) { setError((cause as Error).message); setReport(null); } }
    finally {
      if (version === generation.current) {
        running.current = false; setBusy(false);
        if (reloadPending.current) { reloadPending.current = false; queueMicrotask(() => { void loadRef.current(); }); }
      }
    }
  }, [client, filter]);
  loadRef.current = load;
  useEffect(() => { ++generation.current; running.current = false; void load(); return () => { ++generation.current; }; }, [load]);
  useEffect(() => { if (initialRefresh.current) { initialRefresh.current = false; return; } void loadRef.current(); }, [refreshKey]);
  async function download() { if (busy || !report) return; setBusy(true); setError(''); try { await client.downloadFinancial(report.start, report.end, filter.attendant); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } }
  const withdrawals = report?.gatewayWithdrawals;
  const totals = report?.totals;
  const selectedAttendant = !!filter.attendant && report?.attendants[0]?.accountKind === 'attendant';
  const metrics: [string, number][] = totals ? [
    ['Faturamento aprovado', totals.grossCents],
    ['Taxas registradas nas vendas', totals.gatewayFeeCents],
    ...(selectedAttendant ? [
      ['Vendas após as taxas', totals.grossCents - totals.gatewayFeeCents],
      ['Comissão antes de ADS', totals.commissionCents],
    ] as [string, number][] : []),
    ['Custos de ADS', totals.adsCents],
    ...(selectedAttendant && totals.adsDebitedCents !== totals.adsCents
      ? [
        ['Base após taxas e ADS', totals.grossCents - totals.gatewayFeeCents - totals.adsCents],
        ['Parte do atendente no ADS', totals.adsDebitedCents],
      ] as [string, number][] : []),
    ['Valor gerado para repasse', totals.netCommissionCents],
    ['Custo calculado dos gateways', totals.gatewayCostCents ?? totals.gatewayFeeCents],
    ['PIX pagos aos atendentes', totals.paidPayoutNetCents],
    ['Lucro Lucro Certo Pay', totals.businessProfitCents],
  ] : [];
  const partners = !!report?.attendants.some(row => row.accountKind === 'partner');
  return <section className="panel admin-report" aria-busy={busy}>
    <div className="admin-heading"><div><h2>Fechamento financeiro</h2><p>Confira o resultado do período e exporte a planilha.</p></div><button className="button secondary" disabled={busy || !report || start !== filter.start || end !== filter.end || attendant !== filter.attendant} onClick={() => void download()}><Download size={14} />Exportar CSV</button></div>
    <form className="admin-form controls-filter" onSubmit={event => { event.preventDefault(); setFilter({ start, end, attendant, refresh: filter.refresh + 1 }); }}><div className="form-grid">
      <label>Início do período<input type="date" required value={start} max={end} onChange={event => setStart(event.target.value)} /></label>
      <label>Fim do período<input type="date" required value={end} min={start} max={today} onChange={event => setEnd(event.target.value)} /></label>
      <label>Atendente do relatório<select value={attendant} onChange={event => setAttendant(event.target.value)}><option value="">Todos os atendentes</option>{attendants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    </div><button className="button primary" disabled={busy}><RefreshCw size={14} />Consultar fechamento</button></form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {report && <><p className="section-description">Vendas aprovadas pela data da venda, ADS pelo dia lançado e repasses pela data de pagamento em Brasília. {report.totals.pendingCount} pendência(s) histórica(s) e {report.totals.rejectedCount} recusada(s) ou cancelada(s) ficam fora dos valores.</p>
      <div className="financial-metrics">{metrics.map(([label, amount]) => <div key={label} className={label === 'Lucro Lucro Certo Pay' ? 'profit' : ''}><span>{label}</span><strong>{money(amount)}</strong></div>)}</div>
      {partners && report.marketing && <div className="financial-metrics partner-report-metrics" aria-label="Resultado dos parceiros no período"><div><span>ADS próprios dos parceiros</span><strong>{money(report.marketing.ownAdsCents)}</strong></div><div className="profit"><span>Lucro dos parceiros após ADS</span><strong>{money(report.marketing.profitCents)}</strong></div><div><span>ROI dos parceiros</span><strong>{report.marketing.roiPercent == null ? '—' : new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(report.marketing.roiPercent) + '%'}</strong></div></div>}
      {withdrawals ? <>
        <WithdrawalStatement client={client} refresh={(from, to) => {
          setStart(from); setEnd(to); setAttendant('');
          setFilter(current => ({ start: from, end: to, attendant: '', refresh: current.refresh + 1 }));
        }} />
        <div className="financial-metrics">
          <div><span>Saques pagos ({withdrawals.count})</span><strong>{money(withdrawals.amountCents)}</strong></div>
          <div><span>Tarifas de saque do gateway</span><strong>{money(withdrawals.feeCents)}</strong></div>
          <div><span>Débito no gateway{withdrawals.missingFees ? ' (parcial)' : ''}</span><strong>{money(withdrawals.amountCents + withdrawals.feeCents)}</strong></div>
        </div>
        <p className="section-description">Saques pagos pela data da solicitação em Brasília. Apenas as tarifas reduzem o lucro e o caixa da empresa.</p>
        {withdrawals.missingFees > 0 && <p role="alert">Tarifa não informada em {withdrawals.missingFees} saque(s). O custo do período está incompleto.</p>}
      </> : filter.attendant && <p className="section-description">As tarifas de saque da empresa aparecem somente no fechamento geral.</p>}
      {partners && <><PartnerAdsNotice /><p className="section-description">Lucro Lucro Certo Pay nas taxas = tarifa registrada em cada venda menos o custo do gateway.</p></>}
      <div className="financial-explanation"><p>O custo dos gateways é de {partnerGatewayCostLabel()} aprovada, inclusive em períodos anteriores. O lucro da Lucro Certo Pay considera a comissão uma única vez e desconta a parte da Lucro Certo Pay nas taxas de saque. O desconto de ADS segue a regra de cada atendente. Para parceiros, ADS servem para controle financeiro.</p><p><strong>Movimentação de caixa: {money(report.totals.cashMovementCents)}.</strong> Entradas menos taxas, ajustes, pagamentos e descontos aplicáveis no período. ADS dos parceiros não entram como desconto de repasse. Esse valor pode diferir do lucro porque parte das comissões ainda aguarda repasse. Repasses pagos neste período podem corresponder a vendas de dias anteriores.</p></div>
      <p className="section-description">O lucro dos parceiros considera apenas vendas aprovadas, menos a tarifa vigente na data de cada venda e os ADS registrados no período, incluindo os ADS pagos por fora. Os repasses são retiradas do saldo.</p><div className="table-scroll"><table className="financial-table"><caption>Resultado por atendente</caption><thead><tr><th>Atendente</th><th>Vendas aprovadas</th><th>Faturamento</th><th>Taxas das vendas</th><th>ADS</th><th>Valor gerado para repasse</th><th>PIX pagos</th><th>Lucro Lucro Certo Pay</th><th>ADS próprios do parceiro</th><th>Lucro do parceiro após ADS</th><th>Custo calculado do gateway</th></tr></thead><tbody>{report.attendants.map(row => <tr key={row.attendantId}><td>{row.attendantName}</td><td>{row.count}</td><td>{money(row.grossCents)}</td><td>{money(row.gatewayFeeCents)}</td><td>{money(row.adsCents)}</td><td>{money(row.netCommissionCents)}</td><td>{money(row.paidPayoutNetCents)}</td><td>{money(row.businessProfitCents)}</td><td>{row.marketing ? money(row.marketing.ownAdsCents) : '—'}</td><td>{row.marketing ? money(row.marketing.profitCents) : '—'}</td><td>{money(row.gatewayCostCents ?? row.gatewayFeeCents)}</td></tr>)}</tbody><tfoot><tr><th>Total</th><td>{report.totals.count}</td>{(['grossCents', 'gatewayFeeCents', 'adsCents', 'netCommissionCents', 'paidPayoutNetCents', 'businessProfitCents'] as const).map(key => <td key={key}>{money(report.totals[key])}</td>)}<td>{report.marketing ? money(report.marketing.ownAdsCents) : '—'}</td><td>{report.marketing ? money(report.marketing.profitCents) : '—'}</td><td>{money(report.totals.gatewayCostCents ?? report.totals.gatewayFeeCents)}</td></tr></tfoot></table></div>
      <dl className="financial-breakdown"><div><dt>Ajustes adicionais</dt><dd>{money(report.totals.adjustmentsCents)}</dd></div><div><dt>Comissões antes de ADS, ajustes e saque</dt><dd>{money(report.totals.commissionCents)}</dd></div><div><dt>Taxa total de saques pagos</dt><dd>{money(report.totals.withdrawalGatewayFeeCents)}</dd></div><div><dt>Parte do atendente nos saques</dt><dd>{money(report.totals.attendantWithdrawalFeeCents)}</dd></div><div><dt>Parte da Lucro Certo Pay nos saques</dt><dd>{money(report.totals.businessWithdrawalFeeCents)}</dd></div></dl>
    </>}
  </section>;
}
