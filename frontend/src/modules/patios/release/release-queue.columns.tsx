import { AlertTriangle, ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";

import type { DenseColumn, DenseListSort } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp } from "../../../components/patterns";
import { ProcessStatusChip } from "../processes/components/ProcessStatusChip";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";
import { formatDate, getVehicleLabel } from "../processes/processes.adapter";
import type { ProcessListItem } from "../processes/processes.types";


type ReleaseQueueColumn = DenseColumn<ProcessListItem> & { readonly id?: string };

export function buildReleaseQueueColumns(yardNameById: ReadonlyMap<string, string>): DenseColumn<ProcessListItem>[] {
  const columns: ReleaseQueueColumn[] = [
    {
      key: "vehicle",
      width: "12%",
      header: "Identificação",
      sortable: true,
      sortValue: (process) => getVehicleLabel(process),
      render: (process) => (
        <span className="liberacoes__identificacao">
          <strong>{getVehicleLabel(process)}</strong>
          {(process.restrictionAlerts ?? []).length > 0 ? (
            <AlertTriangle size={13} color="var(--color-status-escalated)" aria-label="Restrição ativa registrada" />
          ) : null}
        </span>
      ),
    },
    {
      key: "seal",
      width: "8%",
      header: "Lacre",
      render: (process) => process.sealNumber || <span className="liberacoes__texto-secundario">Sem lacre</span>,
    },
    {
      key: "brand",
      width: "8%",
      header: "Fabricante",
      sortable: true,
      sortValue: (process) => process.vehicleBrand ?? "",
      render: (process) => process.vehicleBrand || <span className="liberacoes__texto-secundario">—</span>,
    },
    {
      key: "model",
      width: "9%",
      header: "Modelo",
      sortable: true,
      sortValue: (process) => process.vehicleModel ?? "",
      render: (process) => process.vehicleModel || <span className="liberacoes__texto-secundario">—</span>,
    },
    {
      key: "color",
      width: "6%",
      header: "Cor",
      sortable: true,
      sortValue: (process) => process.vehicleColor ?? "",
      render: (process) => process.vehicleColor || <span className="liberacoes__texto-secundario">—</span>,
    },
    {
      id: "release-owner-display-name",
      key: "owner",
      width: "11%",
      header: "Proprietário",
      sortable: true,
      sortValue: (process) => process.ownerDisplayName ?? "",
      render: (process) => process.ownerDisplayName || <span className="liberacoes__texto-secundario">—</span>,
    },
    {
      key: "removalDocument",
      width: "10%",
      header: "Documento de remoção",
      render: (process) => process.removalDocumentNumber || <span className="liberacoes__texto-secundario">—</span>,
    },
    {
      key: "status",
      width: "12%",
      header: "Situação",
      sortable: true,
      sortValue: (process) => process.statusLabel,
      render: (process) => <ProcessStatusChip status={process.status} label={process.statusLabel} />,
    },
    {
      key: "enteredAt",
      width: "8%",
      header: "Entrada",
      sortable: true,
      tabular: true,
      sortValue: (process) => process.enteredAt ?? "",
      render: (process) => process.enteredAt ? formatDate(process.enteredAt) : <span className="liberacoes__texto-secundario">—</span>,
    },
    {
      key: "yard",
      width: "7%",
      header: "Pátio",
      render: (process) => process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : <span className="liberacoes__texto-secundario">Sem pátio</span>,
    },
    {
      key: "authority",
      width: "9%",
      header: "Autoridade solicitante",
      sortable: true,
      sortValue: (process) => process.originAuthority,
      render: (process) => process.originAuthority || <span className="liberacoes__texto-secundario">—</span>,
    },
  ];
  return columns;
}


function vehicleDescription(process: ProcessListItem): string {
  return [process.vehicleBrand, process.vehicleModel, process.vehicleColor].filter(Boolean).join(" · ") || "Veículo sem descrição";
}

// A-01 (conf988) — abaixo de 768px o `.ui-table-wrap` some (app.css); a fila mostra os mesmos processos em cartões,
// no padrão da tela-modelo de OS (`.work-orders-mobile-list` / `.work-orders-mobile-card`, WorkOrdersTable.tsx).
// Sem dado novo: as mesmas linhas já filtradas e paginadas da tabela; o proprietário continua mascarado pelo DTO.
export function ReleaseQueueMobileList({
  rows,
  yardNameById,
}: {
  readonly rows: readonly ProcessListItem[];
  readonly yardNameById: ReadonlyMap<string, string>;
}) {
  return (
    <ul className="work-orders-mobile-list liberacoes__lista-celular" aria-label="Liberações">
      {rows.map((process) => {
        const label = getVehicleLabel(process);
        const hasRestriction = (process.restrictionAlerts ?? []).length > 0;
        return (
          <li key={process.id} className="work-orders-mobile-card liberacoes__cartao-celular" data-release-mobile-card={process.id}>
            <header className="liberacoes__linha-celular">
              <div>
                <strong className="liberacoes__titulo-celular">
                  {label}
                  {hasRestriction ? (
                    <AlertTriangle size={13} color="var(--color-status-escalated)" aria-label="Restrição ativa registrada" />
                  ) : null}
                </strong>
                <span>{vehicleDescription(process)}</span>
              </div>
              <ProcessStatusChip status={process.status} label={process.statusLabel} />
            </header>
            <p>Proprietário: {process.ownerDisplayName || "—"}</p>
            <p>Lacre: {process.sealNumber || "Sem lacre"} · Documento de remoção: {process.removalDocumentNumber || "—"}</p>
            <p>Pátio: {process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : "Sem pátio"} · Autoridade solicitante: {process.originAuthority || "—"}</p>
            <footer className="liberacoes__linha-celular">
              <span>Entrada: {process.enteredAt ? formatDate(process.enteredAt) : "—"}</span>
              <Link
                to={`/patios/processos/${process.id}`}
                className="ui-button ui-button--secondary liberacoes__abrir-celular"
                aria-label={`Abrir o dossiê do processo ${label}`}
              >
                <ArrowRight size={14} aria-hidden /> Abrir dossiê
              </Link>
            </footer>
          </li>
        );
      })}
    </ul>
  );
}

