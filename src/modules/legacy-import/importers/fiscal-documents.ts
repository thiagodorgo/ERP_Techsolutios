// B-LEG-M07-08 — carga do arquivo fiscal antigo. As notas do sistema velho (`documentos_fiscais`) entram como
// histórico consultável ligado ao processo pela correspondência `LegacyRecordMap`; nenhuma é reemitida e nenhuma é
// descartada. O caminho é só de arquivo: não alcança o módulo fiscal vivo, o emissor, gateway, cobrança ou job.
// Regras do plano (M07 §3.1, §3.3, §6.8) e da decisão do dono "notas antigas vão para o arquivo":
//   - situação fora do mapa → espera `FIS_STATUS_UNKNOWN`, com o texto original preservado no payload;
//   - nota sem veículo/processo (`df_id_veic` vazio ou 0) → espera `FIS_PROCESS_UNLINKED`;
//   - credencial do emissor dentro de `df_json` é removida antes da gravação (`CREDENTIAL_REMOVED`, info);
//   - `tabela_servicos` (0 linhas) é estrutura preservada; `unid_fed.uf_aliqinterna` fica no histórico, sem regra ativa;
//   - empresa antiga (`df_empresa`) é FILIAL da organização do lote (D-M02-7), nunca o contexto da organização.
import type { LegacyImportBatch } from "@prisma/client";

import type { LegacyColumnDestination, LegacyColumnPlan } from "../legacy-column-plan.js";
import { legacyIssueKeyRef, reconcileLegacyImportCounters } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { LegacyImportAuthorizationError } from "../legacy-import.service.js";
import type {
  LegacyHistoricalRecordInput,
  LegacyImportBatchIdentity,
  LegacyImportCounters,
  LegacyImportRepository,
} from "../legacy-import.types.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import type { LegacyReconciliationSnapshot } from "../reconciliation.types.js";

export const LEGACY_FISCAL_ARCHIVE_TABLES = ["documentos_fiscais", "tabela_servicos", "unid_fed"] as const;
export type LegacyFiscalArchiveTable = (typeof LEGACY_FISCAL_ARCHIVE_TABLES)[number];

export const LEGACY_FISCAL_DOCUMENT_TABLE = "documentos_fiscais";
export const LEGACY_FISCAL_SERIES = "SEM_SERIE";
export const LEGACY_FISCAL_TYPE_ABSENT = "SEM_TIPO";
export const LEGACY_FISCAL_TYPE_OTHER = "OUTRO_TIPO";
export const LEGACY_FISCAL_STATUS_UNMAPPED = "NAO_MAPEADA";
export const LEGACY_FISCAL_BINARY_REMOVED = "conteudo binario preservado no acervo";

export type LegacyFiscalCanonicalStatus = "PROCESSING" | "CONFIRMED" | "REJECTED" | "CANCELLED" | "CANCEL_REQUESTED";

/** Domínio medido de `df_status` (DIC/dic-L06.csv): 5 valores texto, 0% vazio em 31.618 linhas. */
export const LEGACY_FISCAL_STATUS_MAP: Readonly<Record<string, LegacyFiscalCanonicalStatus>> = Object.freeze({
  "em processamento": "PROCESSING",
  "confirmada": "CONFIRMED",
  "rejeitado": "REJECTED",
  "em cancelamento": "CANCEL_REQUESTED",
  "cancelada": "CANCELLED",
});

