import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Copy, Link2, UserPlus, Users } from 'lucide-react';
import { invitationUrl } from './client.ts';
import type { PortalClient } from './client.ts';
import type { PartnerTeamMember, PartnerTeamRegistration } from './domain.ts';

type Notice = { text: string; error?: boolean };

export default function PartnerTeam({ client, notify }: { client: PortalClient; notify: (notice: Notice) => void }) {
  const [members, setMembers] = useState<PartnerTeamMember[] | null>(null);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<PartnerTeamRegistration | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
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
    setSaving(true);
    setError('');
    try {
      const result = await client.createPartnerTeamMember(trimmed, submission.current.key);
      setMembers(current => [result.member, ...(current ?? []).filter(member => member.id !== result.member.id)]);
      setCreated(result);
      setName('');
      submission.current = null;
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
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
        <label htmlFor="team-attendant-name">Nome do atendente<input id="team-attendant-name" value={name} onChange={event => setName(event.target.value)} maxLength={120} required disabled={saving} /></label>
        <button className="button primary" disabled={saving || !name.trim()}><UserPlus size={15} />{saving ? 'Cadastrando…' : 'Cadastrar atendente'}</button>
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
        {members.map(member => <li key={member.id}><strong>{member.name}</strong><span className={`sale-status ${member.active ? 'approved' : 'rejected'}`}>{member.active ? 'Acesso ativo' : 'Acesso revogado'}</span></li>)}
      </ul> : <p className="section-description">Sua equipe ainda está vazia.</p>}
    </>}
  </section>;
}
