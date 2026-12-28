import { createHash } from "node:crypto";

import { legacyCardDerivative, legacyCardOccurrences, LEGACY_CARD_POLICY } from "../card-sanitizer.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput, LegacyImportBatchIdentity } from "../legacy-import.types.js";
import type { ServiceCatalog } from "../../service-catalog/service-catalog.types.js";
import type { TariffBillingMode } from "../../tariffs/tariff.types.js";
import type { TariffResolutionScope } from "../../tariffs/tariff-resolution.js";
import { isVehicleCategory, type VehicleCategory } from "../../vehicle-types/vehicle-types.types.js";
import { canonicalJson, decimalToCents, transformLegacyRow, type LegacySourceRow, type LegacyTransformedRow } from "../legacy-row.transformer.js";
import {
  classifyM03Row, classifyM03WorkRow, compileM03ColumnPlan, composePhysicalPayload, M03_ARCHIVE_FINANCIAL_SOURCES, M03_KEY_COLUMNS, M03_TARIFF_DELETION_MARK,
  M03_YARD_CARRIERS, type M03Destination, type M03SourceTable,
} from "./m03.js";

export type M03ArchiveSource = {
  readonly inventory: readonly LegacyColumnInventoryRow[];
  readonly manifest: Readonly<Record<M03SourceTable, number>>;
  readonly rows: Readonly<Partial<Record<M03SourceTable, readonly LegacySourceRow[]>>>;
};

export type M03ArchiveCounters = {
  readonly read: number;
  readonly written: number;
  readonly held: number;
  readonly structureOnly: number;
  readonly work: number;
};

export type M03ArchiveRow = {
  readonly record: LegacyHistoricalRecordInput;
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly destination: M03Destination;
  readonly yardSourceKey: string | null;
  readonly expectsYard: boolean;
};

export type M03ArchiveCheckpoint = {
  readonly identity: string;
  readonly table: M03SourceTable | null;
  readonly lastKey: string | null;
  readonly totals: M03ArchiveCounters;
  readonly byTable: Readonly<Partial<Record<M03SourceTable, M03ArchiveCounters>>>;
  readonly complete: boolean;
};

export type M03ArchiveInput = LegacyImportBatchIdentity & {
  readonly importBatchId: string;
  readonly sourceSystem: string;
  readonly actorUserId?: string | null;
  readonly expected: M03ArchiveCheckpoint | null;
  readonly page: readonly M03ArchiveRow[];
  readonly identity: string;
  readonly complete: boolean;
};

export type M03CatalogCriteria = Readonly<Pick<ServiceCatalog,
  "category" | "serviceType" | "pricingMode" | "basePrice" | "isVehicleService"
>>;

type M03CatalogWorkRow = {
  readonly record: LegacyHistoricalRecordInput;
  readonly sourceKey: string;
  readonly name: string;
  readonly duplicateName: boolean;
  readonly criteria: M03CatalogCriteria | undefined;
};

export type M03WorkCheckpoint = M03WorkPhaseCheckpoint & {
  readonly tariff?: M03WorkPhaseCheckpoint;
};

export type M03WorkPhaseCheckpoint = {
  readonly identity: string;
  readonly lastKey: string;
  readonly created: number;
  readonly reused: number;
  readonly held: number;
  readonly complete: boolean;
};

export function m03WorkCheckpointOf(checkpoint: unknown): M03WorkCheckpoint | null {
  if (!checkpoint || typeof checkpoint !== "object" || !("m03Work" in checkpoint)) return null;
  return (checkpoint.m03Work ?? null) as M03WorkCheckpoint | null;
}

export function assertM03TariffSnapshot(checkpoint: unknown, identity: string | null): void {
  const saved = m03WorkCheckpointOf(checkpoint)?.tariff;
  if (saved && saved.identity !== identity) throw new Error("legacy_m03_tariff_snapshot_mismatch");
}

export type M03WorkInput = Omit<M03ArchiveInput, "page" | "expected"> & {
  readonly archiveIdentity: string;
  readonly expected: M03WorkCheckpoint | null;
} & (
  | { readonly phase?: "catalog"; readonly row: M03CatalogWorkRow }
  | { readonly phase: "tariff"; readonly catalogIdentity: string; readonly row: M03TariffWorkRow }
);

