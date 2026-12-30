import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Copy, Link2, UserPlus, Users } from 'lucide-react';
import { invitationUrl } from './client.ts';
import type { PortalClient } from './client.ts';
import { DEFAULT_COMMISSION_BPS, money } from './domain.ts';
import type { AttendantRateInput, PartnerTeamMember, PartnerTeamRegistration, PartnerTeamView, SaleTariff } from './domain.ts';

type Notice = { text: string; error?: boolean };
type RateFields = Required<AttendantRateInput>;
const numberLabel = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const initialRates: RateFields = { commission: numberLabel.format(DEFAULT_COMMISSION_BPS / 100), fee: '' };

function memberRates(member: PartnerTeamMember): RateFields {
  return {
    commission: numberLabel.format(member.commissionBps / 100),
    fee: member.tariff ? numberLabel.format(member.tariff.feeBps / 100) : '',
  };
}

function tariffLabel(tariff: SaleTariff) {
  return `${numberLabel.format(tariff.feeBps / 100)}%${tariff.fixedFeeCents > 0 ? ' + ' + money(tariff.fixedFeeCents) : ''}`;
}

function rateInput(fields: RateFields, minimum: SaleTariff, previous?: RateFields): AttendantRateInput {
  const { commission, fee } = fields;
  return {
    ...(commission !== previous?.commission ? { commission } : {}),
    ...(fee !== (previous?.fee ?? '') ? { fee: fee.trim() || String(minimum.feeBps / 100) } : {}),
  };
}

function TeamRateFields({ values, minimum, onChange, percentageOnly = false }: { values: RateFields; minimum: SaleTariff; onChange: (next: RateFields) => void; percentageOnly?: boolean }) {
  return <div className="partner-team-rates">
    <label>Comissão do atendente (%)<input inputMode="decimal" required value={values.commission} onChange={event => onChange({ ...values, commission: event.target.value })} /></label>
    <label>Taxa da venda (%)<input inputMode="decimal" required={percentageOnly} placeholder={`Mínimo de ${numberLabel.format(minimum.feeBps / 100)}%`} value={values.fee} onChange={event => onChange({ ...values, fee: event.target.value })} /></label>
    <label>Taxa fixa por venda (R$)<input value={(percentageOnly ? 0 : minimum.fixedFeeCents / 100).toFixed(2).replace('.', ',')} readOnly /></label>
  </div>;
}

