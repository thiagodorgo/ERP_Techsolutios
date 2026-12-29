import { Download } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";

import { DenseTable } from "../../../../components/dense-list/DenseTable";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { DetailProp, StatePanel, TablePager } from "../../../../components/patterns";
import { getStatusLabel } from "../../processes/processes.adapter";
import { formatMoney } from "../dashboard.adapter";
import { formatStatisticDate } from "../usePatiosStatistics";
import type { StatisticRow, StatisticsExportFormat } from "../usePatiosStatistics";

// B-LEG-M13-06 (06b) — a lista analítica das estatísticas do período: as 10 colunas do relatório do sistema antigo, uma
// linha de altura, clique/Enter/Espaço abre o resumo do processo logo abaixo, um por vez (D-PADRAO-BLOCOS-CLICAVEIS, já
// implementado em `DenseTable` com `renderDetail`). Modelo: `ChequesTable`/`ChequeDetail` (finance/cheques). A ordem
// e o filtro das linhas são do servidor; a UI só pagina o que recebeu. D-007: nulo vira "—", nunca 0 fabricado.

const PAGE_SIZES = [20, 50] as const;

function yesNo(flag: boolean): string {
  return flag ? "Sim" : "Não";
}

function orDash(value: string | number | null): string {
  return value === null || value === "" ? "—" : String(value);
}

function cellText(row: StatisticRow, key: string): string {
  switch (key) {
    case "plate":
      return row.plate || "—";
    case "entry":
      return formatStatisticDate(row.entryDate);
    case "exit":
      return formatStatisticDate(row.exitDate);
    case "debts":
      return formatMoney(row.debts);
    case "block":
      return orDash(row.blockCode);
    case "autos":
      return orDash(row.autoCount);
    case "theft":
      return yesNo(row.theftFlag);
    case "status":
      return row.status ? getStatusLabel(row.status) : "—";
    case "vehicle":
      return orDash(row.vehicleType);
    case "reason":
      return orDash(row.removalReason);
    default:
      return "";
  }
}

export const STATISTICS_COLUMNS: readonly DenseColumn<StatisticRow>[] = [
  { key: "plate", header: "Placa", width: "10%", render: (row) => <b className="pat-mono">{cellText(row, "plate")}</b> },
  { key: "entry", header: "Entrada", width: "9%", tabular: true, render: (row) => cellText(row, "entry") },
  { key: "exit", header: "Saída", width: "9%", tabular: true, render: (row) => cellText(row, "exit") },
  { key: "debts", header: "Débitos", width: "10%", align: "right", tabular: true, render: (row) => cellText(row, "debts") },
  { key: "block", header: "Bloqueio", width: "8%", render: (row) => cellText(row, "block") },
  { key: "autos", header: "Qnt.Autos", width: "7%", align: "right", tabular: true, render: (row) => cellText(row, "autos") },
  { key: "theft", header: "Furto/Roubo", width: "8%", render: (row) => cellText(row, "theft") },
  { key: "status", header: "Situação", width: "12%", render: (row) => cellText(row, "status") },
  { key: "vehicle", header: "Tipo Veículo", width: "10%", render: (row) => cellText(row, "vehicle") },
  { key: "reason", header: "Motivo da Remoção", render: (row) => cellText(row, "reason") },
];

// Abaixo da largura mínima a tabela rola na horizontal; o detalhe acompanha a parte visível.
const tableScrollStyle: CSSProperties = { overflowX: "auto", containerType: "inline-size" };
const tableWidthStyle: CSSProperties = { minWidth: 1060 };
const detailStyle: CSSProperties = { position: "sticky", left: 20, width: "calc(100cqw - 40px)", boxSizing: "border-box" };

