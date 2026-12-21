import React from "react";
import type { ProcessReportRow, VehicleTypeSummary } from "../process-reports.types";

export const MOVEMENT_PRINT_HEADERS = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Status", "Pátio", "Entrada", "Saída"] as const;
export const REMOVAL_PRINT_HEADERS = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Condutor/Responsável", "UOP", "Pátio", "Entrada", "Saída"] as const;

export function ProcessReportPrint(props: { readonly kind: "movements" | "removals"; readonly title: string; readonly rows: readonly ProcessReportRow[]; readonly byVehicleType?: readonly VehicleTypeSummary[]; readonly totalVehicles: number }) {
  const headers = props.kind === "movements" ? MOVEMENT_PRINT_HEADERS : REMOVAL_PRINT_HEADERS;
  return (
    <section className="process-report-print" aria-label={`Prévia de impressão: ${props.title}`}>
      <h1>{props.title}</h1>
      <table><thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{props.rows.map((row) => <tr key={row.id}>{cells(row, props.kind).map((cell, index) => <td key={`${row.id}-${headers[index]}`}>{cell}</td>)}</tr>)}</tbody></table>
      {props.kind === "movements" ? <table><thead><tr><th>Tipo de Veículo</th><th>Quant.</th><th>%</th></tr></thead><tbody>{props.byVehicleType?.map((item) => <tr key={item.vehicleTypeId ?? item.name}><td>{item.name}</td><td>{item.quantity}</td><td>{item.percent === null ? "—" : `${item.percent}%`}</td></tr>)}</tbody></table> : null}
      <p><strong>Total de Veículos</strong>: {props.totalVehicles}</p>
    </section>
  );
}

function cells(row: ProcessReportRow, kind: "movements" | "removals"): readonly (string | number)[] {
  const common: (string | number)[] = [row.plate ?? "—", row.brand ?? "—", row.model ?? "—", row.drv ?? "—", row.ownerName ?? "—"];
  if (kind === "movements") return [...common, row.status, row.yardName ?? "—", formatDate(row.enteredAt), formatDate(row.exitedAt)];
  return [...common, row.driverName ?? "—", row.uopName ?? "—", row.yardName ?? "—", formatDate(row.enteredAt), formatDate(row.exitedAt)];
}

export function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("pt-BR").format(date);
}