const FISCAL_COLUMN_DESTINATIONS: Readonly<Record<LegacyFiscalArchiveTable, Readonly<Record<string, LegacyColumnDestination>>>> = Object.freeze({
  documentos_fiscais: Object.freeze({
    df_id: "record_map",
    df_id_nota: "historical_record",
    df_id_veic: "record_map",
    df_empresa: "record_map",
    df_setor: "record_map",
    df_patio: "record_map",
    df_uop: "record_map",
    df_delegacia: "historical_record",
    df_placa: "historical_record",
    df_modelo: "historical_record",
    df_numero: "historical_record",
    df_emissao: "historical_record",
    df_nome: "record_map",
    df_valor: "historical_record",
    df_status: "historical_record",
    df_apagado: "historical_record",
    df_tipo: "historical_record",
    df_serv: "historical_record",
    df_json: "historical_record",
  }),
  tabela_servicos: Object.freeze({
    ts_id: "structure_only",
    ts_empresa: "structure_only",
    ts_cidade: "structure_only",
    ts_cod_nac: "structure_only",
    ts_cod_munic: "structure_only",
    ts_cnae: "structure_only",
    ts_descricao: "structure_only",
    ts_apagado: "structure_only",
  }),
  unid_fed: Object.freeze({
    uf_uf: "historical_record",
    uf_cod_ibge: "historical_record",
    uf_aliqinterna: "historical_record",
  }),
});

const FISCAL_KEY_COLUMNS: Readonly<Record<LegacyFiscalArchiveTable, readonly string[]>> = Object.freeze({
  documentos_fiscais: ["df_id"],
  tabela_servicos: ["ts_id"],
  unid_fed: ["uf_uf"],
});

const FISCAL_BUSINESS_DATE_COLUMN: Readonly<Partial<Record<LegacyFiscalArchiveTable, string>>> = Object.freeze({
  documentos_fiscais: "df_emissao",
});

export function compileLegacyFiscalColumnPlan(): readonly LegacyColumnPlan[] {
  const plan: LegacyColumnPlan[] = [];
  for (const table of LEGACY_FISCAL_ARCHIVE_TABLES) {
    for (const [column, destination] of Object.entries(FISCAL_COLUMN_DESTINATIONS[table])) {
      plan.push(Object.freeze({
        itemId: `${table}.${column}`,
        description: destination === "record_map" ? "correspondencia → LegacyRecordMap" : "historico → HistoricalRecord",
        usage: destination === "structure_only" ? "sempre_vazia" : "ativo",
        table,
        column,
        destination,
      }));
    }
  }
  return Object.freeze(plan);
}

export type LegacyFiscalDocumentTransform = {
  readonly record: LegacyHistoricalRecordInput;
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly documentKey: string;
  readonly type: string;
  readonly status: string;
  readonly held: boolean;
};

export function transformLegacyFiscalDocumentRow(row: LegacySourceRow, sourceSystem: string): LegacyFiscalDocumentTransform {
  const sanitized = sanitizeLegacyFiscalJson(row.df_json);
  const columns = compileLegacyFiscalColumnPlan().filter((column) => column.table === LEGACY_FISCAL_DOCUMENT_TABLE);
  const transformed = transformLegacyRow({
    sourceSystem,
    table: LEGACY_FISCAL_DOCUMENT_TABLE,
    keyColumns: FISCAL_KEY_COLUMNS[LEGACY_FISCAL_DOCUMENT_TABLE],
    businessDateColumn: FISCAL_BUSINESS_DATE_COLUMN[LEGACY_FISCAL_DOCUMENT_TABLE],
    columns,
  }, { ...row, df_json: sanitized.value });

  const sourceKeyRef = legacyIssueKeyRef(sourceSystem, LEGACY_FISCAL_DOCUMENT_TABLE, transformed.record.sourceKey);
  const issues: LegacyImportIssueDraft[] = [...transformed.issues];
  const status = mapLegacyFiscalStatus(row.df_status);
  if (status === null) {
    issues.push(fiscalIssue(sourceKeyRef, "FIS_STATUS_UNKNOWN", "review", "Situação da nota antiga fora do mapa; texto original preservado para decisão humana."));
  }
  if (!hasLegacyFiscalProcessLink(row.df_id_veic)) {
    issues.push(fiscalIssue(sourceKeyRef, "FIS_PROCESS_UNLINKED", "review", "Nota antiga sem veículo/processo de origem; vínculo pendente de decisão humana."));
  }
  if (sanitized.credentialRemoved) {
    issues.push(fiscalIssue(sourceKeyRef, "CREDENTIAL_REMOVED", "info", "Credencial do emissor removida do JSON da nota antiga; o original fica no acervo."));
  }
  return {
    record: transformed.record,
    issues,
    documentKey: sourceKeyRef,
    type: legacyFiscalTypeCode(row.df_tipo),
    status: status ?? LEGACY_FISCAL_STATUS_UNMAPPED,
    held: issues.some((issue) => issue.severity !== "info"),
  };
}

