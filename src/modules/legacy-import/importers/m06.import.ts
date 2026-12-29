import { createHash } from "node:crypto";
import type { LegacyColumnInventoryRow } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import type { LegacyImportIssueDraft, LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import type { LegacyReconciliationSnapshot } from "../reconciliation.types.js";
import { compileLegacyM06ColumnPlan, LEGACY_M06_KEY_COLUMNS, LEGACY_M06_TABLES, type LegacyM06Table } from "./m06.js";

export type M06ArchiveInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly LegacyColumnInventoryRow[];
  readonly rows: Readonly<Partial<Record<LegacyM06Table, readonly LegacySourceRow[]>>>;
  readonly vehicleItems?: readonly LegacySourceRow[];
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
};
export type M06ArchiveTarget = {
  archive(record: LegacyHistoricalRecordInput): Promise<boolean>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
  hasMap(sourceTable: string, sourceKey: string): Promise<boolean>;
  readonly branchesOutsideTenant?: ReadonlySet<string>;
  hasRecord?(sourceTable: string, sourceKey: string): Promise<boolean>;
  projectEvent?(draft: { sourceKey: string; name: string; auctionOn: Date; branchId: string; status: "DRAFT" }): Promise<void>;
};
export type M06ArchiveCounters = {
  readonly archived: number;
  readonly held: number;
  readonly reconciliation: LegacyReconciliationSnapshot;
};

const M06_DESTINATIONS = ["trabalho", "historico", "acervo", "espera"] as const;
type M06DestinationCounts = Record<(typeof M06_DESTINATIONS)[number], number>;

function reconciliationSlices(
  table: LegacyM06Table | "veiculos_itens",
  sourceCount: number,
  counts: M06DestinationCounts,
): LegacyReconciliationSnapshot["tables"] {
  if (M06_DESTINATIONS.reduce((total, destination) => total + counts[destination], 0) !== sourceCount) {
    throw new Error(`legacy_m06_reconciliation_count_mismatch:${table}`);
  }
  return M06_DESTINATIONS.map((destination) => {
    // O reconciliador usa chaves para fechar cada recorte. Ordinais locais bastam para a contagem.
    const sourceKeys = Array.from({ length: counts[destination] }, (_, index) => String(index));
    return {
      sourceTable: `m06:${table}:${destination}`,
      sourceKeys,
      preservedKeys: destination === "espera" ? [] : sourceKeys,
      heldKeys: destination === "espera" ? sourceKeys : [],
      structureOnlyKeys: [],
    };
  });
}

function sourceCompany(table: LegacyM06Table, row: LegacySourceRow): string {
  const column = table === "leilao_nome" ? "le_empresa" : table === "leilao_classificacao" ? "lc_empresa" : null;
  return column ? String(row[column] ?? "").trim() : "";
}

