import { useEffect, useState } from "react";

import type { PeriodRow } from "../period-closes.types";
import { FilterChip, focusedMonth, PeriodsListState, PeriodsTable, rowMatches, type FechamentoViewModel } from "./fechamento.shared";

// B-SAN3-24 (24b) / B-CONFIGURACOES-USUARIO (F7) — a lista de competências, com linha que abre o detalhe
// embaixo, com o checklist ao vivo e as ações. O desenho da tela é o `FechamentoViewB`.

export function PeriodListPanel({ model, title }: { readonly model: FechamentoViewModel; readonly title: string }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rows = model.list.rows.filter((row) => rowMatches(row, model.filter, model.list.currentKey));
  const focus = focusedMonth(model.filter);
  // J-547 C3-10 — o mês aberto pelo gráfico ou pela exceção aparece com o detalhe aberto.
  useEffect(() => {
    if (focus) setOpenKey(focus);
  }, [focus]);
  const toggle = (row: PeriodRow) => {
    setOpenKey((current) => (current === row.period ? null : row.period));
    if (openKey !== row.period) model.onOpen(row.period);
  };
  return (
    <section className="financeiro-bc__panel" aria-label={title}>
      <div className="financeiro-bc__toolbar">
        <b style={{ fontSize: 14 }}>{title}</b>
        <span className="pat-cell-muted" style={{ fontSize: 12 }}>
          a corrente aparece sempre, mesmo sem fechamento
        </span>
        <span className="pat-os-count" style={{ marginLeft: "auto" }}>
          {model.list.loading ? <span className="pat-skel" aria-hidden="true" data-state="loading" style={{ display: "inline-block", width: 56, height: 11 }} /> : `${rows.length} ${rows.length === 1 ? "mês" : "meses"}`}
        </span>
      </div>
      <FilterChip model={model} />
      <PeriodsListState model={model}>
        {rows.length === 0 ? (
          <p data-state="empty" style={{ padding: "24px 18px", textAlign: "center", color: "var(--tela-texto-3)", fontSize: 13, margin: 0 }}>
            Nenhuma competência com este filtro.
          </p>
        ) : (
          <PeriodsTable model={model} rows={rows} openKey={openKey} onToggle={toggle} />
        )}
      </PeriodsListState>
    </section>
  );
}
