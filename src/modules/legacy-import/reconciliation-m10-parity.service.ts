import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { LEGACY_M02_TABLE_SPECS } from "./importers/m02.js";
import {
  convertLegacyCallStatus, decimalText, isDeleted, legacyBusinessDate, legacyCallInstant, nonNegativeDecimalText,
  nonZeroKey, normalizeLegacyPlate, providerVehicleKindFromLegacy, text,
} from "./importers/m09.js";
import { M10_PARITY_CATALOG, type M10ParityCatalogEntry, type M10ParityNormalizer } from "./reconciliation-m10-parity.catalog.js";
import { isUuid, LegacyReconciliationHttpError, requirePermission } from "./reconciliation.service.js";
import type {
  M10ParityArchiveRecord, M10ParityDifference, M10ParityDifferenceState, M10ParityFieldEntry,
  M10ParityInspectionMap, M10ParityMap, M10ParityMapEntry, M10ParityRepository, M10ParitySnapshot, M10ParityTargets,
} from "./reconciliation.types.js";

export class LegacyM10ParityService {
  constructor(private readonly repository: M10ParityRepository) {}

  async generate(actor: AuthenticatedActor, batchId: string, body: unknown) {
    requirePermission(actor, "legacy_import:write");
    requirePermission(actor, "legacy_import:read_reconciliation");
    if (!isUuid(batchId)) throw new LegacyReconciliationHttpError(400, "invalid_batch_id");
    if (body !== undefined && (body === null || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0)) {
      throw new LegacyReconciliationHttpError(400, "unexpected_body");
    }
    return this.repository.generate(actor.tenantId, batchId, actor.userId);
  }
}

type Fields = Readonly<Record<string, unknown>>;
type Origin = Pick<M10ParityMap, "source_system" | "source_table" | "source_key">;
type MapState = Exclude<M10ParityDifferenceState, "different">;
type Lookup =
  | { state: "found"; id: string; target: Fields }
  | { state: MapState; id?: string };
type FieldValue = { value: unknown } | { state: MapState };
type ProjectedEntry = Extract<M10ParityCatalogEntry, { targetColumn: string }>;

const fieldStates = {
  different: "different",
  target_missing: "targetMissing",
  map_missing: "mapMissing",
  map_duplicate: "mapDuplicate",
} as const;
const inspectionTables = new Set(LEGACY_M02_TABLE_SPECS.map(({ name }) => name));
const partyTables = new Set([
  "veiculos", "veiculos_adicional", "veiculos_apresentar", "veiculos_autorizados", "veiculos_documentos",
  "pessoas", "patios", "autoridades", "motoristas", "atendimento", "conta_corrente", "itens_planilha_setor_split",
  "patio_split", "plataforma_pessoa",
]);
const positionColumns = [
  "at_motorista_latitude", "at_motorista_longitude", "at_motorista_latitude_atual",
  "at_motorista_longitude_atual", "at_km_ate_chegada",
] as const;
const projectionExceptions = [
  { sourceTable: "veiculos", targetModel: "ImpoundProcess", owner: "M01" },
  { sourceTable: "conta_corrente", targetModel: "M06", owner: "M06" },
  { sourceTable: "veiculos", targetModel: "M13", owner: "M13" },
] as const;