export function composeM03CatalogWork(
  rows: readonly M03ArchiveRow[],
  catalogCriteria?: ReadonlyMap<string, M03CatalogCriteria>,
): readonly M03CatalogWorkRow[] {
  const names = new Map<string, number>();
  const candidates = rows.flatMap(({ record, issues }) => {
    if (record.sourceTable !== "itens_planilha"
      || classifyM03WorkRow({ ...record, sourceTable: record.sourceTable, issues }) !== "catalog") return [];
    const sourceKey = decodeURIComponent(record.sourceKey);
    const name = typeof record.payload.it_descricao === "string" ? record.payload.it_descricao.trim() : "";
    if (name) names.set(name, (names.get(name) ?? 0) + 1);
    const approved = catalogCriteria?.get(sourceKey);
    const criteria = approved && {
      category: approved.category,
      serviceType: approved.serviceType,
      pricingMode: approved.pricingMode,
      basePrice: approved.basePrice,
      isVehicleService: approved.isVehicleService,
    };
    return [{ record, sourceKey, name, criteria }];
  });
  return candidates.map((row) => ({ ...row, duplicateName: (names.get(row.name) ?? 0) > 1 }));
}

export function m03SourceKey(row: LegacySourceRow, table: M03SourceTable): string {
  const value = row[M03_KEY_COLUMNS[table]];
  if (!["number", "bigint", "string"].includes(typeof value)
    || typeof value === "number" && !Number.isSafeInteger(value)
    || !String(value).trim() || String(value).length > 512) {
    throw new Error("legacy_m03_source_key_invalid");
  }
  return String(value);
}

export const m03Cursor = (table: string, key: string) => JSON.stringify([table, key]);

function isM03JsonMoneyNumber(value: unknown): boolean {
  return typeof value === "number";
}

/** Medição do ensaio sobre as linhas extraídas, antes da composição. */
export function diagnoseM03JsonMoneyNumbers(source: Pick<M03ArchiveSource, "inventory" | "rows">): {
  readonly blocksExtractionAcceptance: boolean;
  readonly counts: readonly { readonly table: M03SourceTable; readonly column: string; readonly count: number }[];
} {
  const moneyColumns = compileM03ColumnPlan(source.inventory)
    .filter(({ destination }) => destination === "money_transport")
    .sort((left, right) => left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0);
  const counts: { table: M03SourceTable; column: string; count: number }[] = [];

  for (const { table, column } of moneyColumns) {
    const sourceTable = table as M03SourceTable;
    let count = 0;
    for (const row of source.rows[sourceTable] ?? []) {
      if (Object.hasOwn(row, column) && isM03JsonMoneyNumber(row[column])) count++;
    }
    if (count > 0) counts.push({ table: sourceTable, column, count });
  }

  return { blocksExtractionAcceptance: counts.length > 0, counts };
}