/** O texto inteiro da célula, para o passar do mouse quando ela corta. */
function cellText(process: ProcessListItem, key: string, yardNameById: ReadonlyMap<string, string>): string | undefined {
  const values: Record<string, string | null | undefined> = {
    vehicle: getVehicleLabel(process),
    seal: process.sealNumber,
    brand: process.vehicleBrand,
    model: process.vehicleModel,
    color: process.vehicleColor,
    owner: process.ownerDisplayName,
    removalDocument: process.removalDocumentNumber,
    status: process.statusLabel,
    yard: process.yardId ? yardNameById.get(process.yardId) : undefined,
    authority: process.originAuthority,
  };
  return values[key] ?? undefined;
}

// Janela menor mostra só as colunas que cabem inteiras; o resto está no detalhe da linha. Larguras em %.
const NARROW_COLUMNS: Record<string, number> = { vehicle: 21, owner: 19, status: 37, enteredAt: 23 };
const MEDIUM_COLUMNS: Record<string, number> = { vehicle: 14, seal: 11, model: 12, owner: 16, status: 22, enteredAt: 11, yard: 14 };

// A tabela rola dentro do `.ui-table-wrap`; o detalhe acompanha a parte visível.

// O detalhe da linha: tudo o que a fila sabe do processo e o caminho para o dossiê, onde a liberação é conduzida.
export function ReleaseQueueDetail({ process, yardNameById }: { readonly process: ProcessListItem; readonly yardNameById: ReadonlyMap<string, string> }) {
  const alerts = process.restrictionAlerts ?? [];
  return (
    <div className="pat-ab-detail-content patio-lista__detalhe-fixo">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Identificação">{getVehicleLabel(process)}</DetailProp>
          <DetailProp label="Veículo">{vehicleDescription(process)}</DetailProp>
          <DetailProp label="Lacre">{process.sealNumber || "Sem lacre"}</DetailProp>
          <DetailProp label="Proprietário">{process.ownerDisplayName || "—"}</DetailProp>
          <DetailProp label="Documento de remoção">{process.removalDocumentNumber || "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação">
            <ProcessStatusChip status={process.status} label={process.statusLabel} />
          </DetailProp>
          <DetailProp label="Entrada">{process.enteredAt ? formatDate(process.enteredAt) : "—"}</DetailProp>
          <DetailProp label="Pátio">{process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : "Sem pátio"}</DetailProp>
          <DetailProp label="Autoridade solicitante">{process.originAuthority || "—"}</DetailProp>
          <DetailProp label="Restrições ativas">{alerts.length > 0 ? alerts.map((alert) => alert.typeLabel).join(", ") : "Nenhuma"}</DetailProp>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <Link to={`/patios/processos/${process.id}`} className="ui-button ui-button--secondary ui-button--sm" aria-label={`Abrir o dossiê do processo ${getVehicleLabel(process)}`}>
          <ArrowRight size={14} aria-hidden /> Abrir dossiê
        </Link>
      </div>
    </div>
  );
}

// Tabela (desktop) + cartões (celular) sobre as MESMAS linhas visíveis; o CSS escolhe qual aparece. As colunas têm largura
// relativa; na janela estreita entram menos colunas.
export function ReleaseQueueRows({
  rows,
  columns,
  yardNameById,
  sort,
  onSort,
  expandedId = null,
  onExpand,
}: {
  readonly rows: readonly ProcessListItem[];
  readonly columns: DenseColumn<ProcessListItem>[];
  readonly yardNameById: ReadonlyMap<string, string>;
  readonly sort: DenseListSort | null;
  readonly onSort: (key: string) => void;
  readonly expandedId?: string | null;
  readonly onExpand?: (id: string | null) => void;
}) {
  const narrow = useNarrowScreen("(max-width: 1100px)");
  const medium = useNarrowScreen("(max-width: 1679px)");
  const widths = narrow ? NARROW_COLUMNS : medium ? MEDIUM_COLUMNS : null;
  const visibleColumns = widths ? columns.filter((column) => column.key in widths).map((column) => ({ ...column, width: `${widths[column.key]}%` })) : columns;
  return (
    <>
      <div className="ui-table-wrap patio-lista__quadro">
        <DenseTable
          rows={rows}
          keyForRow={(process) => process.id}
          columns={visibleColumns}
          cellTitle={(process, key) => cellText(process, key, yardNameById)}
          sort={sort}
          onSort={onSort}
          onRowClick={onExpand ? (process) => onExpand(expandedId === process.id ? null : process.id) : undefined}
          expandedKey={expandedId}
          renderDetail={(process) => <ReleaseQueueDetail process={process} yardNameById={yardNameById} />}
        />
      </div>
      <ReleaseQueueMobileList rows={rows} yardNameById={yardNameById} />
    </>
  );
}
