import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Copy, Link2, Plus, RefreshCw, UserPlus } from 'lucide-react';
import type { PortalClient } from './client.ts';
import { money } from './domain.ts';
import type { ReferralEarningView, ReferralInviteCreated, ReferralMyView } from './referral-domain.ts';
import { referralApplicationStateLabel, referralInviteLink, referralInviteStateLabel, referralPayoutStateLabel, referralRuleLabel } from './referral-domain.ts';

type Notice = { text: string; error?: boolean };

function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
}

function earningKindLabel(kind: ReferralEarningView['kind']): string {
  return kind === 'credit' ? 'Venda' : kind === 'refund' ? 'Estorno' : 'Cancelamento';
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
    try { await client.revokeReferralInvite(id); setCreated(current => current?.id === id ? null : current); await load(); notify({ text: 'Convite cancelado.' }); }
    catch (cause) { notify({ text: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  async function copy(link: string) {
    try { await navigator.clipboard.writeText(link); notify({ text: 'Link do convite copiado!' }); }
    catch { notify({ text: 'Não foi possível copiar neste navegador.', error: true }); }
  }
  const createdLink = created ? referralInviteLink(created.token) : '';
  const rate = view?.currentRateBps;
  const balances = view?.balances;
  const creditsByInvitee = new Map<string, number>();
  for (const earning of view?.earnings ?? []) {
    if (earning.inviteeId && earning.status === 'credited') {
      creditsByInvitee.set(earning.inviteeId, (creditsByInvitee.get(earning.inviteeId) ?? 0) + earning.amountCents);
    }
  }

  return <section className="panel">
    <div className="section-title"><UserPlus size={17} /><h2>MINHAS INDICAÇÕES</h2>
      <button className="icon-button refresh-button" aria-label="Atualizar indicações" disabled={loading} onClick={() => void load()}><RefreshCw size={14} className={loading ? 'spin' : ''} /></button>
    </div>
    <p className="section-description">{rate == null
      ? 'Convide alguém para vender na plataforma e ganhe uma comissão pelas vendas elegíveis dos seus indicados.'
      : <>Convide alguém para vender na plataforma e ganhe <strong>{referralRuleLabel(rate)}</strong> sobre as vendas elegíveis dos seus indicados.</>}
    </p>
    {error && <div className="form-error" role="alert"><AlertCircle size={14} />{error}</div>}
    {loading && !view && <p className="section-description" role="status">Carregando indicações…</p>}
    {view && !view.pilotEnabled && <p className="section-description" role="status">Os convites precisam ser liberados pela administração para esta conta.</p>}
    {view?.pilotEnabled && <div className="sales-actions"><button type="button" className="button primary" disabled={busy} onClick={() => void createInvite()}><Plus size={15} />Criar convite</button></div>}
    {created && <section className="checkout-card" aria-labelledby="referral-link-title">
      <div className="checkout-heading"><Link2 size={17} /><div><h3 id="referral-link-title">Link do convite</h3><p>Copie agora e envie para uma pessoa. Quando ela se cadastrar pelo link, o cadastro vai para aprovação.</p></div></div>
      <div className="checkout-controls"><label className="sr-only" htmlFor="referral-link">Link do convite de indicação</label><input id="referral-link" readOnly value={createdLink} spellCheck={false} onFocus={event => event.currentTarget.select()} /><button type="button" className="button secondary" onClick={() => void copy(createdLink)}><Copy size={14} />Copiar link</button></div>
      <small className="checkout-limit">Link de uso único. Vence em {formatDateTime(created.expiresAt)}.</small>
    </section>}
    {view && balances && <>
      <h3 className="referral-heading">Seus ganhos</h3>
      <div className="referral-balances">
        <div className="referral-balance-card"><span>Total em comissões</span><strong className={balances.netCreditedCents < 0 ? 'negative' : undefined}>{money(balances.netCreditedCents)}</strong></div>
        <div className="referral-balance-card"><span>Disponível para receber</span><strong>{money(balances.availableCents)}</strong></div>
        <div className="referral-balance-card"><span>Pago</span><strong>{money(balances.paidCents)}</strong></div>
      </div>
      <h3 className="referral-heading">Pessoas que você indicou</h3>
      {view.referrals.length ? <div className="table-scroll referral-people"><table><thead><tr><th>Nome</th><th>Situação</th><th>Comissão gerada</th></tr></thead><tbody>
        {view.referrals.map(row => <tr key={row.inviteeId}><td>{row.inviteeName}</td><td><span className={`sale-status ${row.inviteeActive ? 'approved' : 'rejected'}`}>{row.inviteeActive ? 'Ativo' : 'Inativo'}</span></td><td className="money-cell">{money(creditsByInvitee.get(row.inviteeId) ?? 0)}</td></tr>)}
      </tbody></table></div> : <p className="section-description">As pessoas aparecem aqui depois que o cadastro for aprovado.</p>}
      {view.invites.length > 0 && <details className="referral-details"><summary>Meus convites ({view.invites.length})</summary>
        <div className="table-scroll"><table><thead><tr><th>Criado em</th><th>Vence em</th><th>Situação</th><th>Pessoa</th><th>Ação</th></tr></thead><tbody>
          {view.invites.map(invite => <tr key={invite.id}><td>{formatDateTime(invite.createdAt)}</td><td>{formatDateTime(invite.expiresAt)}</td><td>{invite.applicationState ? referralApplicationStateLabel(invite.applicationState) : referralInviteStateLabel(invite.state)}</td><td>{invite.candidateName ?? '—'}</td><td>{invite.state === 'active' ? <button type="button" className="button secondary" disabled={busy} onClick={() => void revoke(invite.id)}>Cancelar convite</button> : '—'}</td></tr>)}
        </tbody></table></div>
      </details>}
      <details className="referral-details"><summary>Histórico de comissões e pagamentos</summary>
      {(balances.retainedCents > 0 || balances.reservedCents > 0 || balances.compensateCents > 0) && <dl className="finance-breakdown">
        {balances.retainedCents > 0 && <div><dt>Aguardando liberação</dt><dd>{money(balances.retainedCents)}</dd></div>}
        {balances.reservedCents > 0 && <div><dt>Aguardando pagamento</dt><dd>{money(balances.reservedCents)}</dd></div>}
        {balances.compensateCents > 0 && <div><dt>A compensar por estornos</dt><dd>{money(balances.compensateCents)}</dd></div>}
      </dl>}
      <h3 className="referral-heading">Meus repasses</h3>
      {view.payouts.length ? <div className="table-scroll"><table><thead><tr><th>Reservado em</th><th>Valor</th><th>Estado</th><th>Referência externa</th><th>Comprovante</th><th>Pago em</th></tr></thead><tbody>
        {view.payouts.map(payout => <tr key={payout.id}><td>{formatDateTime(payout.reservedAt)}</td><td className="money-cell">{money(payout.amountCents)}</td><td><span className={`sale-status ${payout.state === 'confirmed' ? 'approved' : payout.state === 'cancelled' ? 'rejected' : 'pending'}`}>{referralPayoutStateLabel(payout.state)}</span></td><td>{payout.externalReference ?? '—'}</td><td>{payout.receiptNote || '—'}</td><td>{payout.confirmedAt ? formatDateTime(payout.confirmedAt) : '—'}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum pagamento registrado.</p>}
      <h3 className="referral-heading">Comissões por venda</h3>
      {view.earnings.length ? <div className="table-scroll"><table><thead><tr><th>Data</th><th>Tipo</th><th>Indicado</th><th>Base da comissão</th><th>Percentual</th><th>Comissão</th><th>Situação</th></tr></thead><tbody>
        {view.earnings.map(earning => <tr key={earning.id}><td>{formatDateTime(earning.createdAt)}</td><td>{earningKindLabel(earning.kind)}</td><td>{earning.inviteeName ?? '—'}</td><td className="money-cell">{earning.baseCents == null ? '—' : money(earning.baseCents)}</td><td>{earning.rateBps == null ? '—' : referralRuleLabel(earning.rateBps)}</td><td className={earning.amountCents < 0 ? 'money-cell negative' : 'money-cell'}>{money(earning.amountCents)}</td><td><span className={`sale-status ${earning.status === 'credited' ? 'approved' : 'pending'}`}>{earning.status === 'credited' ? 'Creditado' : 'Em revisão'}</span></td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhuma comissão registrada.</p>}
      <p className="section-description">Financiamento do incentivo: {view.costFundedBy}.</p>
      </details>
    </>}
  </section>;
}
