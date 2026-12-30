// clseguro-2812 · B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — painel da AGENDA DE
// PARCELAS do seguro da frota. Fluxo do dono: a pessoa informa a 1ª data e a quantidade → o sistema
// SUGERE datas e valores (GET preview, resíduo de centavos nas primeiras; dia 29/30/31 cai no último dia
// do mês curto) → ela CORRIGE na grade antes de gravar → grava (POST), UMA conta a pagar por parcela,
// UMA VEZ SÓ. A soma das parcelas tem de ser IGUAL ao prêmio (em centavos): o botão de gravar só habilita
// com a soma exata. Parcela paga não muda; retirar a agenda tira TODAS as não pagas (ou nenhuma).
// §7: estados loading / acesso não permitido / dados desatualizados + feedback inline (Alert; DS sem toast).
// Sem import de .css: estilo inline com as variáveis do design system (como o PayableToggle).
import type { CSSProperties } from "react";
import { useState } from "react";
import { Banknote, CalendarClock, Undo2 } from "lucide-react";

import { Alert, Badge, Button, Input, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatBRL, parseAmountInput } from "../../../finance/titles/financial-titles.adapter";
import {
  MAX_INSTALLMENTS,
  launchInsuranceSchedule,
  previewInsuranceSchedule,
  removeInsuranceSchedule,
  validatePlan,
} from "../insurance-schedule.service";
import type {
  InsuranceScheduleDraftRow,
  InsuranceSchedulePreview,
} from "../insurance-schedule.types";
import { useInsuranceSchedule } from "../useInsuranceSchedule";
import type { InsuranceApiContext } from "../insurance.types";

const wrapStyle: CSSProperties = {
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-8)",
  background: "var(--surface-panel)",
  padding: "var(--space-12)",
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-10)",
};
const titleRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-6)" };
const titleStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, margin: 0 };
const hintStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", margin: 0 };
const detailStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const planGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-10)" };
const actionsStyle: CSSProperties = { display: "flex", gap: "var(--space-8)", justifyContent: "flex-end", flexWrap: "wrap" };
const listStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-6)" };
const rowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-8)", flexWrap: "wrap" };
const gridHeaderStyle: CSSProperties = { display: "grid", gridTemplateColumns: "64px 1fr 140px", gap: "var(--space-8)", fontSize: "var(--text-xs)", color: "var(--text-secondary)" };
const gridRowStyle: CSSProperties = { display: "grid", gridTemplateColumns: "64px 1fr 140px", gap: "var(--space-8)", alignItems: "center" };
const totalRowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-8)", fontWeight: 700, fontSize: "var(--text-sm)" };

const STATUS_LABEL: Record<string, string> = {
  open: "Em aberto",
  scheduled: "Agendado",
  partially_paid: "Parcial",
  paid: "Pago",
  in_dispute: "Em contestação",
  cancelled: "Cancelado",
};
function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? "Em aberto";
}
function statusTone(status: string): "success" | "warning" | "default" {
  if (status === "paid") return "success";
  if (status === "partially_paid" || status === "in_dispute") return "warning";
  return "default";
}

// ISO → valor de <input type="date"> (YYYY-MM-DD).
function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}
// ISO → DD/MM/YYYY (leitura pt-BR).
function formatDueDate(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}
const brl = (amount: number) => amount.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const emCentavos = (amount: number) => Math.round(amount * 100);