export function buildM10ParitySnapshot(input: {
  batchId: string;
  records: readonly M10ParityArchiveRecord[];
  maps: readonly M10ParityMap[];
  inspectionMaps: readonly M10ParityInspectionMap[];
  targets: M10ParityTargets;
}): M10ParitySnapshot {
  const targetAt = (model: string, id: string) => input.targets.get(model)?.get(id);
  const ids = new Map<string, string[]>();
  const partyOrigins = new Map<string, Set<string>>();
  for (const map of input.maps) {
    append(ids, lookupKey(map, map.target_model), map.target_id);
    if (map.target_model === "Party" && partyTables.has(map.source_table)) {
      const origin = { ...map, source_key: map.source_key.split("#", 1)[0]! };
      const key = lookupKey(origin, "Party");
      if (!partyOrigins.has(key)) partyOrigins.set(key, new Set());
      partyOrigins.get(key)!.add(map.source_key);
    }
  }
  for (const map of input.inspectionMaps) append(ids, lookupKey(map, "ChecklistRun"), map.run_id ?? "");

  const lookup = (origin: Origin, model: string): Lookup => {
    const maps = ids.get(lookupKey(origin, model)) ?? [];
    if (maps.length !== 1) return { state: maps.length === 0 ? "map_missing" : "map_duplicate" };
    const id = maps[0]!;
    const target = targetAt(model, id);
    return target === undefined ? { state: "target_missing", id: id || undefined } : { state: "found", id, target };
  };
  const mapDifferences = { differences: [] as M10ParityDifference[], differencesOmitted: 0 };
  const fieldDifferences = { differences: [] as M10ParityDifference[], differencesOmitted: 0 };
  const maps = new Map<string, M10ParityMapEntry>();

  function mapEntry(sourceTable: string, targetModel: string, owner: M10ParityMapEntry["owner"]) {
    const key = JSON.stringify([sourceTable, targetModel, owner]);
    let entry = maps.get(key);
    if (!entry) {
      entry = { sourceTable, targetModel, owner, acervo: 0, mapOk: 0, mapMissing: 0, mapDuplicate: 0, targetMissing: 0, held: 0, notApplicable: 0 };
      maps.set(key, entry);
    }
    return entry;
  }

  function assessMap(record: M10ParityArchiveRecord, model: string, owner: M10ParityMapEntry["owner"], key = record.source_key) {
    const entry = mapEntry(record.source_table, model, owner);
    const mapped = lookup({ ...record, source_key: key }, model);
    entry.acervo++;
    if (mapped.state === "found") {
      entry.mapOk++;
    } else {
      const state = mapped.state;
      entry[fieldStates[state]]++;
      addDifference(mapDifferences, { sourceTable: record.source_table, fieldCode: model, state, historicalRecordId: record.id, targetId: mapped.id ?? null });
    }
  }

  const fields = M10_PARITY_CATALOG.map((catalog) => ({ catalog, result: fieldEntry(catalog) }));
  const fieldsByTable = new Map<string, typeof fields>();
  for (const field of fields) append(fieldsByTable, field.catalog.sourceTable, field);
  const records = [...input.records].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const seenM09 = new Set<string>();
  for (const record of records) {
    const row = asFields(record.payload);
    const ownFields = fieldsByTable.get(record.source_table) ?? [];
    const comparedModels = new Set<string>();
    const resolve = (table: string, key: string, model: string) =>
      lookup({ ...record, source_table: table, source_key: key }, model);
    for (const { catalog, result } of ownFields) {
      if (!("targetColumn" in catalog)) {
        result.notApplicable++;
        continue;
      }
      const model = catalog.targetModel;
      const mapped = lookup(record, model);
      const compare = context(record, row, mapped, resolve, targetAt);
      if (model === "FieldDispatchEvent" && mapped.state === "map_missing") {
        const dispatch = dispatchExpected(row, resolve);
        if (dispatch === false) {
          result.notApplicable++;
          continue;
        }
        if (dispatch !== true) {
          if (!comparedModels.has(model)) {
            mapEntry(record.source_table, model, "M09").targetMissing++;
            addDifference(mapDifferences, { sourceTable: record.source_table, fieldCode: model, state: dispatch, historicalRecordId: record.id, targetId: null });
            comparedModels.add(model);
          }
          markField(result, record, null, dispatch, fieldDifferences);
          continue;
        }
      }
      if (!comparedModels.has(model)) {
        if (model === "FieldDispatchEvent" && mapped.state === "map_missing") {
          const entry = mapEntry(record.source_table, model, "M09");
          entry.acervo++;
          entry.targetMissing++;
          addDifference(mapDifferences, { sourceTable: record.source_table, fieldCode: model, state: "target_missing", historicalRecordId: record.id, targetId: null });
        } else {
          assessMap(record, model, "M09");
        }
        comparedModels.add(model);
        seenM09.add(lookupKey(record, model));
      }
      if (mapped.state !== "found") {
        const state = model === "FieldDispatchEvent" && mapped.state === "map_missing" ? "target_missing" : mapped.state;
        markField(result, record, mapped.id ?? null, state, fieldDifferences);
      } else {
        compareField(catalog, result, record, row, mapped, compare, fieldDifferences);
      }
    }

    if (inspectionTables.has(record.source_table)) assessMap(record, "ChecklistRun", "M02");
    if (partyTables.has(record.source_table)) {
      const keys = partyOrigins.get(lookupKey(record, "Party"));
      // Os papéis válidos do M08 usam chaves da forma origem#papel, cada qual com sua cardinalidade.
      if (keys) {
        for (const key of [...keys].sort()) assessMap(record, "Party", "M08", key);
      } else if (record.source_table === "pessoas") {
        assessMap(record, "Party", "M08");
      }
    }
  }

  // M09 também projeta tabelas carregadas antes de existir um arquivo comparável para elas.
  for (const field of fields) {
    if (!("targetColumn" in field.catalog)) continue;
    const { sourceTable, targetModel } = field.catalog;
    const missingArchive = new Set<string>();
    for (const map of input.maps) {
      if (map.import_batch_id !== input.batchId || map.source_table !== sourceTable || map.target_model !== targetModel) continue;
      const key = lookupKey(map, targetModel);
      if (!seenM09.has(key)) missingArchive.add(key);
    }
    field.result.held += missingArchive.size;
  }
  for (const { catalog, result } of fields) {
    if (!("targetColumn" in catalog) || result.held === 0) continue;
    const entry = mapEntry(result.sourceTable, catalog.targetModel, "M09");
    entry.held = Math.max(entry.held, result.held);
  }

  for (const { sourceTable, targetModel, owner } of projectionExceptions) {
    const entry = mapEntry(sourceTable, targetModel, owner);
    entry.reasonCode = "sem_projecao_na_ref";
    entry.acervo = records.filter((record) => record.source_table === sourceTable).length;
    entry.notApplicable = entry.acervo;
  }
  const projectionAppeared = input.maps.some((map) => map.source_table === "veiculos" && map.target_model === "WorkOrder");
  return {
    map_integrity: {
      status: mapDifferences.differences.length > 0 ? "blocked" : "ok",
      result: { maps: [...maps.values()].sort(compareMapEntries), ...mapDifferences },
    },
    field_parity: {
      status: projectionAppeared || fieldDifferences.differences.length > 0 ? "blocked" : "ok",
      result: { fields: fields.map(({ result }) => result), blockers: projectionAppeared ? ["projection_appeared"] : [], ...fieldDifferences },
    },
  };
}

