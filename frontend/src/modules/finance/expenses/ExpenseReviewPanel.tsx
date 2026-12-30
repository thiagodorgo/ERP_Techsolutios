import { Check, CornerUpLeft, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { DetailProp } from "../../../components/patterns";
import { Input, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";
import { decideExpenseReport, getExpenseReview, type ExpenseReportReview, type ExpenseReviewAction } from "./field-expenses.service";
import { expenseTypeLabel, expenseTypeOf, formatExpenseMoney } from "./field-expenses.shared";

const civilDay = (value: string) => value.slice(0, 10).split("-").reverse().join("/");
const localDay = (value: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(new Date(value));

const actionCopy: Record<ExpenseReviewAction, { label: string; confirm: string; done: string }> = {
  approve_manager: { label: "Aprovar como gestor", confirm: "Confirmar aprovação", done: "Relatório aprovado pelo gestor. Agora o Financeiro avalia." },
  approve_finance: { label: "Aprovar no Financeiro", confirm: "Confirmar aprovação", done: "Relatório aprovado no Financeiro." },
  return: { label: "Devolver ao autor", confirm: "Confirmar devolução", done: "Relatório devolvido ao autor." },
  reject: { label: "Recusar", confirm: "Confirmar recusa", done: "Relatório recusado." },
};
const decisions: Record<string, string> = { approved: "Aprovado", returned: "Devolvido", rejected: "Recusado" };

const alreadyDecided = "Este relatório já foi avaliado por outra pessoa. Veja a situação atual.";
const reasonCopy: Record<string, string> = {
  status_not_approvable: alreadyDecided,
  status_not_decidable: alreadyDecided,
  manager_approval_required: "O gestor precisa aprovar o relatório antes do Financeiro.",
  self_approval_forbidden: "Você não pode avaliar o próprio relatório de despesas.",
  due_date_required: "Informe o vencimento do reembolso.",
  invalid_due_date: "O vencimento informado não é válido.",
  reason_required: "Informe o motivo.",
  period_closed: "O mês atual está fechado no Financeiro. Reabra o mês para lançar a conta.",
  currency_not_supported: "Só relatórios em reais viram conta a pagar.",
  module_not_enabled: "O módulo Financeiro não está habilitado.",
};

function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Sem conexão. Confira a situação antes de tentar de novo.";
  if (error.reason && reasonCopy[error.reason]) return reasonCopy[error.reason];
  if (error.status === 403) return "Seu perfil não inclui esta avaliação.";
  if (error.status === 404) return "Este relatório não está mais ao seu alcance.";
  return "Não foi possível gravar. Tente novamente.";
}

/** O relatório inteiro do gasto aberto e o que a pessoa pode fazer com ele; as ações vêm do servidor. */
export function ExpenseReviewPanel({ context, reportId, onDecided }: {
  readonly context: FinanceApiContext;
  readonly reportId: string;
  readonly onDecided: (message: string) => void;
}) {
  const { permissions } = usePermissions();
  const [report, setReport] = useState<ExpenseReportReview | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [action, setAction] = useState<ExpenseReviewAction | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    setFailed(false);
    getExpenseReview(context, reportId, request.signal)
      .then((data) => { if (!request.signal.aborted) setReport(data); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [context, reportId, revision]);

  if (failed) {
    return (
      <p role="alert">Não foi possível carregar o relatório deste gasto.{" "}
        <button type="button" className="pat-btn" onClick={() => setRevision((current) => current + 1)}>Tentar de novo</button>
      </p>
    );
  }
  if (!report) return <Skeleton lines={3} />;

  const owes = report.reimbursementAmount > 0;
  const labelOf = (key: ExpenseReviewAction) => key === "approve_finance" && owes ? "Aprovar e lançar conta" : actionCopy[key].label;
  const needsDueDate = action === "approve_finance" && owes;
  const needsReason = action === "return" || action === "reject";
  const canOpenPayables = ["financial_titles:read", "financial_payables:read"].some((key) => permissions.includes(key as never));

  function choose(next: ExpenseReviewAction | null) {
    setAction(next);
    setValue("");
    setError(null);
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (!action || busy) return;
    setBusy(true);
    setError(null);
    try {
      await decideExpenseReport(context, reportId, action, needsReason ? { reason: value.trim() } : needsDueDate ? { dueDate: value } : {});
      const message = action === "approve_finance" && owes ? "Relatório aprovado e conta a pagar lançada." : actionCopy[action].done;
      choose(null);
      setRevision((current) => current + 1);
      onDecided(message);
    } catch (reason) {
      setError(errorText(reason));
      // Outra pessoa pode ter decidido antes: a situação e as ações voltam do servidor.
      if (reason instanceof ApiError && reason.status === 409) setRevision((current) => current + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="pat-ab-detail-grid pat-detalhe-fluido">
        <DetailProp label="Período do relatório">{civilDay(report.periodStart)} a {civilDay(report.periodEnd)}</DetailProp>
        <DetailProp label="Total do relatório">{formatExpenseMoney(report.totalAmount, report.currency)}</DetailProp>
        <DetailProp label="Adiantamento">{formatExpenseMoney(report.advanceAmount, report.currency)}</DetailProp>
        <DetailProp label="Reembolso">{formatExpenseMoney(report.reimbursementAmount, report.currency)}</DetailProp>
        {report.advanceReturnAmount > 0 ? <DetailProp label="A devolver pelo autor">{formatExpenseMoney(report.advanceReturnAmount, report.currency)}</DetailProp> : null}
        {report.costCenter ? <DetailProp label="Centro de custo">{report.costCenter}</DetailProp> : null}
        {report.reimbursement ? (
          <DetailProp label="Conta a pagar">
            {formatExpenseMoney(report.reimbursement.amount, "BRL")}, vence em {civilDay(report.reimbursement.dueDate)}
            {canOpenPayables ? <> · <Link className="pat-link" to="/finance?aba=pag">Contas a pagar</Link></> : null}
          </DetailProp>
        ) : null}
        {report.lastDecision ? (
          <DetailProp label="Última avaliação">
            {decisions[report.lastDecision.decision] ?? "Avaliado"}
            {report.lastDecision.actorName ? ` por ${report.lastDecision.actorName}` : ""}
            {report.lastDecision.decidedAt ? ` em ${localDay(report.lastDecision.decidedAt)}` : ""}
            {report.lastDecision.reason ? `: ${report.lastDecision.reason}` : ""}
          </DetailProp>
        ) : null}
      </div>
      <ul className="expense-review-items" aria-label="Gastos do relatório">
        {report.items.map((item) => (
          <li key={item.id}>
            <span>{expenseTypeLabel[expenseTypeOf(item.categoryKey)]} · {localDay(item.spentAt)}</span>
            <span>{item.maintenanceDescription ?? item.damageDescription ?? item.notes ?? ""}</span>
            <strong>{formatExpenseMoney(item.amount, item.currency)}</strong>
          </li>
        ))}
      </ul>
      {error ? <div className="ui-alert ui-alert--danger" role="alert">{error}</div> : null}
      {action ? (
        <form className="expense-review-form" onSubmit={(event) => void confirm(event)}>
          <strong>{labelOf(action)}</strong>
          {needsDueDate ? <Input label="Vencimento" type="date" value={value} onChange={(event) => setValue(event.target.value)} /> : null}
          {needsReason ? (
            <label className="ui-field">
              <span>Motivo (obrigatório)</span>
              <textarea className="ui-input" rows={2} maxLength={500} value={value} onChange={(event) => setValue(event.target.value)} />
            </label>
          ) : null}
          <div className="pat-ab-detail-actions">
            <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || ((needsDueDate || needsReason) && !value.trim())}>
              {busy ? "Gravando…" : actionCopy[action].confirm}
            </button>
            <button type="button" className="pat-btn" disabled={busy} onClick={() => choose(null)}>Voltar</button>
          </div>
        </form>
      ) : report.actions.length > 0 ? (
        <div className="pat-ab-detail-actions">
          {report.actions.map((key) => {
            const Icon = key === "return" ? CornerUpLeft : key === "reject" ? X : Check;
            return (
              <button key={key} type="button" className={key.startsWith("approve") ? "pat-btn pat-btn--primary" : "pat-btn"} onClick={() => choose(key)}>
                <Icon size={15} aria-hidden="true" /> {labelOf(key)}
              </button>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
