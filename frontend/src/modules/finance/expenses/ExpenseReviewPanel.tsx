import { Check, CornerUpLeft, X } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { DetailProp } from "../../../components/patterns";
import { Input, Modal, Skeleton } from "../../../components/ui";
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
function actionHint(action: ExpenseReviewAction, owes: boolean): string {
  if (action === "return") return "O relatório reabre no celular do autor com este motivo, para corrigir e enviar de novo.";
  if (action === "reject") return "O relatório é encerrado e não pode ser reenviado.";
  if (action === "approve_manager") return "Depois da sua aprovação, o Financeiro avalia o relatório.";
  return owes ? "O reembolso entra em Contas a pagar com este vencimento." : "Não há reembolso a pagar: nenhuma conta será lançada.";
}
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
  const formId = useId();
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
  const withdrawn = report.withdrawnItems ?? [];
  const withdrawnTotal = withdrawn.reduce((cents, item) => cents + Math.round(item.amount * 100), 0) / 100;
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
        {withdrawn.length > 0 ? (
          <DetailProp label="Retirado pelo autor">
            {withdrawn.length === 1 ? "1 gasto" : `${withdrawn.length} gastos`}, {formatExpenseMoney(withdrawnTotal, report.currency)} fora do total
          </DetailProp>
        ) : null}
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
      {withdrawn.length > 0 ? (
        <ul className="expense-review-items" aria-label="Gastos retirados pelo autor">
          {withdrawn.map((item) => (
            <li key={item.id}>
              <span>{expenseTypeLabel[expenseTypeOf(item.categoryKey)]} · {localDay(item.spentAt)}</span>
              <span>Retirado em {localDay(item.withdrawal.withdrawnAt)}: {item.withdrawal.reason}</span>
              <s>{formatExpenseMoney(item.amount, item.currency)}</s>
            </li>
          ))}
        </ul>
      ) : null}
      {report.actions.length > 0 ? (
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
      {action ? (
        <Modal title={labelOf(action)} open size="landscape" onClose={busy ? undefined : () => choose(null)}
          footer={(
            <>
              <button type="button" className="pat-btn" disabled={busy} onClick={() => choose(null)}>Voltar</button>
              <button type="submit" form={formId} className="pat-btn pat-btn--primary"
                disabled={busy || !report.actions.includes(action) || ((needsDueDate || needsReason) && !value.trim())}>
                {busy ? "Gravando…" : actionCopy[action].confirm}
              </button>
            </>
          )}>
          <form id={formId} className="expense-review-form" onSubmit={(event) => void confirm(event)}>
            <div className="pat-ab-detail-grid pat-detalhe-fluido">
              <DetailProp label="Autor">{report.employeeName ?? "Não informado"}</DetailProp>
              <DetailProp label="Período do relatório">{civilDay(report.periodStart)} a {civilDay(report.periodEnd)}</DetailProp>
              <DetailProp label="Total do relatório">{formatExpenseMoney(report.totalAmount, report.currency)}</DetailProp>
              <DetailProp label="Adiantamento">{formatExpenseMoney(report.advanceAmount, report.currency)}</DetailProp>
              <DetailProp label="Reembolso">{formatExpenseMoney(report.reimbursementAmount, report.currency)}</DetailProp>
            </div>
            <div>
              {needsDueDate ? <Input label="Vencimento" type="date" autoFocus value={value} onChange={(event) => setValue(event.target.value)} /> : null}
              {needsReason ? (
                <label className="ui-field">
                  <span>Motivo (obrigatório)</span>
                  <textarea className="ui-input" rows={4} maxLength={500} autoFocus value={value} onChange={(event) => setValue(event.target.value)} />
                </label>
              ) : null}
              <p>{actionHint(action, owes)}</p>
              {error ? <div className="ui-alert ui-alert--danger" role="alert">{error}</div> : null}
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
