import { ProportionBars } from "../../../../components/charts";
import { FISCAL_SITUATION, LISTED_STATUSES } from "../fiscal-documents.labels";
import { FiscalDailyChart } from "./FiscalDailyChart";
import { FiscalBlocking, FiscalHeader, FiscalKpis, FiscalListPanel, FiscalStates, isBlocking, type FiscalDocumentsViewModel } from "./fiscal-documents.shared";

// B-NFSE-TELA (F2) — APARÊNCIA B "Indicadores, andamento de cada nota e emissão em passos" (referência aprovada
// `screen-refs/nfse-3opcoes.reference.html`, opção B). Mesma camada de dados da A. Cinco indicadores do servidor, o
// gráfico "Situação das notas" (contagens do resumo do SERVIDOR; cada barra filtra a lista) e a lista com o andamento
// de cada nota no detalhe. As emissões por dia e a tendência vêm de `/fiscal/documents/daily-summary`; o tempo da liberação
// até a nota não existe no servidor e NÃO entra: nada é inventado (D-007).

export function FiscalDocumentsViewB(model: FiscalDocumentsViewModel) {
  const summary = model.list.loading ? null : model.list.data?.filteredSummary;
  return (
    <div data-aparencia="B" style={{ color: "var(--text-strong)" }}>
      <FiscalHeader model={model} />
      <FiscalStates model={model} />
      {isBlocking(model) ? (
        <FiscalBlocking model={model} />
      ) : (
        <>
          <FiscalKpis model={model} columns={5} />
          <FiscalDailyChart model={model} />
          <div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 1fr) minmax(0, 2.4fr)", gap: 16, alignItems: "start" }}>
            <article style={{ background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 14, padding: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
                <b style={{ fontSize: 14 }}>Situação das notas</b>
                <small style={{ color: "var(--color-chart-neutral)", fontSize: 11.5 }}>clique para filtrar</small>
              </div>
              {summary ? (
                <ProportionBars
                  ariaLabel="Situação das notas"
                  pressedKey={model.filter.status}
                  onSelect={(key) => model.onFilter({ ...model.filter, status: model.filter.status === key ? null : (key as typeof model.filter.status) })}
                  items={LISTED_STATUSES.map((status) => ({
                    key: status,
                    label: FISCAL_SITUATION[status].label,
                    value: summary.byStatus[status].count,
                    displayValue: String(summary.byStatus[status].count),
                    color: FISCAL_SITUATION[status].fg,
                    ariaLabel: `${FISCAL_SITUATION[status].label}: ${summary.byStatus[status].count} — filtrar a lista`,
                  }))}
                />
              ) : (
                <div aria-busy="true">
                  {LISTED_STATUSES.map((status) => (
                    <span key={status} className="pat-skel" aria-hidden="true" data-state="loading" style={{ display: "block", height: 14, margin: "8px 0" }} />
                  ))}
                </div>
              )}
            </article>
            <FiscalListPanel model={model} title="Andamento das notas" withBlocks={false} withProgress />
          </div>
        </>
      )}
    </div>
  );
}