export function mapLegacyFiscalStatus(value: unknown): LegacyFiscalCanonicalStatus | null {
  if (typeof value !== "string") return null;
  return LEGACY_FISCAL_STATUS_MAP[value.trim().toLocaleLowerCase("pt-BR")] ?? null;
}

/** `df_id_veic` medido com 5 vazios e mínimo 0: tanto vazio quanto 0 são nota sem veículo. */
export function hasLegacyFiscalProcessLink(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  return text.length > 0 && text !== "0";
}

export function legacyFiscalTypeCode(value: unknown): string {
  if (value === null || value === undefined || String(value).trim().length === 0) return LEGACY_FISCAL_TYPE_ABSENT;
  const text = String(value).trim();
  if (text === "NFS-e" || text === "CT-e") return text;
  return LEGACY_FISCAL_TYPE_OTHER;
}

const FISCAL_CREDENTIAL_KEY =
  /^(?:token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|senha[_-]?certificado|senha|client[_-]?secret|secret|x[_-]?api[_-]?key|api[_-]?key|apikey|chave[_-]?privada|key|credential|credencial|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|binary|tenant[_-]?id)$/i;
const FISCAL_BASE64_DATA_URI = /^data:[^;,]+;base64,/i;
const FISCAL_RAW_BASE64 = /^(?:[A-Za-z0-9+/]{4}){16,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type SanitizedLegacyFiscalJson = { readonly value: string | null; readonly credentialRemoved: boolean };

/**
 * `df_json` é o retorno do emissor antigo. A credencial nunca entra no arquivo; o conteúdo binário vira marcador
 * (o original íntegro permanece no acervo bruto do M14). Texto que não é JSON continua texto, sem invenção.
 */
export function sanitizeLegacyFiscalJson(raw: unknown): SanitizedLegacyFiscalJson {
  if (raw === null || raw === undefined || raw === "") return { value: null, credentialRemoved: false };
  if (typeof raw !== "string") throw new Error("legacy_fiscal_json_invalid");
  const text = raw.trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      const state = { credentialRemoved: false };
      const cleaned = sanitizeFiscalJsonValue(parsed, state);
      return { value: JSON.stringify(cleaned), credentialRemoved: state.credentialRemoved };
    } catch (error) {
      if (error instanceof Error && error.message === "legacy_fiscal_json_invalid") throw error;
    }
  }
  if (isUnsafeFiscalString(text)) return { value: LEGACY_FISCAL_BINARY_REMOVED, credentialRemoved: false };
  return { value: raw, credentialRemoved: false };
}

function sanitizeFiscalJsonValue(value: unknown, state: { credentialRemoved: boolean }): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.stringify(sanitizeFiscalJsonValue(JSON.parse(trimmed), state));
      } catch {
        // texto legado que só começa com delimitador JSON continua texto
      }
    }
    return isUnsafeFiscalString(value) ? LEGACY_FISCAL_BINARY_REMOVED : value;
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeFiscalJsonValue(item, state));
  if (typeof value === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FISCAL_CREDENTIAL_KEY.test(key)) {
        state.credentialRemoved = true;
        continue;
      }
      cleaned[key] = sanitizeFiscalJsonValue(child, state);
    }
    return cleaned;
  }
  throw new Error("legacy_fiscal_json_invalid");
}

function isUnsafeFiscalString(value: string): boolean {
  return FISCAL_BASE64_DATA_URI.test(value) || FISCAL_RAW_BASE64.test(value.replace(/\s/g, ""));
}

