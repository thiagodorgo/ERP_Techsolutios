import { useEffect, useState, type FormEvent } from "react";
import { DetailProp, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Modal, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError, apiRequest } from "../../../services/api/client";
import { useServerRead } from "../useServerRead";
import type { FinanceApiContext } from "../entries/financial-entries.types";

type Policy = {
  id: string; version: string; name: string; effectiveTo: string | null;
  categoryRules: Record<string, { receiptRequired?: boolean }>;
  limits: Record<string, number | boolean>;
};
type Report = { id: string; origin: string; periodStart: string; costCenter: string | null };
type Category = { key: string; label: string };
type View = "policies" | "reports" | "policy-form" | "report-form";
type List<T> = { items: T[]; pagination: { total: number } };
const pageSize = 20;

type ExpenseSelection = { readonly reportId: string; readonly id: string };
type ExpenseDetail = { readonly id: string; readonly spentAt: string; readonly vendorName: string | null; readonly amount: number; readonly currency: string };

export function ExpenseManagementModal({ context, onClose, item }: {
  context: FinanceApiContext;
  onClose: () => void;
  item?: ExpenseSelection;
}) {
  return item ? <LinkedExpenseModal context={context} item={item} onClose={onClose} />
    : <ExpenseManagementForms context={context} onClose={onClose} />;
}

function LinkedExpenseModal({ context, item, onClose }: {
  context: FinanceApiContext;
  item: ExpenseSelection;
  onClose: () => void;
}) {
  const { can } = usePermissions();
  const allowed = can("expense_report:read") || can("expense_report:read_own");
  const detail = useServerRead(JSON.stringify([context.tenantId, context.branchId, item.reportId, item.id]), async () => {
    const { data } = await apiRequest<{ data: { items: readonly ExpenseDetail[] } }>(`/expense-reports/${encodeURIComponent(item.reportId)}`, context);
    return data.items.find(({ id }) => id === item.id) ?? null;
  }, allowed);
  const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });
  return <Modal open title="Despesa de viagem vinculada" onClose={onClose} size="lg">
    {!allowed || detail.status === "forbidden" ? <StatePanel embedded tone="forbidden" title="Acesso não permitido"
      detail="Seu perfil não pode consultar esta despesa." /> : null}
    {allowed && detail.status === "loading" ? <Skeleton lines={2} /> : null}
    {detail.status === "error" ? <StatePanel embedded tone="error" title="Não foi possível consultar a despesa"
      detail="Tente consultar novamente." actions={<StatePanelAction label="Tentar novamente" onClick={() => void detail.refresh()} />} /> : null}
    {detail.status === "ready" && !detail.data ? <StatePanel embedded tone="not-found" title="Despesa não localizada"
      detail="O item não está disponível no relatório." /> : null}
    {detail.data ? <div className="form-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
      <DetailProp label="Data">{date.format(new Date(detail.data.spentAt))}</DetailProp>
      <DetailProp label="Fornecedor">{detail.data.vendorName ?? "—"}</DetailProp>
      <DetailProp label="Valor">{new Intl.NumberFormat("pt-BR", { style: "currency", currency: detail.data.currency }).format(detail.data.amount)}</DetailProp>
    </div> : null}
    <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", marginTop: "var(--space-12)" }}>
      <Button variant="secondary" onClick={onClose}>Fechar</Button>
    </div>
  </Modal>;
}

