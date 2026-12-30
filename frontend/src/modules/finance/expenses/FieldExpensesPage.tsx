import { ArrowLeft, Download, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import { PageHeader, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { useScreenAppearance } from "../../appearance";
import type { FinanceApiContext } from "../entries/financial-entries.types";
import { getFieldExpenseReceipt, listFieldExpenses, type FieldExpense, type FieldExpenseCategory } from "./field-expenses.service";

const PAGE_SIZE = 20;
const categories = { fuel: "Abastecimento", maintenance: "Manutenção" };
const statuses: Record<string, string> = {
  draft: "Rascunho", sync_pending: "Envio pendente", ready_to_submit: "Pronto para envio",
  submitted: "Enviado", under_review: "Em análise", returned: "Devolvido",
  approved_manager: "Aprovado pelo gestor", approved_finance: "Aprovado no financeiro",
  rejected: "Rejeitado", scheduled_for_payment: "Pagamento agendado", paid: "Pago", cancelled: "Cancelado",
};
const day = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "America/Sao_Paulo" });
const money = (row: FieldExpense) => new Intl.NumberFormat("pt-BR",
  /^[A-Z]{3}$/i.test(row.currency) ? { style: "currency", currency: row.currency } : { minimumFractionDigits: 2 },
).format(row.amount);
const status = (row: FieldExpense) => statuses[row.reportStatus] ?? "Situação indisponível";

type LoadState =
  | { kind: "loading" | "error" | "forbidden" }
  | { kind: "ready"; rows: readonly FieldExpense[]; total: number };

function useFieldExpenses(category: FieldExpenseCategory | null, offset: number, itemId: string | null, order: "asc" | "desc", limit: number) {
  const { context, ready } = useFinanceApiContext();
  const [revision, setRevision] = useState(0);
  const query = useMemo(() => ({ context, category, offset, itemId, order, limit, revision }),
    [context, category, offset, itemId, order, limit, revision]);
  const [response, setResponse] = useState<{ query: typeof query; state: LoadState }>();

  useEffect(() => {
    if (!ready) return;
    const request = new AbortController();
    listFieldExpenses(query.context, query, request.signal)
      .then(({ items, pagination }) => {
        if (!request.signal.aborted) setResponse({ query, state: { kind: "ready", rows: items, total: pagination.total } });
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setResponse({ query, state: { kind: error instanceof ApiError && error.status === 403 ? "forbidden" : "error" } });
      });
    return () => request.abort();
  }, [query, ready]);

  const state: LoadState = ready && response?.query === query ? response.state : { kind: "loading" };
  return { context, state, retry: () => setRevision((value) => value + 1) };
}

function ReceiptButton({ context, row }: { context: FinanceApiContext; row: FieldExpense }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [context, row.id]);

  async function download() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(false);
    try {
      const { blob, fileName } = await getFieldExpenseReceipt(context, row, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName ?? "comprovante";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="pat-btn" disabled={busy} onClick={() => void download()}>
        <Download size={15} aria-hidden="true" /> {busy ? "Baixando…" : "Baixar comprovante"}
      </button>
      {error ? <p role="alert">Não foi possível baixar o comprovante. Tente novamente.</p> : null}
    </>
  );
}