function compareMapEntries(a: M10ParityMapEntry, b: M10ParityMapEntry) {
  return a.sourceTable.localeCompare(b.sourceTable, "en") || a.targetModel.localeCompare(b.targetModel, "en") || a.owner.localeCompare(b.owner, "en");
}

function append<T>(index: Map<string, T[]>, key: string, item: T) {
  const group = index.get(key);
  if (group) group.push(item);
  else index.set(key, [item]);
}

function lookupKey(origin: Origin, model: string) {
  return JSON.stringify([origin.source_system, origin.source_table, origin.source_key, model]);
}

function asFields(payload: unknown): Fields {
  return payload !== null && typeof payload === "object" && !Array.isArray(payload) ? payload as Fields : {};
}

function fieldEntry(catalog: M10ParityCatalogEntry): M10ParityFieldEntry {
  return {
    sourceTable: catalog.sourceTable, fieldCode: catalog.sourceColumns.join("+"), owner: "M09",
    targetModel: "targetModel" in catalog ? catalog.targetModel : null,
    normalizer: "normalizer" in catalog ? catalog.normalizer : null,
    ...("reasonCode" in catalog ? { reasonCode: catalog.reasonCode } : {}),
    compared: 0, equal: 0, normalizedEqual: 0, different: 0, targetMissing: 0,
    mapMissing: 0, mapDuplicate: 0, held: 0, notApplicable: 0,
  };
}

function addDifference(result: { differences: M10ParityDifference[]; differencesOmitted: number }, difference: M10ParityDifference) {
  if (result.differences.length < 500) result.differences.push(difference);
  else result.differencesOmitted++;
}

function markField(result: M10ParityFieldEntry, record: M10ParityArchiveRecord, targetId: string | null,
  state: M10ParityDifferenceState, differences: Parameters<typeof addDifference>[0]) {
  result[fieldStates[state]]++;
  addDifference(differences, {
    sourceTable: result.sourceTable, fieldCode: result.fieldCode, state, targetId,
    historicalRecordId: record.id,
  });
}

type Resolve = (table: string, key: string, model: string) => Lookup;

function dispatchExpected(row: Fields, resolve: Resolve): boolean | MapState {
  const driverKey = nonZeroKey(row.at_motorista);
  if (!driverKey || !positionColumns.some((column) =>
    (column === "at_km_ate_chegada" ? nonNegativeDecimalText(row[column]) : decimalText(row[column])) !== null)) {
    return false;
  }
  const driver = resolve("motoristas", driverKey, "TowDriver");
  return driver.state === "found" ? !!driver.target.user_id : driver.state;
}

