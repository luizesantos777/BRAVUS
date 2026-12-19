import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { ApiError } from './client.ts';
import type { ReferralPublicInvite } from './referral-domain.ts';

const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '/api';

/** Public registration page at /#/indicacao/<token> (escopo §3.2). The invite is
 *  validated on the server; the candidate submits name, contact and policy acceptance. */
export default function Indicacao({ token }: { token: string }) {
  const [invite, setInvite] = useState<ReferralPublicInvite | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState(''), [contact, setContact] = useState(''), [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [sent, setSent] = useState(false);
  useEffect(() => {
    let active = true;
    fetch(`${base}/referrals/invite/${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async response => { const body = await response.json() as ReferralPublicInvite & { error?: string }; if (!response.ok) throw new ApiError(body.error ?? 'Convite indisponível.', response.status); if (active) setInvite(body); })
      .catch(cause => { if (active) setLoadError(cause instanceof ApiError ? cause.message : 'Não foi possível carregar o convite.'); });
    return () => { active = false; };
  }, [token]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const response = await fetch(`${base}/referrals/invite/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, contact, policyAccepted: accepted }) });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new ApiError(body.error ?? 'Não foi possível enviar a solicitação.', response.status);
      setSent(true);
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : 'Não foi possível enviar a solicitação. Tente novamente.'); }
    finally { setBusy(false); }
  }
  return <main className="portal-shell">
    <section className="panel" style={{ maxWidth: 560, margin: '40px auto' }}>
      <h1>Indicação BRAVUS</h1>
      {!invite && !loadError && <p role="status">Carregando o convite…</p>}
      {loadError && <p className="admin-alert" role="alert">{loadError}</p>}
      {invite?.state === 'invalid' && <p>O convite é inválido ou já foi usado. Peça um novo link ao seu indicador.</p>}
      {invite?.state === 'revoked' && <p>Este convite foi revogado. Peça um novo link ao seu indicador.</p>}
      {invite?.state === 'expired' && <p>Este convite venceu. Peça um novo link ao seu indicador.</p>}
      {invite?.state === 'used' && <p>A solicitação de <strong>{invite.candidateName ?? 'cadastro'}</strong> já foi enviada e está em análise pela administração.</p>}
      {invite?.state === 'active' && !sent && <>
        <p><strong>{invite.referrerName}</strong> convidou você para vender na BRAVUS. Preencha seus dados para a administração analisar o cadastro.</p>
        <form className="admin-form" onSubmit={submit}>
          <label>Nome completo<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
          <label>E-mail ou telefone<input required value={contact} onChange={event => setContact(event.target.value)} placeholder="voce@example.com ou (11) 91234-5678" /></label>
          <label><input type="checkbox" required checked={accepted} onChange={event => setAccepted(event.target.checked)} /> Li e aceito as condições de uso, finalidade e repasse do programa de indicação.</label>
          {error && <p className="admin-alert" role="alert">{error}</p>}
          <button className="button primary" disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}Enviar solicitação</button>
        </form>
        {invite.expiresAt && <small>O convite vale até {new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(invite.expiresAt))} e permite uma única submissão.</small>}
      </>}
      {invite?.state === 'active' && sent && <p role="status"><Check size={15} /> Solicitação enviada! A administração vai analisar seu cadastro e o link de acesso será entregue privadamente.</p>}
    </section>
  </main>;
}