export async function archiveLegacyM06(input: M06ArchiveInput, target: M06ArchiveTarget): Promise<M06ArchiveCounters> {
  const unmatchedOutsideCompanies = new Set(Object.entries(input.sourceOrganizationMap ?? {})
    .filter(([, branchId]) => target.branchesOutsideTenant?.has(branchId))
    .map(([company]) => company));
  if (unmatchedOutsideCompanies.size) {
    // Só um código associado a uma linha pode ser tratado na espera dessa linha.
    for (const table of ["leilao_nome", "leilao_classificacao"] as const) {
      for (const row of input.rows[table] ?? []) {
        const company = sourceCompany(table, row);
        if (company) unmatchedOutsideCompanies.delete(company);
      }
    }
    if (unmatchedOutsideCompanies.size > 0) throw new Error("legacy_import_branch_outside_tenant");
  }
  const columns = compileLegacyM06ColumnPlan(input.inventory);
  const itemsByVehicle = new Map<string, { vei_id: string; vei_travado: string | number | boolean | null }[]>();
  const itemKeys = new Set<string>();
  for (const item of input.vehicleItems ?? []) {
    const id = String(item.vei_id ?? "").trim();
    const vehicle = String(item.vei_id_veic ?? "").trim();
    const raw = item.vei_travado;
    if (!id || itemKeys.has(id)) throw new Error("legacy_m06_vehicle_item_key_invalid");
    itemKeys.add(id);
    if (!(raw === null || typeof raw === "string" || typeof raw === "boolean" || (typeof raw === "number" && Number.isFinite(raw)))) throw new Error("legacy_m06_vehicle_item_freeze_invalid");
    const items = itemsByVehicle.get(vehicle) ?? [];
    items.push({ vei_id: id, vei_travado: raw });
    itemsByVehicle.set(vehicle, items);
  }
  for (const items of itemsByVehicle.values()) items.sort((a, b) => a.vei_id.localeCompare(b.vei_id));
  const matchedVehicles = new Set<string>();
  let archived = 0;
  let held = 0;
  const reconciliation: LegacyReconciliationSnapshot = {
    batchId: input.importBatchId, tables: [], money: [], fiscal: [], media: [], parity: [],
  };
  const tables: readonly LegacyM06Table[] = ["leilao_classificacao", ...LEGACY_M06_TABLES.filter(table => table !== "leilao_classificacao")];
  const hasCorrespondence = async (table: string, key: string): Promise<boolean> =>
    await target.hasMap(table, key) || (await target.hasRecord?.(table, key) ?? false);
  for (const table of tables) {
    const rows = input.rows[table] ?? [];
    const counts = { trabalho: 0, historico: 0, acervo: 0, espera: 0 };
    for (const row of rows) {
      const transformed = transformLegacyRow({ sourceSystem: input.sourceSystem, table,
        keyColumns: [LEGACY_M06_KEY_COLUMNS[table]], columns: columns.filter(c => c.table === table),
        ...(table === "leilao_nome" ? { businessDateColumn: "le_data" } : {}),
      }, row);
      const sourceKey = transformed.record.sourceKey;
      const issues: LegacyImportIssueDraft[] = [];
      const issue = (issueCode: LegacyImportIssueCode, reason: string) => issues.push({
        sourceTable: table, sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, table, sourceKey), issueCode, severity: "review", reason,
      });
      const company = sourceCompany(table, row);
      const branchId = company ? input.sourceOrganizationMap?.[company] ?? null : null;
      if (branchId && target.branchesOutsideTenant?.has(branchId)) {
        issue("AUC_LEILAO_DE_OUTRA_ORGANIZACAO", "A filial indicada não pertence à organização da carga.");
        for (const item of issues) await target.hold(item);
        held += issues.length;
        counts.espera += 1;
        continue;
      }
      if ((table === "leilao_nome" && !branchId) || (table === "leilao_classificacao" && company && !branchId)) {
        issue("AUC_EVENT_SEM_ORGANIZACAO", "Empresa de origem sem correspondência.");
      }
      if (table === "leilao_nome") {
        if (!transformed.record.businessDate) issue("AUC_EVENT_SEM_DATA", "Data ausente ou inválida preservada.");
        const key = String(row.le_classificacao ?? "").trim();
        if (key && key !== "0" && !await hasCorrespondence("leilao_classificacao", key)) issue("AUC_CLASSIFICACAO_SEM_MAPA", "Classificação sem correspondência.");
      }
      if (table === "leilao_veiculos") {
        const event = String(row.lv_id_leilao ?? "").trim();
        if (!event || !await hasCorrespondence("leilao_nome", event)) issue("AUC_LOTE_SEM_EVENTO", "Leilão sem correspondência.");
        const vehicle = String(row.lv_id_veic ?? "").trim();
        if (!vehicle || !await target.hasMap("veiculos", vehicle)) issue("AUC_LOTE_SEM_PROCESSO", "Processo sem correspondência.");
      }
      const vehicle = table === "leilao_veiculos" ? String(row.lv_id_veic ?? "").trim() : "";
      const items = vehicle ? itemsByVehicle.get(vehicle) : undefined;
      if (items) matchedVehicles.add(vehicle);
      const payload = items ? { ...transformed.record.payload, veiculos_itens: items } : transformed.record.payload;
      const integritySha256 = items ? createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([a], [b]) => a.localeCompare(b)))), "utf8").digest("hex") : transformed.record.integritySha256;
      const record: LegacyHistoricalRecordInput = { ...transformed.record, payload, integritySha256, branchId,
        recordMaps: [{ sourceTable: table, sourceKey, relationType: "1:1" }, ...transformed.record.recordMaps] };
      if (await target.archive(record)) archived += 1;
      let projected = false;
      // Leilão excluído no antigo (só `N` é vivo) fica apenas no arquivo: não volta como evento.
      if (table === "leilao_nome" && row.le_apagado === "N" && branchId && record.businessDate && target.projectEvent) {
        const name = typeof row.le_nome === "string" ? row.le_nome.trim() : "";
        if (!name || [...name].length > 50) {
          issue("UNKNOWN_CODE", "Nome do leilão ausente ou incompatível com o cadastro.");
        } else {
          await target.projectEvent({ sourceKey, name, auctionOn: record.businessDate, branchId, status: "DRAFT" });
          projected = true;
        }
      }
      for (const item of issues) { await target.hold(item); held += 1; }
      // O acervo de apoio e as pendências de um evento projetado continuam gravados.
      // Cada linha ocupa um destino no retrato, mesmo quando gera mais de uma pendência.
      if (projected) counts.trabalho += 1;
      else if (issues.length > 0) counts.espera += 1;
      else if (record.businessDate) counts.historico += 1;
      else counts.acervo += 1;
    }
    reconciliation.tables.push(...reconciliationSlices(table, rows.length, counts));
  }
  const itemCounts = { trabalho: 0, historico: 0, acervo: 0, espera: 0 };
  for (const [vehicle, items] of itemsByVehicle) {
    if (vehicle && matchedVehicles.has(vehicle)) {
      itemCounts.acervo += items.length;
      continue;
    }
    for (const item of items) {
      await target.hold({ sourceTable: "veiculos_itens", sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, "veiculos_itens", item.vei_id), issueCode: "AUC_LOTE_SEM_PROCESSO", severity: "review", reason: "Item de veículo sem lote correspondente." });
      held += 1;
      itemCounts.espera += 1;
    }
  }
  reconciliation.tables.push(...reconciliationSlices("veiculos_itens", input.vehicleItems?.length ?? 0, itemCounts));
  return { archived, held, reconciliation };
}
