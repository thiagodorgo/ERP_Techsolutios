import type { LegacyColumnInventoryRow } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import type { LegacyImportIssueDraft, LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import { compileLegacyM06ColumnPlan, LEGACY_M06_KEY_COLUMNS, LEGACY_M06_TABLES, type LegacyM06Table } from "./m06.js";

export type M06ArchiveInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly LegacyColumnInventoryRow[];
  readonly rows: Readonly<Partial<Record<LegacyM06Table, readonly LegacySourceRow[]>>>;
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
};
export type M06ArchiveTarget = {
  archive(record: LegacyHistoricalRecordInput): Promise<boolean>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
  hasMap(sourceTable: string, sourceKey: string): Promise<boolean>;
};
export type M06ArchiveCounters = { readonly archived: number; readonly held: number };

export async function archiveLegacyM06(input: M06ArchiveInput, target: M06ArchiveTarget): Promise<M06ArchiveCounters> {
  const columns = compileLegacyM06ColumnPlan(input.inventory);
  let archived = 0;
  let held = 0;
  for (const table of LEGACY_M06_TABLES) {
    for (const row of input.rows[table] ?? []) {
      const transformed = transformLegacyRow({ sourceSystem: input.sourceSystem, table,
        keyColumns: [LEGACY_M06_KEY_COLUMNS[table]], columns: columns.filter(c => c.table === table),
        ...(table === "leilao_nome" ? { businessDateColumn: "le_data" } : {}),
      }, row);
      const sourceKey = transformed.record.sourceKey;
      const issues: LegacyImportIssueDraft[] = [];
      const issue = (issueCode: LegacyImportIssueCode, reason: string) => issues.push({
        sourceTable: table, sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, table, sourceKey), issueCode, severity: "review", reason,
      });
      const companyColumn = table === "leilao_nome" ? "le_empresa" : table === "leilao_classificacao" ? "lc_empresa" : null;
      const company = companyColumn ? String(row[companyColumn] ?? "").trim() : "";
      const branchId = company ? input.sourceOrganizationMap?.[company] ?? null : null;
      if ((table === "leilao_nome" && !branchId) || (table === "leilao_classificacao" && company && !branchId)) {
        issue("AUC_EVENT_SEM_ORGANIZACAO", "Empresa de origem sem correspondência.");
      }
      if (table === "leilao_nome") {
        if (!transformed.record.businessDate) issue("AUC_EVENT_SEM_DATA", "Data ausente ou inválida preservada.");
        const key = String(row.le_classificacao ?? "").trim();
        if (key && key !== "0" && !await target.hasMap("leilao_classificacao", key)) issue("AUC_CLASSIFICACAO_SEM_MAPA", "Classificação sem correspondência.");
      }
      if (table === "leilao_veiculos") {
        const event = String(row.lv_id_leilao ?? "").trim();
        if (!event || !await target.hasMap("leilao_nome", event)) issue("AUC_LOTE_SEM_EVENTO", "Leilão sem correspondência.");
        const vehicle = String(row.lv_id_veic ?? "").trim();
        if (!vehicle || !await target.hasMap("veiculos", vehicle)) issue("AUC_LOTE_SEM_PROCESSO", "Processo sem correspondência.");
      }
      const record: LegacyHistoricalRecordInput = { ...transformed.record, branchId,
        recordMaps: [{ sourceTable: table, sourceKey, relationType: "1:1" }, ...transformed.record.recordMaps] };
      if (await target.archive(record)) archived += 1;
      for (const item of issues) { await target.hold(item); held += 1; }
    }
  }
  return { archived, held };
}