export default function PartnerTeam({ client, notify, onChange, viewBalances, refreshKey }: {
  client: PortalClient;
  notify: (notice: Notice) => void;
  onChange: () => void;
  viewBalances: (id: string) => void;
  refreshKey: number;
}) {
  const [team, setTeam] = useState<PartnerTeamView | null>(null);
  const [name, setName] = useState('');
  const [newRates, setNewRates] = useState(initialRates);
  const [editing, setEditing] = useState<{ member: PartnerTeamMember; values: RateFields } | null>(null);
  const [rateError, setRateError] = useState('');
  const [created, setCreated] = useState<(PartnerTeamRegistration & { renewed?: boolean }) | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState<'registration' | 'rate' | 'access' | 'link' | null>(null);
  const submission = useRef<{ name: string; key: string } | null>(null);
  const accessInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (created?.renewed) accessInput.current?.focus();
  }, [created]);

  useEffect(() => {
    let active = true;
    client.partnerTeam().then(view => {
      if (active) {
        setTeam(view);
        setError('');
      }
    }).catch((cause: Error) => {
      if (active) setError(cause.message);
    });
    return () => { active = false; };
  }, [client, retry, refreshKey]);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (saving || !team || !trimmed) return;
    if (submission.current?.name !== trimmed) submission.current = { name: trimmed, key: crypto.randomUUID() };
    setSaving('registration');
    setError('');
    try {
      const result = await client.createPartnerTeamMember(trimmed, rateInput(newRates, team.minimum), submission.current.key);
      setTeam(current => current && { ...current, members: [{ ...current.members.find(member => member.id === result.member.id), ...result.member }, ...current.members.filter(member => member.id !== result.member.id)] });
      setCreated(result);
      setName('');
      setNewRates(initialRates);
      submission.current = null;
      onChange();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(null);
    }
  }

  const rateChanges = editing && team ? rateInput(editing.values, editing.member.teamPercentage?.partnerTariff ?? team.minimum, memberRates(editing.member)) : null;
  const hasRateChanges = !!rateChanges && Object.keys(rateChanges).length > 0;
  async function saveRates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !editing || !hasRateChanges || !rateChanges) return;
    setSaving('rate');
    setRateError('');
    try {
      const updated = await client.updatePartnerTeamRate(editing.member.id, rateChanges);
      setTeam(current => current && { ...current, members: current.members.map(member => member.id === updated.id ? { ...member, ...updated } : member) });
      setEditing(null);
      notify({ text: 'Taxa e comissão atualizadas.' });
      onChange();
    } catch (cause) {
      setRateError((cause as Error).message);
    } finally {
      setSaving(null);
    }
  }

  async function changeAccess(member: PartnerTeamMember) {
    if (saving || !window.confirm(`${member.active ? 'Revogar' : 'Reativar'} o acesso de ${member.name}?`)) return;
    const active = !member.active;
    setSaving('access');
    try {
      await client.setTeamMemberActive(member.id, active);
      setTeam(current => current && { ...current, members: current.members.map(item => item.id === member.id ? { ...item, active } : item) });
      if (!active) setCreated(current => current?.member.id === member.id ? null : current);
      notify({ text: active ? 'Acesso reativado.' : 'Acesso revogado.' });
      onChange();
    } catch (cause) {
      notify({ text: (cause as Error).message, error: true });
    } finally {
      setSaving(null);
    }
  }

  async function renewLink(member: PartnerTeamMember) {
    if (saving || !window.confirm(`Gerar um novo link para ${member.name}? O link anterior deixará de funcionar.`)) return;
    setSaving('link');
    try {
      const invite = await client.renewTeamMemberLink(member.id);
      setCreated({ member, token: invite.token, renewed: true });
    } catch (cause) {
      notify({ text: (cause as Error).message, error: true });
    } finally {
      setSaving(null);
    }
  }

  const link = created?.token ? invitationUrl(created.token) : '';
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      notify({ text: 'Link individual copiado.' });
    } catch {
      accessInput.current?.focus();
      accessInput.current?.select();
      notify({ text: 'Selecione e copie o link manualmente.', error: true });
    }
  }

  return <section className="panel" aria-labelledby="partner-team-title" aria-busy={!team && !error}>
    <div className="section-title"><Users size={17} /><h2 id="partner-team-title">Atendentes da equipe</h2></div>
    <p className="section-description">Cadastre seus atendentes e entregue a cada um seu link individual de acesso.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!team && (error
      ? <button type="button" className="button secondary" onClick={() => { setError(''); setRetry(current => current + 1); }}>Tentar novamente</button>
      : <p className="section-description" role="status">Carregando equipe…</p>)}
    {team && <>
      <p className="section-description"><strong>Sua taxa mínima por venda:</strong> {tariffLabel(team.minimum)}.{team.beehiveMinimum && <> Na Beehive, o mínimo é {tariffLabel(team.beehiveMinimum)}.</>}</p>
      <p className="section-description">O acréscimo acima da sua tarifa é cobrado do atendente e entra no seu saldo de repasse quando a venda é aprovada.</p>
      <form className="admin-form partner-team-form" onSubmit={register}>
        <fieldset disabled={!!saving}>
          <label htmlFor="team-attendant-name">Nome do atendente<input id="team-attendant-name" value={name} onChange={event => setName(event.target.value)} maxLength={120} required /></label>
          <TeamRateFields values={newRates} minimum={team.minimum} onChange={setNewRates} />
          <p className="section-description">A taxa fixa vem da tarifa da sua conta. Deixe a taxa percentual em branco para usar o mínimo.</p>
          <button className="button primary" disabled={!name.trim()}><UserPlus size={15} />{saving === 'registration' ? 'Cadastrando…' : 'Cadastrar atendente'}</button>
        </fieldset>
      </form>
      {created && <section className="checkout-card" aria-labelledby="team-access-title">
        <div className="checkout-heading"><Link2 size={17} /><div role="status"><h3 id="team-access-title">{created.renewed ? 'Novo link de acesso' : 'Atendente cadastrado'}</h3><p><strong>{created.member.name}</strong> já está na sua equipe.</p></div></div>
        {link ? <>
          <p className="section-description">Copie o link agora e envie apenas ao atendente.</p>
          <div className="checkout-controls">
            <label htmlFor="team-access-link" className="sr-only">Link privado do atendente</label>
            <input id="team-access-link" ref={accessInput} value={link} readOnly onFocus={event => event.currentTarget.select()} />
            <button type="button" className="button secondary" onClick={() => void copyLink()}><Copy size={14} />Copiar link</button>
          </div>
        </> : <p className="section-description">Use “Novo link” no cadastro do atendente para gerar outro link de acesso.</p>}
      </section>}
      <h3 className="partner-team-list-title">Seus atendentes</h3>
      {team.members.length ? <ul className="partner-team-list">
        {team.members.map(member => <li key={member.id}>
          <div className="partner-team-member">
            <div>
              <strong>{member.name}</strong>
              <p className="section-description">Comissão de {numberLabel.format(member.commissionBps / 100)}% · {member.tariff
                ? `Taxa configurada de ${tariffLabel(member.tariff)} por venda`
                : 'Usa a taxa mínima do parceiro'}</p>
              <p className="section-description">Sua margem acumulada: <strong>{money(member.marginCents ?? 0)}</strong></p>
            </div>
            <div className="partner-team-actions">
              <span className={`sale-status ${member.active ? 'approved' : 'rejected'}`}>{member.active ? 'Acesso ativo' : 'Acesso revogado'}</span>
              <button type="button" className="button secondary" disabled={!!saving} aria-expanded={editing?.member.id === member.id} onClick={() => {
                setRateError('');
                setEditing({ member, values: memberRates(member) });
              }}>Editar taxas</button>
              <button type="button" className="button secondary" disabled={!!saving} onClick={() => viewBalances(member.id)}>Faturamento e repasses</button>
              {member.active && <button type="button" className="button secondary" disabled={!!saving} onClick={() => void renewLink(member)}>Novo link</button>}
              <button type="button" className="button secondary" disabled={!!saving} onClick={() => void changeAccess(member)}>{member.active ? 'Revogar acesso' : 'Reativar acesso'}</button>
            </div>
          </div>
          {editing?.member.id === member.id && <form className="admin-form partner-team-rate-editor" onSubmit={saveRates} aria-label={`Editar taxas de ${member.name}`}>
            <fieldset disabled={!!saving}>
              <TeamRateFields values={editing.values} minimum={member.teamPercentage?.partnerTariff ?? team.minimum} percentageOnly={!!member.teamPercentage} onChange={values => setEditing({ member, values })} />
              <p className="section-description">{member.teamPercentage
                ? `Este atendente paga só o percentual da venda. Sua margem é a diferença acima de ${tariffLabel(member.teamPercentage.partnerTariff)}.`
                : 'A taxa fixa vem da sua conta. O novo percentual vale para os pagamentos confirmados após salvar.'}</p>
              {rateError && <p className="form-error" role="alert">{rateError}</p>}
              <div className="partner-team-actions">
                <button type="button" className="button secondary" onClick={() => setEditing(null)}>Cancelar</button>
                <button className="button primary" disabled={!hasRateChanges}>{saving === 'rate' ? 'Salvando…' : 'Salvar taxas'}</button>
              </div>
            </fieldset>
          </form>}
        </li>)}
      </ul> : <p className="section-description">Sua equipe ainda está vazia.</p>}
    </>}
  </section>;
}
