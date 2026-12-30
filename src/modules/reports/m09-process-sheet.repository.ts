import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { ReportError } from "./report.types.js";

const unavailable = () => new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed",
  "Não foi possível gerar a planilha de Processos. Atualize a lista e tente novamente.");

type FiscalNumberRow = { processId: string; sourcePresent: boolean; fiscalNumber: unknown };

/** Recebe a transação RLS e somente os processos da página já autorizada pela lista. */
export class M09ProcessSheetRepository {
  async readFiscalNumbers(
    tx: Pick<Prisma.TransactionClient, "$queryRaw">, tenantId: string, processIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (processIds.length === 0) return new Map();
    const selected = new Set(processIds);
    const rows = await tx.$queryRaw<FiscalNumberRow[]>`
      SELECT m.target_id AS "processId", h.payload->'ve_num_dfe' AS "fiscalNumber", (h.source_key IS NOT NULL) AS "sourcePresent"
      FROM legacy_record_maps m
      LEFT JOIN historical_records h ON h.tenant_id = ${tenantId}::uuid
        AND h.source_system = m.source_system AND h.source_table = m.source_table AND h.source_key = m.source_key
      WHERE m.tenant_id = ${tenantId}::uuid AND m.target_model = 'ImpoundProcess'
        AND m.source_table = 'veiculos' AND m.target_id = ANY(${[...processIds]}::uuid[])
    `;
    const seen = new Set<string>();
    const numbers = new Map<string, string>();
    for (const row of rows) {
      // Duplicidade de origem é ambiguidade mesmo quando os números coincidem ou estão vazios.
      if (!row.sourcePresent || !selected.has(row.processId) || seen.has(row.processId)) throw unavailable();
      seen.add(row.processId);
      const value = row.fiscalNumber;
      if (value === null) continue;
      if (typeof value !== "string" && !(typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) throw unavailable();
      const number = String(value).trim();
      if (number) numbers.set(row.processId, number);
    }
    return numbers;
  }
}

export function createProcessSheetHistoricalReader(client: PrismaClient) {
  return async (actor: { tenantId: string }, processIds: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    if (processIds.length === 0) return new Map();
    return withTenantRls(client, actor.tenantId, (tx) =>
      new M09ProcessSheetRepository().readFiscalNumbers(tx, actor.tenantId, processIds));
  };
}

/** Ligação padrão do perfil de produção; usa o mesmo cliente RLS dos demais relatórios. */
export async function readProcessSheetHistoricalNumbers(actor: { tenantId: string }, processIds: readonly string[]) {
  if (processIds.length === 0) return new Map<string, string>();
  const { prisma } = await import("../../database/prisma.js");
  return createProcessSheetHistoricalReader(prisma)(actor, processIds);
}
