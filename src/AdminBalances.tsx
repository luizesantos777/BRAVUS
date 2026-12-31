import type { ReactNode } from 'react';
import { partnerGatewayCostLabel } from './partner-business.ts';
import PartnerAdsNotice from './PartnerAdsNotice.tsx';
import { money, partnerTariffAt, partnerTariffLabel, dateLabel } from './domain.ts';
import type { PartnerAdminAttendant } from './partner-admin-domain.ts';

export default function AdminBalances({ attendants, selected, select, team = false, children }: { attendants: PartnerAdminAttendant[]; selected: string; select: (id: string) => void; team?: boolean; children?: ReactNode }) {
  const shown = attendants.filter(item => !selected || item.id === selected);
  return <section className="panel admin-balances">
    <div className="admin-heading"><div><h2>{team ? 'Faturamento e saldo por atendente' : 'Faturamento, lucro e saldo por conta'}</h2><p>{team ? 'Todo o histórico da sua equipe, incluindo acessos revogados.' : 'Todo o histórico de atendentes e parceiros, incluindo acessos revogados.'}</p></div></div>
    <label className="balance-filter">Atendente dos saldos<select aria-label="Atendente dos saldos" value={selected} onChange={event => select(event.target.value)}><option value="">Todos os atendentes</option>{attendants.map(item => <option key={item.id} value={item.id}>{item.name}{!item.active ? ' (acesso revogado)' : ''}</option>)}</select></label>
    <p className="section-description">{team ? 'O faturamento inclui vendas aprovadas. O saldo de cada atendente considera taxas, ADS, ajustes e pagamentos registrados.' : 'O faturamento inclui vendas aprovadas. O lucro dos parceiros considera a tarifa vigente na data de cada venda e os ADS registrados. Os ADS dos parceiros não reduzem o saldo de repasse; os ajustes financeiros e os pagamentos já realizados continuam identificados separadamente.'}</p>
    <div className="attendant-balances">{shown.map(item => <article className="attendant-balance" key={item.id}>
      <header><h3>{item.name}</h3><span className={`payout-badge ${item.active ? 'paid' : 'cancelled'}`}>{item.active ? 'Ativo' : 'Acesso revogado'}</span></header>
      {item.accountKind === 'partner' && <p className="checkout-tariff">Parceiro · Taxa atual de {partnerTariffLabel(item.partnerFeeRules)} por venda{partnerTariffAt(item.partnerFeeRules).effectiveFrom ? ' · Desde ' + dateLabel(partnerTariffAt(item.partnerFeeRules).effectiveFrom!) : ''} · Novos repasses sem taxa de saque.</p>}
      {item.accountKind === 'partner' && <PartnerAdsNotice />}
      {item.historicalTariffCheck && <section className="financial-explanation" aria-label="Conferência de taxas de todo o histórico"><strong>Conferência · 15% + R$ 3,00 até 12/12 · 20% + R$ 3,00 desde 13/12/2026</strong><p>{item.historicalTariffCheck.count} venda(s) aprovada(s) · Faturamento: {money(item.historicalTariffCheck.grossCents)} · Taxas gravadas: {money(item.historicalTariffCheck.actualFeeCents)} · Taxas esperadas: {money(item.historicalTariffCheck.expectedFeeCents)}.</p><p>{item.historicalTariffCheck.count === 0 ? 'Não há vendas aprovadas no histórico.' : item.historicalTariffCheck.actualFeeCents === item.historicalTariffCheck.expectedFeeCents ? 'As taxas do histórico conferem com a regra solicitada.' : 'Há diferença nas taxas do histórico: ' + money(item.historicalTariffCheck.expectedFeeCents - item.historicalTariffCheck.actualFeeCents) + '. Confira a conta antes de realizar um repasse.'}</p></section>}
      <dl>
        <div><dt>Faturamento aprovado</dt><dd>{money(item.finance.grossCents)}</dd><small>{item.finance.count} venda(s) aprovada(s)</small></div>
        <div><dt>{item.accountKind === 'partner' ? 'Valor do parceiro após as taxas de venda' : 'Comissão após taxas das vendas'}</dt><dd>{money(item.finance.commissionCents)}</dd></div>
        {item.accountKind === 'partner' && <>
          {!!item.finance.teamMarginCents && <div><dt>Margem nas vendas da equipe</dt><dd>{money(item.finance.teamMarginCents)}</dd></div>}
          <div><dt>Taxas das vendas (conforme a data)</dt><dd>{money(item.finance.transactionFeeCents)}</dd></div>
          <div><dt>Custo do gateway Lucro Certo Pay</dt><dd>{item.business ? money(item.business.gatewayCostCents) : '—'}</dd><small>{partnerGatewayCostLabel()}</small></div>
          <div className={item.business && item.business.profitCents < 0 ? 'negative' : 'partner-profit'}><dt>Lucro Lucro Certo Pay nas taxas</dt><dd>{item.business ? money(item.business.profitCents) : '—'}</dd><small>Taxas cobradas nas vendas menos o custo do gateway</small></div>
          <div><dt>ADS próprios do parceiro</dt><dd>{item.marketing ? money(item.marketing.ownAdsCents) : '—'}</dd></div>
          <div className={item.marketing && item.marketing.profitCents < 0 ? 'negative' : 'partner-profit'}><dt>Lucro do parceiro após ADS</dt><dd>{item.marketing ? money(item.marketing.profitCents) : '—'}</dd><small>Vendas aprovadas menos as tarifas do período e os ADS registrados</small></div>
          <div><dt>ROI do parceiro</dt><dd>{item.marketing?.roiPercent == null ? '—' : new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(item.marketing.roiPercent) + '%'}</dd></div>
        </>}
        <div><dt>{item.accountKind === 'partner' ? 'ADS registrados pela administração (controle)' : 'ADS e ajustes'}</dt><dd>{money(item.accountKind === 'partner' ? item.finance.adsCents : (item.finance.adsDebitedCents ?? item.finance.adsCents) + item.finance.withdrawalFeeCents - (item.finance.paidPayoutCents - item.finance.paidPayoutNetCents))}</dd></div>
        {item.accountKind === 'partner' && <div><dt>Ajustes financeiros (sem ADS)</dt><dd>{money(item.finance.withdrawalFeeCents - (item.finance.paidPayoutCents - item.finance.paidPayoutNetCents))}</dd></div>}
        <div><dt>{item.accountKind === 'partner' ? 'Taxas históricas de repasse' : 'Taxas de saque já debitadas'}</dt><dd>{money(item.finance.paidPayoutCents - item.finance.paidPayoutNetCents)}</dd></div>
        <div><dt>PIX já pagos</dt><dd>{money(item.finance.paidPayoutNetCents)}</dd></div>
        <div className={`balance-available ${item.finance.availableCents < 0 ? 'negative' : ''}`}><dt>Saldo disponível para repasse</dt><dd>{money(item.finance.availableCents)}</dd></div>
      </dl>
      {item.finance.pendingSalesCount > 0 && <p>{item.finance.pendingSalesCount} pendência(s) histórica(s): {money(item.finance.pendingSalesCents)}. Esses registros aguardam revisão histórica.</p>}
      {!team && item.finance.availableCents > 0 && item.finance.pendingPayoutCents === 0 && <p>Há saldo disponível para um repasse manual da administração.</p>}
      {item.finance.availableCents < 0 && <p>O saldo ficou negativo após os custos e pagamentos registrados. Confira as vendas, os custos e os repasses.</p>}
    </article>)}</div>
    {!shown.length && <p className="section-description">Nenhum atendente encontrado.</p>}
    {children}
  </section>;
}
