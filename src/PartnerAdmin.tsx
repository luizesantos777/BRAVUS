import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, BarChart3, Download, Megaphone, ReceiptText, RefreshCw, Users, Wallet, X } from 'lucide-react';
import AdminBalances from './AdminBalances.tsx';
import AdminSales from './AdminSales.tsx';
import { Brand } from './Brand.tsx';
import PartnerTeam from './PartnerTeam.tsx';
import PartnerTeamPayout from './PartnerTeamPayout.tsx';
import PartnerTeamTransactions from './PartnerTeamTransactions.tsx';
import { ApiError } from './client.ts';
import type { PortalClient } from './client.ts';
import { businessToday, dateLabel, money, payoutExpectedNet } from './domain.ts';
import { partnerAdminCsv } from './partner-admin-domain.ts';
import type { PartnerAdminAttendant, PartnerAdminDashboard, PartnerAdminReport } from './partner-admin-domain.ts';
import { useVisibleRefresh } from './useVisibleRefresh.ts';

const tabs = [
  ['attendants', 'Atendentes', Users],
  ['sales', 'Vendas', ReceiptText],
  ['costs', 'Custos ADS', Megaphone],
  ['payouts', 'Repasses', Wallet],
  ['reports', 'Fechamento', BarChart3],
] as const;
type Tab = typeof tabs[number][0];
const payoutStatus = { pending: 'Pendente', paid: 'Pago', cancelled: 'Cancelado' };

