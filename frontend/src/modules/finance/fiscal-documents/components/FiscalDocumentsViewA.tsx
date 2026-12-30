import { useState } from "react";

import { SingleDesignNotice } from "../../../appearance";
import { FiscalDailyChart } from "./FiscalDailyChart";
import { FiscalBlocking, FiscalHeader, FiscalKpis, FiscalListPanel, FiscalStates, isBlocking, type FiscalDocumentsViewModel } from "./fiscal-documents.shared";

// B-NFSE-TELA (F2) — APARÊNCIA A "Painel na ficha e janela como a do sistema anterior" (referência aprovada
// `screen-refs/nfse-3opcoes.reference.html`, opção A; padrão da lista: `financeiro-ab.reference.html`). VIEW PURA:
// cabeçalho · 4 indicadores do servidor que filtram · emissões por dia · lista com blocos por situação, pátio e chip · linha que abre o
// detalhe embaixo. A emissão é na ficha do processo (painel "Notas fiscais de serviço").

export function FiscalDocumentsViewA(model: FiscalDocumentsViewModel) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  return (
    <div data-aparencia="A" style={{ color: "var(--text-strong)" }}>
      <FiscalHeader model={model} filtersOpen={filtersOpen} onToggleFilters={() => setFiltersOpen((open) => !open)} />
      <SingleDesignNotice screenKey="documentos-fiscais" />
      <FiscalStates model={model} />
      {isBlocking(model) ? (
        <FiscalBlocking model={model} />
      ) : (
        <>
          <FiscalKpis model={model} />
          <FiscalDailyChart model={model} />
          <FiscalListPanel model={model} filtersOpen={filtersOpen} />
        </>
      )}
    </div>
  );
}