function fiscalIssue(
  sourceKeyRef: string,
  issueCode: LegacyImportIssueDraft["issueCode"],
  severity: LegacyImportIssueDraft["severity"],
  reason: string,
): LegacyImportIssueDraft {
  return { sourceTable: LEGACY_FISCAL_DOCUMENT_TABLE, sourceKeyRef, issueCode, severity, reason };
}

export type LegacyFiscalArchiveTableInput = {
  readonly name: LegacyFiscalArchiveTable;
  readonly rows: readonly LegacySourceRow[];
};

export type RunLegacyFiscalArchiveInput = LegacyImportBatchIdentity & {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly tables: readonly LegacyFiscalArchiveTableInput[];
  readonly manifest: Readonly<Record<string, number>>;
  readonly actorUserId?: string | null;
  readonly existingBatchId?: string;
  readonly sourceOrganizationMapVersion?: string;
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
};

export type LegacyFiscalTableReconciliation = {
  readonly sourceTable: string;
  readonly sourceKeys: readonly string[];
  readonly preservedKeys: readonly string[];
  readonly heldKeys: readonly string[];
  readonly structureOnlyKeys: readonly string[];
};

export type LegacyFiscalArchiveLoadResult = {
  readonly batch: LegacyImportBatch;
  readonly counters: LegacyImportCounters;
  readonly tables: readonly LegacyFiscalTableReconciliation[];
  readonly fiscal: readonly LegacyReconciliationSnapshot["fiscal"][number][];
};

type MutableLegacyFiscalReconciliationRow = {
  documentKey: string;
  type: string;
  series: string;
  status: string;
  sourceCount: number;
  targetCount: number;
};

export class LegacyFiscalArchiveRunner {
  constructor(private readonly repository: LegacyImportRepository) {}

  async run(input: RunLegacyFiscalArchiveInput): Promise<LegacyFiscalArchiveLoadResult> {
    assertAuthorizedTenant(input.tenantId);
    assertFiscalManifest(input.tables, input.manifest);
    await this.assertBranchesBelongToTenant(input);
    let batch = input.existingBatchId
      ? await this.requireBatch(input.tenantId, input.existingBatchId)
      : await this.repository.createBatch(input.tenantId, input);
    if (input.existingBatchId && batch.source_organization_map_version !== (input.sourceOrganizationMapVersion ?? null)) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:source_organization_map_version");
    }
    const checkpoint = checkpointIndex(batch.checkpoint);
    let counters = countersFromBatch(batch);
    const tables: LegacyFiscalTableReconciliation[] = [];
    const fiscal: MutableLegacyFiscalReconciliationRow[] = [];
    const plan = compileLegacyFiscalColumnPlan();