export function InsuranceInstallmentsPanel({
  context,
  policyId,
  valor,
  vigenciaInicio,
  canCreate,
  canRemove,
}: {
  readonly context: InsuranceApiContext;
  readonly policyId: string;
  readonly valor: number; // prêmio em reais (a soma das parcelas tem de bater ao centavo)
  readonly vigenciaInicio?: string; // sugere a 1ª data de vencimento
  readonly canCreate: boolean; // financial_titles:create + tela
  readonly canRemove: boolean; // financial_titles:update
}) {
  const { schedule, loading, refresh } = useInsuranceSchedule(context, policyId);
  const temAgenda = schedule.installments.length > 0;

  const [formOpen, setFormOpen] = useState(false);
  const [firstDueDate, setFirstDueDate] = useState(toDateInputValue(vigenciaInicio));
  const [count, setCount] = useState("3");
  const [grid, setGrid] = useState<InsuranceScheduleDraftRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  const premioCentavos = emCentavos(valor);
  const somaGradeCentavos = (grid ?? []).reduce((soma, linha) => soma + emCentavos(parseAmountInput(linha.amount)), 0);
  const somaBate = grid !== null && grid.length > 0 && somaGradeCentavos === premioCentavos;

  function openForm() {
    setFeedback(null);
    setError(null);
    setGrid(null);
    setFirstDueDate(toDateInputValue(vigenciaInicio));
    setFormOpen(true);
  }
  function closeForm() {
    setFormOpen(false);
    setGrid(null);
    setError(null);
  }

  // SUGERIR: o servidor calcula datas/valores (nada grava) e a pessoa corrige na grade.
  async function handlePreview() {
    const problemas = validatePlan(firstDueDate, count);
    if (problemas.length > 0) {
      setError(problemas[0]);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const preview: InsuranceSchedulePreview = await previewInsuranceSchedule(context, policyId, firstDueDate, Number(count));
      setGrid(
        preview.installments.map((parcela) => ({
          label: parcela.label,
          dueDate: toDateInputValue(parcela.dueDate),
          amount: brl(parcela.amount),
        })),
      );
    } catch (err) {
      setError(scheduleErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // GRAVAR: manda a grade CORRIGIDA (soma exata ao centavo). Uma conta por parcela, uma vez só.
  async function handleLaunch() {
    if (!grid || !somaBate) return;
    setError(null);
    setFeedback(null);
    setBusy(true);
    try {
      await launchInsuranceSchedule(context, policyId, {
        installments: grid.map((linha) => ({ due_date: linha.dueDate, amount: parseAmountInput(linha.amount) })),
      });
      setFeedback({ tone: "success", text: "Agenda de parcelas gravada em contas a pagar." });
      setFormOpen(false);
      setGrid(null);
      await refresh();
    } catch (err) {
      setFeedback({ tone: "danger", text: scheduleErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  // RETIRAR: todas as não pagas, ou nenhuma. Parcela paga fica de pé.
  async function handleRemove() {
    if (typeof window !== "undefined" && typeof window.confirm === "function" &&
      !window.confirm("Retirar as parcelas não pagas desta apólice de contas a pagar?")) return;
    setFeedback(null);
    setBusy(true);
    try {
      const { removed, kept } = await removeInsuranceSchedule(context, policyId);
      setFeedback({
        tone: "success",
        text: kept > 0
          ? `${removed} parcela(s) não paga(s) retirada(s); ${kept} paga(s) permanece(m).`
          : `${removed} parcela(s) retirada(s) de contas a pagar.`,
      });
      await refresh();
    } catch (err) {
      setFeedback({ tone: "danger", text: removeErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  function updateRow(index: number, patch: Partial<InsuranceScheduleDraftRow>) {
    setGrid((atual) => (atual ? atual.map((linha, i) => (i === index ? { ...linha, ...patch } : linha)) : atual));
  }

  return (
    <section style={wrapStyle} aria-label="Parcelas a pagar do seguro">
      <div style={titleRowStyle}>
        <CalendarClock size={15} aria-hidden style={{ color: "var(--text-secondary)" }} />
        <h4 style={titleStyle}>Parcelas a pagar</h4>
      </div>

      {feedback ? (
        <Alert title={feedback.tone === "success" ? "Tudo certo" : "Ação não concluída"} tone={feedback.tone === "success" ? "info" : "danger"}>
          {feedback.text}
        </Alert>
      ) : null}

      {schedule.forbidden ? (
        <p style={detailStyle} role="status">
          Acesso não permitido: você não tem permissão para ver as parcelas a pagar deste seguro.
        </p>
      ) : loading ? (
        <Skeleton lines={2} />
      ) : temAgenda ? (
        // AGENDA GRAVADA — estado derivado do backend (D-007). Prêmio total + cada parcela com vencimento,
        // valor e situação. Parcela paga aparece como "Pago" (não muda).
        <div style={listStyle}>
          <div style={totalRowStyle}>
            <span style={detailStyle}>Prêmio total em contas a pagar</span>
            <span>{formatBRL(schedule.totalAmountCents / 100)}</span>
          </div>
          {schedule.installments.map((parcela) => (
            <div key={parcela.titleId} style={rowStyle}>
              <span style={detailStyle}>
                <strong style={{ color: "var(--text-primary)" }}>{parcela.label ?? "Parcela"}</strong>
                {" · vence "}
                {formatDueDate(parcela.dueDate)}
                {" · "}
                {formatBRL(parcela.amount)}
                {parcela.paidAmount > 0 ? ` · pago ${formatBRL(parcela.paidAmount)}` : ""}
              </span>
              <Badge tone={statusTone(parcela.status)}>{statusLabel(parcela.status)}</Badge>
            </div>
          ))}
          {canRemove ? (
            <div style={actionsStyle}>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void handleRemove()} aria-label="Retirar parcelas não pagas">
                <Undo2 size={14} aria-hidden /> Retirar não pagas
              </Button>
            </div>
          ) : null}
        </div>
      ) : formOpen ? (
        // SEM AGENDA + formulário aberto: 1ª data + quantidade → Sugerir → grade corrigível → Gravar.
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-10)" }}>
          {error ? (
            <Alert title="Revise os campos" tone="danger">
              {error}
            </Alert>
          ) : null}

          {!grid ? (
            <>
              <div style={planGridStyle}>
                <Input
                  label="1º vencimento *"
                  type="date"
                  value={firstDueDate}
                  onChange={(event) => setFirstDueDate(event.target.value)}
                />
                <Input
                  label="Quantidade de parcelas *"
                  inputMode="numeric"
                  value={count}
                  maxLength={2}
                  helper={`De 1 a ${MAX_INSTALLMENTS}.`}
                  onChange={(event) => setCount(event.target.value)}
                />
              </div>
              <p style={hintStyle}>
                Prêmio de {formatBRL(valor)}. Vamos sugerir as datas (dia 29/30/31 cai no último dia do mês
                curto) e os valores, com o resíduo de centavos nas primeiras parcelas. Você confere e ajusta
                antes de gravar.
              </p>
              <div style={actionsStyle}>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={closeForm}>
                  Cancelar
                </Button>
                <Button type="button" size="sm" disabled={busy} onClick={() => void handlePreview()}>
                  {busy ? "Sugerindo…" : "Sugerir parcelas"}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div style={gridHeaderStyle}>
                <span>Parcela</span>
                <span>Vencimento</span>
                <span style={{ textAlign: "right" }}>Valor (R$)</span>
              </div>
              {grid.map((linha, index) => (
                <div key={linha.label} style={gridRowStyle}>
                  <span style={detailStyle}>{linha.label}</span>
                  <Input
                    aria-label={`Vencimento da parcela ${linha.label}`}
                    type="date"
                    value={linha.dueDate}
                    onChange={(event) => updateRow(index, { dueDate: event.target.value })}
                  />
                  <Input
                    aria-label={`Valor da parcela ${linha.label}`}
                    inputMode="decimal"
                    value={linha.amount}
                    maxLength={16}
                    onChange={(event) => updateRow(index, { amount: event.target.value })}
                  />
                </div>
              ))}
              <div style={totalRowStyle}>
                <span style={detailStyle}>Soma das parcelas</span>
                <span style={{ color: somaBate ? "var(--text-primary)" : "var(--danger, #b42318)" }}>
                  {formatBRL(somaGradeCentavos / 100)}
                </span>
              </div>
              {somaBate ? null : (
                <Alert title="A soma não fecha" tone="warning">
                  A soma das parcelas tem de ser exatamente {formatBRL(valor)} (o prêmio). Ajuste os valores
                  para liberar a gravação.
                </Alert>
              )}
              <div style={actionsStyle}>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setGrid(null)}>
                  Refazer sugestão
                </Button>
                <Button type="button" size="sm" disabled={busy || !somaBate} onClick={() => void handleLaunch()}>
                  {busy ? "Gravando…" : "Gravar agenda"}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        // SEM AGENDA — CTA para gerar as parcelas (gated financial_titles:create pelo pai).
        <div style={rowStyle}>
          <span style={detailStyle}>
            <Banknote size={13} aria-hidden style={{ verticalAlign: "-2px" }} /> Esta apólice ainda não tem
            parcelas em contas a pagar.
          </span>
          {canCreate ? (
            <Button type="button" size="sm" disabled={busy} onClick={openForm} aria-label="Gerar parcelas a pagar">
              <CalendarClock size={14} aria-hidden /> Gerar parcelas
            </Button>
          ) : null}
        </div>
      )}

      {schedule.source === "fallback" && !schedule.forbidden ? (
        <Alert title="Dados podem estar desatualizados" tone="warning">
          Não foi possível confirmar as parcelas a pagar deste seguro agora. Reabra a tela para tentar de novo.
        </Alert>
      ) : null}
    </section>
  );
}

// Mensagens de erro de negócio (reason do backend → PT-BR claro; nunca vaza corpo cru).
function scheduleErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.reason) {
      case "installment_sum_mismatch":
        return "A soma das parcelas não fecha com o prêmio da apólice. Ajuste os valores.";
      case "installment_amount_too_small":
        return "O prêmio é pequeno demais para essa quantidade de parcelas. Reduza a quantidade.";
      case "source_already_launched":
        return "Esta apólice já tem contas a pagar ativas. Retire-as antes de gerar novas parcelas.";
      case "period_closed":
        return "Período contábil fechado: não é possível lançar parcelas neste período.";
      case "policy_not_scheduleable":
        return "Só apólice vigente e ativa gera parcelas a pagar.";
      case "invalid_due_date":
      case "invalid_installments":
        return "Data de vencimento inválida. Revise o 1º vencimento.";
      default:
        if (err.status === 400) return "Dados inválidos. Revise a data e a quantidade.";
        if (err.status === 404) return "Apólice não encontrada.";
        if (err.status === 409) return "Esta apólice já tem contas a pagar ativas.";
        if (err.status === 422) return "Não foi possível gerar as parcelas. Revise os valores.";
        return err.safeMessage;
    }
  }
  return "Não foi possível gerar as parcelas.";
}

function removeErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.reason === "fleet_cost_already_paid") return "Todas as parcelas estão pagas; não há o que retirar.";
    if (err.status === 404) return "Não há parcelas ativas para retirar.";
    if (err.status === 422) return "Período contábil fechado: não é possível retirar neste período.";
    return err.safeMessage;
  }
  return "Não foi possível retirar as parcelas.";
}

export default InsuranceInstallmentsPanel;
