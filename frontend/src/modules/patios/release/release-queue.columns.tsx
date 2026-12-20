import { AlertTriangle, ArrowRight } from "lucide-react";
import type { CSSProperties } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list";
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
