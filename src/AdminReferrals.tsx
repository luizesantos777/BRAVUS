import { useEffect, useState } from 'react';
import { Check, Copy, LoaderCircle, RefreshCw, UserPlus, X } from 'lucide-react';
import type { AdminClient } from './admin-client.ts';
import { ApiError } from './client.ts';
import type { AdminAttendant } from './domain.ts';
import { referralApplicationStateLabel, referralInviteStateLabel, referralRuleLabel } from './referral-domain.ts';
import type { ReferralAdminView, ReferralApproval } from './referral-domain.ts';

const dateLabel = (value: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));

/** Admin → Indicações: fila de cadastros, aprovação, grade pesquisável, convites e piloto (escopo §3.5). */
export default function AdminReferrals({ client, attendants, run, busy, error }: { client: AdminClient; attendants: AdminAttendant[]; run: (work: () => Promise<unknown>, success: string) => Promise<boolean>; busy: boolean; error: string }) {
  const [data, setData] = useState<ReferralAdminView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [pilotEnabled, setPilotEnabled] = useState(false);
  const [pilotAccounts, setPilotAccounts] = useState<Record<string, boolean>>({});
  const [approval, setApproval] = useState<ReferralApproval | null>(null);
  const [rejectId, setRejectId] = useState(''), [reason, setReason] = useState('');
  const [rateInput, setRateInput] = useState(''), [validFromInput, setValidFromInput] = useState('');
  const [kinds, setKinds] = useState<Record<string, string>>({});

  async function load(query = '') {
    try {
      const view = await client.referrals(query);
      setData(view); setLoadError('');
      setPilotEnabled(view.pilot.enabled);
      setPilotAccounts(Object.fromEntries(view.pilot.accounts.map(item => [item.accountId, item.enabled])));
    } catch (cause) { setLoadError(cause instanceof ApiError ? cause.message : 'Não foi possível carregar as indicações.'); }
  }
  useEffect(() => { void load(); }, []);

  const pending = (data?.applications ?? []).filter(item => item.state === 'pending');
  const decided = (data?.applications ?? []).filter(item => item.state !== 'pending');

  async function savePilot() {
    await run(async () => {
      await client.setReferralPilot({ enabled: pilotEnabled, accounts: Object.entries(pilotAccounts).map(([accountId, enabled]) => ({ accountId, enabled })) });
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

  return <>
    <section className="panel">
      <div className="admin-heading"><div><h2>Piloto de indicação</h2><p className="section-description">A funcionalidade começa desligada. Ligue o piloto e habilite as contas que podem convidar e receber indicações.</p></div>
        <button className="button secondary" disabled={busy} onClick={() => void load()}><RefreshCw size={14} />Atualizar</button></div>
      {loadError && <p className="admin-alert" role="alert">{loadError}</p>}
      <label><input type="checkbox" checked={pilotEnabled} disabled={busy} onChange={event => setPilotEnabled(event.target.checked)} /> Piloto ligado</label>
      <div className="form-grid">{attendants.map(item => <label key={item.id}><input type="checkbox" checked={pilotAccounts[item.id] ?? false} disabled={busy} onChange={event => setPilotAccounts(current => ({ ...current, [item.id]: event.target.checked }))} /> {item.name}</label>)}</div>
      <button className="button primary" disabled={busy} onClick={() => void savePilot()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}Salvar piloto</button>
    </section>
    <section className="panel">
      <h2>Taxa de indicação</h2>
      <p className="section-description">Taxa global versionada por vigência: a regra vigente no instante da confirmação da venda remunera o indicador direto, calculada em centavos. Versões publicadas são imutáveis.</p>
      {data?.ruleState.currentRateBps != null && <p className="admin-current-rate">Taxa vigente: <strong>{referralRuleLabel(data.ruleState.currentRateBps)}</strong></p>}
      <form className="admin-form" onSubmit={event => { event.preventDefault(); void run(async () => { await client.publishReferralRule({ rate: rateInput, ...(validFromInput ? { validFrom: validFromInput } : {}) }); setRateInput(''); setValidFromInput(''); await load(); }, 'Taxa de indicação publicada.'); }}>
        <label>Percentual (%)<input aria-label="Percentual da taxa de indicação" inputMode="decimal" value={rateInput} onChange={event => setRateInput(event.target.value)} placeholder="Ex.: 5" required /></label>
        <label>Vigência a partir de<input aria-label="Vigência da taxa de indicação" type="date" value={validFromInput} onChange={event => setValidFromInput(event.target.value)} /></label>
        <button className="button primary" disabled={busy || !rateInput.trim()}>Publicar nova versão</button>
      </form>
      {data?.ruleState.rules.length ? <div className="table-scroll"><table><thead><tr><th>Versão</th><th>Taxa</th><th>Vigência desde</th><th>Publicada por</th><th>Registrada em</th></tr></thead><tbody>
        {data.ruleState.rules.map((rule, index) => <tr key={rule.id}><td>v{data.ruleState.rules.length - index}</td><td>{referralRuleLabel(rule.rateBps)}</td><td>{rule.validFrom.split('-').reverse().join('/')}</td><td>{rule.actorName}</td><td>{dateLabel(rule.createdAt)}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhuma versão publicada. Até a primeira taxa, os créditos de indicação ficam em revisão.</p>}
    </section>
    <section className="panel">
      <h2>Fila de cadastros</h2>
      <p className="section-description">Aprovar cria a conta, consome o convite e fixa o vínculo na grade. Uma segunda aprovação devolve o resultado já registrado.</p>
      {pending.length ? <div className="table-scroll"><table><thead><tr><th>Candidato</th><th>Contato</th><th>Indicador</th><th>Enviada</th><th>Tipo de conta</th><th>Ações</th></tr></thead><tbody>
        {pending.map(item => <tr key={item.id}><td><strong>{item.candidateName}</strong></td><td>{item.contact}</td><td>{item.referrerName}</td><td>{dateLabel(item.submittedAt)}</td>
          <td><select aria-label={`Tipo de conta de ${item.candidateName}`} value={kinds[item.id] ?? 'attendant'} onChange={event => setKinds(current => ({ ...current, [item.id]: event.target.value }))}><option value="attendant">Atendente</option><option value="partner">Parceiro</option></select></td>
          <td><div className="admin-row-actions"><button className="button primary" disabled={busy} onClick={() => void approve(item.id)}><UserPlus size={14} />Aprovar</button>
            {rejectId === item.id ? <form onSubmit={event => { event.preventDefault(); void reject(item.id); }}><input aria-label="Motivo da recusa" required value={reason} onChange={event => setReason(event.target.value)} placeholder="Motivo" /><button className="button secondary" disabled={busy}>Recusar</button></form>
              : <button className="button secondary" disabled={busy} onClick={() => { setRejectId(item.id); setReason(''); }}><X size={14} />Recusar</button>}</div></td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhuma solicitação pendente.</p>}
      {decided.length > 0 && <details><summary>Histórico de decisões ({decided.length})</summary><div className="table-scroll"><table><thead><tr><th>Candidato</th><th>Indicador</th><th>Estado</th><th>Decidida</th><th>Motivo</th></tr></thead><tbody>
        {decided.map(item => <tr key={item.id}><td>{item.candidateName}</td><td>{item.referrerName}</td><td>{referralApplicationStateLabel(item.state)}</td><td>{item.decidedAt ? dateLabel(item.decidedAt) : '—'}</td><td>{item.reason || '—'}</td></tr>)}
      </tbody></table></div></details>}
    </section>
    <section className="panel">
      <h2>Grade de indicações</h2>
      <form className="admin-form" onSubmit={event => { event.preventDefault(); void load(search ? 'q=' + encodeURIComponent(search) : ''); }}><label>Pesquisar<input aria-label="Pesquisar na grade" value={search} onChange={event => setSearch(event.target.value)} placeholder="Nome do indicador ou do indicado" /></label><button className="button secondary" disabled={busy}>Pesquisar</button></form>
      {data?.grid.length ? <div className="table-scroll"><table><thead><tr><th>Indicador</th><th>Indicado</th><th>Situação</th><th>Vínculo ativo desde</th></tr></thead><tbody>
        {data.grid.map(item => <tr key={item.inviteeId}><td><strong>{item.referrerName}</strong></td><td>{item.inviteeName}</td><td><span className={`payout-badge ${item.inviteeActive ? 'paid' : 'cancelled'}`}>{item.inviteeActive ? 'Ativo' : 'Revogado'}</span></td><td>{dateLabel(item.activatedAt)}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum vínculo na grade{search ? ' para esta pesquisa.' : '.'}</p>}
    </section>
    <section className="panel">
      <h2>Convites</h2>
      {data?.invites.length ? <div className="table-scroll"><table><thead><tr><th>Indicador</th><th>Criado</th><th>Validade</th><th>Estado</th><th>Candidato</th></tr></thead><tbody>
        {data.invites.map(item => <tr key={item.id}><td>{item.referrerName}</td><td>{dateLabel(item.createdAt)}</td><td>{dateLabel(item.expiresAt)}</td><td><span className={`payout-badge ${item.state === 'active' ? 'paid' : item.state === 'used' ? 'pending' : 'cancelled'}`}>{referralInviteStateLabel(item.state)}</span></td><td>{item.candidateName ?? '—'}</td></tr>)}
      </tbody></table></div> : <p className="section-description">Nenhum convite criado.</p>}
    </section>
    {approval && <section className="panel" role="status"><h2>Conta criada</h2>
      <p><strong>{approval.accountName}</strong> {approval.duplicate ? 'já tinha vínculo registrado — este é o resultado aprovado.' : 'foi criada com vínculo fixo na grade.'}</p>
      {approval.token ? <><label className="dialog-label" htmlFor="referral-token">Link privado de acesso</label><input id="referral-token" className="admin-invite" readOnly value={`${window.location.origin}/#/atendente/${approval.token}`} /><div className="dialog-actions"><button className="button secondary" onClick={() => { void navigator.clipboard.writeText(`${window.location.origin}/#/atendente/${approval.token}`).catch(() => undefined); }}><Copy size={14} />Copiar link</button><button className="button primary" onClick={() => setApproval(null)}>Fechar</button></div></>
        : <p className="section-description">O token foi entregue na primeira aprovação. Use a renovação de token para recuperar o acesso.</p>}</section>}
    {error && <p className="admin-alert" role="alert">{error}</p>}
  </>;
}