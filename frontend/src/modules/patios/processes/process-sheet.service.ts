import { apiBlobRequest } from "../../../services/api/client";
import { downloadReportResponses, PROCESS_REPORT_API, type ReportFile } from "../../process-reports/process-reports.service";
import { buildQuery } from "./processes.service";
import type { ProcessesFilters } from "./processes.types";

const PATH = PROCESS_REPORT_API.movements;

/** Mesmo construtor da lista. Paginação é só da tela; a planilha contém a seleção inteira. */
export function processSheetQuery(filters: Partial<ProcessesFilters>): URLSearchParams {
  const query = new URLSearchParams(buildQuery(filters));
  query.delete("limit"); query.delete("offset");
  query.set("profile", "process_sheet"); query.set("format", "xlsx");
  return query;
}

export function downloadProcessSheet(
  filters: Partial<ProcessesFilters>, context: Parameters<typeof apiBlobRequest>[1], signal: AbortSignal,
  wait?: (ms: number) => Promise<void>,
): Promise<ReportFile> {
  const options = { ...context, signal, authScope: {} };
  return downloadReportResponses(
    () => apiBlobRequest(`${PATH}/export?${processSheetQuery(filters)}`, options),
    (id) => apiBlobRequest(`${PATH}/exports/${encodeURIComponent(id)}?profile=process_sheet`, options),
    "processos.xlsx",
    wait,
  );
}
