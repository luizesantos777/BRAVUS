import { reportingGatewayCost, partnerGatewayCostLabel } from './partner-business.ts';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, FileImage, LoaderCircle, RotateCcw, X } from 'lucide-react';
import { attendantSaleFee, dateLabel, money, saleEarnings, saleStatusLabel } from './domain.ts';
import type { AdminAttendant, AdminSale, AdminSalesPage, SaleStatus } from './domain.ts';
import type { AdminClient } from './admin-client.ts';
import ReceiptDuplicateWarning from './ReceiptDuplicateWarning.tsx';
import ReceiptPreview from './ReceiptPreview.tsx';
import type { ReceiptView } from './receipts.ts';

function ReviewModal({ title, close, busy = false, children }: { title: string; close: () => void; busy?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="dialog review-dialog" aria-labelledby="review-dialog-title" onCancel={event => { event.preventDefault(); if (!busy) close(); }}><header><h2 id="review-dialog-title">{title}</h2><button type="button" disabled={busy} className="icon-button" aria-label="Fechar janela" onClick={close}><X size={18} /></button></header>{children}</dialog>;
}

function SaleValues({ sale, partner }: { sale: AdminSale; partner: boolean }) {
  const gatewayCost = reportingGatewayCost(sale.amountCents);
  const outcome = sale.cancelledAt ? 'cancelado' : sale.status === 'pending' ? 'a liberar' : sale.status === 'rejected' ? 'recusado' : 'liberado';
  const values: [string, number][] = partner ? [
    ['Valor da venda', sale.amountCents], ['Taxa da venda', sale.feeCents], [`Valor do parceiro ${outcome}`, saleEarnings(sale)],
    ['Custo do gateway Lucro Certo Pay', gatewayCost],
    [sale.status === 'approved' ? 'Lucro Lucro Certo Pay nas taxas' : 'Lucro Lucro Certo Pay projetado', sale.feeCents - gatewayCost],
  ] : [
    ['Valor da venda', sale.amountCents], ['Taxa registrada na venda', sale.feeCents], ['Taxa do atendente', attendantSaleFee(sale)],
    ['Taxa da Lucro Certo Pay', sale.feeCents - attendantSaleFee(sale)], ['Custo do gateway Lucro Certo Pay', gatewayCost],
    [sale.status === 'approved' ? 'Lucro Certo Pay após taxas' : 'Lucro Certo Pay projetado', sale.amountCents - gatewayCost - saleEarnings(sale)],
    [`Comissão ${sale.cancelledAt ? 'cancelada' : sale.status === 'pending' ? 'a liberar' : sale.status === 'rejected' ? 'recusada' : 'liberada'}`, saleEarnings(sale)],
  ];
  return <dl className={'review-values' + (partner ? ' partner-review-values' : '')}>{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>;
}

export default function AdminSales({ client, attendants, refreshKey, resetKey, pendingSalesCount, run, busy, error }: { client: AdminClient; attendants: AdminAttendant[]; refreshKey: unknown; resetKey: number; pendingSalesCount: number; run: (work: () => Promise<unknown>, success: string) => Promise<boolean>; busy: boolean; error: string }) {
  const [status, setStatus] = useState<SaleStatus | 'all'>('pending'), [attendantId, setAttendantId] = useState(''), [page, setPage] = useState(1);
  const [result, setResult] = useState<AdminSalesPage | null>(null), [loading, setLoading] = useState(true), [loadError, setLoadError] = useState('');
  const [decision, setDecision] = useState<{ sale: AdminSale; status: 'approved' | 'rejected' | 'cancelled' | 'refunded' } | null>(null), [note, setNote] = useState(''), [refundAmount, setRefundAmount] = useState(''), [receipt, setReceipt] = useState<ReceiptView | null>(null);
  const [retry, setRetry] = useState(0), previousQuery = useRef<{ client: AdminClient; status: string; attendantId: string; page: number } | null>(null);
  useEffect(() => { setStatus('pending'); setAttendantId(''); setPage(1); }, [resetKey]);
  useEffect(() => {
    let cancelled = false;
    const previous = previousQuery.current;
    if (!previous || previous.client !== client || previous.status !== status || previous.attendantId !== attendantId || previous.page !== page) setLoading(true);
    previousQuery.current = { client, status, attendantId, page }; setLoadError('');
    client.sales(status, attendantId, page).then(value => { if (!cancelled) { const lastPage = Math.max(1, Math.ceil(value.total / value.pageSize)); if (page > lastPage) setPage(lastPage); else setResult(value); } }).catch(cause => { if (!cancelled) setLoadError((cause as Error).message); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [client, status, attendantId, page, refreshKey, resetKey, retry]);
  useEffect(() => () => { if (receipt?.url.startsWith('blob:')) URL.revokeObjectURL(receipt.url); }, [receipt]);
  const partnerSale = (sale: AdminSale) => sale.accountKind === 'partner' || attendants.some(account => account.id === sale.attendantId && account.accountKind === 'partner');
  async function openReceipt(id: string) { try { setReceipt(await client.receipt(id)); } catch (cause) { setLoadError((cause as Error).message); } }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!decision || busy) return;
    const work = decision.status === 'refunded' ? () => client.refundSale(decision.sale.id, refundAmount, note) : decision.status === 'cancelled' ? () => client.cancelSale(decision.sale.id, note) : () => client.reviewSale(decision.sale.id, decision.status as 'approved' | 'rejected', note);
    const success = decision.status === 'refunded' ? 'Estorno registrado. Ajuste lançado no extrato de indicação.' : decision.status === 'cancelled' ? 'Venda cancelada. Faturamento e saldo atualizados.' : decision.status === 'approved' ? partnerSale(decision.sale) ? 'Venda aprovada. Valor do parceiro liberado.' : 'Venda aprovada. Comissão liberada.' : 'Venda recusada. O motivo aparece no portal da conta.';
    if (await run(work, success)) { setDecision(null); setNote(''); setRefundAmount(''); }
  }
  return <section className="panel admin-sales-panel"><div className="admin-heading"><div><h2>Vendas recebidas e pendências históricas</h2><p>Pagamentos automáticos já entram aprovados; confira apenas pendências históricas antes de ajustar o saldo.</p></div><div className="review-tools"><span className="review-count">{result?.total ?? 0} venda(s)</span><button type="button" className="button secondary" onClick={() => { setStatus('all'); setAttendantId(''); setPage(1); setRetry(value => value + 1); }}>Ver todas as vendas recebidas</button></div></div>
    <div className="review-filters"><label>Situação da venda<select value={status} onChange={event => { setStatus(event.target.value as SaleStatus | 'all'); setPage(1); }}><option value="pending">Pendências históricas</option><option value="approved">Aprovadas</option><option value="rejected">Recusadas / canceladas</option><option value="all">Todas</option></select></label><label>Filtrar por atendente<select value={attendantId} onChange={event => { setAttendantId(event.target.value); setPage(1); }}><option value="">Todos os atendentes</option>{attendants.map(attendant => <option key={attendant.id} value={attendant.id}>{attendant.name}</option>)}</select></label></div>
    {pendingSalesCount > 0 && (status !== 'pending' || attendantId !== '' || page !== 1) && <div className="review-hidden-pending"><p>Há {pendingSalesCount} pendência(s) histórica(s) no total. Os filtros atuais podem ocultar registros antigos.</p><button className="button secondary" onClick={() => { setStatus('pending'); setAttendantId(''); setPage(1); }}>Ver pendências históricas</button></div>}
    {loadError && <div className="form-error" role="alert"><span>{loadError}</span><button className="button secondary" onClick={() => setRetry(value => value + 1)}>Tentar carregar vendas novamente</button></div>}
    {loading ? <div className="loading-state"><LoaderCircle size={20} className="spin" />Carregando vendas...</div> : loadError && !result ? <p className="section-description">A lista não pôde ser consultada. Tente carregar novamente para conferir as vendas recebidas.</p> : result?.sales.length ? <div className="review-list">{result.sales.map(sale => <article className="review-sale" key={sale.id} data-sale-id={sale.id}>
      <div className="review-sale-heading"><div><strong>{sale.attendantName}</strong><small>{dateLabel(sale.date)} às {sale.time} · {sale.checkoutName}</small></div><span className={`sale-status ${sale.status}`}>{saleStatusLabel(sale)}</span></div>
      <ReceiptDuplicateWarning sale={sale} />
      <SaleValues sale={sale} partner={partnerSale(sale)} />
      <p className="review-note">Custo do gateway de {partnerGatewayCostLabel()}. {partnerSale(sale) && <>A diferença entre a taxa registrada nesta venda e esse custo compõe o lucro Lucro Certo Pay nas taxas. O restante da venda fica para o parceiro. </>}Só vendas aprovadas entram no fechamento.</p>
      {sale.note && <p className="review-note">{sale.note}</p>}{sale.reviewNote && <p className="review-note"><strong>{sale.cancelledAt ? 'Motivo do cancelamento' : sale.status === 'rejected' ? 'Motivo da recusa' : 'Observação da análise'}:</strong> {sale.reviewNote}</p>}
      <div className="review-actions"><button className="button secondary" onClick={() => void openReceipt(sale.receiptId)}><FileImage size={14} />Ver comprovante</button>{sale.status === 'pending' && <><button className="button secondary reject-sale" disabled={busy} onClick={() => { setDecision({ sale, status: 'rejected' }); setNote(''); }}><X size={14} />Recusar venda</button><button className="button primary" disabled={busy} onClick={() => { setDecision({ sale, status: 'approved' }); setNote(''); }}><Check size={14} />Aprovar pendência histórica</button></>}{sale.status === 'approved' && <><button className="button secondary reject-sale" disabled={busy} onClick={() => { setDecision({ sale, status: 'refunded' }); setNote(''); setRefundAmount(''); }}><RotateCcw size={14} />Estornar</button><button className="button secondary reject-sale" disabled={busy} onClick={() => { setDecision({ sale, status: 'cancelled' }); setNote(''); }}><X size={14} />Cancelar venda aprovada</button></>}</div>
    </article>)}</div> : <div className="empty"><Check size={28} /><h3>Nenhuma venda nesta lista</h3><p>Os registros históricos de atendentes e parceiros aparecerão aqui para revisão.</p></div>}
    {result && result.total > result.pageSize && <div className="review-pagination"><button className="button secondary" disabled={page === 1 || loading} onClick={() => setPage(page - 1)}><ChevronLeft size={14} />Anterior</button><span>Página {page} de {Math.ceil(result.total / result.pageSize)}</span><button className="button secondary" disabled={page * result.pageSize >= result.total || loading} onClick={() => setPage(page + 1)}>Próxima<ChevronRight size={14} /></button></div>}
    {decision && <ReviewModal title={decision.status === 'refunded' ? 'Estornar venda aprovada' : decision.status === 'cancelled' ? 'Cancelar venda aprovada' : decision.status === 'approved' ? 'Aprovar pendência histórica' : 'Recusar pendência histórica'} busy={busy} close={() => setDecision(null)}><p className="dialog-description">Venda de <strong>{money(decision.sale.amountCents)}</strong> de {decision.sale.attendantName}. {decision.status === 'refunded' ? <>O estorno recalcula a comissão de indicação pela regra original e lança apenas a diferença no extrato do indicador; o saldo disponível fica no mínimo em zero.</> : decision.status === 'cancelled' ? <>{partnerSale(decision.sale) ? 'O valor do parceiro de' : 'A comissão de'} {money(saleEarnings(decision.sale))} será {partnerSale(decision.sale) ? 'retirado' : 'retirada'} do saldo, e a venda sairá do faturamento aprovado e do ranking. Repasses já pagos permanecem no histórico; o saldo pode ficar negativo. Pedidos históricos sem cobertura precisam ser cancelados antes de confirmar pagamentos. O registro e o comprovante da venda serão preservados.</> : decision.status === 'approved' ? partnerSale(decision.sale) ? 'A aprovação libera o valor da venda, já descontada a taxa da venda de 12% + R$ 2,00, no saldo do parceiro.' : 'A aprovação libera a comissão no saldo do atendente.' : partnerSale(decision.sale) ? 'A venda não gerará saldo para o parceiro. Informe o motivo da recusa.' : 'A venda não gerará comissão. Informe o motivo para o atendente.'}</p>{decision.status === 'approved' && <ReceiptDuplicateWarning sale={result?.sales.find(sale => sale.id === decision.sale.id) ?? decision.sale} />}<form className="admin-form" onSubmit={submit}>{decision.status === 'refunded' && <label>Valor estornado (R$)<input aria-label="Valor estornado da venda" inputMode="decimal" required value={refundAmount} onChange={event => setRefundAmount(event.target.value)} placeholder="Ex.: 100,00" /></label>}<label>{decision.status === 'refunded' ? 'Referência do estorno (opcional)' : decision.status === 'cancelled' ? 'Motivo do cancelamento' : decision.status === 'rejected' ? 'Motivo da recusa' : 'Observação da aprovação (opcional)'}<textarea required={decision.status !== 'approved' && decision.status !== 'refunded'} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => setDecision(null)}>Voltar</button><button className="button primary" disabled={busy}>{busy && <LoaderCircle size={14} className="spin" />}{decision.status === 'refunded' ? 'Registrar estorno' : decision.status === 'cancelled' ? 'Confirmar cancelamento da venda' : decision.status === 'approved' ? 'Confirmar aprovação histórica' : 'Confirmar recusa'}</button></div></form></ReviewModal>}
    {receipt && <ReviewModal title="Comprovante da venda" close={() => setReceipt(null)}><ReceiptPreview receipt={receipt} imageAlt="Comprovante da venda" /></ReviewModal>}
  </section>;
}
