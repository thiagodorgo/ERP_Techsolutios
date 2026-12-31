import { ArrowDownRight, ArrowUpRight, Link2, Lock } from "lucide-react";
import type { ReactNode } from "react";

import { formatBRL, formatDueDate, getTitleStatusLabel } from "../../titles/financial-titles.adapter";
import type { FinancialTitle } from "../../titles/financial-titles.types";
import { titleOpenBalance } from "../useFinanceActions";

// B-SAN3-12b — detalhe do TÍTULO, aberto logo abaixo da linha (D-PADRAO-BLOCOS-CLICAVEIS): propriedades + a ação da
// baixa. A baixa SAIU do menu ⋮ e vive aqui (B2 do plano v2). "Registrar recebimento/pagamento" só com
// `financial_entries:create` e em título que não está quitado nem cancelado (F7). Campo sem dado não é renderizado (F19).

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

// B-J4-FINANCEIRO-DIA — detalhe do título também edita e exclui (CA-04/CA-05). "Baixa ativa" é derivada do
// paidAmount > 0 com título ainda não quitado/cancelado: o campo não existe no DTO, e o servidor responde o erro
// correspondente. Editar/Excluir só em título aberto; o patch NUNCA leva status/paid_amount/competencia/direction/party_type.
export function TitleDetail({
  title,
  canPay,
  canUpdate,
  canDelete,
  onPay,
  onUpdate,
  onDelete,
}: {
  readonly title: FinancialTitle;
  readonly canPay: boolean;
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
  readonly onPay: () => void;
  readonly onUpdate: () => void;
  readonly onDelete: () => void;
}) {
  const receivable = title.direction === "receivable";
  const open = titleOpenBalance(title);
  const terminal = title.status === "paid" || title.status === "cancelled";
  const hasActiveBaixa = title.paidAmount > 0 && !terminal;
  const ActionIcon = receivable ? ArrowUpRight : ArrowDownRight;

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <h4 style={{ fontSize: 11, fontWeight: 800, color: "var(--tela-texto-3)", letterSpacing: ".06em", textTransform: "uppercase" }}>Título</h4>
          {title.document ? <Field label="Documento">{title.document}</Field> : null}
          <Field label={receivable ? "Cliente" : "Fornecedor"}>{title.partyName}</Field>
          {title.installmentLabel ? <Field label="Parcela">{title.installmentLabel}</Field> : null}
          {title.category ? <Field label="Categoria">{title.category}</Field> : null}
          {title.description ? <Field label="Descrição">{title.description}</Field> : null}
          <Field label="Vencimento">{formatDueDate(title.dueDate)}</Field>
          <Field label="Situação">{title.overdue && !terminal ? "Vencido" : getTitleStatusLabel(title.status)}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <h4 style={{ fontSize: 11, fontWeight: 800, color: "var(--tela-texto-3)", letterSpacing: ".06em", textTransform: "uppercase" }}>Valores</h4>
          <Field label="Valor">{formatBRL(title.amount)}</Field>
          <Field label={receivable ? "Já recebido" : "Já pago"}>{formatBRL(title.paidAmount)}</Field>
          {(title.abatementAmount ?? 0) > 0 ? <Field label="Abatimento">{formatBRL(title.abatementAmount ?? 0)}</Field> : null}
          {(title.legacyDifferenceAmount ?? 0) > 0 ? <Field label="Diferença do sistema antigo">{formatBRL(title.legacyDifferenceAmount ?? 0)}</Field> : null}
          <Field label="Saldo em aberto">
            <b style={{ color: open === 0 ? "var(--tela-ok-marca)" : "var(--text-strong)" }}>{open === null ? "Indisponível" : formatBRL(open)}</b>
          </Field>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {canPay && !terminal ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={onPay}>
            <ActionIcon size={14} aria-hidden="true" />
            {receivable ? "Registrar recebimento" : "Registrar pagamento"}
          </button>
        ) : null}
        {canUpdate && !terminal ? (
          <button type="button" className="pat-btn" onClick={onUpdate}>
            Editar
          </button>
        ) : null}
        {canDelete && !terminal && !hasActiveBaixa ? (
          <button type="button" className="pat-btn" onClick={onDelete}>
            Excluir
          </button>
        ) : canDelete && !terminal && hasActiveBaixa ? (
          <button type="button" className="pat-btn" disabled aria-describedby={`trava-titulo-${title.id}`}>
            Excluir
          </button>
        ) : null}
        {title.workOrderId ? (
          <a className="pat-btn" href={`/work-orders/${encodeURIComponent(title.workOrderId)}`}>
            <Link2 size={14} aria-hidden="true" /> Ver a ordem de serviço
          </a>
        ) : null}
        {!canPay ? (
          <span className="pat-cell-muted" style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Lock size={13} aria-hidden="true" /> Seu perfil só consulta os títulos e o extrato.
          </span>
        ) : terminal ? (
          <span className="pat-cell-muted" style={{ fontSize: 12 }}>
            {title.status === "paid" ? "Título quitado." : "Título cancelado."}
          </span>
        ) : null}
      </div>
      {canDelete && hasActiveBaixa ? (
        <p id={`trava-titulo-${title.id}`} style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
          Há uma baixa ativa neste título. Estorne a baixa antes de excluir o título.
        </p>
      ) : null}
    </div>
  );
}