function AccountFilter({ attendants, selected, select }: {
  attendants: PartnerAdminAttendant[];
  selected: string;
  select: (id: string) => void;
}) {
  return <label>Atendente<select value={selected} onChange={event => select(event.target.value)}>
    <option value="">Todos os atendentes</option>
    {attendants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </select></label>;
}

function TeamReport({ client, attendants }: { client: PortalClient; attendants: PartnerAdminAttendant[] }) {
  const [end, setEnd] = useState(businessToday);
  const [start, setStart] = useState(() => businessToday().slice(0, 8) + '01');
  const [attendantId, setAttendantId] = useState('');
  const [report, setReport] = useState<PartnerAdminReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function loadReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setReport(null);
    setError('');
    try {
      setReport(await client.teamAdminReport(start, end, attendantId));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function exportReport(data: PartnerAdminReport) {
    const url = URL.createObjectURL(new Blob([partnerAdminCsv(data)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `fechamento-equipe-${data.start}-${data.end}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="panel" aria-busy={loading}>
    <div className="admin-heading"><div><h2>Fechamento da equipe</h2><p>Consulte as vendas aprovadas e os repasses pagos no período.</p></div></div>
    <form className="admin-form" onSubmit={loadReport}>
      <fieldset disabled={loading}>
        <div className="form-grid">
          <label>De<input type="date" required value={start} max={end} onChange={event => { setStart(event.target.value); setReport(null); }} /></label>
          <label>Até<input type="date" required value={end} min={start} onChange={event => { setEnd(event.target.value); setReport(null); }} /></label>
          <AccountFilter attendants={attendants} selected={attendantId} select={id => { setAttendantId(id); setReport(null); }} />
        </div>
        <button className="button primary">{loading ? 'Consultando…' : 'Gerar fechamento'}</button>
      </fieldset>
    </form>
    {error && <p className="admin-alert" role="alert">{error}</p>}
    {report && <>
      <p className="section-description">De {dateLabel(report.start)} a {dateLabel(report.end)} · {report.totals.count} vendas aprovadas · {money(report.totals.grossCents)} de faturamento</p>
      {report.attendants.length ? <div className="table-scroll"><table>
        <thead><tr><th>Atendente</th><th>Vendas</th><th>Faturamento</th><th>Comissão após taxas</th><th>ADS</th><th>Parte do atendente no ADS</th><th>Ajustes</th><th>Gerado para repasse</th><th>PIX pagos</th></tr></thead>
        <tbody>{report.attendants.map(item => <tr key={item.attendantId}>
          <td>{item.attendantName}</td><td>{item.count}</td><td>{money(item.grossCents)}</td><td>{money(item.commissionCents)}</td>
          <td>{money(item.adsCents)}</td><td>{money(item.adsDebitedCents)}</td><td>{money(item.adjustmentsCents)}</td><td>{money(item.netCommissionCents)}</td><td>{money(item.paidPayoutNetCents)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="section-description">Nenhum registro no período.</p>}
      <button type="button" className="button secondary" onClick={() => exportReport(report)}><Download size={14} />Exportar CSV</button>
    </>}
  </section>;
}

export default function PartnerAdmin({ client, partnerName, onBack }: { client: PortalClient; partnerName: string; onBack: () => void }) {
  const [tab, setTab] = useState<Tab>('attendants');
  const [data, setData] = useState<PartnerAdminDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [payoutAttendant, setPayoutAttendant] = useState('');
  const [teamRefresh, setTeamRefresh] = useState(0);
  const request = useRef(0);

  const refresh = useCallback(async (foreground = false) => {
    const version = ++request.current;
    if (foreground) setLoading(true);
    try {
      const dashboard = await client.teamAdminDashboard();
      if (version !== request.current) return;
      setData(dashboard);
      setError('');
    } catch (cause) {
      if (version !== request.current) return;
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) setData(null);
      setError((cause as Error).message);
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void refresh(true);
    return () => { request.current += 1; };
  }, [refresh]);
  useVisibleRefresh(refresh, !!data);

  const salesClient = useMemo(() => ({
    sales: (status: string, id: string, page: number) => client.teamAdminSales(status, id, page),
    receipt: (id: string) => client.teamAdminReceipt(id),
  }), [client]);

  const showBalances = (id: string) => { setPayoutAttendant(id); setTab('payouts'); };
  const selectedAttendant = data?.attendants.find(item => item.id === payoutAttendant);
  const payouts = data?.payouts.filter(item => !payoutAttendant || item.attendantId === payoutAttendant) ?? [];

  return <div className="portal-shell admin-shell">
    <a className="skip-link" href="#team-admin-content" onClick={event => { event.preventDefault(); document.getElementById('team-admin-content')?.focus(); }}>Ir para a administração da equipe</a>
    <header className="portal-header">
      <span className="brand"><Brand /></span>
      <button type="button" className="button secondary" onClick={onBack}><ArrowLeft size={14} />Voltar ao meu portal</button>
    </header>
    <main id="team-admin-content" tabIndex={-1}>
      <div className="admin-heading">
        <div><h1>Administração da equipe</h1><p>{partnerName}</p></div>
        <button type="button" className="button secondary" disabled={loading} onClick={() => { setTeamRefresh(value => value + 1); void refresh(true); }}><RefreshCw size={14} className={loading ? 'spin' : ''} />Atualizar</button>
      </div>
      {error && <p className="admin-alert" role="alert">{error}</p>}
      {!data && loading && <p className="section-description" role="status">Carregando administração da equipe…</p>}
      {data && <>
        <div className="admin-stats">
          <section className="panel"><span>FATURAMENTO APROVADO</span><strong>{money(data.attendants.reduce((sum, item) => sum + item.finance.grossCents, 0))}</strong><small>Todo o histórico da equipe</small></section>
          <section className="panel"><span>SALDO DISPONÍVEL PARA REPASSE</span><strong>{money(data.attendants.reduce((sum, item) => sum + Math.max(0, item.finance.availableCents), 0))}</strong><button className="admin-pending-link" onClick={() => showBalances('')}>Ver saldos por atendente</button></section>
          <section className="panel"><span>ATENDENTES ATIVOS</span><strong>{data.attendants.filter(item => item.active).length}</strong></section>
        </div>
        <nav className="portal-tabs admin-tabs partner-admin-tabs" aria-label="Administração da equipe">
          {tabs.map(([id, label, Icon]) => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} className={tab === id ? 'active' : ''} onClick={() => {
            if (id === 'payouts' && !payoutAttendant && data.attendants.length === 1) showBalances(data.attendants[0].id);
            else setTab(id);
          }}><Icon size={15} />{label}</button>)}
        </nav>
        {tab === 'attendants' && <PartnerTeam client={client} notify={setNotice} onChange={() => void refresh()} viewBalances={showBalances} refreshKey={teamRefresh} />}
        {tab === 'sales' && <AdminSales client={salesClient} attendants={data.attendants} refreshKey={data} resetKey={0} pendingSalesCount={data.pendingSalesCount} team />}
        {tab === 'costs' && <section className="panel">
          <div className="admin-heading"><div><h2>Custos de ADS da equipe</h2><p>ADS de hoje · {money(data.todayAdsCents)}</p></div></div>
          {data.costs.length ? <>
            <div className="table-scroll"><table>
              <thead><tr><th>Data</th><th>Atendente</th><th>ADS</th><th>Taxas e ajustes</th></tr></thead>
              <tbody>{data.costs.map(item => <tr key={item.attendantId + item.date}><td>{dateLabel(item.date)}</td><td>{item.attendantName}</td><td>{money(item.adsCents)}</td><td>{money(item.withdrawalFeeCents)}</td></tr>)}</tbody>
            </table></div>
            <p className="section-description">Exibindo até 100 lançamentos recentes.</p>
          </> : <p className="section-description">Nenhum custo registrado para sua equipe.</p>}
        </section>}
        {tab === 'payouts' && <>
          <AdminBalances attendants={data.attendants} selected={payoutAttendant} select={setPayoutAttendant} team>
            <PartnerTeamTransactions key={payoutAttendant} client={client} attendantId={payoutAttendant} refreshKey={data} />
          </AdminBalances>
          {selectedAttendant ? <PartnerTeamPayout key={selectedAttendant.id} client={client} attendant={selectedAttendant} refreshKey={teamRefresh} onPaid={refresh} notify={setNotice} />
            : data.attendants.length > 0 && <p className="section-description">Selecione um atendente para ver os dados PIX e dar baixa no repasse.</p>}
          <section className="panel">
            <div className="admin-heading"><div><h2>Histórico de repasses</h2></div></div>
            {payouts.length ? <div className="table-scroll"><table>
              <thead><tr><th>Atendente</th><th>Solicitado em</th><th>Pago em</th><th>Valor líquido</th><th>Situação</th><th>Observação</th></tr></thead>
              <tbody>{payouts.map(item => <tr key={item.id}>
                <td>{item.attendantName}</td><td>{dateLabel(businessToday(new Date(item.requestedAt)))}</td>
                <td>{item.paidAt ? dateLabel(businessToday(new Date(item.paidAt))) : '—'}</td>
                <td>{money(payoutExpectedNet(item))}</td><td><span className={`payout-badge ${item.status}`}>{payoutStatus[item.status]}</span></td>
                <td>{item.teamNote || '—'}</td>
              </tr>)}</tbody>
            </table></div> : <p className="section-description">Nenhum repasse registrado.</p>}
          </section>
        </>}
        {tab === 'reports' && <TeamReport client={client} attendants={data.attendants} />}
      </>}
    </main>
    {notice && <div className={`toast ${notice.error ? 'error' : ''}`} role={notice.error ? 'alert' : 'status'}>
      <span>{notice.text}</span><button type="button" className="icon-button" aria-label="Fechar aviso" onClick={() => setNotice(null)}><X size={16} /></button>
    </div>}
  </div>;
}
