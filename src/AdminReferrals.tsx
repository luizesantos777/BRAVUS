import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, LoaderCircle, RefreshCw, UserPlus, Wallet, X } from 'lucide-react';
import type { AdminClient } from './admin-client.ts';
import { ApiError } from './client.ts';
import { amountToCents, businessToday, money } from './domain.ts';
import type { AdminAttendant } from './domain.ts';
import { checkoutOrigins } from './checkout-link.ts';
import { referralApplicationStateLabel, referralInviteStateLabel, referralPayoutStateLabel, referralRuleLabel } from './referral-domain.ts';
import type { ReferralAdminView, ReferralApproval, ReferralCalculationBase, ReferralPayoutView } from './referral-domain.ts';
import { useVisibleRefresh } from './useVisibleRefresh.ts';

const dateLabel = (value: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
const calculationBaseLabels = { paid: 'Valor pago menos estornos', after_checkout_fee: 'Valor após tarifa do checkout e estornos' };
const referralCheckouts = [
  [checkoutOrigins.bravus, 'BRAVUS'], [checkoutOrigins.biotwo, 'Bio Camisas'],
  [checkoutOrigins.raizbruta, 'Raiz Bruta'], [checkoutOrigins.atlas, 'Atlas Uniformes'],
];

/** Admin → Indicações: fila de cadastros, aprovação, grade pesquisável, convites e piloto (escopo §3.5). */
export default function AdminReferrals({ client, attendants, run, busy, error }: { client: AdminClient; attendants: AdminAttendant[]; run: (work: () => Promise<unknown>, success: string) => Promise<boolean>; busy: boolean; error: string }) {
  const [data, setData] = useState<ReferralAdminView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [pilotEnabled, setPilotEnabled] = useState(false);
  const [pilotAccounts, setPilotAccounts] = useState<Record<string, { enabled: boolean; validFrom: string; validTo: string }>>({});
  const [slotsInput, setSlotsInput] = useState('');
  const [approval, setApproval] = useState<ReferralApproval | null>(null);
  const [rejectId, setRejectId] = useState(''), [reason, setReason] = useState('');
  const [rateInput, setRateInput] = useState(''), [validFromInput, setValidFromInput] = useState('');
  const [calculationBase, setCalculationBase] = useState<ReferralCalculationBase>('paid');
  const [eligibleCheckouts, setEligibleCheckouts] = useState<string[]>([]);
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [retentionInput, setRetentionInput] = useState(''), [pausedInput, setPausedInput] = useState(false);
  const [minimumInput, setMinimumInput] = useState(''), [payoutPeriodInput, setPayoutPeriodInput] = useState('');
  const [capInput, setCapInput] = useState(''), [periodInput, setPeriodInput] = useState(''), [fundedInput, setFundedInput] = useState('');
  const [reserveAmounts, setReserveAmounts] = useState<Record<string, string>>({});
  const [confirmTarget, setConfirmTarget] = useState<ReferralPayoutView | null>(null), [confirmRef, setConfirmRef] = useState(''), [confirmReceipt, setConfirmReceipt] = useState('');
  const [confirmResponsible, setConfirmResponsible] = useState(''), [confirmDestination, setConfirmDestination] = useState(''), [confirmBatch, setConfirmBatch] = useState('');
  const request = useRef({ version: 0, loading: false, query: '' });

  const load = useCallback(async (query?: string, refreshOnly = false) => {
    const current = request.current;
    if (refreshOnly && current.loading) return;
    if (query !== undefined) current.query = query;
    const version = ++current.version;
    current.loading = true;
    try {
      const view = await client.referrals(current.query);
      if (version !== current.version) return;
      setData(view); setLoadError('');
      if (refreshOnly) return;
      const currentRule = view.ruleState.rules.find(rule => rule.validFrom <= businessToday());
      setCalculationBase(currentRule?.calculationBase ?? 'paid');
      setEligibleCheckouts(currentRule?.checkoutOrigins ?? []);
      setPilotEnabled(view.pilot.enabled);
      setPilotAccounts(Object.fromEntries(view.pilot.accounts.map(item => [item.accountId, { enabled: item.enabled, validFrom: item.validFrom ?? '', validTo: item.validTo ?? '' }])));
      setSlotsInput(view.pilot.slotsPerReferrer > 0 ? String(view.pilot.slotsPerReferrer) : '');
      setRetentionInput(String(view.settings.retentionDays)); setPausedInput(view.settings.paused);
      setMinimumInput(view.settings.minimumCents > 0 ? (view.settings.minimumCents / 100).toFixed(2).replace('.', ',') : '');
      setCapInput(view.costCap.capCents > 0 ? (view.costCap.capCents / 100).toFixed(2).replace('.', ',') : ''); setPeriodInput(String(view.costCap.periodDays)); setFundedInput(view.costCap.fundedBy);
      setPayoutPeriodInput(String(view.settings.periodDays));
    } catch (cause) {
      if (version === current.version) setLoadError(cause instanceof ApiError ? cause.message : 'Não foi possível carregar as indicações.');
    } finally {
      if (version === current.version) current.loading = false;
    }
  }, [client]);
  useEffect(() => {
    const current = request.current;
    void load();
    return () => { ++current.version; current.loading = false; };
  }, [load]);
  useVisibleRefresh(async () => {
    if (!busy) await load(undefined, true);
  }, data !== null && !client.isDemo);

  const pending = (data?.applications ?? []).filter(item => item.state === 'pending');
  const decided = (data?.applications ?? []).filter(item => item.state !== 'pending');
  const activeInvites = (data?.invites ?? []).filter(item => item.state === 'active');
  const pastInvites = (data?.invites ?? []).filter(item => item.state !== 'active');

  async function savePilot() {
    await run(async () => {
      await client.setReferralPilot({ enabled: pilotEnabled, accounts: Object.entries(pilotAccounts).map(([accountId, item]) => ({ accountId, enabled: item.enabled, ...(item.validFrom ? { validFrom: item.validFrom } : {}), ...(item.validTo ? { validTo: item.validTo } : {}) })), slotsPerReferrer: slotsInput.trim() === '' ? 0 : Number(slotsInput) });
      await load();
    }, 'Piloto de indicação atualizado.');
  }
  async function approve(id: string) {
    await run(async () => {
      const result = await client.approveReferral(id, { accountKind: kinds[id] === 'partner' ? 'partner' : 'attendant' });
      setApproval(result);
      await load();
    }, 'Indicação aprovada. Entregue o link de acesso criado.');
  }
  async function reject(id: string) {
    await run(async () => { await client.rejectReferral(id, reason); setRejectId(''); setReason(''); await load(); }, 'Solicitação recusada.');
  }
  async function savePayoutSettings() {
    await run(async () => { const minimum = minimumInput.trim(); await client.setReferralPayoutSettings({ retentionDays: retentionInput.trim() === '' ? 0 : Number(retentionInput), paused: pausedInput, minimumCents: minimum ? amountToCents(minimum) : 0, periodDays: payoutPeriodInput.trim() === '' ? 0 : Number(payoutPeriodInput) }); await load(); }, 'Configuração de repasse atualizada.');
  }
  async function saveCostCap() {
    const cap = capInput.trim();
    await run(async () => {
      await client.setReferralCostCap({ capCents: cap ? amountToCents(cap) : 0, periodDays: periodInput.trim() === '' ? 30 : Number(periodInput), fundedBy: fundedInput.trim() });
      await load();
    }, 'Teto de custo do incentivo atualizado.');
  }
  async function reservePayout(beneficiaryId: string) {
    const amount = (reserveAmounts[beneficiaryId] ?? '').trim(); if (!amount) return;
    await run(async () => {
      await client.reserveReferralPayout(beneficiaryId, amount, `rsv-${beneficiaryId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8)}-${Date.now().toString(36)}`);
      setReserveAmounts(current => ({ ...current, [beneficiaryId]: '' })); await load();
    }, 'Reserva de repasse criada. Confirme com referência externa e comprovante.');
  }
  async function confirmPayout() {
    if (!confirmTarget) return;
    await run(async () => { await client.confirmReferralPayout(confirmTarget.id, confirmRef.trim(), confirmReceipt.trim(), { responsible: confirmResponsible.trim(), destination: confirmDestination.trim(), batchId: confirmBatch.trim() }); setConfirmTarget(null); setConfirmRef(''); setConfirmReceipt(''); setConfirmResponsible(''); setConfirmDestination(''); setConfirmBatch(''); await load(); }, 'Repasse confirmado. Saldo registrado como pago.');
  }
  async function cancelPayout(id: string) {
    await run(async () => { await client.cancelReferralPayout(id); await load(); }, 'Reserva cancelada. Saldo liberado.');
  }

  return <>
    <section className="panel">
      <div className="section-title referral-admin-title"><h1>Comissão por indicação</h1>
        <button className="button secondary refresh-button" disabled={busy} onClick={() => void load()}><RefreshCw size={14} />Atualizar</button>
      </div>
      {loadError && <p className="admin-alert" role="alert">{loadError}</p>}
      {data && (data.ruleState.currentRateBps == null
        ? <p className="section-description">Defina quanto a pessoa ganha pelas vendas dos seus indicados.</p>
        : <p className="admin-current-rate"><strong>{referralRuleLabel(data.ruleState.currentRateBps)}</strong> sobre as vendas elegíveis dos indicados.</p>)}
      {data && (!data.pilot.enabled || data.settings.paused) && <p className="section-description">Novos convites estão desativados. Confira as configurações do programa e de repasse.</p>}
      {data && <form className="admin-form referral-rate-form" onSubmit={event => { event.preventDefault(); void run(async () => { await client.publishReferralRule({ rate: rateInput, ...(validFromInput ? { validFrom: validFromInput } : {}), calculationBase, checkoutOrigins: eligibleCheckouts }); setRateInput(''); setValidFromInput(''); await load(); }, 'Percentual de indicação salvo.'); }}>
        <label>Percentual (%)<input aria-label="Percentual da taxa de indicação" inputMode="decimal" value={rateInput} onChange={event => setRateInput(event.target.value)} placeholder="Ex.: 5" required /></label>
        <button className="button primary" disabled={busy || !rateInput.trim()}>Salvar percentual</button>
        <details className="referral-details"><summary>Opções da comissão</summary>
        <div className="admin-form">
        <label>Vigência a partir de<input aria-label="Vigência da taxa de indicação" type="date" value={validFromInput} onChange={event => setValidFromInput(event.target.value)} /></label>
        <label>Base de cálculo<select value={calculationBase} onChange={event => setCalculationBase(event.target.value as ReferralCalculationBase)}>
          <option value="paid">{calculationBaseLabels.paid}</option>
          <option value="after_checkout_fee">{calculationBaseLabels.after_checkout_fee}</option>
        </select></label>
        <fieldset><legend>Checkouts elegíveis</legend><p className="section-description">Sem seleção, a regra aceita todos os checkouts integrados.</p>
          {referralCheckouts.map(([origin, label]) => <label key={origin}><input type="checkbox" checked={eligibleCheckouts.includes(origin)} onChange={event => setEligibleCheckouts(current => event.target.checked ? [...current, origin] : current.filter(value => value !== origin))} /> {label}</label>)}
        </fieldset>
        </div>
        </details>
      </form>}
      {data?.ruleState.rules.length ? <details className="referral-details"><summary>Histórico de percentuais</summary><div className="table-scroll"><table><thead><tr><th>Versão</th><th>Taxa</th><th>Base</th><th>Checkouts</th><th>Vigência desde</th><th>Publicada por</th><th>Registrada em</th></tr></thead><tbody>
        {data.ruleState.rules.map((rule, index) => <tr key={rule.id}><td>v{data.ruleState.rules.length - index}</td><td>{referralRuleLabel(rule.rateBps)}</td><td>{calculationBaseLabels[rule.calculationBase]}</td><td>{rule.checkoutOrigins.length > 0 ? referralCheckouts.filter(([origin]) => rule.checkoutOrigins.includes(origin)).map(([, label]) => label).join(', ') : 'Todos'}</td><td>{rule.validFrom.split('-').reverse().join('/')}</td><td>{rule.actorName}</td><td>{dateLabel(rule.createdAt)}</td></tr>)}
      </tbody></table></div></details> : null}
    </section>
    {!data && !loadError && <p className="section-description" role="status">Carregando indicações…</p>}
    {data && <>
    <section className="panel">
      <h2>Fila de cadastros</h2>
      {pending.length ? <div className="table-scroll"><table><thead><tr><th>Candidato</th><th>Contato</th><th>Indicador</th><th>Enviada</th><th>Tipo de conta</th><th>Ações</th></tr></thead><tbody>
        {pending.map(item => <tr key={item.id}><td><strong>{item.candidateName}</strong></td><td>{item.contact}</td><td>{item.referrerName}</td><td>{dateLabel(item.submittedAt)}</td>
          <td><select aria-label={`Tipo de conta de ${item.candidateName}`} value={kinds[item.id] ?? 'attendant'} onChange={event => setKinds(current => ({ ...current, [item.id]: event.target.value }))}><option value="attendant">Atendente</option><option value="partner">Parceiro</option></select></td>
          <td><div className="admin-row-actions"><button className="button primary" disabled={busy} onClick={() => void approve(item.id)}><UserPlus size={14} />Aprovar</button>
            {rejectId === item.id ? <form onSubmit={event => { event.preventDefault(); void reject(item.id); }}><input aria-label="Motivo da recusa" required value={reason} onChange={event => setReason(event.target.value)} placeholder="Motivo" /><button className="button secondary" disabled={busy}>Recusar</button></form>
              : <button className="button secondary" disabled={busy} onClick={() => { setRejectId(item.id); setReason(''); }}><X size={14} />Recusar</button>}</div></td></tr>)}
      </tbody></table></div> : <p className="section-description">Os cadastros enviados pelo link de convite aparecerão aqui para aprovação.</p>}
      {decided.length > 0 && <details className="referral-details"><summary>Histórico de decisões ({decided.length})</summary><div className="table-scroll"><table><thead><tr><th>Candidato</th><th>Indicador</th><th>Estado</th><th>Decidida</th><th>Motivo</th></tr></thead><tbody>
        {decided.map(item => <tr key={item.id}><td>{item.candidateName}</td><td>{item.referrerName}</td><td>{referralApplicationStateLabel(item.state)}</td><td>{item.decidedAt ? dateLabel(item.decidedAt) : '—'}</td><td>{item.reason || '—'}</td></tr>)}
      </tbody></table></div></details>}
    </section>
    {approval && <section className="panel" role="status"><h2>Conta criada</h2>
      <p><strong>{approval.accountName}</strong> {approval.duplicate ? 'já tem uma conta vinculada.' : 'já pode receber o link de acesso.'}</p>
      {approval.token ? <><label className="dialog-label" htmlFor="referral-token">Link privado de acesso</label><input id="referral-token" className="admin-invite" readOnly value={`${window.location.origin}/#/atendente/${approval.token}`} /><div className="dialog-actions"><button className="button secondary" onClick={() => { void navigator.clipboard.writeText(`${window.location.origin}/#/atendente/${approval.token}`).catch(() => undefined); }}><Copy size={14} />Copiar link</button><button className="button primary" onClick={() => setApproval(null)}>Fechar</button></div></>
        : <p className="section-description">O token foi entregue na primeira aprovação. Use a renovação de token para recuperar o acesso.</p>}</section>}
    <section className="panel" aria-labelledby="active-referral-invites">
      <h2 id="active-referral-invites">Convites aguardando cadastro</h2>
      {activeInvites.length > 0 ? <div className="table-scroll referral-people"><table><thead><tr><th>Quem indicou</th><th>Criado em</th><th>Vence em</th></tr></thead><tbody>
        {activeInvites.map(invite => <tr key={invite.id}><td><strong>{invite.referrerName}</strong></td><td>{dateLabel(invite.createdAt)}</td><td>{dateLabel(invite.expiresAt)}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum convite aguardando cadastro.</p>}
      {pastInvites.length > 0 && <details className="referral-details"><summary>Histórico de convites ({pastInvites.length})</summary>
        <div className="table-scroll"><table><thead><tr><th>Indicador</th><th>Criado</th><th>Validade</th><th>Situação</th><th>Candidato</th></tr></thead><tbody>
          {pastInvites.map(invite => <tr key={invite.id}><td>{invite.referrerName}</td><td>{dateLabel(invite.createdAt)}</td><td>{dateLabel(invite.expiresAt)}</td><td>{invite.applicationState ? referralApplicationStateLabel(invite.applicationState) : referralInviteStateLabel(invite.state)}</td><td>{invite.candidateName ?? '—'}</td></tr>)}
        </tbody></table></div>
      </details>}
    </section>
    <section className="panel">
      <h2>Repasse de indicação</h2>
      <details className="referral-details"><summary>Configurações de repasse</summary>
      <div className="admin-form">
        <label>Prazo de retenção (dias)<input aria-label="Prazo de retenção em dias" inputMode="numeric" value={retentionInput} onChange={event => setRetentionInput(event.target.value.replace(/[^0-9]/g, ''))} placeholder="0" /></label>
        <label>Valor mínimo de repasse (R$)<input aria-label="Valor mínimo de repasse" inputMode="decimal" value={minimumInput} onChange={event => setMinimumInput(event.target.value.replace(/[^0-9.,]/g, ''))} placeholder="0 = sem mínimo" /></label>
        <label>Periodicidade de repasse (dias)<input aria-label="Periodicidade de repasse em dias" inputMode="numeric" value={payoutPeriodInput} onChange={event => setPayoutPeriodInput(event.target.value.replace(/[^0-9]/g, ''))} placeholder="0 = manual" /></label>
        <label><input type="checkbox" checked={pausedInput} disabled={busy} onChange={event => setPausedInput(event.target.checked)} /> Pausar entradas e novos créditos</label>
        <button className="button secondary" disabled={busy} onClick={() => void savePayoutSettings()}>Salvar configuração</button>
      </div>
      </details>
      {data?.beneficiaryBalances.length ? <>
        <h3>Saldo dos indicadores</h3>
        <div className="table-scroll"><table><thead><tr><th>Indicador</th><th>Retenção</th><th>Disponível</th><th>Reservado</th><th>Pago</th><th>A compensar</th><th>Reservar repasse</th></tr></thead><tbody>
          {data.beneficiaryBalances.map(item => <tr key={item.beneficiaryId}><td><strong>{item.beneficiaryName}</strong></td>
            <td className="money-cell">{money(item.balances.retainedCents)}</td>
            <td className="money-cell">{money(item.balances.availableCents)}</td>
            <td className="money-cell">{money(item.balances.reservedCents)}</td>
            <td className="money-cell">{money(item.balances.paidCents)}</td>
            <td className={item.balances.compensateCents > 0 ? 'money-cell negative' : 'money-cell'}>{money(item.balances.compensateCents)}</td>
            <td>{item.balances.availableCents > 0 ? <div className="admin-row-actions"><input aria-label={`Valor da reserva para ${item.beneficiaryName}`} inputMode="decimal" value={reserveAmounts[item.beneficiaryId] ?? ''} onChange={event => setReserveAmounts(current => ({ ...current, [item.beneficiaryId]: event.target.value }))} placeholder="Ex.: 20,00" /><button className="button primary" disabled={busy || !(reserveAmounts[item.beneficiaryId] ?? '').trim()} onClick={() => void reservePayout(item.beneficiaryId)}>Reservar</button></div> : <span className="section-description">Sem saldo disponível.</span>}</td></tr>)}
        </tbody></table></div>
      </> : <p className="section-description">Nenhum indicador com créditos de indicação ainda.</p>}
      <h3>Repasses de indicação</h3>
      {data?.payouts.length ? <div className="admin-row-actions"><button className="button secondary" disabled={busy} onClick={() => { void client.downloadReferralPayouts().catch(() => undefined); }}>Exportar CSV</button></div> : null}
      {data?.payouts.length ? <div className="table-scroll"><table><thead><tr><th>Indicador</th><th>Valor</th><th>Estado</th><th>Referência externa</th><th>Comprovante</th><th>Responsável</th><th>Destino</th><th>Lote</th><th>Reservado em</th><th>Confirmado em</th><th>Ações</th></tr></thead><tbody>
        {data.payouts.map(payout => <tr key={payout.id}><td><strong>{payout.beneficiaryName}</strong></td><td className="money-cell">{money(payout.amountCents)}</td>
          <td><span className={`sale-status ${payout.state === 'confirmed' ? 'approved' : payout.state === 'cancelled' ? 'rejected' : 'pending'}`}>{referralPayoutStateLabel(payout.state)}</span></td>
          <td>{payout.externalReference ?? '—'}</td><td>{payout.receiptNote || '—'}</td><td>{payout.responsible || '—'}</td><td>{payout.destination || '—'}</td><td>{payout.batchId || '—'}</td><td>{dateLabel(payout.reservedAt)}</td><td>{payout.confirmedAt ? dateLabel(payout.confirmedAt) : '—'}</td>
          <td>{payout.state === 'reserved' || payout.state === 'review' ? <div className="admin-row-actions"><button className="button primary" disabled={busy} onClick={() => { setConfirmTarget(payout); setConfirmRef(''); setConfirmReceipt(''); setConfirmResponsible(''); setConfirmDestination(''); setConfirmBatch(''); }}>Confirmar</button><button className="button secondary" disabled={busy} onClick={() => void cancelPayout(payout.id)}>Cancelar</button></div> : '—'}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum repasse registrado. Reserve o saldo de um indicador para começar.</p>}
      <details className="referral-details"><summary>Ver conciliação por lote</summary>
      <h3>Conciliação por lote</h3>
      {data?.reconciliation.length ? <div className="table-scroll"><table><thead><tr><th>Lote</th><th>Repasses</th><th>Pago</th><th>Primeira confirmação</th><th>Última confirmação</th></tr></thead><tbody>
        {data.reconciliation.map(row => <tr key={row.batch}><td><strong>{row.batch}</strong></td><td>{row.payoutCount}</td><td className="money-cell">{money(row.paidCents)}</td><td>{row.firstConfirmedAt ? dateLabel(row.firstConfirmedAt) : '—'}</td><td>{row.lastConfirmedAt ? dateLabel(row.lastConfirmedAt) : '—'}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum repasse confirmado.</p>}
      </details>
      {confirmTarget && <section className="checkout-card" role="status" aria-labelledby="confirm-payout-title">
        <div className="checkout-heading"><Wallet size={17} /><div><h3 id="confirm-payout-title">Confirmar repasse — {confirmTarget.beneficiaryName}</h3><p>Valor {money(confirmTarget.amountCents)}. Informe a referência externa única e o comprovante do pagamento.</p></div></div>
        <div className="admin-form">
          <label>Referência externa<input aria-label="Referência externa do repasse" value={confirmRef} onChange={event => setConfirmRef(event.target.value)} placeholder="Ex.: EXT-0001" required /></label>
          <label>Comprovante<input aria-label="Comprovante do repasse" value={confirmReceipt} onChange={event => setConfirmReceipt(event.target.value)} placeholder="Ex.: PIX fictício R$ 20,00" /></label>
          <label>Responsável<input aria-label="Responsável pelo repasse" value={confirmResponsible} onChange={event => setConfirmResponsible(event.target.value)} placeholder="Ex.: Financeiro BRAVUS" /></label>
          <label>Destino<input aria-label="Destino do repasse" value={confirmDestination} onChange={event => setConfirmDestination(event.target.value)} placeholder="Ex.: PIX conta BRAVUS" /></label>
          <label>Lote<input aria-label="Lote do repasse" value={confirmBatch} onChange={event => setConfirmBatch(event.target.value)} placeholder="Ex.: 2026-12" /></label>
          <div className="dialog-actions"><button className="button secondary" disabled={busy} onClick={() => setConfirmTarget(null)}>Fechar</button><button className="button primary" disabled={busy || !confirmRef.trim()} onClick={() => void confirmPayout()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}Confirmar repasse</button></div>
        </div>
      </section>}
    </section>
    <section className="panel">
      <h2>Grade de indicações</h2>
      <form className="admin-form" onSubmit={event => { event.preventDefault(); void load(search ? 'q=' + encodeURIComponent(search) : ''); }}><label>Pesquisar<input aria-label="Pesquisar na grade" value={search} onChange={event => setSearch(event.target.value)} placeholder="Nome do indicador ou do indicado" /></label><button className="button secondary" disabled={busy}>Pesquisar</button></form>
      {data?.grid.length ? <div className="table-scroll"><table><thead><tr><th>Indicador</th><th>Indicado</th><th>Situação</th><th>Vínculo ativo desde</th></tr></thead><tbody>
        {data.grid.map(item => <tr key={item.inviteeId}><td><strong>{item.referrerName}</strong></td><td>{item.inviteeName}</td><td><span className={`payout-badge ${item.inviteeActive ? 'paid' : 'cancelled'}`}>{item.inviteeActive ? 'Ativo' : 'Revogado'}</span></td><td>{dateLabel(item.activatedAt)}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum vínculo na grade{search ? ' para esta pesquisa.' : '.'}</p>}
    </section>
    <details className="panel referral-details"><summary>Configurações do programa</summary>
      <h2>Piloto de indicação</h2>
      <p className="section-description">Escolha quem pode indicar. As datas são opcionais e o limite conta apenas cadastros aprovados.</p>
      <label><input type="checkbox" checked={pilotEnabled} disabled={busy} onChange={event => setPilotEnabled(event.target.checked)} /> Permitir novos convites</label>
      <label>Limite de vagas por indicador (0 = ilimitado)<input aria-label="Limite de vagas por indicador" inputMode="numeric" value={slotsInput} onChange={event => setSlotsInput(event.target.value.replace(/[^0-9]/g, ''))} placeholder="0" /></label>
      <div className="table-scroll"><table><thead><tr><th>Conta</th><th>No piloto</th><th>Início da janela</th><th>Fim da janela</th></tr></thead><tbody>
        {attendants.map(item => <tr key={item.id}><td><strong>{item.name}</strong></td>
          <td><input type="checkbox" aria-label={`${item.name} no piloto`} checked={pilotAccounts[item.id]?.enabled ?? false} disabled={busy} onChange={event => setPilotAccounts(current => ({ ...current, [item.id]: { enabled: event.target.checked, validFrom: current[item.id]?.validFrom ?? '', validTo: current[item.id]?.validTo ?? '' } }))} /></td>
          <td><input aria-label={`Início da janela de ${item.name}`} type="date" value={pilotAccounts[item.id]?.validFrom ?? ''} disabled={busy} onChange={event => setPilotAccounts(current => ({ ...current, [item.id]: { enabled: current[item.id]?.enabled ?? false, validFrom: event.target.value, validTo: current[item.id]?.validTo ?? '' } }))} /></td>
          <td><input aria-label={`Fim da janela de ${item.name}`} type="date" value={pilotAccounts[item.id]?.validTo ?? ''} disabled={busy} onChange={event => setPilotAccounts(current => ({ ...current, [item.id]: { enabled: current[item.id]?.enabled ?? false, validFrom: current[item.id]?.validFrom ?? '', validTo: event.target.value } }))} /></td></tr>)}
      </tbody></table></div>
      <button className="button primary" disabled={busy} onClick={() => void savePilot()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}Salvar piloto</button>
      <h2>Teto de custo do incentivo</h2>
      <p className="section-description">Financiamento do incentivo: <strong>{data?.costCap.fundedBy ?? '—'}</strong>. Créditos lançados no período que ultrapassam o teto entram em revisão com o motivo registrado no extrato. Teto 0 = sem limite.</p>
      <div className="admin-form">
        <label>Teto por período (R$)<input aria-label="Teto de custo por período" inputMode="decimal" value={capInput} onChange={event => setCapInput(event.target.value.replace(/[^0-9.,]/g, ''))} placeholder="0 = sem teto" /></label>
        <label>Período do teto (dias)<input aria-label="Período do teto de custo em dias" inputMode="numeric" value={periodInput} onChange={event => setPeriodInput(event.target.value.replace(/[^0-9]/g, ''))} placeholder="30" /></label>
        <label>Quem financia o incentivo<input aria-label="Financiador do incentivo" value={fundedInput} onChange={event => setFundedInput(event.target.value)} placeholder="Ex.: BRAVUS — margem do produto" /></label>
        <button className="button secondary" disabled={busy} onClick={() => void saveCostCap()}>Salvar teto de custo</button>
      </div>
    </details>
    </>}
    {error && <p className="admin-alert" role="alert">{error}</p>}
  </>;
}
