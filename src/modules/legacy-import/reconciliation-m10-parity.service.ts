import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { isLegacyRowDeleted } from "./contracts/legacy-deletion-marks.js";
import { LEGACY_M02_TABLE_SPECS } from "./importers/m02.js";
import { LEGACY_M06_TABLES } from "./importers/m06.js";
import { planLegacyM08PartyMapKeys } from "./importers/m08.import.js";
import { LEGACY_M08_TABLES, type LegacyM08Table } from "./importers/m08.js";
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
type FieldValue = string | boolean | null | { state: MapState };
type ProjectedEntry = Extract<M10ParityCatalogEntry, { targetColumn: string }>;

const fieldStates = {
  different: "different",
  target_missing: "targetMissing",
  map_missing: "mapMissing",
  map_duplicate: "mapDuplicate",
} as const;
const inspectionTables = new Set(LEGACY_M02_TABLE_SPECS.map(({ name }) => name));
const partyTables: ReadonlySet<string> = new Set(LEGACY_M08_TABLES);
const positionColumns = [
  "at_motorista_latitude", "at_motorista_longitude", "at_motorista_latitude_atual",
  "at_motorista_longitude_atual", "at_km_ate_chegada",
] as const;
const projectionExceptions = [
  { sourceTable: "veiculos", targetModel: "ImpoundProcess", owner: "M01" },
  ...LEGACY_M06_TABLES.map((sourceTable) => ({ sourceTable, targetModel: "M06", owner: "M06" as const })),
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
  const mapArchive = new Set<string>();
  const mapCompared = new Set<string>();
  const fieldArchive = new Set<string>();
  const fieldCompared = new Set<string>();
  const fieldHeld = new Set<string>();

  function mapEntry(sourceTable: string, targetModel: string, owner: M10ParityMapEntry["owner"]) {
    const key = JSON.stringify([sourceTable, targetModel, owner]);
    let entry = maps.get(key);
    if (!entry) {
      entry = { sourceTable, targetModel, owner, acervo: 0, mapOk: 0, mapMissing: 0, mapDuplicate: 0, targetMissing: 0, held: 0, notApplicable: 0 };
      maps.set(key, entry);
    }
    return entry;
  }

  function assessMap(record: M10ParityArchiveRecord, model: string, owner: M10ParityMapEntry["owner"], key = record.source_key, mapped = lookup({ ...record, source_key: key }, model)) {
    mapArchive.add(record.id);
    mapCompared.add(record.id);
    const entry = mapEntry(record.source_table, model, owner);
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
  const authorizationDates = new Map<string, Set<unknown>>();
  for (const record of records) {
    if (record.source_table !== "veiculos_autorizados") continue;
    const row = asFields(record.payload);
    if (!Object.hasOwn(row, "va_liberado_ate") || !Object.hasOwn(row, "va_apagado")) continue;
    const mapped = lookup(record, "ProviderVehicle");
    if (mapped.state !== "found") continue;
    if (!authorizationDates.has(mapped.id)) authorizationDates.set(mapped.id, new Set());
    authorizationDates.get(mapped.id)!.add(authorizationDate(row));
  }
  const seenM09 = new Set<string>();
  addExpectedPartyOrigins(records, partyOrigins);
  for (const record of records) {
    const row = asFields(record.payload);
    const ownFields = fieldsByTable.get(record.source_table) ?? [];
    const projected = ownFields.filter(({ catalog }) => "targetColumn" in catalog);
    if (projected.length) fieldArchive.add(record.id);
    const beforeCompared = projected.reduce((sum, { result }) => sum + result.compared, 0);
    const beforeHeld = projected.reduce((sum, { result }) => sum + result.held, 0);
    const comparedModels = new Map<string, Lookup | null>();
    const resolve = (table: string, key: string, model: string) =>
      lookup({ ...record, source_table: table, source_key: key }, model);
    for (const { catalog, result } of ownFields) {
      if (!("targetColumn" in catalog)) {
        result.notApplicable++;
        continue;
      }
      const model = catalog.targetModel;
      let mapped = comparedModels.get(model);
      if (mapped === undefined) {
        mapped = lookup(record, model);
        if (model === "FieldDispatchEvent" && mapped.state === "map_missing") {
          const required = dispatchExpected(row, resolve);
          mapped = required === false ? null : { state: required === true ? "target_missing" : required };
        }
        if (mapped !== null) assessMap(record, model, "M09", record.source_key, mapped);
        comparedModels.set(model, mapped);
        seenM09.add(lookupKey(record, model));
      }
      if (mapped === null) {
        result.notApplicable++;
      } else if (mapped.state !== "found") {
        markField(result, record, mapped.id ?? null, mapped.state, fieldDifferences);
      } else if (catalog.normalizer === "authorizationDate" && (authorizationDates.get(mapped.id)?.size ?? 0) > 1) {
        result.compared++;
        markField(result, record, mapped.id, "different", fieldDifferences);
      } else {
        compareField(catalog, result, record, row, mapped, context(record, row, mapped, resolve, targetAt), fieldDifferences);
      }
    }

    if (projected.reduce((sum, { result }) => sum + result.compared, 0) > beforeCompared) fieldCompared.add(record.id);
    if (projected.reduce((sum, { result }) => sum + result.held, 0) > beforeHeld) fieldHeld.add(record.id);

    if (inspectionTables.has(record.source_table)) assessMap(record, "ChecklistRun", "M02");
    if (partyTables.has(record.source_table)) {
      const keys = partyOrigins.get(lookupKey(record, "Party"));
      // Os papéis válidos do M08 usam chaves da forma origem#papel, cada qual com sua cardinalidade.
      if (keys) {
        for (const key of [...keys].sort()) assessMap(record, "Party", "M08", key);
      }
    }
  }

  // Mapas do lote sem acervo comparável contam em espera, uma vez por origem.
  const absentArchive = new Map<string, Set<string>>();
  const heldMapOrigins = new Set<string>();
  const projectedGroups = new Set(fields.flatMap(({ catalog }) => "targetColumn" in catalog
    ? [JSON.stringify([catalog.sourceTable, catalog.targetModel])] : []));
  for (const map of input.maps) {
    if (map.import_batch_id !== input.batchId) continue;
    const key = lookupKey(map, map.target_model);
    if (seenM09.has(key)) continue;
    const group = JSON.stringify([map.source_table, map.target_model]);
    if (projectedGroups.has(group)) heldMapOrigins.add(key);
    if (!absentArchive.has(group)) absentArchive.set(group, new Set());
    absentArchive.get(group)!.add(key);
  }
  for (const { catalog, result } of fields) {
    if (!("targetColumn" in catalog)) continue;
    const group = JSON.stringify([catalog.sourceTable, catalog.targetModel]);
    const held = absentArchive.get(group)?.size ?? 0;
    if (held === 0) continue;
    result.held += held;
    mapEntry(catalog.sourceTable, catalog.targetModel, "M09").held = held;
  }

  for (const { sourceTable, targetModel, owner } of projectionExceptions) {
    const entry = mapEntry(sourceTable, targetModel, owner);
    entry.reasonCode = "sem_projecao_na_ref";
    entry.acervo = records.filter((record) => record.source_table === sourceTable).length;
    entry.notApplicable = entry.acervo;
  }
  const projectionAppeared = input.maps.some((map) => map.source_table === "veiculos" && map.target_model === "WorkOrder");
  const mapStatus = mapDifferences.differences.length > 0 ? "blocked" : mapCompared.size === 0 ? "nothing_compared" : "ok";
  const fieldStatus = projectionAppeared || fieldDifferences.differences.length > 0 ? "blocked" : fieldCompared.size === 0 ? "nothing_compared" : "ok";
  return {
    map_integrity: {
      status: mapStatus,
      result: { status: mapStatus, acervo: mapArchive.size, compared: mapCompared.size, held: heldMapOrigins.size, maps: [...maps.values()].sort(compareMapEntries), ...mapDifferences },
    },
    field_parity: {
      status: fieldStatus,
      result: { status: fieldStatus, acervo: fieldArchive.size, compared: fieldCompared.size, held: fieldHeld.size + heldMapOrigins.size, fields: fields.map(({ result }) => result), blockers: projectionAppeared ? ["projection_appeared"] : [], ...fieldDifferences },
    },
  };
}

function addExpectedPartyOrigins(records: readonly M10ParityArchiveRecord[], origins: Map<string, Set<string>>) {
  const partitions = new Map<string, M10ParityArchiveRecord[]>();
  const deletedBySystem = new Map<string, Set<string>>();
  for (const record of records) {
    if (!partyTables.has(record.source_table)) continue;
    const key = JSON.stringify([record.source_system, record.source_table, record.branch_id]);
    append(partitions, key, record);
    if (record.source_table === "veiculos" && isLegacyRowDeleted("veiculos", asFields(record.payload))) {
      if (!deletedBySystem.has(record.source_system)) deletedBySystem.set(record.source_system, new Set());
      deletedBySystem.get(record.source_system)!.add(record.source_key);
    }
  }
  for (const group of partitions.values()) {
    const { source_system, source_table } = group[0]!;
    const planned = planLegacyM08PartyMapKeys(
      source_table as LegacyM08Table, group.map((record) => asFields(record.payload)),
      deletedBySystem.get(source_system) ?? new Set(),
    );
    for (const { sourceKey, mapKey } of planned) {
      const key = lookupKey({ source_system, source_table, source_key: sourceKey }, "Party");
      if (!origins.has(key)) origins.set(key, new Set());
      origins.get(key)!.add(mapKey);
    }
  }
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
    sourceTable: result.sourceTable, fieldCode: result.fieldCode, state, targetId, historicalRecordId: record.id,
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
    if (!key) return null;
    const found = resolve(table, key, model);
    if (found.state !== "found") return { state: found.state };
    if (column === undefined) return found.id;
    const projected = found.target[column];
    return typeof projected === "string" ? projected : null;
  };
  const credentialUnit = (): FieldValue => {
    for (const [table, value] of [["orgaos", row.au_orgao], ["delegacias", row.au_delegacia], ["uop", row.au_uop], ["setores", row.au_setor]] as const) {
      const resolved = reference(value, table, "AuthorityUnit");
      if (typeof resolved === "object" && resolved !== null) {
        if (resolved.state === "map_duplicate") return resolved;
      } else if (resolved !== null) {
        return resolved;
      }
    }
    return { state: "map_missing" };
  };
  const normalize = (normalizer: M10ParityNormalizer, value: unknown): FieldValue => {
    switch (normalizer) {
      case "text": return text(value) ?? null;
      case "active": return !isDeleted(value);
      case "normalizeLegacyPlate": return normalizeLegacyPlate(value);
      case "providerVehicleKindFromLegacy": return providerVehicleKindFromLegacy(value);
      case "decimalText": return decimalText(value);
      case "nonNegativeDecimalText": return nonNegativeDecimalText(value);
      case "legacyCallInstant": return legacyCallInstant(row.at_data, row.at_hora)?.toISOString() ?? null;
      case "convertLegacyCallStatus": return convertLegacyCallStatus({ aberto: row.at_aberto, emAtendimento: row.at_em_atendimento, chegou: row.at_chegou });
      case "authorizationDate": return authorizationDate(row);
      case "credentialStatus": return isDeleted(value) ? "REVOKED" : "SUSPENDED";
      case "archiveBranch": return record.branch_id;
      case "sector": return reference(value, "setores", "AuthorityUnit");
      case "delegation": return reference(value, "delegacias", "AuthorityUnit");
      case "yard": return reference(value, "patios", "Yard");
      case "supplier": return reference(value, "auto_socorro", "Supplier");
      case "credentialUnit": return credentialUnit();
      case "cityName": return reference(value, "cidades", "GeographicCode", "name");
      case "callAuthority": return reference(value, "autoridades", "AuthorityUnit");
      case "dispatchOperator": return reference(value, "motoristas", "TowDriver", "user_id");
      case "usualPlate": return normalizeLegacyPlate(value);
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

function authorizationDate(row: Fields) {
  if (text(row.va_apagado)?.toUpperCase() !== "N") return null;
  return legacyBusinessDate(row.va_liberado_ate)?.toISOString().slice(0, 10) ?? null;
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
  if (typeof normalizedValue === "object" && normalizedValue !== null) {
    markField(counts, record, target.id, normalizedValue.state, differences);
    return;
  }
  const targetValue = actual(entry);
  counts.compared++;
  const decimal = entry.normalizer === "decimalText" || entry.normalizer === "nonNegativeDecimalText";
  const same = decimal ? canon(normalizedValue) === canon(targetValue) : normalizedValue === targetValue;
  if (!same) {
    counts.different++;
    addDifference(differences, {
      sourceTable: entry.sourceTable,
      fieldCode: counts.fieldCode,
      state: "different",
      historicalRecordId: record.id,
      targetId: target.id,
    });
  } else if (entry.sourceColumns.length === 1 && sourceValue === targetValue) {
    counts.equal++;
  } else {
    counts.normalizedEqual++;
  }
}

function canon(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value;
  const trimmed = String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}