export function composeM03Archive(
  sourceSystem: string,
  source: M03ArchiveSource,
  core: ReadonlyMap<string, LegacyTransformedRow>,
  vehicleYards: ReadonlyMap<string, string>,
  sourceOrganizationMap: Readonly<Record<string, string>>,
): readonly M03ArchiveRow[] {
  const plan = compileM03ColumnPlan(source.inventory);
  if (Object.keys(source.rows).some((table) => !Object.hasOwn(M03_KEY_COLUMNS, table))) {
    throw new Error("legacy_m03_table_unknown");
  }
  if (Object.keys(source.manifest).length !== M03_ARCHIVE_FINANCIAL_SOURCES.length
    || M03_ARCHIVE_FINANCIAL_SOURCES.some((table) => !Object.hasOwn(source.manifest, table) || source.manifest[table] !== (source.rows[table]?.length ?? 0))) {
    throw new Error("legacy_m03_manifest_mismatch");
  }
  const result: M03ArchiveRow[] = [];
  const seen = new Set<string>();
  for (const table of M03_ARCHIVE_FINANCIAL_SOURCES) {
    const columns = plan.filter((column) => column.table === table);
    for (const row of source.rows[table] ?? []) {
      const key = m03SourceKey(row, table);
      const identity = m03Cursor(table, encodeURIComponent(key));
      if (seen.has(identity)) throw new Error("legacy_m03_duplicate_source_key");
      seen.add(identity);
      const original = core.get(identity);
      result.push(transformM03Row(sourceSystem, table, row, columns, original?.record, original?.issues ?? [], vehicleYards, sourceOrganizationMap));
    }
  }
  return result.sort((left, right) => {
    const a = m03Cursor(left.record.sourceTable, left.record.sourceKey);
    const b = m03Cursor(right.record.sourceTable, right.record.sourceKey);
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function transformM03Row(
  sourceSystem: string, table: M03SourceTable, raw: LegacySourceRow,
  columns: readonly LegacyColumnPlan[], core: LegacyHistoricalRecordInput | undefined,
  coreIssues: readonly LegacyImportIssueDraft[],
  vehicleYards: ReadonlyMap<string, string>, sourceOrganizationMap: Readonly<Record<string, string>>,
): M03ArchiveRow {
  const matches = [...legacyCardOccurrences(raw)];
  const row = LEGACY_CARD_POLICY.screenRow(raw, table, matches);
  const key = m03SourceKey(row, table);
  if (key !== m03SourceKey(raw, table)) throw new Error("legacy_import_sensitive_source_key");
  const carrier = M03_YARD_CARRIERS[table];
  const keyColumn = M03_KEY_COLUMNS[table];
  const allowed = new Set([keyColumn, ...columns.map(({ column }) => column)]);
  if (carrier.kind !== "organization") allowed.add(carrier.column);
  if (table === "itens_planilha" && Object.hasOwn(raw, "it_empresa")) allowed.add("it_empresa");
  if (Object.keys(raw).some((name) => !allowed.has(name)) || columns.some(({ column }) => !Object.hasOwn(raw, column))) {
    throw new Error("legacy_m03_row_columns_mismatch");
  }
  const issues: LegacyImportIssueDraft[] = [...coreIssues];
  const ref = legacyIssueKeyRef(sourceSystem, table, key);
  const issue = (issueCode: LegacyImportIssueDraft["issueCode"], severity: LegacyImportIssueDraft["severity"], reason: string) => {
    issues.push({ sourceTable: table, sourceKeyRef: ref, issueCode, severity, reason });
  };
  const image = Object.fromEntries([...allowed].map((column) => [
    column, Object.hasOwn(row, column) ? row[column] ?? null : core?.payload[column] ?? null,
  ]));
  const effective = columns.map((column): LegacyColumnPlan => {
    const name = column.column;
    const value = image[name];
    if (column.destination === "credential_removed" && value !== null && value !== "") {
      issue("CREDENTIAL_REMOVED", "info", name);
    }
    if (column.destination === "record_map" && matches.some((match) => match.column === name)) {
      return { ...column, destination: "historical_record" };
    }
    if (column.destination === "structure_only" && value !== null && value !== "") {
      issue("UNKNOWN_CODE", "blocking", name);
      return { ...column, destination: "historical_record" };
    }
    if (column.destination === "money_transport" && value !== null && value !== "") {
      try {
        decimalToCents(typeof value === "string" ? value : undefined, column.itemId);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("legacy_money_")) throw error;
        issue("MONEY_UNEXPLAINED", "blocking", isM03JsonMoneyNumber(value) ? name + ":json_number" : name);
        return { ...column, destination: "historical_record" };
      }
    }
    return column;
  });
  for (const name of allowed) {
    if (!effective.some(({ column }) => column === name)) {
      effective.push({ itemId: table + "." + name, description: "", usage: "", table, column: name, destination: "historical_record" });
    }
  }
  for (const column of new Set(matches.map((match) => match.column))) {
    issue("DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO", "review", allowed.has(column) ? column : "campo_desconhecido");
  }
  if (matches.length > 0) {
    issue("UNKNOWN_CODE", "blocking", "Conteúdo retido para conferência.");
  }
  const item = transformLegacyRow({ sourceSystem, table, keyColumns: [keyColumn], columns: effective }, image);
  const derived = table === "conta_corrente" ? legacyCardDerivative(image) : {};
  const payload = composePhysicalPayload([core?.payload ?? {}, item.record.payload, derived]);
  const periodState = m03PeriodState(table, row, core?.periodState);
  if (table === "conta_corrente" && row.cc_status_nome && periodState === "undetermined") {
    issue("AMBIGUOUS_OPEN_STATE", "blocking", "cc_status_nome");
  }
  const record = {
    ...item.record,
    businessDate: core?.businessDate ?? item.record.businessDate,
    periodState: periodState ?? item.record.periodState,
    branchId: core?.branchId ?? resolveSourceBranch(table, image, sourceOrganizationMap),
    payload,
    integritySha256: createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex"),
    attachments: [...(core?.attachments ?? []), ...item.record.attachments],
    recordMaps: [
      ...(core?.recordMaps ?? []), ...item.record.recordMaps,
      { sourceTable: table, sourceKey: key, relationType: "1:1" as const },
    ],
  };
  const yardValue = carrier.kind === "organization" ? null : image[carrier.column] ?? core?.payload[carrier.column] ?? null;
  const yardKey = typeof yardValue === "string" || typeof yardValue === "number" ? String(yardValue) : null;
  const yardSourceKey = carrier.kind === "vehicle" && yardKey ? vehicleYards.get(yardKey) ?? null : yardKey;
  return {
    record,
    issues: [...item.issues, ...issues],
    destination: classifyM03Row({ ...record, issues: [...item.issues, ...issues] }),
    yardSourceKey,
    expectsYard: carrier.kind !== "organization",
  };
}

function resolveSourceBranch(table: string, row: LegacySourceRow, map: Readonly<Record<string, string>>): string | null {
  // A empresa do catálogo é evidência nominal do acervo. A filial mantém a regra anterior.
  if (table === "itens_planilha") return null;
  const column = Object.keys(row).find((key) => key.endsWith("_empresa"));
  if (!column || row[column] == null || row[column] === "") return null;
  const key = String(row[column]).trim();
  if (!Object.hasOwn(map, key)) {
    if (table === "itens_planilha_setor") return null;
    throw new Error("legacy_m03_branch_mapping_missing:" + table);
  }
  return map[key];
}

function m03PeriodState(
  table: M03SourceTable, row: LegacySourceRow, inherited?: LegacyHistoricalRecordInput["periodState"],
): LegacyHistoricalRecordInput["periodState"] | undefined {
  if (table === "veiculos_custo") return "historical";
  if (table !== "conta_corrente" || typeof row.cc_status_nome !== "string" || row.cc_status_nome === "") return inherited;
  const status = row.cc_status_nome.trim().toLowerCase();
  if (["autorizado", "pagamento autorizado", "cancelado", "pagamento cancelado", "estornado", "pagamento estornado"].includes(status)) {
    return "closed";
  }
  if (["pendente", "pagamento pendente"].includes(status)) return "open";
  return "undetermined";
}

export type M03TariffEvidence = {
  readonly scope: TariffResolutionScope;
  readonly validFrom: string;
  readonly validTo?: string;
  readonly approvalRef: string;
};

export type M03TariffCriteria = {
  /** Chave JSON [empresa legada, its_id]. */
  readonly evidence: ReadonlyMap<string, M03TariffEvidence>;
  /** Chave JSON [empresa legada, its_tipo_veiculo], no de-para aprovado da carga. */
  readonly vehicleCategories: ReadonlyMap<string, string>;
  /** Recorte M01 completo do snapshot, quando patios não integra o manifesto M14. */
  readonly yardSnapshot?: {
    readonly declaredRows: number;
    readonly rows: readonly Pick<LegacySourceRow, "pa_id" | "pa_empresa" | "pa_setor" | "pa_apagado">[];
  };
};

type M03TariffHold = { readonly field: string };
type M03TariffPrice = {
  readonly itemKey: string;
  readonly unitPrice: string;
  readonly billingMode: TariffBillingMode;
  readonly vehicleCategory: VehicleCategory;
  readonly scope: TariffResolutionScope;
  readonly validFrom: string;
  readonly validTo: string | null;
};

type M03TariffCandidate = {
  readonly record: LegacyHistoricalRecordInput;
  readonly sourceKey: string;
  readonly company: string | null;
  readonly sector: string | null;
  readonly itemKey: string | null;
  readonly vehicleType: string | null;
  readonly category: VehicleCategory | null;
  readonly branchId: string | null;
  readonly price: M03TariffPrice | M03TariffHold;
};

type M03TariffYard = {
  readonly sourceKey: string | null;
  readonly company: string | null;
  readonly sector: string | null;
  readonly branchId: string | null;
};

export type M03TariffWorkRow = M03TariffCandidate & {
  readonly yards: readonly M03TariffYard[];
  readonly peers: readonly M03TariffCandidate[];
  readonly vehicleTypesByCompanyCategory: ReadonlyMap<string, ReadonlySet<string>>;
};

const m03TariffModes = new Map<string, TariffBillingMode>([
  ["Diária", "DAILY"],
  ["Unitária", "UNIT"],
  ["Por KM Rodado", "DISTANCE"],
  ["Por Hora", "HOURLY"],
]);

function m03PositiveId(value: unknown): string | null {
  const key = typeof value === "string" || typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
  return /^[1-9]\d*$/.test(key) ? key : null;
}

function m03ApprovedDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const date = new Date(value);
  const day = new Date(value.slice(0, 10));
  if (!Number.isFinite(+date) || !Number.isFinite(+day) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  return date.toISOString();
}

function m03TariffPrice(
  payload: Readonly<Record<string, unknown>>,
  itemKey: string | null,
  category: VehicleCategory | null,
  eligible: boolean,
  evidence: M03TariffEvidence | undefined,
): M03TariffPrice | M03TariffHold {
  if (!eligible) return { field: "origin" };
  if (!itemKey) return { field: "serviceCatalogId" };
  const cents = payload.its_valor;
  if (payload.its_tipo_cobranca === "Por Valor" || typeof cents !== "string" || !/^\d{1,12}$/.test(cents) || BigInt(cents) === 0n) {
    return { field: "unitPrice" };
  }
  const billingMode = m03TariffModes.get(String(payload.its_tipo_cobranca ?? ""));
  if (!billingMode) return { field: "billingMode" };
  if (!category) return { field: "vehicleCategory" };
  const validFrom = m03ApprovedDate(evidence?.validFrom);
  const validTo = m03ApprovedDate(evidence?.validTo);
  if (!(typeof evidence?.approvalRef === "string" && evidence.approvalRef.trim()) || !validFrom || evidence.validTo !== undefined && (!validTo || validTo < validFrom)) {
    return { field: "validFrom" };
  }
  if (evidence.scope !== "PUBLIC_AGREEMENT" && evidence.scope !== "PRIVATE_CONTRACT") return { field: "scope" };
  const digits = cents.padStart(3, "0");
  return {
    itemKey, vehicleCategory: category, billingMode, scope: evidence.scope, validFrom, validTo,
    unitPrice: digits.slice(0, -2) + "." + digits.slice(-2),
  };
}

export function composeM03TariffWork(
  archive: readonly M03ArchiveRow[],
  patios: readonly LegacySourceRow[],
  companyBranches: Readonly<Record<string, string>>,
  criteria?: M03TariffCriteria,
) {
  const branchOf = (company: string | null) =>
    company && Object.hasOwn(companyBranches, company) ? companyBranches[company] ?? null : null;
  const ordered = <T>(entries: Iterable<readonly [string, T]>) => [...entries]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const yards = ordered(patios.flatMap((patio) => {
    if (patio.pa_apagado !== "N") return [];
    const company = m03PositiveId(patio.pa_empresa);
    const yard: M03TariffYard = {
      sourceKey: m03PositiveId(patio.pa_id), company, sector: m03PositiveId(patio.pa_setor), branchId: branchOf(company),
    };
    return [[JSON.stringify([yard.company, yard.sector, yard.sourceKey]), yard] as const];
  })).map(([, yard]) => yard);

  const vehicleCategories = ordered(criteria?.vehicleCategories ?? []);
  const vehicleTypesByCompanyCategory = new Map<string, Set<string>>();
  for (const [sourceKey, category] of vehicleCategories) {
    const [, company, vehicleType] = /^\["([1-9]\d*)","([1-9]\d*)"\]$/.exec(sourceKey) ?? [];
    if (!company || !vehicleType || !isVehicleCategory(category)) continue;
    const key = JSON.stringify([company, category]);
    const types = vehicleTypesByCompanyCategory.get(key) ?? new Set<string>();
    types.add(vehicleType);
    vehicleTypesByCompanyCategory.set(key, types);
  }

  const peersByItem = new Map<string | null, M03TariffCandidate[]>();
  const candidates = archive.flatMap(({ record, issues }) => {
    if (record.sourceTable !== M03_TARIFF_DELETION_MARK.table
      || !M03_TARIFF_DELETION_MARK.alive.some((alive) => record.payload[M03_TARIFF_DELETION_MARK.column] === alive)) return [];
    const { payload } = record;
    const sourceKey = decodeURIComponent(record.sourceKey);
    const company = m03PositiveId(payload.its_empresa);
    const sector = m03PositiveId(payload.its_setor);
    const vehicleType = m03PositiveId(payload.its_tipo_veiculo);
    // O mapa do catálogo usa a identidade exata, inclusive zeros à esquerda.
    const item = String(payload.its_item ?? "");
    const itemKey = /^\d+$/.test(item) && BigInt(item) > 0n ? item : null;
    const mappedCategory = criteria?.vehicleCategories.get(JSON.stringify([company, vehicleType]));
    const category = isVehicleCategory(mappedCategory) ? mappedCategory : null;
    const evidence = criteria?.evidence.get(JSON.stringify([company, sourceKey]));
    const eligible = classifyM03WorkRow({ ...record, sourceTable: "itens_planilha_setor", issues }) === "tariff";
    const candidate: M03TariffCandidate = {
      record, sourceKey, company, sector, vehicleType, itemKey, category, branchId: branchOf(company),
      price: m03TariffPrice(payload, itemKey, category, eligible, evidence),
    };
    const peers = peersByItem.get(itemKey);
    if (peers) peers.push(candidate);
    else peersByItem.set(itemKey, [candidate]);
    return eligible ? [candidate] : [];
  });
  const rows: readonly M03TariffWorkRow[] = candidates.map((row) => ({
    ...row, yards, peers: peersByItem.get(row.itemKey) ?? [], vehicleTypesByCompanyCategory,
  }));
  const snapshot = {
    vehicleCategories,
    vehicleTypesByCompanyCategory: ordered(vehicleTypesByCompanyCategory).map(([key, types]) => [key, [...types].sort()]),
    yards,
    prices: [...peersByItem.values()].flat().map(({ sourceKey, company, sector, vehicleType, itemKey, category, branchId, price }) => [
      sourceKey, company, sector, vehicleType, itemKey, category, branchId, price,
    ]),
    evidence: ordered(criteria?.evidence ?? []).map(([key, { scope, validFrom, validTo, approvalRef }]) => [
      key, scope, validFrom, validTo, approvalRef,
    ]),
  };
  return { rows, snapshot };
}

export function resolveM03Tariff(
  row: M03TariffWorkRow,
  branchByYard: ReadonlyMap<string, string>,
): (M03TariffPrice & { readonly branchId: string }) | M03TariffHold {
  const { branchId, company, sector, price } = row;
  if ("field" in price) return price;
  if (!branchId || !company || !sector || !row.yards.some((yard) => yard.company === company && yard.sector === sector)) {
    return { field: "branchId" };
  }
  const coveredSectors = new Map<string, { readonly company: string; readonly sector: string }>();
  const seenYards = new Set<string>();
  for (const yard of row.yards) {
    const actualBranch = yard.sourceKey ? branchByYard.get(yard.sourceKey) : undefined;
    if (yard.branchId !== branchId && actualBranch !== branchId && yard.sector !== sector) continue;
    if (!yard.sourceKey || !yard.company || !yard.sector || yard.branchId !== branchId
      || actualBranch !== branchId || seenYards.has(yard.sourceKey)) return { field: "branchId" };
    seenYards.add(yard.sourceKey);
    coveredSectors.set(JSON.stringify([yard.company, yard.sector]), { company: yard.company, sector: yard.sector });
  }
  const peersBySector = new Map<string, M03TariffCandidate[]>();
  for (const peer of row.peers) {
    const key = JSON.stringify([peer.company, peer.sector]);
    if (!coveredSectors.has(key) || (peer.category !== price.vehicleCategory && peer.category !== null)) continue;
    const peers = peersBySector.get(key) ?? [];
    peers.push(peer);
    peersBySector.set(key, peers);
  }
  for (const [key, { company, sector }] of coveredSectors) {
    const peers = peersBySector.get(key) ?? [];
    if (peers.length === 0) return { field: "branchId" };
    const types = new Set<string>();
    for (const peer of peers) {
      if (!peer.vehicleType || types.has(peer.vehicleType) || "field" in peer.price
        || canonicalJson(peer.price) !== canonicalJson(price)) return { field: "branchId" };
      types.add(peer.vehicleType);
    }
    const requiredTypes = row.vehicleTypesByCompanyCategory.get(JSON.stringify([company, price.vehicleCategory]));
    if (!requiredTypes) return { field: "vehicleCategory" };
    for (const type of requiredTypes) {
      if (!types.has(type)) {
        return { field: `unitPrice (empresa ${company}, setor ${sector}, tipo ${type}, categoria ${price.vehicleCategory})` };
      }
    }
  }
  return { ...price, branchId };
}
