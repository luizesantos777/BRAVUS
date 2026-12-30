import { partnerGatewayCostLabel } from './partner-business.ts';
import PartnerAdsNotice from './PartnerAdsNotice.tsx';
import AdminSales from './AdminSales.tsx';
import ApiStatus from './ApiStatus.tsx';
import NotificationsCard from './NotificationsCard.tsx';
import AdminReports from './AdminReports.tsx';
import AdminHistory from './AdminHistory.tsx';
import AdminBackups from './AdminBackups.tsx';
import AdminBalances from './AdminBalances.tsx';
import AdminReferrals from './AdminReferrals.tsx';
import AdminManualPayout from './AdminManualPayout.tsx';
import { useVisibleRefresh } from './useVisibleRefresh.ts';
import { prepareAdminDemo } from './demo-admin.ts';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ArrowLeft, BarChart3, Check, Copy, DatabaseBackup, History, KeyRound, LoaderCircle, LogOut, Megaphone, Plus, ReceiptText, RefreshCw, Settings, Users, UserPlus, Wallet, X } from 'lucide-react';
import { AdminClient, adminUnavailable } from './admin-client.ts';
import { AdminGatewayWithdrawals } from './AdminGatewayWithdrawals.tsx';
import { ApiError, invitationUrl } from './client.ts';
import { accountCheckouts, businessToday, checkoutRateLabel, defaultCheckoutDomain, DEFAULT_COMMISSION_BPS, ATTENDANT_WITHDRAWAL_FEE_CENTS, GATEWAY_WITHDRAWAL_FEE_CENTS, money, partnerTariffAt, payoutExpectedNet, pixLabels } from './domain.ts';
import type { AccountKind, AdminDashboard, Checkout, CheckoutDomain, CheckoutTierInput, GatewayProviderId, Invitation } from './domain.ts';
import { Brand, brandImage } from './Brand.tsx';
import { attendantCheckoutUrl } from './checkout-link.ts';

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const node = ref.current!; node.showModal(); return () => node.close(); }, []);
  return <dialog ref={ref} className="dialog" aria-labelledby="admin-dialog-title" onCancel={event => { event.preventDefault(); close(); }}><header><h2 id="admin-dialog-title">{title}</h2><button className="icon-button" aria-label="Fechar janela" onClick={close}><X size={19} /></button></header>{children}</dialog>;
}
function CheckoutForm({ checkout, save }: { checkout: Checkout; save: (name: string, fee: string, fixedFee: string, minimum: string, higherTier: CheckoutTierInput | null) => Promise<void> }) {
  const [name, setName] = useState(checkout.name), [fee, setFee] = useState(String(checkout.feeBps / 100)), [fixedFee, setFixedFee] = useState((checkout.fixedFeeCents / 100).toFixed(2)), [minimum, setMinimum] = useState((checkout.minAmountCents / 100).toFixed(2));
  const [aboveAmount, setAboveAmount] = useState(checkout.higherTier ? (checkout.higherTier.aboveAmountCents / 100).toFixed(2) : ''), [aboveFee, setAboveFee] = useState(checkout.higherTier ? String(checkout.higherTier.feeBps / 100) : ''), [aboveFixedFee, setAboveFixedFee] = useState(checkout.higherTier ? (checkout.higherTier.fixedFeeCents / 100).toFixed(2) : '');
  const [busy, setBusy] = useState(false);
  return <form className="admin-checkout" aria-label={`Taxas: ${checkout.name}`} onSubmit={async event => { event.preventDefault(); setBusy(true); try { await save(name, fee, fixedFee, minimum, aboveAmount.trim() ? { aboveAmount, fee: aboveFee, fixedFee: aboveFixedFee } : null); } finally { setBusy(false); } }}>
    <label>Nome do checkout{checkout.maxAmountCents != null && <small className="checkout-tariff">Checkout automático até {money(checkout.maxAmountCents)}</small>}<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
    <label>Taxa variável (%)<input required inputMode="decimal" value={fee} onChange={event => setFee(event.target.value)} /></label>
    <label>Taxa fixa (R$)<input required inputMode="decimal" value={fixedFee} onChange={event => setFixedFee(event.target.value)} /></label>
    <label>Mínimo por venda (R$)<input required inputMode="decimal" value={minimum} onChange={event => setMinimum(event.target.value)} /></label>
    <label>Faixa inicial até (R$)<input inputMode="decimal" placeholder="Taxa única" value={aboveAmount} onChange={event => setAboveAmount(event.target.value)} /></label>
    {aboveAmount.trim() && <><label>Taxa acima da faixa (%)<input required inputMode="decimal" value={aboveFee} onChange={event => setAboveFee(event.target.value)} /></label><label>Taxa fixa acima da faixa (R$)<input required inputMode="decimal" value={aboveFixedFee} onChange={event => setAboveFixedFee(event.target.value)} /></label></>}
    <button className="button secondary" disabled={busy}>Salvar checkout</button>
  </form>;
}

