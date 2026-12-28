import { buildXlsx } from "../reports/report.export.js";
import type { ReportExportFile } from "../reports/report.types.js";
import type { StoredStampBatch } from "./financial-yard-stamp.types.js";

const HEADERS = [
  "ID do item",
  "ID da família",
  "ID do registro",
  "Tipo",
  "Status",
  "Origem",
  "ID do pátio proposto",
  "ID do processo",
  "ID do lançamento do recebimento",
  "ID do lançamento do estorno",
  "ID do lançamento original",
  "ID do cheque",
  "ID do lançamento de compensação",
  "ID do lançamento de devolução",
  "Vínculos do registro",
];

export function exportFinancialYardStampBatch(batch: StoredStampBatch): ReportExportFile {
  const rows = batch.items.map((item) => [
    item.id,
    item.familyId,
    item.recordId,
    item.type,
    item.status,
    item.origin,
    item.proposedYardId ?? "",
    item.proof.processId ?? "",
    item.proof.settlementEntryId ?? "",
    item.proof.reversalEntryId ?? "",
    item.proof.originalEntryId ?? "",
    item.proof.chequeId ?? "",
    item.proof.clearedEntryId ?? "",
    item.proof.bounceEntryId ?? "",
    item.proof.recordLinks ?? "",
  ]);
  return {
    body: buildXlsx(HEADERS, rows),
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: `carimbo-patio-${batch.id}.xlsx`,
    rowCount: rows.length,
  };
}
