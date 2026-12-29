import { useEffect, useRef, useState } from 'react';
import { Copy, Wallet, X } from 'lucide-react';
import type { PortalClient } from './client.ts';
import { amountToCents, money, pixLabels, validatePayoutAmount } from './domain.ts';
import type { PartnerAdminAttendant, PartnerAdminPixDestination } from './partner-admin-domain.ts';

export default function PartnerTeamPayout({ client, attendant, refreshKey, onPaid, notify }: {
  client: PortalClient;
  attendant: PartnerAdminAttendant;
  refreshKey: number;
  onPaid: () => Promise<void>;
  notify: (notice: { text: string; error?: boolean }) => void;
}) {
  const [destination, setDestination] = useState<PartnerAdminPixDestination | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmation, setConfirmation] = useState<{ cents: number; destination: PartnerAdminPixDestination } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pixKeyInput = useRef<HTMLInputElement>(null);
  const requestKey = useRef<string | null>(null);
  const available = attendant.finance.availableCents;

  useEffect(() => {
    let current = true;
    setDestination(undefined);
    setLoadError('');
    client.teamMemberPix(attendant.id).then(value => {
      if (current) setDestination(value);
    }).catch((cause: Error) => {
      if (current) setLoadError(cause.message);
    });
    return () => { current = false; };
  }, [client, attendant.id, refreshKey, retry]);

  useEffect(() => {
    const element = dialog.current;
    if (!confirmation || !element) return;
    element.showModal();
    return () => element.close();
  }, [confirmation]);

  async function copyPix(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      notify({ text: 'Chave PIX copiada.' });
    } catch {
      pixKeyInput.current?.focus();
      pixKeyInput.current?.select();
      notify({ text: 'Selecione e copie a chave PIX manualmente.', error: true });
    }
  }

  async function settle() {
    if (saving || !confirmation) return;
    requestKey.current ??= crypto.randomUUID();
    setSaving(true);
    setError('');
    try {
      await client.recordTeamPayout({
        attendantId: attendant.id, amount, note, destinationVersion: confirmation.destination.version,
      }, requestKey.current);
      requestKey.current = null;
      setAmount('');
      setNote('');
      setConfirmation(null);
      notify({ text: 'Repasse registrado.' });
      await onPaid();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel manual-payout-panel" aria-labelledby="team-pix-title">
    <div className="section-title"><Wallet size={17} /><h2 id="team-pix-title">PIX e baixa do repasse</h2></div>
    <p className="section-description">Confira o titular, faça o PIX pelo seu banco e registre o valor que enviou a {attendant.name}.</p>
    {loadError ? <>
      <p className="form-error" role="alert">{loadError}</p>
      <button type="button" className="button secondary" onClick={() => setRetry(value => value + 1)}>Atualizar dados PIX</button>
    </> : destination === undefined ? <p className="section-description" role="status">Consultando dados PIX…</p>
      : !destination ? <p className="section-description">Peça a {attendant.name} para cadastrar a chave PIX e o titular em “Meus Dados e PIX”.</p>
      : <form className="admin-form" onSubmit={event => {
        event.preventDefault();
        setError('');
        if (!note.trim()) { setError('Informe uma observação ou referência do PIX.'); return; }
        try {
          const cents = amountToCents(amount);
          validatePayoutAmount(cents, available, attendant.accountKind, 0);
          setConfirmation({ cents, destination });
        } catch (cause) {
          setError((cause as Error).message);
        }
      }}>
        <div className="pix-destination team-pix-destination">
          <div>
            <strong>Titular do PIX</strong>
            <span>{destination.pixOwner}</span>
            <label>Chave PIX · {pixLabels[destination.pixType]}<input ref={pixKeyInput} readOnly value={destination.pixKey} onFocus={event => event.currentTarget.select()} /></label>
          </div>
          <button type="button" className="button secondary" onClick={() => void copyPix(destination.pixKey)}><Copy size={14} />Copiar chave PIX</button>
        </div>
        <p className="payout-help">Saldo disponível para repasse <strong>{money(available)}</strong>. A baixa desconta o valor exato do PIX.</p>
        {available <= 0 && <p className="section-description">A baixa fica disponível quando o atendente tiver saldo para repasse.</p>}
        <fieldset disabled={saving || available <= 0}>
          <div className="form-grid">
            <label>Valor do PIX (R$)<input required inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
            <label>Observação ou referência do PIX<input required value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="Ex.: PIX conferido no banco" /></label>
          </div>
          <button type="button" className="button secondary team-payout-balance" onClick={() => setAmount((available / 100).toFixed(2).replace('.', ','))}>Usar saldo total</button>
          {!confirmation && error && <p className="form-error" role="alert">{error}</p>}
          <button className="button primary"><Wallet size={15} />Dar baixa no repasse</button>
        </fieldset>
      </form>}
    {confirmation && <dialog ref={dialog} className="dialog" aria-labelledby="team-payout-title" onCancel={event => { event.preventDefault(); if (!saving) setConfirmation(null); }}>
      <header><h2 id="team-payout-title">Confirmar baixa do repasse</h2><button type="button" className="icon-button" disabled={saving} aria-label="Fechar janela" onClick={() => setConfirmation(null)}><X size={18} /></button></header>
      <p className="dialog-description">Confirme após pagar <strong>{money(confirmation.cents)}</strong> para <strong>{confirmation.destination.pixOwner}</strong>. Esse valor será debitado do saldo de {attendant.name}.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={() => setConfirmation(null)}>Voltar</button>
        <button type="button" className="button primary" disabled={saving} onClick={() => void settle()}>{saving ? 'Registrando…' : 'Confirmar PIX já pago'}</button>
      </div>
    </dialog>}
  </section>;
}
