import { maskName } from "../parties/party.dto.js";
import { buildTabularExport } from "./report.export.tabular.js";
import type { ProcessMovementRow, RemovalRow } from "./report.process.types.js";
import type { ReportExportFile, ReportExportFormat } from "./report.types.js";

// B-LEG-M13-02 — colunas na ordem do velho. REMOVAL_HEADERS reusa as 5 primeiras colunas da
// movimentacao (Placa|Marca|Modelo|DRV|Proprietario) para a ancoragem de mutacao M11 ter EXATAMENTE
// uma ocorrencia do par "DRV", "Proprietario" no vetor de cabecalhos da movimentacao.
export const MOVEMENT_HEADERS = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Status", "Pátio", "Entrada", "Saída"] as const;
export const REMOVAL_HEADERS: readonly string[] = [...MOVEMENT_HEADERS.slice(0, 5), "Condutor/Responsável", "UOP", ...MOVEMENT_HEADERS.slice(6)];

function dateCell(value: Date | null): string { return value ? value.toISOString().slice(0, 10) : ""; }

function movementTotal(rows: readonly ProcessMovementRow[]): readonly string[] {
  return ["Total de Veículos", String(rows.length), "", "", "", "", "", "", ""];
}

function removalTotal(rows: readonly RemovalRow[]): readonly string[] {
  return ["Total de Veículos", String(rows.length), "", "", "", "", "", "", "", ""];
}

export function buildProcessMovementsExport(format: ReportExportFormat, rows: readonly ProcessMovementRow[], personal: boolean): ReportExportFile {
  const lines = rows.map((row) => [
    row.plate ?? "",
    row.brand ?? "",
    row.model ?? "",
    row.drv ?? "",
    personal ? (row.ownerName ?? "") : (maskName(row.ownerName ?? undefined) ?? ""),
    row.statusLabel,
    row.yardName ?? "",
    dateCell(row.enteredAt),
    dateCell(row.releasedAt),
  ]);
  return buildTabularExport(format, [...MOVEMENT_HEADERS], lines, movementTotal(rows), "process-movements");
}

export function buildRemovalsExport(format: ReportExportFormat, rows: readonly RemovalRow[], personal: boolean): ReportExportFile {
  const lines = rows.map((row) => [
    row.plate ?? "",
    row.brand ?? "",
    row.model ?? "",
    row.drv ?? "",
    personal ? (row.ownerName ?? "") : (maskName(row.ownerName ?? undefined) ?? ""),
    personal ? (row.driverName ?? "") : (maskName(row.driverName ?? undefined) ?? ""),
    row.uopName ?? "",
    row.yardName ?? "",
    dateCell(row.enteredAt),
    dateCell(row.releasedAt),
  ]);
  return buildTabularExport(format, [...REMOVAL_HEADERS], lines, removalTotal(rows), "removals");
}