    for (let tableIndex = checkpoint; tableIndex < input.tables.length; tableIndex += 1) {
      const table = input.tables[tableIndex]!;
      requireOrganizationMap(input, table);
      const columns = plan.filter((column) => column.table === table.name);
      const map = input.sourceOrganizationMap ?? {};
      const sourceKeys: string[] = [];
      const preservedKeys: string[] = [];
      const heldKeys: string[] = [];
      const documentSourceKeys = new Map<string, string>();
      const transformed = table.rows.map((row) => {
        const branchId = resolveBranchId(row, map);
        if (table.name === LEGACY_FISCAL_DOCUMENT_TABLE) {
          const item = transformLegacyFiscalDocumentRow(row, input.sourceSystem);
          const record = { ...item.record, branchId };
          sourceKeys.push(record.sourceKey);
          (item.held ? heldKeys : preservedKeys).push(record.sourceKey);
          documentSourceKeys.set(item.documentKey, record.sourceKey);
          fiscal.push({
            documentKey: item.documentKey,
            type: item.type,
            series: LEGACY_FISCAL_SERIES,
            status: item.status,
            sourceCount: 1,
            targetCount: 0,
          });
          return { record, issues: item.issues };
        }
        const item = transformLegacyRow({
          sourceSystem: input.sourceSystem,
          table: table.name,
          keyColumns: FISCAL_KEY_COLUMNS[table.name],
          businessDateColumn: FISCAL_BUSINESS_DATE_COLUMN[table.name],
          columns,
        }, row);
        const record = { ...item.record, branchId };
        sourceKeys.push(record.sourceKey);
        const held = item.issues.some((issue) => issue.severity !== "info");
        (held ? heldKeys : preservedKeys).push(record.sourceKey);
        return { record, issues: item.issues };
      });
      const held = BigInt(heldKeys.length);
      counters = {
        rowsRead: counters.rowsRead + BigInt(table.rows.length),
        rowsWritten: counters.rowsWritten + BigInt(transformed.length) - held,
        rowsHeld: counters.rowsHeld + held,
        rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
      };
      const committed = await this.repository.commitTable(input.tenantId, {
        ...input,
        batchId: batch.id,
        table: table.name,
        nextTableIndex: tableIndex + 1,
        records: transformed.map((item) => item.record),
        issues: transformed.flatMap((item) => item.issues),
        counters,
      });
      batch = committed.batch;
      const written = new Set(committed.records.map((record) => record.source_key));
      for (const row of fiscal) {
        const sourceKey = documentSourceKeys.get(row.documentKey);
        if (sourceKey !== undefined && written.has(sourceKey)) row.targetCount = 1;
      }
      tables.push({ sourceTable: table.name, sourceKeys, preservedKeys, heldKeys, structureOnlyKeys: [] });
    }

    reconcileLegacyImportCounters(counters);
    if (await this.repository.countOpenBlockingIssues(input.tenantId, batch.id)) {
      throw new Error("legacy_import_blocking_issues_open");
    }
    const done = await this.repository.resumeBatch(input.tenantId, batch.id, {
      ...input,
      checkpoint: { nextTableIndex: input.tables.length, complete: true },
      counters,
      state: "done",
      finishedAt: new Date(),
    });
    return { batch: done, counters, tables, fiscal };
  }

  private async assertBranchesBelongToTenant(input: RunLegacyFiscalArchiveInput): Promise<void> {
    const map = input.sourceOrganizationMap ?? {};
    const entries = Object.entries(map);
    for (const [code, branchId] of entries) {
      if (typeof branchId !== "string" || !UUID_PATTERN.test(branchId)) {
        throw new Error(`legacy_import_invalid_branch_id:${code}`);
      }
    }
    const wanted = [...new Set(entries.map(([, branchId]) => branchId.toLowerCase()))].sort();
    if (wanted.length === 0) return;
    const found = new Set((await this.repository.listTenantBranchIds(input.tenantId, wanted)).map((id) => id.toLowerCase()));
    const outside = entries.filter(([, branchId]) => !found.has(branchId.toLowerCase())).map(([code]) => code).sort();
    if (outside.length > 0) throw new Error(`legacy_import_branch_outside_tenant:${outside.join(",")}`);
  }

  private async requireBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch> {
    const batch = await this.repository.findBatch(tenantId, batchId);
    if (!batch) throw new Error("legacy_import_batch_not_found");
    return batch;
  }
}

export class LegacyFiscalArchiveService {
  constructor(private readonly runner: LegacyFiscalArchiveRunner) {}

  run(actor: { readonly roles: readonly string[]; readonly permissions: readonly string[] }, input: RunLegacyFiscalArchiveInput) {
    if (
      !actor.roles.some((role) => role === "platform_admin" || role === "super_admin") ||
      !actor.permissions.includes("platform:legacy-import:run")
    ) {
      throw new LegacyImportAuthorizationError();
    }
    return this.runner.run(input);
  }
}

