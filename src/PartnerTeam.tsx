import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Copy, Link2, UserPlus, Users } from 'lucide-react';
import { invitationUrl } from './client.ts';
import type { PortalClient } from './client.ts';
import { DEFAULT_COMMISSION_BPS, money } from './domain.ts';
import type { AttendantRateInput, PartnerTeamMember, PartnerTeamRegistration } from './domain.ts';

type Notice = { text: string; error?: boolean };
type RateFields = Required<AttendantRateInput>;
const numberLabel = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const initialRates: RateFields = { commission: numberLabel.format(DEFAULT_COMMISSION_BPS / 100), fee: '', fixedFee: '' };

function memberRates(member: PartnerTeamMember): RateFields {
  return {
    commission: numberLabel.format(member.commissionBps / 100),
    fee: member.tariff ? numberLabel.format(member.tariff.feeBps / 100) : '',
    fixedFee: member.tariff ? (member.tariff.fixedFeeCents / 100).toFixed(2).replace('.', ',') : '',
  };
}

function rateInput(fields: RateFields, previous?: RateFields): AttendantRateInput {
  const { commission, fee, fixedFee } = fields;
  return {
    ...(commission !== previous?.commission ? { commission } : {}),
    ...((fee.trim() || fixedFee.trim()) && (fee !== previous?.fee || fixedFee !== previous?.fixedFee)
      ? { fee: fee.trim() || '0', fixedFee: fixedFee.trim() || '0' } : {}),
  };
}

function TeamRateFields({ values, onChange }: { values: RateFields; onChange: (next: RateFields) => void }) {
  return <div className="partner-team-rates">
    <label>Comissão do atendente (%)<input inputMode="decimal" required value={values.commission} onChange={event => onChange({ ...values, commission: event.target.value })} /></label>
    <label>Taxa da venda (%)<input inputMode="decimal" placeholder="Taxa vigente" value={values.fee} onChange={event => onChange({ ...values, fee: event.target.value })} /></label>
    <label>Taxa fixa por venda (R$)<input inputMode="decimal" placeholder="Taxa vigente" value={values.fixedFee} onChange={event => onChange({ ...values, fixedFee: event.target.value })} /></label>
  </div>;
}

