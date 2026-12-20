import { AlertTriangle, ArrowRight } from "lucide-react";
import type { CSSProperties } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn, DenseListSort } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { ProcessStatusChip } from "../processes/components/ProcessStatusChip";
import { formatDate, getVehicleLabel } from "../processes/processes.adapter";
import type { ProcessListItem } from "../processes/processes.types";

const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const identificationStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--space-8)",
  maxWidth: "100%",
  overflow: "hidden",
  whiteSpace: "nowrap",
  textOverflow: "ellipsis",
};

type ReleaseQueueColumn = DenseColumn<ProcessListItem> & { readonly id?: string };

export function buildReleaseQueueColumns(yardNameById: ReadonlyMap<string, string>): DenseColumn<ProcessListItem>[] {
  const columns: ReleaseQueueColumn[] = [
    {
      key: "vehicle",
      header: "Identificação",
      sortable: true,
      sortValue: (process) => getVehicleLabel(process),
      render: (process) => (
        <Link
          to={`/patios/processos/${process.id}`}
          style={identificationStyle}
          title={getVehicleLabel(process)}
          aria-label={`Abrir o dossiê do processo ${getVehicleLabel(process)}`}
        >
          <strong>{getVehicleLabel(process)}</strong>
          {(process.restrictionAlerts ?? []).length > 0 ? (
            <AlertTriangle size={13} color="var(--color-status-escalated)" aria-label="Restrição ativa registrada" />
          ) : null}
        </Link>
      ),
    },
    {
      key: "seal",
      header: "Lacre",
      render: (process) => process.sealNumber ? <span className="pat-mono">{process.sealNumber}</span> : <span style={mutedStyle}>Sem lacre</span>,
    },
    {
      key: "brand",
      header: "Fabricante",
      sortable: true,
      sortValue: (process) => process.vehicleBrand ?? "",
      render: (process) => process.vehicleBrand || <span style={mutedStyle}>—</span>,
    },
    {
      key: "model",
      header: "Modelo",
      sortable: true,
      sortValue: (process) => process.vehicleModel ?? "",
      render: (process) => process.vehicleModel || <span style={mutedStyle}>—</span>,
    },
    {
      key: "color",
      header: "Cor",
      sortable: true,
      sortValue: (process) => process.vehicleColor ?? "",
      render: (process) => process.vehicleColor || <span style={mutedStyle}>—</span>,
    },
    {
      id: "release-owner-display-name",
      key: "owner",
      header: "Proprietário",
      sortable: true,
      sortValue: (process) => process.ownerDisplayName ?? "",
      render: (process) => process.ownerDisplayName || <span style={mutedStyle}>—</span>,
    },
    {
      key: "removalDocument",
      header: "Documento de remoção",
      render: (process) => process.removalDocumentNumber || <span style={mutedStyle}>—</span>,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (process) => process.statusLabel,
      render: (process) => <ProcessStatusChip status={process.status} label={process.statusLabel} />,
    },
    {
      key: "enteredAt",
      header: "Entrada",
      sortable: true,
      tabular: true,
      sortValue: (process) => process.enteredAt ?? "",
      render: (process) => process.enteredAt ? formatDate(process.enteredAt) : <span style={mutedStyle}>—</span>,
    },
    {
      key: "yard",
      header: "Pátio",
      render: (process) => process.yardId ? yardNameById.get(process.yardId) ?? "Pátio" : <span style={mutedStyle}>Sem pátio</span>,
    },
    {
      key: "authority",
      header: "Autoridade solicitante",
      sortable: true,
      sortValue: (process) => process.originAuthority,
      render: (process) => process.originAuthority || <span style={mutedStyle}>—</span>,
    },
    {
      key: "actions",
      header: "Ações",
      render: (process) => (
        <div className="work-orders-row-actions" onClick={(event) => event.stopPropagation()}>
          <Link
            to={`/patios/processos/${process.id}`}
            className="ui-button ui-button--secondary ui-button--sm"
            aria-label={`Abrir o dossiê do processo ${getVehicleLabel(process)}`}
          >
            <ArrowRight size={14} aria-hidden /> Abrir dossiê
          </Link>
        </div>
      ),
    },
  ];
  return columns;
}

const mobileOpenStyle: CSSProperties = { minHeight: 44, minWidth: 44 };
const mobileListStyle: CSSProperties = { listStyle: "none", margin: 0, padding: 0, gridTemplateColumns: "minmax(0, 1fr)" };
const mobileCardStyle: CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };
const mobileWrapRowStyle: CSSProperties = { flexWrap: "wrap" };
const mobileTitleStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-6)", color: "var(--text-primary)" };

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
    <ul className="work-orders-mobile-list" aria-label="Liberações" style={mobileListStyle}>
      {rows.map((process) => {
        const label = getVehicleLabel(process);
        const hasRestriction = (process.restrictionAlerts ?? []).length > 0;
        return (
          <li key={process.id} className="work-orders-mobile-card" style={mobileCardStyle} data-release-mobile-card={process.id}>
            <header style={mobileWrapRowStyle}>
              <div>
                <strong style={mobileTitleStyle}>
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
            <footer style={mobileWrapRowStyle}>
              <span>Entrada: {process.enteredAt ? formatDate(process.enteredAt) : "—"}</span>
              <Link
                to={`/patios/processos/${process.id}`}
                className="ui-button ui-button--secondary"
                style={mobileOpenStyle}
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

// Tabela (desktop) + cartões (celular) sobre as MESMAS linhas visíveis; o CSS escolhe qual aparece.
export function ReleaseQueueRows({
  rows,
  columns,
  yardNameById,
  sort,
  onSort,
}: {
  readonly rows: readonly ProcessListItem[];
  readonly columns: DenseColumn<ProcessListItem>[];
  readonly yardNameById: ReadonlyMap<string, string>;
  readonly sort: DenseListSort | null;
  readonly onSort: (key: string) => void;
}) {
  return (
    <>
      <DenseTable rows={rows} keyForRow={(process) => process.id} columns={columns} sort={sort} onSort={onSort} />
      <ReleaseQueueMobileList rows={rows} yardNameById={yardNameById} />
    </>
  );
}