export function FieldExpensesPage() {
  const [params, setParams] = useSearchParams();
  const { appearance } = useScreenAppearance("financeiro");
  const order = params.get("ordem") === "asc" ? "asc" : "desc";
  const category = params.get("tipo");
  const selected = category === "fuel" || category === "maintenance" ? category : null;
  const itemId = params.get("gasto");
  const pageSize = params.get("limite") === "50" ? 50 : PAGE_SIZE;
  const requestedPage = Number(params.get("pagina") ?? 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage >= 1 && requestedPage <= Math.floor(2 ** 31 / pageSize) ? requestedPage : 1;
  const offset = (page - 1) * pageSize;
  const { context, state, retry } = useFieldExpenses(selected, offset, itemId, order, pageSize);
  const [opened, setOpened] = useState<string | null>(itemId);

  function chooseType(next: FieldExpenseCategory | null) {
    setOpened(null);
    const query = new URLSearchParams(params);
    query.delete("gasto");
    query.delete("pagina");
    if (next) query.set("tipo", next);
    else query.delete("tipo");
    setParams(query);
  }

  function choosePage(next: number) {
    setOpened(null);
    const query = new URLSearchParams(params);
    query.set("pagina", String(next));
    setParams(query);
  }

  function choosePageSize(size: number) {
    setOpened(null);
    const query = new URLSearchParams(params);
    query.delete("pagina");
    query.set("limite", String(size));
    setParams(query);
  }

  function toggleOrder() {
    const query = new URLSearchParams(params);
    query.delete("pagina");
    query.set("ordem", order === "asc" ? "desc" : "asc");
    setOpened(null);
    setParams(query);
  }

  return (
    <div data-aparencia={appearance}>
      <PageHeader kicker="Gestão" title="Gastos de campo" subtitle="Abastecimentos e manutenções lançados nos relatórios de despesas."
        actions={<Link className="pat-btn" to="/finance"><ArrowLeft size={15} aria-hidden="true" /> Financeiro</Link>} />
      <section className="notificacoes-lista field-expenses-list" aria-label="Gastos de campo">
        <div className="pat-os-toolbar">
          <div className="pat-os-tabs" role="group" aria-label="Tipo de gasto">
            {([null, "fuel", "maintenance"] as const).map((type) => (
              <button key={type ?? "all"} type="button" aria-pressed={selected === type}
                className={selected === type ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => chooseType(type)}>{type ? categories[type] : "Todos"}</button>
            ))}
          </div>
          {state.kind === "ready" ? <span className="pat-os-count">{state.total} {state.total === 1 ? "gasto" : "gastos"}</span> : null}
        </div>
        {selected || itemId ? <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip" data-filtro-ativo>{selected ? categories[selected] : "Gasto selecionado"}
            <button type="button" onClick={() => chooseType(null)} aria-label="Limpar filtro"><X size={14} /></button>
          </span>
        </div> : null}
        {state.kind === "loading" ? <Skeleton lines={5} /> : null}
        {state.kind === "forbidden" ? <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui a consulta de gastos de campo." /> : null}
        {state.kind === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar os gastos" detail="Verifique a conexão e tente novamente."
          actions={<StatePanelAction label="Tentar de novo" onClick={retry} />} /> : null}
        {state.kind === "ready" && state.rows.length === 0 ? (
          <StatePanel embedded tone="empty" title="Nenhum gasto encontrado" detail={selected || itemId ? "Limpe o filtro para consultar outros gastos." : "Os gastos de campo aparecem aqui quando são lançados."} />
        ) : null}
        {state.kind === "ready" && state.rows.length > 0 ? (
          <DenseTable<FieldExpense> rows={state.rows} keyForRow={(row) => row.id} sort={{ key: "day", dir: order }} onSort={toggleOrder}
            detailColumnWidth={32} expandedKey={opened} onRowClick={(row) => setOpened(opened === row.id ? null : row.id)}
            columns={[
              { key: "category", header: "Tipo", width: "var(--field-expense-type, 19%)", render: (row) => categories[row.category] },
              { key: "day", header: "Data", width: "var(--field-expense-day, 12%)", sortable: true, tabular: true, render: (row) => day.format(new Date(row.spentAt)) },
              { key: "plate", header: "Viatura", width: "var(--field-expense-plate, 12%)", render: (row) => row.plate ?? "—" },
              { key: "employee", header: "Autor", width: "var(--field-expense-author, 20%)", render: (row) => row.employeeName ?? "—" },
              { key: "status", header: "Situação", width: "var(--field-expense-status, 19%)", render: (row) => (
                <StatusPill sm label={status(row)} bg="var(--surface-panel-muted)" fg="var(--text-strong)" />
              ) },
              { key: "amount", header: "Valor", width: "var(--field-expense-amount, 14%)", align: "right", tabular: true, render: money },
            ]}
            cellTitle={(row, key) => key === "employee" ? row.employeeName ?? undefined : key === "status" ? status(row) : undefined}
            renderDetail={(row) => (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid pat-detalhe-fluido">
                  <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">Viatura</span><span>{row.plate ?? "Não informada"}</span></div>
                  <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">Lançado por</span><span>{row.employeeName ?? "Não informado"}</span></div>
                  <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">Situação</span><span>{status(row)}</span></div>
                  <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">Comprovante</span><span>{row.hasReceipt ? "Anexado" : "Sem comprovante anexado"}</span></div>
                </div>
                {row.hasReceipt ? <div className="pat-ab-detail-actions"><ReceiptButton context={context} row={row} /></div> : null}
              </div>
            )}
          />
        ) : null}
        {state.kind === "ready" && (page > 1 || state.total > 0) ? (
          <TablePager pageSize={pageSize} onPageSize={choosePageSize}
            rangeLabel={state.rows.length ? `${offset + 1}–${offset + state.rows.length} de ${state.total}` : `0 de ${state.total}`}
            canPrev={page > 1} canNext={offset + pageSize < state.total}
            onPrev={() => choosePage(page - 1)} onNext={() => choosePage(page + 1)} />
        ) : null}
      </section>
    </div>
  );
}
