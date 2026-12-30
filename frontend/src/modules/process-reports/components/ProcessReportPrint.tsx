import React, { useEffect } from "react";
import { createPortal } from "react-dom";

import { PRINT_MAX_ROWS } from "../process-reports.service";
import type { ProcessReportRow, VehicleTypeSummary } from "../process-reports.types";

export const MOVEMENT_PRINT_HEADERS = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Status", "Pátio", "Entrada", "Saída"] as const;
export const REMOVAL_PRINT_HEADERS = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Condutor/Responsável", "UOP", "Pátio", "Entrada", "Saída"] as const;

const TABLE: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 10, marginBottom: 12 };
// Papel: borda na cor do texto (sem hex fora de token; o documento sai igual em qualquer tema da tela).
const CELL: React.CSSProperties = { border: "1px solid currentColor", padding: "3px 5px", textAlign: "left", verticalAlign: "top" };
const HEAD: React.CSSProperties = { ...CELL, fontWeight: 700 };

export function ProcessReportPrint(props: { readonly kind: "movements" | "removals"; readonly title: string; readonly rows: readonly ProcessReportRow[]; readonly byVehicleType?: readonly VehicleTypeSummary[]; readonly totalVehicles: number; readonly periodLabel?: string }) {
  const headers = props.kind === "movements" ? MOVEMENT_PRINT_HEADERS : REMOVAL_PRINT_HEADERS;
  return (
    <section className="process-report-print" aria-label={`Prévia de impressão: ${props.title}`}>
      <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>{props.title}</h1>
      {props.periodLabel ? <p style={{ fontSize: 11, margin: "0 0 10px" }}>{props.periodLabel}</p> : null}
      {props.rows.length === PRINT_MAX_ROWS && props.totalVehicles > props.rows.length ? <p style={{ fontSize: 11, fontWeight: 700, margin: "0 0 10px" }}>{`Impressão limitada às primeiras ${PRINT_MAX_ROWS.toLocaleString("pt-BR")} linhas. Para o conjunto completo, use Exportar.`}</p> : null}
      <table style={TABLE}><thead><tr>{headers.map((header) => <th key={header} style={HEAD}>{header}</th>)}</tr></thead><tbody>{props.rows.map((row) => <tr key={row.id}>{cells(row, props.kind).map((cell, index) => <td key={`${row.id}-${headers[index]}`} style={CELL}>{cell}</td>)}</tr>)}</tbody></table>
      {props.kind === "movements" ? <table style={{ ...TABLE, width: "auto" }}><thead><tr><th style={HEAD}>Tipo de Veículo</th><th style={HEAD}>Quant.</th><th style={HEAD}>%</th></tr></thead><tbody>{props.byVehicleType?.map((item) => <tr key={item.vehicleTypeId ?? item.name}><td style={CELL}>{item.name}</td><td style={CELL}>{item.quantity}</td><td style={CELL}>{item.percent === null ? "—" : `${item.percent}%`}</td></tr>)}</tbody></table> : null}
      <p style={{ fontSize: 11 }}><strong>Total de Veículos</strong>: {props.totalVehicles}</p>
    </section>
  );
}

/**
 * Impressão isolada do sistema (achado M3), no padrão do dossiê (`VehicleDossieModal` + `app.css` "Impressão/Salvamento
 * do dossiê"): o documento vai num portal `.dossie-print` no `<body>`, escondido na tela; durante a impressão o `<body>`
 * ganha `dossie-printing`, que esconde todo o resto do app e mostra só o documento. A classe sai no `afterprint` (e na
 * desmontagem, se o `afterprint` não disparar). Só existe enquanto há linhas a imprimir.
 */
export function ProcessReportPrintPortal(props: React.ComponentProps<typeof ProcessReportPrint> & { readonly onDone: () => void }) {
  const { onDone } = props;
  useEffect(() => {
    const body = document.body;
    const done = () => { body.classList.remove("dossie-printing"); onDone(); };
    body.classList.remove("dossie-printing");
    body.classList.add("dossie-printing");
    window.addEventListener("afterprint", done, { once: true });
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
      body.classList.remove("dossie-printing");
    };
  }, [onDone]);
  if (typeof document === "undefined") return null;
  const { onDone: _ignored, ...doc } = props;
  return createPortal(<div className="dossie-print" data-print="process-report"><div className="dossie-print__doc"><ProcessReportPrint {...doc} /></div></div>, document.body);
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

/** "21/12/2026" a partir de `YYYY-MM-DD`, sem fuso (o dia civil do filtro). */
export function formatDay(iso: string): string {
  const [year, month, day] = iso.split("-");
  return year && month && day ? `${day}/${month}/${year}` : iso;
}