function context(record: M10ParityArchiveRecord, row: Fields, mapped: Lookup, resolve: Resolve,
  targetAt: (model: string, id: string) => Fields | undefined) {
  const reference = (value: unknown, table: string, model: string, column?: string): FieldValue => {
    const key = nonZeroKey(value);
    if (!key) return { value: null };
    const found = resolve(table, key, model);
    return found.state === "found" ? { value: column ? found.target[column] : found.id } : { state: found.state };
  };
  const credentialUnit = (): FieldValue => {
    for (const [table, value] of [["orgaos", row.au_orgao], ["delegacias", row.au_delegacia], ["uop", row.au_uop], ["setores", row.au_setor]] as const) {
      const resolved = reference(value, table, "AuthorityUnit");
      if ("state" in resolved) {
        if (resolved.state === "map_duplicate") return resolved;
      } else if (resolved.value !== null) {
        return resolved;
      }
    }
    return { state: "map_missing" };
  };
  const normalize = (normalizer: M10ParityNormalizer, value: unknown): FieldValue => {
    switch (normalizer) {
      case "text": return { value: text(value) ?? null };
      case "active": return { value: !isDeleted(value) };
      case "normalizeLegacyPlate": return { value: normalizeLegacyPlate(value) };
      case "providerVehicleKindFromLegacy": return { value: providerVehicleKindFromLegacy(value) };
      case "decimalText": return { value: decimalText(value) };
      case "nonNegativeDecimalText": return { value: nonNegativeDecimalText(value) };
      case "legacyCallInstant": return { value: legacyCallInstant(row.at_data, row.at_hora)?.toISOString() ?? null };
      case "convertLegacyCallStatus": return { value: convertLegacyCallStatus({ aberto: row.at_aberto, emAtendimento: row.at_em_atendimento, chegou: row.at_chegou }) };
      case "authorizationDate": return { value: text(row.va_apagado)?.toUpperCase() === "N" ? businessDate(legacyBusinessDate(row.va_liberado_ate)) : null };
      case "credentialStatus": return { value: isDeleted(value) ? "REVOKED" : "SUSPENDED" };
      case "archiveBranch": return { value: record.branch_id };
      case "sector": return reference(value, "setores", "AuthorityUnit");
      case "delegation": return reference(value, "delegacias", "AuthorityUnit");
      case "yard": return reference(value, "patios", "Yard");
      case "supplier": return reference(value, "auto_socorro", "Supplier");
      case "credentialUnit": return credentialUnit();
      case "cityName": return reference(value, "cidades", "GeographicCode", "name");
      case "callAuthority": return reference(value, "autoridades", "AuthorityUnit");
      case "dispatchOperator": return reference(value, "motoristas", "TowDriver", "user_id");
      case "usualPlate": return { value: normalizeLegacyPlate(value) };
    }
  };
  function actual(entry: ProjectedEntry) {
    if (mapped.state !== "found") throw new Error("missing_parity_target");
    const value = mapped.target[entry.targetColumn];
    if (entry.normalizer === "usualPlate" && typeof value === "string") return targetAt("ProviderVehicle", value)?.plate;
    if (entry.normalizer === "authorizationDate") return businessDate(value);
    return value instanceof Date ? value.toISOString() : value;
  }
  return { normalize, actual };
}

function businessDate(value: unknown) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value ?? null;
}

function compareField(entry: ProjectedEntry, counts: M10ParityFieldEntry, record: M10ParityArchiveRecord, row: Fields,
  target: Extract<Lookup, { state: "found" }>, comparison: ReturnType<typeof context>, differences: Parameters<typeof addDifference>[0]) {
  if (entry.sourceColumns.some((column) => !Object.hasOwn(row, column))) {
    counts.held++;
    return;
  }
  const sourceValue = row[entry.sourceColumns[0]!];
  const { normalize, actual } = comparison;
  const normalizedValue = normalize(entry.normalizer, sourceValue);
  if ("state" in normalizedValue) {
    markField(counts, record, target.id, normalizedValue.state, differences);
    return;
  }
  const targetValue = actual(entry);
  counts.compared++;
  const decimal = entry.normalizer === "decimalText" || entry.normalizer === "nonNegativeDecimalText";
  const same = decimal ? canon(normalizedValue.value) === canon(targetValue) : normalizedValue.value === targetValue;
  if (!same) markField(counts, record, target.id, "different", differences);
  else if (entry.sourceColumns.length === 1 && sourceValue === targetValue) counts.equal++;
  else counts.normalizedEqual++;
}

function canon(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value;
  const trimmed = String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}
