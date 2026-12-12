import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AdminClient } from './admin-client.ts';
import { money } from './domain.ts';
import type { GatewayWithdrawal, GatewayWithdrawalProvider, GatewayWithdrawalsView } from './gateway-withdrawal-domain.ts';

const providers: Record<GatewayWithdrawalProvider, string> = { beehive: 'Beehive', poseidon: 'Poseidon' };
const providerIds: GatewayWithdrawalProvider[] = ['beehive', 'poseidon'];
const statuses: Record<GatewayWithdrawal['status'], string> = {
  draft: 'Prévia', sending: 'Envio em verificação', pending: 'Em processamento',
  paid: 'Pago', failed: 'Recusado', unknown: 'Aguardando conciliação',
};
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

export function AdminGatewayWithdrawals({ client }: { client: AdminClient }) {
  const [data, setData] = useState<GatewayWithdrawalsView | null>(null);
  const [provider, setProvider] = useState<GatewayWithdrawalProvider>('beehive');
  const [amount, setAmount] = useState('');
  const [bankId, setBankId] = useState('');
  const [quote, setQuote] = useState<GatewayWithdrawal | null>(null);
  const [busy, setBusy] = useState(!client.isDemo);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const account = data?.accounts[provider];
  const selectedBank = account?.banks.find(bank => bank.id === bankId)?.id ?? account?.banks[0]?.id ?? '';

  useEffect(() => {
    if (client.isDemo) return;
    let active = true;
    void client.gatewayWithdrawals().then(result => {
      if (active) setData(result);
    }).catch(cause => {
      if (active) setError(cause.message);
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [client]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Não foi possível concluir a operação.'); }
    finally { setBusy(false); }
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => setQuote(await client.quoteGatewayWithdrawal(provider, amount, selectedBank)));
  }

  function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void run(async () => {
      await client.saveBeehiveCredentials(String(fields.get('publicKey') ?? ''), String(fields.get('secretKey') ?? ''));
      form.reset();
      setQuote(null);
      setBankId('');
      setNotice('Credenciais da Beehive atualizadas no Checkout e no Omega.');
      setData(await client.gatewayWithdrawals());
    });
  }

  function confirm(item: GatewayWithdrawal) {
    void run(async () => {
      const result = await client.confirmGatewayWithdrawal(item.id);
      setQuote(null);
      setAmount('');
      setNotice(`${providers[result.provider]} · ${statuses[result.status]}${result.providerId ? ' · ' + result.providerId : ''}`);
      setData(await client.gatewayWithdrawals());
    });
  }

  function refresh(item: GatewayWithdrawal, providerId?: string) {
    void run(async () => {
      const updated = await client.refreshGatewayWithdrawal(item.id, providerId);
      setData(current => current ? { ...current, history: current.history.map(row => row.id === updated.id ? updated : row) } : current);
    });
  }

  return <section className="panel">
    <div className="admin-heading">
      <div><h2>Saques dos gateways</h2><p>Consulte o saldo da empresa e solicite uma transferência para o destino cadastrado.</p></div>
      {!client.isDemo && <button className="button secondary" type="button" disabled={busy} onClick={() => void run(async () => setData(await client.gatewayWithdrawals()))}>Atualizar saldos</button>}
    </div>
    {client.isDemo ? <p>Saques disponíveis no painel de produção.</p> : <>
      {busy && !data && <p role="status">Consultando os gateways…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form className="admin-form" onSubmit={saveCredentials}>
        <h3>Credenciais da Beehive</h3>
        <p>O Checkout e o Omega usam o mesmo par de chaves.</p>
        <div className="form-grid">
          <label>Chave pública<input name="publicKey" type="text" required minLength={8} maxLength={1024} autoComplete="off" spellCheck={false} disabled={busy} /></label>
          <label>Chave secreta<input name="secretKey" type="password" required minLength={10} maxLength={1024} autoComplete="new-password" disabled={busy} /></label>
        </div>
        <button className="button secondary" type="submit" disabled={busy}>Validar e salvar chaves</button>
      </form>
      {data && <>
        <div className="admin-stats">{providerIds.map(id => {
          const item = data.accounts[id];
          return <section className="panel" key={id}>
            <span>Saldo disponível · {providers[id]}</span>
            <strong>{item.balanceCents === null ? '—' : money(item.balanceCents)}</strong>
            {item.reason && <small>{item.reason}</small>}
          </section>;
        })}</div>
        <form className="admin-form" onSubmit={preview}>
          <div className="form-grid">
            <label>Gateway<select value={provider} disabled={busy || !!quote} onChange={event => { setProvider(event.target.value as GatewayWithdrawalProvider); setBankId(''); }}>
              {providerIds.map(id => <option key={id} value={id}>{providers[id]}</option>)}
            </select></label>
            <label>Destino cadastrado<select value={selectedBank} disabled={busy || !!quote || !account?.available} onChange={event => setBankId(event.target.value)}>
              {!account?.banks.length && <option value="">Sem destino disponível</option>}
              {account?.banks.map(bank => <option key={bank.id} value={bank.id}>{bank.label} · {bank.holder}</option>)}
            </select></label>
            <label>Valor do saque (R$)<input required value={amount} inputMode="decimal" maxLength={14} disabled={busy || !!quote || !account?.available} onChange={event => setAmount(event.target.value)} /></label>
          </div>
          {!quote && <button className="button primary" type="submit" disabled={busy || !account?.available || !selectedBank}>Conferir saque</button>}
        </form>
        {quote && <div className="panel">
          <h3>Confirme o saque de {money(quote.amountCents)}</h3>
          <p>{providers[quote.provider]} · {quote.bank.label} · {quote.bank.holder}</p>
          {quote.feeCents !== null && <p>Taxa de {money(quote.feeCents)} · Débito total de {money(quote.amountCents + quote.feeCents)}</p>}
          <div className="admin-row-actions">
            <button className="button secondary" type="button" disabled={busy} onClick={() => setQuote(null)}>Voltar</button>
            <button className="button primary" type="button" disabled={busy} onClick={() => confirm(quote)}>{busy ? 'Aguarde…' : 'Confirmar saque'}</button>
          </div>
        </div>}
        <h3>Últimos saques</h3>
        {data.history.length ? <div className="table-scroll"><table>
          <thead><tr><th>Data</th><th>Gateway</th><th>Valor</th><th>Taxa</th><th>Destino</th><th>Status e protocolo</th></tr></thead>
          <tbody>{data.history.map(item => <tr key={item.id}>
            <td>{dateTime.format(new Date(item.createdAt))}</td><td>{providers[item.provider]}</td>
            <td>{money(item.amountCents)}</td><td>{item.feeCents === null ? '—' : money(item.feeCents)}</td>
            <td>{item.bank.label}<small>{item.bank.holder}</small></td>
            <td>{statuses[item.status]}{item.providerId && <small>{item.providerId}</small>}
              {item.status === 'pending' && <button className="button secondary" type="button" disabled={busy} onClick={() => refresh(item)}>Consultar status</button>}
              {(item.status === 'unknown' || item.status === 'sending') && <>
                <small>Referência do Omega · {item.id}</small>
                <form className="admin-form" onSubmit={event => {
                  event.preventDefault();
                  refresh(item, String(new FormData(event.currentTarget).get('providerId')).trim());
                }}>
                  <label>ID na Beehive<input name="providerId" required inputMode="numeric" pattern="[1-9][0-9]{0,15}" disabled={busy} /></label>
                  <button className="button secondary" type="submit" disabled={busy}>Conciliar</button>
                </form>
              </>}
            </td>
          </tr>)}</tbody>
        </table></div> : <p>Nenhum saque solicitado pelo Omega.</p>}
      </>}
    </>}
  </section>;
}