export default function PartnerTeam({ client, notify }: { client: PortalClient; notify: (notice: Notice) => void }) {
  const [members, setMembers] = useState<PartnerTeamMember[] | null>(null);
  const [name, setName] = useState('');
  const [newRates, setNewRates] = useState(initialRates);
  const [editing, setEditing] = useState<{ member: PartnerTeamMember; values: RateFields } | null>(null);
  const [rateError, setRateError] = useState('');
  const [created, setCreated] = useState<PartnerTeamRegistration | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState<'registration' | 'rate' | null>(null);
  const submission = useRef<{ name: string; key: string } | null>(null);
  const accessInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    client.partnerTeam().then(list => {
      if (active) setMembers(list);
    }).catch((cause: Error) => {
      if (active) setError(cause.message);
    });
    return () => { active = false; };
  }, [client, retry]);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (saving || !members || !trimmed) return;
    if (submission.current?.name !== trimmed) submission.current = { name: trimmed, key: crypto.randomUUID() };
    setSaving('registration');
    setError('');
    try {
      const result = await client.createPartnerTeamMember(trimmed, rateInput(newRates), submission.current.key);
      setMembers(current => [result.member, ...(current ?? []).filter(member => member.id !== result.member.id)]);
      setCreated(result);
      setName('');
      setNewRates(initialRates);
      submission.current = null;
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(null);
    }
  }

  const rateChanges = editing ? rateInput(editing.values, memberRates(editing.member)) : null;
  const hasRateChanges = !!rateChanges && Object.keys(rateChanges).length > 0;
  async function saveRates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !editing || !hasRateChanges || !rateChanges) return;
    setSaving('rate');
    setRateError('');
    try {
      const updated = await client.updatePartnerTeamRate(editing.member.id, rateChanges);
      setMembers(current => current?.map(member => member.id === updated.id ? updated : member) ?? null);
      setEditing(null);
      notify({ text: 'Taxa e comissão atualizadas.' });
    } catch (cause) {
      setRateError((cause as Error).message);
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

  return <section className="panel" aria-labelledby="partner-team-title" aria-busy={!members && !error}>
    <div className="section-title"><Users size={17} /><h2 id="partner-team-title">Minha equipe</h2></div>
    <p className="section-description">Cadastre seus atendentes e entregue a cada um seu link individual de acesso.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!members && (error
      ? <button type="button" className="button secondary" onClick={() => { setError(''); setRetry(current => current + 1); }}>Tentar novamente</button>
      : <p className="section-description" role="status">Carregando equipe…</p>)}
    {members && <>
      <form className="admin-form partner-team-form" onSubmit={register}>
        <fieldset disabled={!!saving}>
          <label htmlFor="team-attendant-name">Nome do atendente<input id="team-attendant-name" value={name} onChange={event => setName(event.target.value)} maxLength={120} required /></label>
          <TeamRateFields values={newRates} onChange={setNewRates} />
          <p className="section-description">A comissão incide sobre o valor bruto. A Omega desconta do atendente metade da taxa da venda. Deixe os dois campos de taxa em branco para usar a tarifa vigente. Se preencher só um, o outro vale zero.</p>
          <button className="button primary" disabled={!name.trim()}><UserPlus size={15} />{saving === 'registration' ? 'Cadastrando…' : 'Cadastrar atendente'}</button>
        </fieldset>
      </form>
      {created && <section className="checkout-card" aria-labelledby="team-access-title">
        <div className="checkout-heading"><Link2 size={17} /><div role="status"><h3 id="team-access-title">Atendente cadastrado</h3><p><strong>{created.member.name}</strong> já está na sua equipe.</p></div></div>
        {link ? <>
          <p className="section-description">Copie o link agora e envie apenas ao atendente.</p>
          <div className="checkout-controls">
            <label htmlFor="team-access-link" className="sr-only">Link privado do atendente</label>
            <input id="team-access-link" ref={accessInput} value={link} readOnly onFocus={event => event.currentTarget.select()} />
            <button type="button" className="button secondary" onClick={() => void copyLink()}><Copy size={14} />Copiar link</button>
          </div>
        </> : <p className="section-description">A administração da Omega pode gerar um novo link de acesso para este cadastro.</p>}
      </section>}
      <h3 className="partner-team-list-title">Seus atendentes</h3>
      {members.length ? <ul className="partner-team-list">
        {members.map(member => <li key={member.id}>
          <div className="partner-team-member">
            <div>
              <strong>{member.name}</strong>
              <p className="section-description">Comissão de {numberLabel.format(member.commissionBps / 100)}% · {member.tariff
                ? `Taxa de ${numberLabel.format(member.tariff.feeBps / 100)}% + ${money(member.tariff.fixedFeeCents)} por venda`
                : 'Taxa padrão do checkout'}</p>
            </div>
            <div className="partner-team-actions">
              <span className={`sale-status ${member.active ? 'approved' : 'rejected'}`}>{member.active ? 'Acesso ativo' : 'Acesso revogado'}</span>
              <button type="button" className="button secondary" disabled={!!saving} aria-expanded={editing?.member.id === member.id} onClick={() => {
                setRateError('');
                setEditing({ member, values: memberRates(member) });
              }}>Editar taxas</button>
            </div>
          </div>
          {editing?.member.id === member.id && <form className="admin-form partner-team-rate-editor" onSubmit={saveRates} aria-label={`Editar taxas de ${member.name}`}>
            <fieldset disabled={!!saving}>
              <TeamRateFields values={editing.values} onChange={values => setEditing({ member, values })} />
              <p className="section-description">As alterações valem para as próximas vendas registradas.</p>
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
