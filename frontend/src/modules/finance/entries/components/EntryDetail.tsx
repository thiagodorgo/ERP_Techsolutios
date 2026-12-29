import { Check, Lock, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { StatusPill } from "../../../../components/patterns";
import { formatBRL, formatDueDate } from "../../titles/financial-titles.adapter";
import type { FinancialEntry } from "../financial-entries.types";
import { paymentMethodLabel } from "../useFinanceActions";

// B-SAN3-12b — detalhe do LANÇAMENTO, aberto logo abaixo da linha do extrato/conciliação: propriedades e a ação de
// conciliar (F7: só com `financial_entries:update`) ou de DESFAZER (só com `canUnreconcile`, a política calculada pelo
// servidor para o ator). F20: no lançamento conciliado, "Estornar" e "Excluir" aparecem desabilitados com a frase — o
// servidor já recusa estorno/exclusão de conciliado (422 entry_reconciled), e o estorno pela tela é do B-SAN3-24.

export const RECONCILED_LOCK_PHRASE =
  "Este lançamento está conciliado. Para estornar ou excluir, um administrador (ou o Financeiro, se a organização permitir) precisa desfazer a conciliação.";

export function reconciliationPill(entry: Pick<FinancialEntry, "reconciled" | "divergenceType">) {
  if (!entry.reconciled) return <StatusPill label="A conciliar" bg="var(--tela-info-fundo)" fg="var(--tela-info)" dot="var(--tela-info-vivo)" />;
  if (entry.divergenceType === "value") return <StatusPill label="Com ressalva · valor" bg="var(--tela-aviso-fundo)" fg="var(--tela-aviso)" dot="var(--tela-aviso-vivo)" />;
  if (entry.divergenceType === "date") return <StatusPill label="Com ressalva · data" bg="var(--tela-aviso-fundo)" fg="var(--tela-aviso)" dot="var(--tela-aviso-vivo)" />;
  return <StatusPill label="Conciliado" bg="var(--tela-sucesso-fundo)" fg="var(--tela-ok-marca)" dot="var(--tela-ok-vivo)" />;
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

const heading = { fontSize: 11, fontWeight: 800, color: "var(--tela-texto-3)", letterSpacing: ".06em", textTransform: "uppercase" } as const;

export function EntryDetail({
  entry,
  accountName,
  canReconcile,
  canUnreconcile,
  canReverse,
  canDelete,
  busy,
  message,
  undoReasonFor,
  onReconcile,
  onUnreconcile,
  onReverse,
  onDelete,
}: {
  readonly entry: FinancialEntry;
  readonly accountName: string | null;
  readonly canReconcile: boolean;
  readonly canUnreconcile: boolean;
  readonly canReverse: boolean;
  readonly canDelete: boolean;
  readonly busy: boolean;
  readonly message: string | null;
  /** O servidor pediu o motivo para desfazer (conta desativada): qual das duas ações espera por ele. */
  readonly undoReasonFor?: "reverse" | "delete";
  readonly onReconcile: () => void;
  readonly onUnreconcile: () => void;
  readonly onReverse: (reason?: string) => void;
  readonly onDelete: (reason?: string) => void;
}) {
  const incoming = entry.direction === "in";
  const [undoReason, setUndoReason] = useState("");
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <h4 style={heading}>Lançamento</h4>
          <Field label="Data">{formatDueDate(entry.occurredAt)}</Field>
          {entry.description ? <Field label="Descrição">{entry.description}</Field> : null}
          {entry.category ? <Field label="Categoria">{entry.category}</Field> : null}
          <Field label="Origem">{entry.titleId ? "Baixa de título" : "Lançamento sem título vinculado"}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <h4 style={heading}>Conta e valor</h4>
          {accountName ? <Field label="Conta">{accountName}</Field> : null}
          <Field label="Meio">{paymentMethodLabel(entry.paymentMethod)}</Field>
          <Field label="Valor">
            <b style={{ color: incoming ? "var(--tela-ok-marca)" : "var(--tela-perigo)" }}>{`${incoming ? "entrada +" : "saída −"}${formatBRL(entry.amount)}`}</b>
          </Field>
        </div>
        <div className="pat-ab-detail-col">
          <h4 style={heading}>Conciliação</h4>
          <Field label="Situação">{reconciliationPill(entry)}</Field>
          {entry.reconciliationRef ? <Field label="Ref. do extrato">{entry.reconciliationRef}</Field> : null}
          {entry.reconciledAt ? <Field label="Conciliado em">{formatDueDate(entry.reconciledAt)}</Field> : null}
        </div>
      </div>

      {message ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {message}
        </div>
      ) : null}

      {undoReasonFor ? (
        <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
          <label className="pat-ab-detail-field" style={{ width: "100%" }}>
            <span className="pat-ab-detail-label">Motivo (obrigatório)</span>
            <textarea
              className="ui-input"
              value={undoReason}
              maxLength={500}
              rows={2}
              onChange={(event) => setUndoReason(event.currentTarget.value)}
            />
          </label>
          <button
            type="button"
            className="pat-btn pat-btn--primary"
            disabled={busy || undoReason.trim() === ""}
            onClick={() => (undoReasonFor === "reverse" ? onReverse(undoReason.trim()) : onDelete(undoReason.trim()))}
          >
            {undoReasonFor === "reverse" ? "Confirmar estorno" : "Confirmar exclusão"}
          </button>
        </div>
      ) : null}

      <div className="pat-ab-detail-actions">
        {!entry.reconciled && canReconcile ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={onReconcile} disabled={busy}>
            <Check size={14} aria-hidden="true" />
            Conciliar
          </button>
        ) : null}
        {entry.reconciled && canReconcile && canUnreconcile ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={onUnreconcile} disabled={busy}>
            <Undo2 size={14} aria-hidden="true" />
            Desfazer conciliação
          </button>
        ) : null}
        {entry.reconciled ? (
          <>
            <button type="button" className="pat-btn" disabled aria-describedby={`trava-${entry.id}`}>
              Estornar
            </button>
            <button type="button" className="pat-btn" disabled aria-describedby={`trava-${entry.id}`}>
              Excluir
            </button>
          </>
        ) : (
          <>
            {!entry.reconciled && canReverse ? (
              <button type="button" className="pat-btn" onClick={() => onReverse()} disabled={busy}>
                <Undo2 size={14} aria-hidden="true" />
                Estornar
              </button>
            ) : null}
            {!entry.reconciled && canDelete ? (
              <button type="button" className="pat-btn" onClick={() => onDelete()} disabled={busy}>
                Excluir
              </button>
            ) : null}
          </>
        )}
        {!canReconcile ? (
          <span className="pat-cell-muted" style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Lock size={13} aria-hidden="true" /> Seu perfil só consulta o extrato.
          </span>
        ) : null}
      </div>
      {entry.reconciled ? (
        <p id={`trava-${entry.id}`} style={{ fontSize: 12, color: "var(--tela-texto-3)", margin: 0 }}>
          {RECONCILED_LOCK_PHRASE}
        </p>
      ) : null}
    </div>
  );
}
