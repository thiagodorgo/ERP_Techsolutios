import { payloadSchemaVersion } from "../../legacy-archive/legacy-archive.types.js";
import { historicalPayload } from "./billing-history.adapter.js";

const itemTable = "veiculos_itens";
const sectorTable = "itens_planilha_setor";
const catalogTable = "itens_planilha";

export interface HistoricalServiceOrigin {
  tenant_id: string;
  source_system: string;
}

interface HistoricalServiceRecord {
  source_table: string;
  source_key: string;
  payload_schema_version: string;
  payload: unknown;
}

export interface HistoricalServiceMapRow extends HistoricalServiceOrigin {
  source_table: string;
  source_key: string;
  target_model: string;
  target_id: string;
  relation_type: string;
}

type PendingReason =
  | "item_missing" | "item_mismatch"
  | "sector_missing" | "sector_ambiguous" | "sector_mismatch"
  | "catalog_missing" | "catalog_ambiguous" | "catalog_mismatch" | "catalog_company_missing"
  | "map_missing" | "map_ambiguous" | "target_missing";

export type HistoricalServiceResolution =
  | { kind: "resolved"; serviceId: string }
  | { kind: "pending_review"; reason: PendingReason };

function identifier(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" && value.trim() ? value : null;
}

function reference(value: unknown) {
  const key = identifier(value);
  if (key === null) return null;
  try {
    // The archive uses the encoded key. The M03 catalog writer stores the raw key.
    return { key, archivedKey: encodeURIComponent(key) };
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return null;
  }
}

function matchesSchema(record: HistoricalServiceRecord, table: typeof itemTable | typeof sectorTable | typeof catalogTable) {
  return record.source_table === table && record.payload_schema_version === payloadSchemaVersion(table);
}

export function historicalServiceReferences(item: HistoricalServiceRecord) {
  if (!matchesSchema(item, itemTable)) return null;
  const payload = historicalPayload(item.payload);
  const company = identifier(payload.vei_empresa)?.trim();
  const sector = reference(payload.vei_id_planilha_setor);
  const catalog = reference(payload.vei_item);
  return company && sector && catalog ? { company, sector, catalog } : null;
}

export function historicalServiceMapOrigin(origin: HistoricalServiceOrigin, key: string) {
  return { ...origin, source_table: catalogTable, source_key: key, target_model: "ServiceCatalog", relation_type: "1:1" };
}

export function resolveHistoricalServiceMap(
  origin: HistoricalServiceOrigin,
  records: {
    item: HistoricalServiceRecord | null;
    sectors: readonly HistoricalServiceRecord[];
    catalogs: readonly HistoricalServiceRecord[];
  },
  maps: readonly HistoricalServiceMapRow[],
): HistoricalServiceResolution {
  if (!records.item) return { kind: "pending_review", reason: "item_missing" };
  const refs = historicalServiceReferences(records.item);
  if (!refs) return { kind: "pending_review", reason: "item_mismatch" };

  const [sector] = records.sectors;
  if (!sector) return { kind: "pending_review", reason: "sector_missing" };
  if (records.sectors.length !== 1) return { kind: "pending_review", reason: "sector_ambiguous" };
  const sectorPayload = historicalPayload(sector.payload);
  if (!matchesSchema(sector, sectorTable) || sector.source_key !== refs.sector.archivedKey
    || identifier(sectorPayload.its_id) !== refs.sector.key
    || identifier(sectorPayload.its_empresa)?.trim() !== refs.company
    || identifier(sectorPayload.its_item) !== refs.catalog.key
    || sectorPayload.its_apagado !== "N") {
    return { kind: "pending_review", reason: "sector_mismatch" };
  }

  const [catalog] = records.catalogs;
  if (!catalog) return { kind: "pending_review", reason: "catalog_missing" };
  if (records.catalogs.length !== 1) return { kind: "pending_review", reason: "catalog_ambiguous" };
  const catalogPayload = historicalPayload(catalog.payload);
  const legacyCatalog = catalog.source_table === catalogTable && catalog.payload_schema_version === "itens_planilha@2";
  if ((!matchesSchema(catalog, catalogTable) && !legacyCatalog) || catalog.source_key !== refs.catalog.archivedKey
    || identifier(catalogPayload.it_id) !== refs.catalog.key
    || catalogPayload.it_apagado !== "N") {
    return { kind: "pending_review", reason: "catalog_mismatch" };
  }
  const catalogCompany = identifier(catalogPayload.it_empresa)?.trim();
  if (!catalogCompany || legacyCatalog) return { kind: "pending_review", reason: "catalog_company_missing" };
  if (catalogCompany !== refs.company) return { kind: "pending_review", reason: "catalog_mismatch" };

  const expected = historicalServiceMapOrigin(origin, refs.catalog.key);
  const matches = maps.filter((map) => map.tenant_id === expected.tenant_id
    && map.source_system === expected.source_system && map.source_table === expected.source_table
    && map.source_key === expected.source_key && map.target_model === expected.target_model
    && map.relation_type === expected.relation_type);
  const [map] = matches;
  if (!map) return { kind: "pending_review", reason: "map_missing" };
  if (matches.length !== 1) return { kind: "pending_review", reason: "map_ambiguous" };
  return { kind: "resolved", serviceId: map.target_id };
}
