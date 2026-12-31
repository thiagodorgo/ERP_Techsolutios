import { deriveBusinessDate } from "../../config/business-time.js";
import { maskName } from "../parties/party.dto.js";
import { buildTabularExport } from "./report.export.tabular.js";
import type { ProcessMovementRow, ProcessSheetFacts, RemovalRow } from "./report.process.types.js";
import type { ReportExportFile, ReportExportFormat } from "./report.types.js";

// B-LEG-M13-02 — colunas na ordem do velho. REMOVAL_HEADERS reusa as 5 primeiras colunas da
// movimentacao (Placa|Marca|Modelo|DRV|Proprietario) para a ancoragem de mutacao M11 ter EXATAMENTE
// uma ocorrencia do par "DRV", "Proprietario" no vetor de cabecalhos da movimentacao.
export const MOVEMENT_HEADERS = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Status", "Pátio", "Entrada", "Saída"] as const;
export const REMOVAL_HEADERS: readonly string[] = [...MOVEMENT_HEADERS.slice(0, 5), "Condutor/Responsável", "UOP", ...MOVEMENT_HEADERS.slice(6)];
export type ProcessSheetRow = ProcessMovementRow & {
  readonly sealNumber: string; readonly chassis: string; readonly entryPhotos: number; readonly exitPhotos: number; readonly fiscalNumbers: string;
};

// B-LEG-M09-06 — planilha de Processos: as 14 colunas do sistema antigo, com os títulos e na ordem dele.
export const PROCESS_SHEET_HEADERS = ["Placa", "Lacre", "Fabricante", "Modelo", "Docto.Remoção", "Tipo", "Fotos Entrada", "Fotos Saída", "Pátio", "Status", "N.Chassi", "Entrada", "Saída", "DF-e"] as const;
const NO_TYPE = "Sem tipo informado";

const civilDay = (value: Date | null): string => value ? deriveBusinessDate(value) : "";
function dateCell(value: Date | null): string { return value ? value.toISOString().slice(0, 10) : ""; }

function movementTotal(rows: readonly ProcessMovementRow[]): readonly string[] {
  return ["Total de Veículos", String(rows.length), "", "", "", "", "", "", ""];
}

function removalTotal(rows: readonly RemovalRow[]): readonly string[] {
  return ["Total de Veículos", String(rows.length), "", "", "", "", "", "", "", ""];
}

export function buildProcessMovementsExport(format: ReportExportFormat, rows: readonly ProcessMovementRow[], personal: boolean, profile?: "process_sheet"): ReportExportFile {
  if (profile === "process_sheet") return buildListSheetExport(format, rows as readonly ProcessSheetRow[]);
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

/** Nenhuma coluna traz nome de pessoa. A nota só sai para quem lê documentos fiscais. As datas são o dia civil no Brasil. */
export function buildProcessSheetExport(format: ReportExportFormat, rows: readonly ProcessMovementRow[], facts: ReadonlyMap<string, ProcessSheetFacts>, showFiscal: boolean): ReportExportFile {
  const quantities = new Map<string, number>();
  const lines = rows.map((row) => {
    const extra = facts.get(row.id);
    const type = row.vehicleTypeName ?? NO_TYPE;
    quantities.set(type, (quantities.get(type) ?? 0) + 1);
    return [
      row.plate ?? "", extra?.sealNumber ?? "", row.brand ?? "", row.model ?? "", row.drv ?? "", type,
      String(extra?.entryPhotos ?? 0), String(extra?.exitPhotos ?? 0), row.yardName ?? "", row.statusLabel, extra?.chassis ?? "",
      civilDay(row.enteredAt), civilDay(row.releasedAt), showFiscal ? (extra?.fiscalNumbers ?? []).join(", ") : "",
    ];
  });
  const pad = (...cells: string[]) => [...cells, ...Array<string>(PROCESS_SHEET_HEADERS.length - cells.length).fill("")];
  const byType = [...quantities].sort(([a, qa], [b, qb]) => qb - qa || a.localeCompare(b, "pt-BR"));
  const summary = [pad("Totais por Tipo de Veículo", "Quant."), ...byType.map(([name, quantity]) => pad(name, String(quantity)))];
  return buildTabularExport(format, PROCESS_SHEET_HEADERS, lines, pad("Total de Veículos", String(rows.length)), "processos", summary);
}

/** Planilha da lista de Processos: a seleção inteira da lista, com o resumo por tipo no fim. Mesmas colunas e o mesmo dia civil da anterior. */
function buildListSheetExport(format: ReportExportFormat, rows: readonly ProcessSheetRow[]): ReportExportFile {
  const counts = new Map<string, number>();
  const lines = rows.map((row) => {
    if (![row.entryPhotos, row.exitPhotos].every((value) => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error("process_sheet_photo_counts_invalid");
    }
    const type = row.vehicleTypeName ?? "Sem tipo informado";
    counts.set(type, (counts.get(type) ?? 0) + 1);
    return [row.plate ?? "", row.sealNumber, row.brand ?? "", row.model ?? "", row.drv ?? "", type,
      String(row.entryPhotos), String(row.exitPhotos), row.yardName ?? "", row.statusLabel, row.chassis,
      civilDay(row.enteredAt), civilDay(row.releasedAt), row.fiscalNumbers];
  });
  const summary = (label: string, count: string) => [label, ...Array<string>(12).fill(""), count];
  lines.push(Array<string>(14).fill(""), summary("Totais por Tipo de Veículo", "Quant."));
  for (const [type, count] of [...counts].sort(([a], [b]) => a.localeCompare(b, "pt-BR"))) lines.push(summary(type, String(count)));
  lines.push(summary("Total de Veículos", String(rows.length)));
  const file = buildTabularExport(format, PROCESS_SHEET_HEADERS, lines, null, "processos");
  return { ...file, rowCount: rows.length };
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