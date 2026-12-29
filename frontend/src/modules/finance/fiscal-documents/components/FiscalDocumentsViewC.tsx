import type { ReactNode } from "react";

import { FISCAL_SITUATION } from "../fiscal-documents.labels";
import type { FiscalDocumentStatus } from "../fiscal-documents.types";
import { FiscalDailyChart } from "./FiscalDailyChart";
import { CountSkeleton, FiscalBlocking, FiscalHeader, FiscalListPanel, FiscalStates, isBlocking, type FiscalDocumentsViewModel } from "./fiscal-documents.shared";

// B-NFSE-TELA (F2) — APARÊNCIA C "Fila fiscal e emissão dentro da ficha" (referência aprovada
// `screen-refs/nfse-3opcoes.reference.html`, opção C). Mesma camada de dados da A. À esquerda, a FILA FISCAL em ordem de
// atenção (o que pede ação primeiro: rejeitadas, depois em processamento, com as paradas na prefeitura), cada linha com a contagem do SERVIDOR e filtrando a lista; à direita, a lista. As finalizadas (emitidas,
// em cancelamento, canceladas) ficam no fim da fila.

const QUEUE: readonly { readonly status: FiscalDocumentStatus; readonly hint: string }[] = [
  { status: "REJECTED", hint: "a prefeitura recusou; refazer na ficha" },
  { status: "PROCESSING", hint: "a prefeitura ainda processa" },
  { status: "CONFIRMED", hint: "emitidas" },
  { status: "CANCELLING", hint: "cancelamento em curso" },
  { status: "CANCELLED", hint: "canceladas" },
];

function QueueButton({ pressed, label, onClick, children }: { readonly pressed: boolean; readonly label: string; readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button
      type="button"
      className="financeiro-b__account"
      aria-pressed={pressed}
      aria-label={label}
      onClick={onClick}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: "9px 12px", fontSize: 12.5, color: "var(--text-strong)", minHeight: 44, width: "100%" }}
    >
      {children}
    </button>
  );
}

export function FiscalDocumentsViewC(model: FiscalDocumentsViewModel) {
  const page = model.list.loading ? null : model.list.data;
  const summary = page?.filteredSummary;
  return (
    <div data-aparencia="C" style={{ color: "var(--text-strong)" }}>
      <FiscalHeader model={model} />
      <FiscalStates model={model} />
      {isBlocking(model) ? (
        <FiscalBlocking model={model} />
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(240px, 300px) minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
          <nav aria-label="Fila fiscal" style={{ background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 14, padding: 12, display: "flex", flexDirection: "column", gap: 6 }}>
            <b style={{ fontSize: 14, padding: "2px 4px 6px" }}>Fila fiscal</b>
            <QueueButton pressed={model.filter.status === null} label={`Todas as notas: ${page?.pagination.totalItems ?? "carregando"} — mostrar todas`} onClick={() => model.onFilter({ ...model.filter, status: null })}>
              <span style={{ flex: 1, textAlign: "left", fontWeight: 700 }}>Todas as notas</span>
              {page ? <b>{page.pagination.totalItems}</b> : <CountSkeleton />}
            </QueueButton>
            {QUEUE.map(({ status, hint }) => {
              const count = summary?.byStatus[status].count;
              const stuck = status === "PROCESSING" && summary && summary.stuck > 0 ? summary.stuck : 0;
              const tone = FISCAL_SITUATION[status];
              return (
                <QueueButton
                  key={status}
                  pressed={model.filter.status === status}
                  label={`${tone.label}: ${count ?? "carregando"}${stuck ? `, ${stuck} paradas na prefeitura` : ""} — filtrar a lista`}
                  onClick={() => model.onFilter({ ...model.filter, status: model.filter.status === status ? null : status })}
                >
                  <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 99, background: tone.fg, flex: "none" }} />
                  <span style={{ flex: 1, textAlign: "left", display: "flex", flexDirection: "column", minWidth: 0 }}>
                    <span style={{ fontWeight: 700 }}>{tone.label}</span>
                    <small style={{ color: stuck ? FISCAL_SITUATION.STUCK.fg : "var(--color-status-draft)", fontSize: 11 }}>{stuck ? `${stuck} parada${stuck > 1 ? "s" : ""} na prefeitura` : hint}</small>
                  </span>
                  {count === undefined ? <CountSkeleton /> : <b>{count}</b>}
                </QueueButton>
              );
            })}
          </nav>
          <div style={{ minWidth: 0 }}>
            <FiscalDailyChart model={model} />
            <FiscalListPanel model={model} withBlocks={false} />
          </div>
        </div>
      )}
    </div>
  );
}