/** O resumo do processo, sem dado pessoal, endereço nem número do processo (§2.8). */
export function renderStatisticsDetail(row: StatisticRow): ReactNode {
  return (
    <div className="pat-ab-detail-content" style={detailStyle} data-detalhe-de={row.processId}>
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <DetailProp label="Placa">{cellText(row, "plate")}</DetailProp>
          <DetailProp label="Tipo de veículo">{cellText(row, "vehicle")}</DetailProp>
          <DetailProp label="Situação">{cellText(row, "status")}</DetailProp>
          <DetailProp label="Motivo da remoção">{cellText(row, "reason")}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Entrada">{cellText(row, "entry")}</DetailProp>
          <DetailProp label="Saída">{row.exitDate ? cellText(row, "exit") : "ainda no pátio"}</DetailProp>
          <DetailProp label="Débitos em aberto">{cellText(row, "debts")}</DetailProp>
          <DetailProp label="Quantidade de autos">{cellText(row, "autos")}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Renajud">{yesNo(row.renajudFlag)}</DetailProp>
          <DetailProp label="Furto/Roubo">{yesNo(row.theftFlag)}</DetailProp>
          <DetailProp label="Financiamento ou gravame">{yesNo(row.financingFlag)}</DetailProp>
          <DetailProp label="Bloqueio">{cellText(row, "block")}</DetailProp>
        </div>
      </div>
    </div>
  );
}

export type StatisticsListProps = {
  readonly rows: readonly StatisticRow[];
  readonly expandedProcessId: string | null;
  readonly onRowSelect: (processId: string) => void;
  /** Sem `onExport` (perfil sem `reports:export`), os botões de exportar não aparecem: a UI só molda, o servidor confere. */
  readonly onExport?: (format: StatisticsExportFormat) => void;
  readonly exporting: boolean;
};

export function StatisticsList({ rows, expandedProcessId, onRowSelect, onExport, exporting }: StatisticsListProps) {
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [offset, setOffset] = useState(0);

  // lista nova (outro período ou outro indicador) volta para a primeira página
  useEffect(() => {
    setOffset(0);
  }, [rows]);

  const total = rows.length;
  const pageRows = rows.slice(offset, offset + pageSize);
  const end = Math.min(offset + pageSize, total);

  return (
    <div className="pat-card">
      <div className="pat-card__head">
        <div>
          <h2 className="pat-card__title">Veículos do período</h2>
          <div className="pat-card__subtitle">Clique numa linha para ver o resumo do processo.</div>
        </div>
        {onExport ? (
          <div className="pat-ab-detail-actions" role="group" aria-label="Exportar a lista">
            <button type="button" className="pat-btn" disabled={exporting || total === 0} onClick={() => onExport("csv")}>
              <Download size={14} aria-hidden="true" />
              Exportar CSV
            </button>
            <button type="button" className="pat-btn" disabled={exporting || total === 0} onClick={() => onExport("xlsx")}>
              <Download size={14} aria-hidden="true" />
              Exportar XLSX
            </button>
          </div>
        ) : null}
      </div>
      {total === 0 ? (
        <StatePanel tone="empty" embedded title="Nenhum veículo no período" detail="Nenhum veículo entrou neste período. Ajuste o período ou o indicador." />
      ) : (
        <>
          <div style={tableScrollStyle}><div style={tableWidthStyle}>
          <DenseTable
            columns={STATISTICS_COLUMNS}
            rows={pageRows}
            keyForRow={(row) => row.processId}
            sort={null}
            onSort={() => undefined}
            onRowClick={(row) => onRowSelect(row.processId)}
            expandedKey={expandedProcessId}
            renderDetail={renderStatisticsDetail}
            cellTitle={(row, key) => cellText(row, key)}
          />
          </div></div>
          {total > PAGE_SIZES[0] ? (
            <TablePager
              pageSize={pageSize}
              onPageSize={(size) => {
                setPageSize(size);
                setOffset(0);
              }}
              pageSizeOptions={[...PAGE_SIZES]}
              rangeLabel={`${offset + 1}–${end} de ${total.toLocaleString("pt-BR")} veículos`}
              onPrev={() => setOffset(Math.max(0, offset - pageSize))}
              onNext={() => setOffset(offset + pageSize)}
              canPrev={offset > 0}
              canNext={end < total}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