function ExpenseManagementForms({ context, onClose }: { context: FinanceApiContext; onClose: () => void }) {
  const { can } = usePermissions();
  const readPolicies = can("expense_policy:read");
  const writePolicies = readPolicies && can("expense_report:approve_finance");
  const readReports = can("expense_report:read") || can("expense_report:read_own");
  const createReports = can("expense_report:create");
  const [view, setView] = useState<View>(readPolicies ? "policies" : readReports ? "reports" : "report-form");
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [rows, setRows] = useState<List<Policy | Report> | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const [notApplicable, setNotApplicable] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [noLimits, setNoLimits] = useState(false);

  useEffect(() => {
    if ((view !== "policies" || !readPolicies) && (view !== "reports" || !readReports)) return;
    let current = true;
    setRows(null);
    const path = view === "policies" ? "/expense-policies" : "/expense-reports";
    const query = `?limit=${pageSize}&offset=${offset}${view === "reports" && missing ? "&missing_cost_center=true" : ""}`;
    apiRequest<List<Policy | Report>>(path + query, context)
      .then((result) => { if (current) setRows(result); })
      .catch(() => { if (current) setError("Não foi possível carregar as despesas."); });
    return () => { current = false; };
  }, [context, missing, offset, readPolicies, readReports, revision, view]);

  useEffect(() => {
    if (view !== "policy-form" || !writePolicies) return;
    let current = true;
    apiRequest<List<Category>>("/expense-categories", context)
      .then(({ items }) => { if (current) setCategories(items); })
      .catch(() => { if (current) setError("Não foi possível carregar as categorias de despesa."); });
    return () => { current = false; };
  }, [context, view, writePolicies]);

  function open(next: View) {
    setOffset(0);
    setError("");
    setFeedback("");
    setView(next);
  }

  function editPolicy(entry: Policy | null) {
    setPolicy(entry);
    setNoLimits(entry?.limits.noLimits === true);
    open("policy-form");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    if (busy || (view === "policy-form" ? !writePolicies : !createReports)) return;
    setBusy(true);
    setError("");
    try {
      if (view === "policy-form") {
        const categoryRules: Record<string, { receiptRequired: boolean }> = {};
        const limits: Record<string, number> = {};
        for (const category of categories ?? []) {
          const rule = form.get(`receipt_${category.key}`);
          const limit = form.get(`limit_${category.key}`);
          if (rule) categoryRules[category.key] = { receiptRequired: rule === "yes" };
          if (!noLimits && typeof limit === "string" && limit !== "") limits[category.key] = Number(limit);
        }
        await apiRequest<unknown>(policy ? `/expense-policies/${policy.id}` : "/expense-policies", {
          ...context, method: policy ? "PATCH" : "POST",
          body: { name: form.get("name"), category_rules: categoryRules, limits, no_limits: noLimits },
        });
        open("policies");
        setFeedback("Versão da política salva.");
      } else {
        await apiRequest<unknown>("/expense-reports", { ...context, method: "POST", body: {
          period_start: form.get("period_start"), period_end: form.get("period_end"), origin: form.get("origin"),
          cost_center: form.get("cost_center"), cost_center_not_applicable: notApplicable,
        } });
        if (readReports) open("reports");
        else element.reset();
        setNotApplicable(false);
        setMissing(false);
        setFeedback("Relatório de despesa cadastrado.");
      }
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.safeMessage : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  }

  const titles = { policies: "Políticas de despesa", reports: "Relatórios de despesa", "policy-form": "Versão de política de despesa", "report-form": "Novo relatório de despesa" };
  return (
    <Modal open title={titles[view]} onClose={busy ? () => {} : onClose} size="lg">
      <nav aria-label="Despesas">
        {readPolicies && view !== "policies" ? <Button variant="ghost" type="button" disabled={busy} onClick={() => open("policies")}>Políticas de despesa</Button> : null}
        {readReports && view !== "reports" ? <Button variant="ghost" type="button" disabled={busy} onClick={() => open("reports")}>Relatórios de despesa</Button> : null}
      </nav>
      {error ? <Alert title="Atenção às despesas" tone="danger">{error}</Alert> : null}
      {feedback ? <Alert title="Cadastro atualizado" tone="info">{feedback}</Alert> : null}
      {view === "policies" && readPolicies ? (
        <>
          {writePolicies ? <Button type="button" onClick={() => editPolicy(null)}>Nova política</Button> : null}
          <ul>{(rows?.items as Policy[] | undefined)?.map((entry) => (
            <li key={entry.id}>{entry.name}{entry.effectiveTo ? " · Versão anterior" : ""}
              {writePolicies && entry.version !== "default" && !entry.effectiveTo ? (
                <Button variant="ghost" type="button" onClick={() => editPolicy(entry)}>Editar em nova versão</Button>
              ) : null}
            </li>
          ))}</ul>
        </>
      ) : null}
      {view === "reports" && readReports ? (
        <>
          <label><input type="checkbox" checked={missing} onChange={(event) => { setOffset(0); setMissing(event.target.checked); }} /> Relatórios sem centro de custo</label>
          {createReports ? <Button type="button" onClick={() => open("report-form")}>Novo relatório</Button> : null}
          <ul>{(rows?.items as Report[] | undefined)?.map((report) => (
            <li key={report.id}>{report.origin} · {report.periodStart.slice(0, 10)} · {report.costCenter ?? "Sem centro de custo"}</li>
          ))}</ul>
        </>
      ) : null}
      {(view === "policies" || view === "reports") && !error ? (
        rows ? (
          <>
            {!rows.items.length ? <p>Nenhum registro encontrado.</p> : null}
            {offset > 0 ? <Button type="button" variant="ghost" onClick={() => setOffset(offset - pageSize)}>Anterior</Button> : null}
            {offset + pageSize < rows.pagination.total ? <Button type="button" variant="ghost" onClick={() => setOffset(offset + pageSize)}>Próxima</Button> : null}
          </>
        ) : <p role="status">Carregando…</p>
      ) : null}
      {view === "policy-form" && writePolicies ? (
        <form onSubmit={(event) => void save(event)}>
          <label className="ui-field"><span>Nome da política</span><input className="ui-input" name="name" defaultValue={policy?.name} required maxLength={160} /></label>
          <label><input type="checkbox" checked={noLimits} onChange={(event) => setNoLimits(event.target.checked)} /> Sem limites</label>
          {categories?.map(({ key, label }) => {
            const receipt = policy?.categoryRules[key]?.receiptRequired;
            const limit = policy?.limits[key];
            return (
              <fieldset key={key}>
                <legend>{label}</legend>
                <label className="ui-field"><span>Comprovante</span>
                  <select className="ui-input" name={`receipt_${key}`} defaultValue={receipt === undefined ? "" : receipt ? "yes" : "no"}>
                    <option value="">Sem regra</option><option value="yes">Exigir</option><option value="no">Dispensar</option>
                  </select>
                </label>
                <label className="ui-field" hidden={noLimits}><span>Limite (R$)</span>
                  <input className="ui-input" name={`limit_${key}`} type="number" disabled={noLimits} min={0} step="0.01" defaultValue={typeof limit === "number" ? limit : ""} />
                </label>
              </fieldset>
            );
          })}
          <Button type="submit" disabled={busy || categories === null}>{busy ? "Salvando…" : "Salvar versão"}</Button>
        </form>
      ) : null}
      {view === "report-form" && createReports ? (
        <form onSubmit={(event) => void save(event)}>
          <label className="ui-field"><span>Início do período</span><input className="ui-input" name="period_start" type="date" required /></label>
          <label className="ui-field"><span>Fim do período</span><input className="ui-input" name="period_end" type="date" required /></label>
          <label className="ui-field"><span>Origem</span><input className="ui-input" name="origin" required maxLength={80} /></label>
          <label><input type="checkbox" checked={notApplicable} onChange={(event) => setNotApplicable(event.target.checked)} /> Centro de custo não se aplica</label>
          <label className="ui-field" hidden={notApplicable}><span>Centro de custo</span><input className="ui-input" name="cost_center" disabled={notApplicable} required={!notApplicable} maxLength={120} /></label>
          <Button type="submit" disabled={busy}>{busy ? "Salvando…" : "Salvar relatório"}</Button>
        </form>
      ) : null}
    </Modal>
  );
}
