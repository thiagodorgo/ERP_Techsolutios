import type { LegacyArchivePayloadFor } from "../legacy-archive/legacy-archive.types.js";
import { parseM01LegacyDate } from "../legacy-import/contracts/m01-load-contract.js";
import type { PickupFiscalHead } from "./auction-pickup-report.types.js";

type HistoricalDfe = Pick<PickupFiscalHead, "number" | "issuedAt"> & {
  readonly type: string | null;
  readonly status: null;
};

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

/** Usa a data de corte do lote. Meia-noite UTC preserva o dia civil na saída ISO do relatório. */
export function projectHistoricalDfe(
  vehicle: LegacyArchivePayloadFor<"veiculos">,
  cutoverDate: string,
): HistoricalDfe | null {
  const type = text(vehicle.ve_tipo_dfe);
  const number = text(vehicle.ve_num_dfe);
  const date = parseM01LegacyDate(vehicle.ve_data_dfe, cutoverDate);
  const issuedAt = date.kind === "valid" ? new Date(date.civilDate) : null;
  if (type === null && number === null && issuedAt === null) return null;
  return { type, number, issuedAt, status: null };
}