/** Fecha a reconciliação do bloco: lidas = preservadas + em espera + estrutura; fiscal por tipo/série/situação. */
export function toLegacyFiscalReconciliationSnapshot(result: LegacyFiscalArchiveLoadResult): LegacyReconciliationSnapshot {
  return {
    batchId: result.batch.id,
    tables: result.tables.map((table) => ({
      sourceTable: table.sourceTable,
      sourceKeys: [...table.sourceKeys],
      preservedKeys: [...table.preservedKeys],
      heldKeys: [...table.heldKeys],
      structureOnlyKeys: [...table.structureOnlyKeys],
    })),
    money: [],
    fiscal: result.fiscal.map((row) => ({ ...row })),
    media: [],
    parity: [],
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertAuthorizedTenant(tenantId: string): void {
  if (!UUID_PATTERN.test(tenantId)) throw new Error("legacy_tenant_context_required");
}

function assertFiscalManifest(tables: readonly LegacyFiscalArchiveTableInput[], manifest: Readonly<Record<string, number>>): void {
  const expected = new Set<string>(LEGACY_FISCAL_ARCHIVE_TABLES);
  const received: string[] = tables.map((table) => table.name);
  if (new Set(received).size !== received.length) throw new Error("legacy_fiscal_manifest_duplicate_table");
  const missing = [...expected].filter((name) => !received.includes(name)).sort();
  const extra = received.filter((name) => !expected.has(name)).sort();
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`legacy_fiscal_manifest_tables:missing=${missing.join(",")}:extra=${extra.join(",")}`);
  }
  const manifestTables = Object.keys(manifest);
  const missingManifest = [...expected].filter((name) => !manifestTables.includes(name)).sort();
  const extraManifest = manifestTables.filter((name) => !expected.has(name)).sort();
  if (missingManifest.length > 0 || extraManifest.length > 0) {
    throw new Error(`legacy_fiscal_manifest_counts:missing=${missingManifest.join(",")}:extra=${extraManifest.join(",")}`);
  }
  for (const table of tables) {
    const count = manifest[table.name];
    if (!Number.isSafeInteger(count) || count < 0) throw new Error(`legacy_fiscal_manifest_rows_invalid:${table.name}`);
    if (table.rows.length !== count) throw new Error(`legacy_fiscal_table_count:${table.name}:${table.rows.length}:${count}`);
  }
}

function requireOrganizationMap(input: RunLegacyFiscalArchiveInput, table: LegacyFiscalArchiveTableInput): void {
  if (!table.rows.some((row) => Object.keys(row).some((column) => /(?:^|_)empresa$|(?:^|_)matriz$/.test(column)))) return;
  if (!input.sourceOrganizationMapVersion || input.sourceOrganizationMapVersion.trim().length === 0) {
    throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
  }
  if (!input.sourceOrganizationMap || typeof input.sourceOrganizationMap !== "object" || Array.isArray(input.sourceOrganizationMap)) {
    throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
  }
}

function resolveBranchId(row: LegacySourceRow, map: Readonly<Record<string, string>>): string | null {
  const empresaColumn = Object.keys(row).find((column) => /(?:^|_)empresa$/.test(column));
  if (!empresaColumn) return null;
  const raw = row[empresaColumn];
  if (raw === null || raw === undefined || String(raw).trim().length === 0) return null;
  const code = String(raw).trim();
  const branchId = map[code];
  if (!branchId) throw new Error(`legacy_import_decision_required:D-M14-05:unmapped_empresa:${empresaColumn}:${code}`);
  if (!UUID_PATTERN.test(branchId)) throw new Error(`legacy_import_invalid_branch_id:${empresaColumn}:${code}`);
  return branchId;
}

function checkpointIndex(value: unknown): number {
  if (typeof value !== "object" || value === null || !("nextTableIndex" in value)) return 0;
  const next = (value as { nextTableIndex?: unknown }).nextTableIndex;
  return Number.isInteger(next) && Number(next) >= 0 ? Number(next) : 0;
}

function countersFromBatch(batch: LegacyImportBatch): LegacyImportCounters {
  return {
    rowsRead: batch.rows_read,
    rowsWritten: batch.rows_written,
    rowsHeld: batch.rows_held,
    rowsSkippedStructureOnly: batch.rows_skipped_structure_only,
  };
}