function PartnerRate({ checkout, rules }: { checkout?: Checkout; rules?: import('./domain.ts').PartnerFeeRule[] }) {
  const tariff = accountCheckouts(checkout ? [checkout] : [], 'partner', rules)[0];
  return <>Valor bruto menos as taxas<small>{checkoutRateLabel(tariff)} · Sem taxa de saque</small></>;
}
export default function Admin() {
  const [key, setKey] = useState(''), [client, setClient] = useState<AdminClient | null>(null), [data, setData] = useState<AdminDashboard | null>(null);
  const [tab, setTab] = useState<'sales' | 'costs' | 'attendants' | 'referrals' | 'payouts' | 'settings' | 'reports' | 'history' | 'backups' | 'gateway-withdrawals'>(() => {
    const tab = new URLSearchParams(window.location.search).get('aba');
    if (tab === 'conciliar-beehive') return 'reports';
    return tab === 'indicacoes' ? 'referrals' : 'sales';
  });
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [liveError, setLiveError] = useState(''), [reviewReset, setReviewReset] = useState(0), refreshVersion = useRef(0), backupDay = useRef(businessToday());
  const [createOpen, setCreateOpen] = useState(false), [invitation, setInvitation] = useState<Invitation | null>(null), [showLink, setShowLink] = useState(false);
  const [name, setName] = useState(''), [commission, setCommission] = useState(String(DEFAULT_COMMISSION_BPS / 100)), [chosenToken, setChosenToken] = useState('');
  const [rateAccount, setRateAccount] = useState<AdminDashboard['attendants'][number] | null>(null), [rateCommission, setRateCommission] = useState(''), [partnerFee, setPartnerFee] = useState(''), [partnerFixedFee, setPartnerFixedFee] = useState(''), [attendantFee, setAttendantFee] = useState(''), [attendantFixedFee, setAttendantFixedFee] = useState('');
  const [routingAccount, setRoutingAccount] = useState<AdminDashboard['attendants'][number] | null>(null), [checkoutDomain, setCheckoutDomain] = useState<CheckoutDomain>('bravus'), [gatewayProvider, setGatewayProvider] = useState<GatewayProviderId | ''>('');
  const [accountKind, setAccountKind] = useState<AccountKind>('attendant');
  const [payoutAttendant, setPayoutAttendant] = useState('');
  const [costId, setCostId] = useState(''), [costDate, setCostDate] = useState(businessToday()), [ads, setAds] = useState('0'), [fee, setFee] = useState('0'), [costReady, setCostReady] = useState(false);

  function logout() { ++refreshVersion.current; client?.clear(); setClient(null); setData(null); setKey(''); setInvitation(null); setCreateOpen(false); setChosenToken(''); setError(''); setNotice(''); setLiveError(''); setPayoutAttendant(''); }
  function showPendingSales() { setTab('sales'); setReviewReset(value => value + 1); }
  function openAccount(kind: AccountKind) { setAccountKind(kind); setCreateOpen(true); setName(''); setCommission(String(DEFAULT_COMMISSION_BPS / 100)); setChosenToken(''); setError(''); }
  function openRateEditor(item: AdminDashboard['attendants'][number]) {
    setRateAccount(item);
    if (item.accountKind === 'partner') {
      const tariff = partnerTariffAt(item.partnerFeeRules, businessToday());
      setPartnerFee((tariff.feeBps / 100).toFixed(2));
      setPartnerFixedFee((tariff.fixedFeeCents / 100).toFixed(2));
    } else {
      setRateCommission((item.commissionBps / 100).toFixed(2));
      const tariff = item.partnerFeeRules?.length ? partnerTariffAt(item.partnerFeeRules, businessToday()) : null;
      setAttendantFee(tariff ? (tariff.feeBps / 100).toFixed(2) : '');
      setAttendantFixedFee(tariff?.teamPercentage ? '0.00' : item.teamRateMinimum ? (item.teamRateMinimum.fixedFeeCents / 100).toFixed(2) : tariff ? (tariff.fixedFeeCents / 100).toFixed(2) : '');
    }
    setError('');
  }
  function openRoutingEditor(item: AdminDashboard['attendants'][number]) {
    setRoutingAccount(item);
    setCheckoutDomain(item.checkoutDomain ?? defaultCheckoutDomain(item.accountKind));
    setGatewayProvider(item.gatewayProvider ?? '');
    setError('');
  }
  async function copyCheckoutLink(url: string) {
    setNotice('');
    setError('');
    try {
      await navigator.clipboard.writeText(url);
      setNotice('Link de checkout copiado.');
    } catch {
      setError(`Copie o link de checkout manualmente. ${url}`);
    }
  }
  useVisibleRefresh(async () => {
    if (!client || busy) return;
    const version = refreshVersion.current;
    try { const day = businessToday(), next = await client.dashboard(backupDay.current === day); if (version === refreshVersion.current) { backupDay.current = day; setData(next); setLiveError(''); } }
    catch (cause) {
      if (version !== refreshVersion.current) return;
      if (cause instanceof ApiError && cause.status === 401) { logout(); setError('Seu acesso administrativo precisa ser confirmado. Entre novamente.'); }
      else setLiveError('Não foi possível atualizar vendas, saldos e repasses agora. Uma nova tentativa será feita automaticamente.');
    }
  }, client !== null && !client.isDemo);
  useEffect(() => () => { ++refreshVersion.current; client?.clear(); }, [client]);
  useEffect(() => { let cancelled = false; setCostReady(false); if (!client || !costId) return; client.costs(costId, costDate).then(cost => { if (!cancelled) { setAds((cost.adsCents / 100).toFixed(2)); setFee((cost.withdrawalFeeCents / 100).toFixed(2)); setCostReady(true); } }).catch(cause => { if (!cancelled) setError((cause as Error).message); }); return () => { cancelled = true; }; }, [client, costId, costDate]);
  async function login(event: FormEvent) {
    event.preventDefault(); if (busy) return; setBusy(true); setError('');
    const next = new AdminClient(key.trim());
    try { setData(await next.dashboard()); backupDay.current = businessToday(); setKey(''); setClient(next); }
    catch (cause) { next.clear(); setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function openDemo() {
    if (busy) return; setBusy(true); setError('');
    try { prepareAdminDemo(); const next = new AdminClient('', true); setData(await next.dashboard()); setClient(next); setTab('sales'); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function action(work: () => Promise<unknown>, success = ''): Promise<boolean> {
    if (busy || !client) return false; ++refreshVersion.current; setBusy(true); setError(''); setNotice('');
    try { await work(); setData(await client.dashboard(true)); setLiveError(''); if (success) setNotice(success); return true; }
    catch (cause) { if (cause instanceof ApiError && cause.status === 401) logout(); setError((cause as Error).message); return false; }
    finally { setBusy(false); }
  }
  const back = window.location.pathname.replace(/\/admin\/?$/, '/') + '#/';
  const shownPayouts = data?.payouts.filter(item => !payoutAttendant || item.attendantId === payoutAttendant) ?? [];
  const gatewayStatus = (provider: GatewayProviderId) => {
    const status = data?.gatewayProviders?.find(item => item.id === provider);
    if (!status) return '';
    if (status.excluded) return ' · excluída';
    if (status.pausedUntil && status.pausedUntil > Date.now()) return ' · em pausa';
    return status.configured ? ' · configurada' : ' · sem credenciais';
  };
  return <div className="portal-shell admin-shell"><a className="skip-link" href="#admin-content" onClick={event => { event.preventDefault(); document.getElementById('admin-content')?.focus(); }}>Ir para a administração</a><header className="portal-header"><a href={back} className="brand" aria-label="Lucro Certo Pay início"><Brand /></a>{client && <button className="button secondary" disabled={busy} onClick={logout}><LogOut size={14} />Sair</button>}</header><main id="admin-content" tabIndex={-1}>
    {!client || !data ? <section className="panel admin-login"><img className="admin-brand-image" src={brandImage} width="156" height="156" alt="Lobo Lucro Certo Pay" /><h1>Administração Lucro Certo Pay</h1><p>Confira vendas automáticas, pendências históricas, comprovantes e custos de ADS.</p>{!adminUnavailable && <ApiStatus />}{adminUnavailable ? <div className="admin-message">O acesso aos dados reais depende da hospedagem da API. Você já pode explorar a demonstração do painel abaixo.</div> : <form onSubmit={login}><label>Chave administrativa<input type="password" autoComplete="off" required minLength={32} maxLength={256} value={key} onChange={event => setKey(event.target.value)} /></label><button className="button primary" disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <KeyRound size={15} />}Entrar na administração</button><small>Use a chave privada configurada na hospedagem.</small></form>}<button className="button secondary admin-demo-entry" disabled={busy} onClick={() => void openDemo()}>Ver painel de demonstração</button><a className="admin-back" href={back}><ArrowLeft size={13} />Voltar ao portal</a></section> : <>
      {client.isDemo && <div className="admin-preview-notice"><strong>Painel de demonstração.</strong> Vendas reais de atendentes não aparecem nesta demonstração. Entre com sua chave administrativa para recebê-las. Aprovações e custos usam apenas os exemplos deste navegador. O acesso aos dados reais exige sua chave administrativa e a API hospedada. <button type="button" className="button secondary" onClick={logout}>Entrar com minha chave administrativa</button></div>}
      {tab !== 'referrals' && <>
      <div className="admin-heading"><div><span className="command-eyebrow">LUCRO CERTO PAY / CENTRAL DE COMANDO</span><h1>Visão administrativa</h1><p>Domine seus números. Transforme cada venda em resultado.</p></div><button className="button secondary" disabled={busy} onClick={() => void action(async () => undefined, 'Dados atualizados.')}><RefreshCw size={14} />Atualizar</button></div>
      {!client.isDemo && <p className="admin-live-status">{liveError || 'Atualização automática a cada 10 segundos, também ao voltar ao painel.'}</p>}
      {!client.isDemo && <NotificationsCard client={client} disabled={busy} title="Notificações de vendas no meu celular" description="Receba um alerta quando qualquer atendente lançar uma nova venda, mesmo com o painel fechado. O checkout confirma e aprova automaticamente; pendências antigas continuam disponíveis para revisão." enableLabel="Ativar alertas de vendas no meu celular" />}
      <div className="admin-stats"><section className="panel"><span>FATURAMENTO APROVADO</span><strong>{money(data.attendants.reduce((sum, item) => sum + item.finance.grossCents, 0))}</strong><small>Todo o histórico</small></section><section className="panel"><span>SALDO DISPONÍVEL PARA REPASSE</span><strong>{money(data.attendants.reduce((sum, item) => sum + Math.max(0, item.finance.availableCents), 0))}</strong><button type="button" className="admin-pending-link" onClick={() => { setPayoutAttendant(''); setTab('payouts'); }}>Ver saldos por atendente</button></section><section className="panel"><span>ATENDENTES ATIVOS</span><strong>{data.attendants.filter(item => item.active && item.accountKind !== 'partner').length}</strong></section><section className="panel"><span>PARCEIROS ATIVOS</span><strong>{data.attendants.filter(item => item.active && item.accountKind === 'partner').length}</strong></section><section className="panel"><span>PENDÊNCIAS HISTÓRICAS</span><strong>{data.pendingSalesCount}</strong>{data.pendingSalesCount > 0 && <button type="button" className="admin-pending-link" onClick={showPendingSales}>Ver pendências históricas</button>}</section><section className="panel"><span>ADS HOJE</span><strong>{money(data.todayAdsCents)}</strong></section><section className="panel" aria-label="Custo do gateway Lucro Certo Pay nos parceiros"><span>CUSTO DO GATEWAY · PARCEIROS</span><strong>{data.attendants.every(item => item.accountKind !== 'partner' || item.business) ? money(data.attendants.filter(item => item.accountKind === 'partner').reduce((sum, item) => sum + (item.business?.gatewayCostCents ?? 0), 0)) : '—'}</strong><small>{partnerGatewayCostLabel()}</small></section><section className="panel" aria-label="Lucro Lucro Certo Pay nas taxas dos parceiros"><span>LUCRO Lucro Certo Pay · TAXAS DOS PARCEIROS</span><strong>{data.attendants.every(item => item.accountKind !== 'partner' || item.business) ? money(data.attendants.filter(item => item.accountKind === 'partner').reduce((sum, item) => sum + (item.business?.profitCents ?? 0), 0)) : '—'}</strong><small>12% + R$ 2,00 por venda menos o custo do gateway</small></section><section className="panel" aria-label="Lucro dos parceiros após ADS"><span>LUCRO DOS PARCEIROS APÓS ADS</span><strong>{data.attendants.every(item => item.accountKind !== 'partner' || item.marketing) ? money(data.attendants.filter(item => item.accountKind === 'partner').reduce((sum, item) => sum + (item.marketing?.profitCents ?? 0), 0)) : '—'}</strong><small>Todo o histórico · ADS próprios incluídos</small></section><section className="panel"><span>PIX JÁ PAGOS</span><strong>{money(data.payouts.filter(item => item.status === 'paid').reduce((sum, item) => sum + payoutExpectedNet(item), 0))}</strong></section></div>
      </>}
      <nav className="portal-tabs admin-tabs" aria-label="Administração"><button aria-current={tab === 'sales' ? 'page' : undefined} className={tab === 'sales' ? 'active' : ''} onClick={showPendingSales}><ReceiptText size={15} />Vendas e pendências históricas</button><button aria-current={tab === 'costs' ? 'page' : undefined} className={tab === 'costs' ? 'active' : ''} onClick={() => setTab('costs')}><Megaphone size={15} />Custos ADS</button><button aria-current={tab === 'attendants' ? 'page' : undefined} className={tab === 'attendants' ? 'active' : ''} onClick={() => setTab('attendants')}><Users size={15} />Atendentes</button><button aria-current={tab === 'referrals' ? 'page' : undefined} className={tab === 'referrals' ? 'active' : ''} onClick={() => setTab('referrals')}><UserPlus size={15} />Indicações</button><button aria-current={tab === 'payouts' ? 'page' : undefined} className={tab === 'payouts' ? 'active' : ''} onClick={() => setTab('payouts')}><Wallet size={15} />Repasses</button><button aria-current={tab === 'gateway-withdrawals' ? 'page' : undefined} className={tab === 'gateway-withdrawals' ? 'active' : ''} onClick={() => setTab('gateway-withdrawals')}><Wallet size={15} />Saques</button><button aria-current={tab === 'settings' ? 'page' : undefined} className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}><Settings size={15} />Taxas</button><button aria-current={tab === 'reports' ? 'page' : undefined} className={tab === 'reports' ? 'active' : ''} onClick={() => setTab('reports')}><BarChart3 size={15} />Fechamento</button><button aria-current={tab === 'history' ? 'page' : undefined} className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}><History size={15} />Histórico</button><button aria-current={tab === 'backups' ? 'page' : undefined} className={tab === 'backups' ? 'active' : ''} onClick={() => setTab('backups')}><DatabaseBackup size={15} />Backups</button></nav>
      {data.gatewaySync && <section className="panel gateway-sync-card" aria-label="Sincronizacao com o checkout"><span>SINCRONIZACAO DO CHECKOUT</span><strong>{data.gatewaySync.activeProvider?.toUpperCase() ?? '-'}</strong><small>{data.gatewaySync.state === 'synced' ? 'Sincronizado' : data.gatewaySync.state === 'stale' ? 'Ultima leitura mantida' : data.gatewaySync.state === 'not_configured' ? 'Token ainda nao configurado' : 'Falha de leitura'}{data.gatewaySync.activeMaxAmountCents != null ? <> · PIX ate {money(data.gatewaySync.activeMaxAmountCents)}</> : null}{data.gatewaySync.error ? <> · {data.gatewaySync.error}</> : null}</small></section>}
      {tab === 'reports' && <AdminReports client={client} attendants={data.attendants} refreshKey={data} />}
      {tab === 'history' && <AdminHistory client={client} />}
      {tab === 'backups' && <AdminBackups client={client} />}
      {tab === 'gateway-withdrawals' && <AdminGatewayWithdrawals client={client} />}
      {tab === 'sales' && <AdminSales client={client} attendants={data.attendants} refreshKey={data} resetKey={reviewReset} pendingSalesCount={data.pendingSalesCount} review={{ client, run: action, busy, error }} />}
      {tab === 'attendants' && <section className="panel"><div className="admin-heading"><div><h2>Atendentes, parceiros e tokens</h2><p>Cada conta recebe seu próprio link. Parceiros administram os atendentes que cadastraram.</p></div><div className="admin-create-actions"><button className="button secondary" disabled={busy || client.isDemo} onClick={() => openAccount('partner')}><Plus size={15} />Novo parceiro</button><button className="button primary" disabled={busy || client.isDemo} onClick={() => openAccount('attendant')}><Plus size={15} />Novo atendente</button></div></div>{data.attendants.length ? <div className="table-scroll"><table className="admin-attendants"><thead><tr><th>Atendente</th><th>Comissão</th><th>Faturamento aprovado</th><th>Lucro do parceiro após ADS</th><th>Acesso</th><th>Ações</th></tr></thead><tbody>{data.attendants.map(item => { const checkoutLink = item.active && !client.isDemo ? attendantCheckoutUrl(item.id, item.accountKind, item.checkoutDomain) : null; return <tr key={item.id} data-account-id={item.id}><td><strong>{item.name}</strong><small className="account-kind-label">{item.accountKind === 'partner' ? 'Parceiro' : 'Atendente'}</small></td><td data-label="Comissão">{item.accountKind === 'partner' ? <PartnerRate checkout={data.checkouts.find(checkout => checkout.id === 'exclusive_' + item.id)} rules={item.partnerFeeRules} /> : <>{item.commissionBps / 100}%</>}</td><td data-label="Faturamento aprovado">{money(item.finance.grossCents)}<small>{item.finance.count} venda(s) aprovada(s)</small>{item.finance.pendingSalesCount > 0 && <small>{item.finance.pendingSalesCount} pendência(s) histórica(s)</small>}</td><td data-label="Lucro do parceiro após ADS">{item.accountKind === 'partner' && item.marketing ? money(item.marketing.profitCents) : '—'}</td><td><span className={`payout-badge ${item.active ? 'paid' : 'cancelled'}`}>{item.active ? 'Ativo' : 'Revogado'}</span></td><td><div className="admin-row-actions"><button className="button secondary" type="button" disabled={busy || client.isDemo} onClick={() => openRateEditor(item)}>Alterar taxa</button><button className="button secondary" type="button" disabled={busy || client.isDemo} onClick={() => openRoutingEditor(item)}>Checkout e gateway</button>{checkoutLink && <button className="button secondary" type="button" onClick={() => void copyCheckoutLink(checkoutLink)}><Copy size={14} />Copiar link de checkout</button>}<button className="button secondary" onClick={() => { setPayoutAttendant(item.id); setTab('payouts'); }}>Ver faturamento e repasses</button><button className="button secondary" disabled={busy || client.isDemo || !item.active} onClick={() => { if (window.confirm(`Gerar novo token para ${item.name}? O link anterior deixará de funcionar. O histórico será preservado.`)) void action(async () => { const invite = await client.rotateToken(item.id); setShowLink(false); setInvitation(invite); }); }}>Novo token</button><button className="button secondary" disabled={busy || client.isDemo} onClick={() => { if (window.confirm(`${item.active ? 'Revogar' : 'Reativar'} o acesso de ${item.name}?`)) void action(() => client.setActive(item.id, !item.active), 'Acesso atualizado.'); }}>{item.active ? 'Revogar' : 'Reativar'}</button>{!item.active && <button className="button secondary delete-account" disabled={busy || client.isDemo || !item.canDelete} title={item.canDelete ? 'Excluir cadastro revogado sem histórico financeiro' : 'Cadastros com vendas, custos ou repasses têm seu histórico preservado'} onClick={() => { if (window.confirm(`Excluir permanentemente o cadastro revogado de ${item.name}? Esta ação remove o cadastro vazio e o link de acesso. O registro da exclusão permanece no histórico administrativo.`)) void action(async () => { await client.deleteAccount(item.id); if (payoutAttendant === item.id) setPayoutAttendant(''); if (costId === item.id) setCostId(''); }, 'Cadastro revogado excluído.'); }}>Excluir</button>}</div></td></tr>; })}</tbody></table></div> : <div className="empty"><Users size={30} /><h3>Nenhum atendente cadastrado</h3><p>Crie o primeiro atendente para gerar um token individual.</p></div>}</section>}
      {tab === 'referrals' && <AdminReferrals client={client} attendants={data.attendants} run={action} busy={busy} error={error} />}
      {tab === 'payouts' && <><AdminBalances attendants={data.attendants} selected={payoutAttendant} select={setPayoutAttendant} /><AdminManualPayout client={client} attendants={data.attendants} selected={payoutAttendant} run={action} busy={busy} serverError={error} /><section className="panel"><h2>Histórico de repasses</h2><p className="section-description">Confira o destino PIX, faça o pagamento pelo seu banco e depois registre a confirmação aqui.</p>{shownPayouts.length ? <div className="admin-payouts">{shownPayouts.map(item => <article className="admin-payout" key={item.id}><div><strong>{item.attendantName}</strong><span className={`payout-badge ${item.status}`}>{item.status === 'pending' ? 'Em análise' : item.status === 'paid' ? 'Pago' : 'Cancelado'}</span><h3>{item.status === 'cancelled' ? 'Pedido cancelado' : `${money(payoutExpectedNet(item, data.attendants.find(attendant => attendant.id === item.attendantId)?.accountKind))} ${item.status === 'paid' ? 'pagos' : 'previstos'} no PIX`}</h3><p>Valor do pedido: {money(item.amountCents)} · Taxa cobrada: {money(item.withdrawalFeeCents ?? 0)}</p>{item.status === 'pending' && (data.attendants.find(attendant => attendant.id === item.attendantId)?.accountKind === 'partner' ? <p>Este repasse de parceiro não cobra taxa de saque. O valor do pedido é enviado integralmente no PIX.</p> : <p>O gateway cobra {money(GATEWAY_WITHDRAWAL_FEE_CENTS)}. A metade do atendente é {money(ATTENDANT_WITHDRAWAL_FEE_CENTS)}; a Lucro Certo Pay paga a outra metade. A cobrança ocorre somente ao confirmar o pagamento.{item.amountCents <= ATTENDANT_WITHDRAWAL_FEE_CENTS && ' Este pedido não cobre a taxa. Cancele e solicite um valor maior.'}</p>)}<p>Taxa total do gateway registrada: {money(item.gatewayFeeCents ?? 0)} · Parte Lucro Certo Pay: {money((item.gatewayFeeCents ?? 0) - (item.withdrawalFeeCents ?? 0))}</p><p>{item.pixOwner}</p><p>{pixLabels[item.pixType as keyof typeof pixLabels]}: {item.pixKey}</p><small>{new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(item.requestedAt))}</small>{item.note && <p>{item.note}</p>}</div></article>)}</div> : <div className="empty"><Wallet size={30} /><h3>Nenhum repasse registrado</h3><p>{payoutAttendant ? 'Este atendente ainda não possui pagamentos registrados.' : 'Os pagamentos manuais da administração aparecerão aqui.'}</p></div>}</section></>}
      {tab === 'settings' && <section className="panel"><h2>Taxas dos checkouts</h2><p className="section-description">Custo do gateway pago pela Lucro Certo Pay nos parceiros: {partnerGatewayCostLabel()}. A taxa padrão do parceiro é de 12% + R$ 2,00 por venda; a diferença é o lucro Lucro Certo Pay nas taxas.</p><p className="section-description">Vendas confirmadas pela Beehive têm taxa de 15% + R$ 2,00 para parceiros e atendentes. As tarifas vigentes de 17% são preservadas. Os atendentes mantêm o rateio da taxa com a Lucro Certo Pay.</p><p className="section-description">Nas demais gateways, o padrão do parceiro é de 12% + R$ 2,00. As tarifas individuais seguem a data da venda. As taxas abaixo valem para os próximos lançamentos.</p>{client.isDemo ? <p className="section-description">As tarifas reais são configuradas no painel conectado à API.</p> : data.checkouts.filter(checkout => checkout.id !== 'partner' && !checkout.id.startsWith('exclusive_')).map(checkout => <CheckoutForm key={checkout.id} checkout={checkout} save={async (checkoutName, checkoutFee, checkoutFixedFee, checkoutMinimum, checkoutHigherTier) => { await action(() => client.setCheckout(checkout.id, checkoutName, checkoutFee, checkoutFixedFee, checkoutMinimum, checkoutHigherTier), 'Taxa do checkout atualizada.'); }} />)}</section>}
      {tab === 'costs' && <section className="panel"><h2>Custos de ADS por atendente e dia</h2><p className="section-description">Informe o total de custos desse dia. Salvar substitui os valores anteriores. A metade do atendente na taxa de saque é {money(ATTENDANT_WITHDRAWAL_FEE_CENTS)}, cobrada automaticamente ao registrar o repasse pago; não a lance novamente nos ajustes. Parceiros têm isenção de saque; seus ADS são apenas controle financeiro, sem desconto no repasse.</p>{data.attendants.find(item => item.id === costId)?.accountKind === 'partner' && <PartnerAdsNotice />}<form className="admin-form" onSubmit={event => { event.preventDefault(); void action(() => client.setCosts(costId, costDate, ads, fee), 'Custos diários salvos.'); }}><fieldset disabled={busy}><div className="form-grid"><label>Atendente<select aria-label="Atendente" required value={costId} onChange={event => setCostId(event.target.value)}><option value="">Selecione um atendente</option>{data.attendants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Data dos custos<input type="date" required value={costDate} max={businessToday()} onChange={event => setCostDate(event.target.value)} /></label><label>Custo ADS (R$)<input required inputMode="decimal" value={ads} disabled={!costReady} onChange={event => setAds(event.target.value)} /></label><label>Ajustes adicionais de taxas (R$)<input required inputMode="decimal" value={fee} disabled={!costReady} onChange={event => setFee(event.target.value)} /></label></div><button className="button primary" disabled={!costReady}>Salvar custos do dia</button></fieldset></form><div className="costs-history"><h3>Histórico de custos</h3>{data.costs.length ? <div className="table-scroll"><table><thead><tr><th>Data</th><th>Atendente</th><th>ADS</th><th>Ajustes</th><th>Ação</th></tr></thead><tbody>{data.costs.map(cost => <tr key={`${cost.attendantId}-${cost.date}`}><td>{new Intl.DateTimeFormat('pt-BR').format(new Date(cost.date + 'T12:00:00Z'))}</td><td>{cost.attendantName}</td><td>{money(cost.adsCents)}</td><td>{money(cost.withdrawalFeeCents)}</td><td><button className="button secondary" onClick={() => { setCostId(cost.attendantId); setCostDate(cost.date); setAds((cost.adsCents / 100).toFixed(2)); setFee((cost.withdrawalFeeCents / 100).toFixed(2)); }}>Editar custos</button></td></tr>)}</tbody></table></div> : <p className="section-description">Nenhum custo lançado.</p>}<p className="history-caption">Últimos 100 registros. Selecione atendente e data para consultar outros dias.</p></div></section>}
    </>}
    {error && !createOpen && <p className="admin-alert" role="alert">{error}</p>}{notice && <p className="admin-success" role="status"><Check size={15} />{notice}</p>}
  </main><footer className="portal-footer"><span><span className="footer-brand">Lucro Certo Pay BRASIL</span> · Administração</span><a href={back}>Portal do Atendente</a></footer>
    {routingAccount && client && <Modal title={`Checkout e gateway · ${routingAccount.name}`} close={() => { if (!busy) setRoutingAccount(null); }}>
      <p className="dialog-description">O checkout define o domínio do link. A gateway escolhida vale para novos Pix fora do horário exclusivo da Poseidon e tem prioridade sobre as faixas de valor. Durante o horário exclusivo, novos Pix são emitidos pela Poseidon. Pedidos já iniciados mantêm a gateway original.</p>
      <form className="admin-form" onSubmit={async event => { event.preventDefault(); if (await action(async () => { const saved = await client.setRouting(routingAccount.id, checkoutDomain, gatewayProvider); if (saved.checkoutDomain !== checkoutDomain || saved.gatewayProvider !== (gatewayProvider || null)) throw new ApiError('A API não confirmou a gateway selecionada. Atualize o painel e tente novamente.', 409); }, 'Checkout e gateway atualizados.')) setRoutingAccount(null); }}><fieldset disabled={busy}>
        <div className="form-grid">
          <label>Domínio do checkout<select required value={checkoutDomain} onChange={event => setCheckoutDomain(event.target.value as CheckoutDomain)}><option value="bravus">Pagamento Bravus</option><option value="biotwo">Bio Two Confecções</option><option value="raizbruta">Raiz Bruta</option><option value="atlas">Atlas Uniformes</option></select></label>
          <label>Gateway de pagamento<select value={gatewayProvider} onChange={event => setGatewayProvider(event.target.value as GatewayProviderId | '')}><option value="">Usar gateway global</option>{([['gestao', 'Gestão'], ['poseidon', 'Poseidon'], ['beehive', 'Beehive'], ['horizon', 'Horizon Pags']] as const).map(([id, label]) => <option key={id} value={id}>{label}{gatewayStatus(id)}</option>)}</select></label>
        </div>
        {checkoutDomain === 'atlas' && <p className="section-description">Atlas Uniformes: conecte atlasuniformes.online ao projeto do checkout na Vercel antes de enviar os links aos clientes.</p>}
        {checkoutDomain === 'biotwo' && <p className="section-description">O domínio Bio Two só estará acessível quando os registros DNS estiverem validados pela Vercel.</p>}
        <p className="section-description">{data?.gatewaySync?.state === 'synced' ? 'Status das gateways sincronizado com o painel de pagamento. ' : 'Status de sincronização das gateways indisponível. ' }A seleção por conta não altera credenciais nem regras do painel de gateways. Cartão de crédito continua dependendo do Beehive. Se a gateway selecionada não estiver configurada, nenhum pagamento será gerado por outra gateway; use “Usar gateway global” para permitir o roteamento padrão.</p>
        <p className="section-description">Pagamento confirmado pela Beehive usa 15% + R$ 2,00. Uma tarifa de 17% já vigente é preservada.</p>
        {error && <p className="admin-alert" role="alert">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button secondary" onClick={() => setRoutingAccount(null)}>Cancelar</button><button className="button primary">Salvar checkout e gateway</button></div>
      </fieldset></form>
    </Modal>}
    {rateAccount && client && <Modal title={`Alterar taxa · ${rateAccount.name}`} close={() => { if (!busy) setRateAccount(null); }}>
      <p className="dialog-description">A alteração vale para novas vendas a partir de hoje. Vendas já registradas mantêm seus valores e regras.</p>
      {rateAccount.teamRateMinimum && <p className="section-description">Taxa mínima da equipe: {new Intl.NumberFormat('pt-BR').format(rateAccount.teamRateMinimum.feeBps / 100)}% + {money(rateAccount.teamRateMinimum.fixedFeeCents)} por venda. O acréscimo gera margem para o parceiro.</p>}
      <form className="admin-form" onSubmit={async event => {
        event.preventDefault();
        const teamMinimum = rateAccount.teamRateMinimum;
        const fee = attendantFee.trim();
        const fixedFee = attendantFixedFee.trim();
        if (rateAccount.accountKind !== 'partner' && !teamMinimum && Boolean(fee) !== Boolean(fixedFee)) {
          setError('Preencha o percentual e a taxa fixa da venda juntos, ou deixe os dois em branco.');
          return;
        }
        const rate = rateAccount.accountKind === 'partner'
          ? { fee: partnerFee, fixedFee: partnerFixedFee }
          : { commission: rateCommission, ...(fee ? (teamMinimum ? { fee } : { fee, fixedFee }) : {}) };
        if (await action(() => client.setRate(rateAccount.id, rate), 'Taxa atualizada.')) setRateAccount(null);
      }}><fieldset disabled={busy}>
        {rateAccount.accountKind === 'partner' ? <div className="form-grid"><label>Taxa percentual (%)<input required inputMode="decimal" value={partnerFee} onChange={event => setPartnerFee(event.target.value)} /></label><label>Taxa fixa por venda (R$)<input required inputMode="decimal" value={partnerFixedFee} onChange={event => setPartnerFixedFee(event.target.value)} /></label></div> : <div className="form-grid"><label>Comissão do atendente (%)<input required inputMode="decimal" value={rateCommission} onChange={event => setRateCommission(event.target.value)} /></label><label>Taxa percentual da venda (%)<input inputMode="decimal" value={attendantFee} placeholder={rateAccount.teamRateMinimum ? 'Taxa vigente da equipe' : 'em branco = mantém a taxa do checkout'} onChange={event => setAttendantFee(event.target.value)} /></label><label>Taxa fixa por venda (R$)<input inputMode="decimal" value={attendantFixedFee} readOnly={!!rateAccount.teamRateMinimum} placeholder="em branco = mantém a taxa do checkout" onChange={event => setAttendantFixedFee(event.target.value)} /></label></div>}
        <p className="section-description">{rateAccount.accountKind === 'partner' ? `A nova tarifa entra em vigor em ${new Intl.DateTimeFormat('pt-BR').format(new Date(businessToday() + 'T12:00:00Z'))}.` : !rateAccount.teamRateMinimum && partnerTariffAt(rateAccount.partnerFeeRules).commissionAfterFees ? 'A comissão incide sobre o valor da venda após a taxa percentual e a taxa fixa. O ADS é descontado da comissão.' : 'A comissão é aplicada ao valor bruto de cada nova venda. A tarifa da venda, quando informada, substitui a taxa do checkout nas próximas vendas, preservando o histórico.'}</p>
        <div className="dialog-actions"><button type="button" className="button secondary" onClick={() => setRateAccount(null)}>Cancelar</button><button className="button primary">Salvar taxa</button></div>
      </fieldset></form>
    </Modal>}
    {createOpen && client && <Modal title={accountKind === 'partner' ? 'Novo parceiro' : 'Novo atendente'} close={() => { if (!busy) setCreateOpen(false); }}>
      <p className="dialog-description">Cadastre {accountKind === 'partner' ? 'o parceiro' : 'o atendente'} e defina seu token. Depois, entregue o link individual pronto.</p>
      <form className="admin-form" onSubmit={async event => { event.preventDefault(); await action(async () => { const invite = await client.createAttendant(name, accountKind === 'partner' ? '100' : commission, chosenToken, accountKind); setCreateOpen(false); setChosenToken(''); setShowLink(false); setInvitation(invite); }); }}><fieldset disabled={busy}>
        <label>Tipo de conta<select value={accountKind} onChange={event => setAccountKind(event.target.value as AccountKind)}><option value="attendant">Atendente</option><option value="partner">Parceiro</option></select></label>
        <label>{accountKind === 'partner' ? 'Nome do parceiro' : 'Nome do atendente'}<input required autoFocus maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
        {accountKind === 'partner' ? <p className="partner-terms">O parceiro recebe o valor da venda menos a taxa da gateway. A tarifa padrão é 15% + R$ 2,00 na Beehive e 12% + R$ 2,00 nas demais gateways. Exemplo com Beehive: venda de {money(10000)} − taxa de {money(1700)} = {money(8300)} para repasse ao parceiro, sem taxa de saque. ADS são apenas controle de lucro e ROI, sem reduzir esse repasse. Não há divisão de comissão com a Lucro Certo Pay.</p> : <><label>Comissão (%)<input required inputMode="decimal" value={commission} placeholder="50" onChange={event => setCommission(event.target.value)} /></label><p className="section-description">O percentual incide sobre o valor bruto; metade da taxa do gateway é descontada do atendente e a outra metade fica com a Lucro Certo Pay. Padrão: 50%.</p></>}
        <label>{accountKind === 'partner' ? 'Token do parceiro (opcional)' : 'Token do atendente (opcional)'}<input type="password" autoComplete="off" minLength={32} maxLength={160} pattern="[A-Za-z0-9_-]{32,160}" title="Use de 32 a 160 letras, números, hífen ou sublinhado." value={chosenToken} placeholder="Defina o token ou deixe em branco" onChange={event => setChosenToken(event.target.value)} /></label>
        <p className="section-description">Se deixar em branco, o sistema gera um token para você. {accountKind === 'partner' ? 'O parceiro' : 'O atendente'} recebe apenas o link de acesso.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button secondary" onClick={() => setCreateOpen(false)}>Cancelar</button><button className="button primary">{accountKind === 'partner' ? 'Criar parceiro e token' : 'Criar atendente e token'}</button></div>
      </fieldset></form>
    </Modal>}
    {invitation && <Modal title="Link individual criado" close={() => setInvitation(null)}><p className="dialog-description">Acesso de <strong>{invitation.name}</strong>. Copie agora e entregue apenas a {invitation.accountKind === 'partner' ? 'esse parceiro' : 'esse atendente'}. O link completo é mostrado somente nesta etapa.</p><label className="dialog-label" htmlFor="invitation-link">{invitation.accountKind === 'partner' ? 'Link privado do parceiro' : 'Link privado do atendente'}</label><input id="invitation-link" className="admin-invite" type={showLink ? 'text' : 'password'} readOnly autoComplete="off" value={invitationUrl(invitation.token, invitation.accountKind)} /><div className="dialog-actions"><button className="button secondary" onClick={() => setShowLink(!showLink)}>{showLink ? 'Ocultar link' : 'Mostrar link'}</button><button className="button primary" onClick={async () => { try { await navigator.clipboard.writeText(invitationUrl(invitation.token, invitation.accountKind)); setNotice('Link individual copiado.'); } catch { setShowLink(true); setError('Selecione e copie o link manualmente.'); } }}><Copy size={14} />Copiar link</button></div></Modal>}
  </div>;
}
