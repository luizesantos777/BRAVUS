import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Banknote, Copy, Info, Link2, Plus, RefreshCw, UserPlus, Wallet } from 'lucide-react';
import type { PortalClient } from './client.ts';
import { money } from './domain.ts';
import type { ReferralEarningView, ReferralInviteCreated, ReferralMyView } from './referral-domain.ts';
import { referralInviteLink, referralInviteStateLabel, referralPayoutStateLabel, referralRuleLabel } from './referral-domain.ts';

type Notice = { text: string; error?: boolean };

function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
}

function earningKindLabel(kind: ReferralEarningView['kind']): string {
  return kind === 'credit' ? 'Crédito' : kind === 'refund' ? 'Ajuste de estorno' : 'Reversão (cancelamento)';
}

/** Tela do participante (escopo §3.1): convites próprios, cópia, revogação e indicados diretos. */
export default function MinhasIndicacoes({ client, notify }: { client: PortalClient; notify: (notice: Notice) => void }) {
  const [view, setView] = useState<ReferralMyView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ReferralInviteCreated | null>(null);
  const mounted = useRef(true);
  // StrictMode (dev) mounts, unmounts and remounts the component: re-arm the
  // ref on every mount so the async guards below never discard a response.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { const value = await client.referralsMe(); if (mounted.current) setView(value); }
    catch (cause) { if (mounted.current) setError((cause as Error).message); }
    finally { if (mounted.current) setLoading(false); }
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  async function createInvite() {
    setBusy(true);
    try { const invite = await client.createReferralInvite(); setCreated(invite); await load(); notify({ text: 'Convite criado. Copie o link e envie ao indicado.' }); }
    catch (cause) { notify({ text: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true);
    try { await client.revokeReferralInvite(id); setCreated(null); await load(); notify({ text: 'Convite revogado.' }); }
    catch (cause) { notify({ text: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  async function copy(link: string) {
    try { await navigator.clipboard.writeText(link); notify({ text: 'Link do convite copiado!' }); }
    catch { notify({ text: 'Não foi possível copiar neste navegador.', error: true }); }
  }
  const createdLink = created ? referralInviteLink(created.token) : '';
  return <section className="panel">
    <div className="section-title"><UserPlus size={17} /><h2>MINHAS INDICAÇÕES</h2>
      <button className="icon-button refresh-button" aria-label="Atualizar indicações" disabled={loading} onClick={() => void load()}><RefreshCw size={14} className={loading ? 'spin' : ''} /></button>
    </div>
    <p className="section-description">Convide uma pessoa para vender na BRAVUS. Cada convite é de uso único e vence em 7 dias; após a aprovação da administração, o indicado fica vinculado a você na grade.</p>
    {error && <div className="form-error" role="alert"><AlertCircle size={14} />{error}</div>}
    {view && !view.pilotEnabled && <div className="pending-sales-notice" role="status"><Info size={15} /><span>O piloto de indicação está desligado. A administração precisa habilitar esta conta para criar convites.</span></div>}
    <div className="sales-actions"><button type="button" className="button primary" disabled={busy || !view?.pilotEnabled} onClick={() => void createInvite()}><Plus size={15} />Criar convite</button></div>
    {created && <section className="checkout-card" aria-labelledby="referral-link-title">
      <div className="checkout-heading"><Link2 size={17} /><div><h3 id="referral-link-title">Link do convite</h3><p>Exibido uma única vez. Copie e envie ao indicado — o link não será mostrado novamente.</p></div></div>
      <div className="checkout-controls"><label className="sr-only" htmlFor="referral-link">Link do convite de indicação</label><input id="referral-link" readOnly value={createdLink} spellCheck={false} onFocus={event => event.currentTarget.select()} /><button type="button" className="button secondary" onClick={() => void copy(createdLink)}><Copy size={14} />Copiar link</button></div>
      <small className="checkout-limit">Vence em {formatDateTime(created.expiresAt)}.</small>
    </section>}
    {view && <>
      <h3 className="referral-heading">Convites ({view.invites.length})</h3>
      {view.invites.length ? <div className="table-scroll"><table><thead><tr><th>Criado em</th><th>Vence em</th><th>Estado</th><th>Candidato</th><th>Ação</th></tr></thead><tbody>
        {view.invites.map(invite => <tr key={invite.id}><td>{formatDateTime(invite.createdAt)}</td><td>{formatDateTime(invite.expiresAt)}</td><td><span className={`sale-status ${invite.state === 'active' || invite.state === 'used' ? 'approved' : 'rejected'}`}>{referralInviteStateLabel(invite.state)}</span></td><td>{invite.candidateName ?? '—'}</td><td>{invite.state === 'active' ? <button type="button" className="button secondary" disabled={busy} onClick={() => void revoke(invite.id)}>Revogar</button> : '—'}</td></tr>)}
      </tbody></table></div> : <div className="empty"><Link2 size={24} /><h3>Nenhum convite</h3><p>Crie um convite para começar a indicar.</p></div>}
      <h3 className="referral-heading">Meus indicados diretos ({view.referrals.length})</h3>
      {view.referrals.length ? <div className="table-scroll"><table><thead><tr><th>Indicado</th><th>Situação</th><th>Vínculo desde</th></tr></thead><tbody>
        {view.referrals.map(row => <tr key={row.inviteeId}><td>{row.inviteeName}</td><td><span className={`sale-status ${row.inviteeActive ? 'approved' : 'rejected'}`}>{row.inviteeActive ? 'Ativo' : 'Inativo'}</span></td><td>{formatDateTime(row.activatedAt)}</td></tr>)}
      </tbody></table></div> : <div className="empty"><UserPlus size={24} /><h3>Nenhum indicado direto</h3><p>Os indicados aprovados pela administração aparecerão aqui.</p></div>}
      <h3 className="referral-heading">Saldos de indicação</h3>
      <p className="section-description">Financiamento do incentivo: {view.costFundedBy}.</p>
      <div className="referral-balances">
        <div className="referral-balance-card"><span>Em retenção</span><strong>{money(view.balances.retainedCents)}</strong></div>
        <div className="referral-balance-card"><span>Disponível</span><strong>{money(view.balances.availableCents)}</strong></div>
        <div className="referral-balance-card"><span>Reservado</span><strong>{money(view.balances.reservedCents)}</strong></div>
        <div className="referral-balance-card"><span>Pago</span><strong>{money(view.balances.paidCents)}</strong></div>
        <div className="referral-balance-card"><span>A compensar</span><strong className={view.balances.compensateCents > 0 ? 'negative' : ''}>{money(view.balances.compensateCents)}</strong></div>
      </div>
      <p className="section-description">Total creditado líquido: {money(view.balances.netCreditedCents)}{view.currentRateBps != null && <> · Taxa vigente: {referralRuleLabel(view.currentRateBps)}</>}. O saldo disponível libera após o prazo de retenção e a conciliação; repasses reservados e pagos são registrados pela administração.</p>
      <h3 className="referral-heading">Meus repasses</h3>
      {view.payouts.length ? <div className="table-scroll"><table><thead><tr><th>Reservado em</th><th>Valor</th><th>Estado</th><th>Referência externa</th><th>Comprovante</th><th>Pago em</th></tr></thead><tbody>
        {view.payouts.map(payout => <tr key={payout.id}><td>{formatDateTime(payout.reservedAt)}</td><td className="money-cell">{money(payout.amountCents)}</td><td><span className={`sale-status ${payout.state === 'confirmed' ? 'approved' : payout.state === 'cancelled' ? 'rejected' : 'pending'}`}>{referralPayoutStateLabel(payout.state)}</span></td><td>{payout.externalReference ?? '—'}</td><td>{payout.receiptNote || '—'}</td><td>{payout.confirmedAt ? formatDateTime(payout.confirmedAt) : '—'}</td></tr>)}
      </tbody></table></div> : <div className="empty"><Banknote size={24} /><h3>Nenhum repasse</h3><p>Os repasses de indicação reservados e confirmados pela administração aparecem aqui.</p></div>}
      <h3 className="referral-heading">Extrato de indicações</h3>
      {view.earnings.length ? <div className="table-scroll"><table><thead><tr><th>Data</th><th>Tipo</th><th>Indicado</th><th>Base</th><th>Taxa</th><th>Valor</th><th>Situação</th></tr></thead><tbody>
        {view.earnings.map(earning => <tr key={earning.id}><td>{formatDateTime(earning.createdAt)}</td><td>{earningKindLabel(earning.kind)}</td><td>{earning.inviteeName ?? '—'}</td><td className="money-cell">{earning.baseCents == null ? '—' : money(earning.baseCents)}</td><td>{earning.rateBps == null ? '—' : referralRuleLabel(earning.rateBps)}</td><td className={earning.amountCents < 0 ? 'money-cell negative' : 'money-cell'}>{money(earning.amountCents)}</td><td><span className={`sale-status ${earning.status === 'credited' ? 'approved' : 'pending'}`}>{earning.status === 'credited' ? 'Creditado' : 'Em revisão'}</span></td></tr>)}
      </tbody></table></div> : <div className="empty"><Wallet size={24} /><h3>Nenhum lançamento</h3><p>As comissões de indicação aparecem aqui após a confirmação das vendas dos seus indicados.</p></div>}
    </>}
  </section>;
}