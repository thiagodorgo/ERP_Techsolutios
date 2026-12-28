import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../../src/modules/legacy-archive/legacy-archive.types.js";
import type { M05ArchiveInput, M05TaxRule } from "../../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../../src/modules/legacy-import/importers/m05.js";
import type { LegacyM05TaxReader } from "../../src/modules/legacy-import/legacy-import-prisma.repository.js";

export const sourceSystem = "legacy-origin-fixture";
export const auditReason = "Importação legada: repasse do pátio aguarda confirmação.";

const inventory = LEGACY_M05_TABLES.flatMap((table) => {
  const { payloadFields, redactedFields } = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
  return [...payloadFields, ...redactedFields].map((column) => ({
    itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "",
  }));
});
const emptyYard = Object.fromEntries(
  [...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios.payloadFields, ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios.redactedFields]
    .map((field) => [field, null]),
);

export function originInput(actorUserId: string, branchId: string, importBatchId: string, ...sourceKeys: string[]): M05ArchiveInput {
  return {
    sourceSystem, actorUserId, importBatchId, inventory,
    sourceOrganizationMap: { "1": branchId },
    rows: { patios: sourceKeys.map((pa_id) => ({ ...emptyYard, pa_id, pa_empresa: "1", pa_iss: "5", pa_icms: "12" })) },
  };
}

// A leitura fiscal é uma porta do gravador. A origem da decisão, os writes da carga
// e a criação do rascunho percorrem o código de produção nos dois testes.
export function originTaxReader(actorId: string, yards: readonly string[]): LegacyM05TaxReader {
  return {
    businessDay: (now) => now,
    readTaxRules: async (_tx, _tenantId, approvedAt) => yards.flatMap<M05TaxRule>((yardId) => [
      { yardId, scopeType: "YARD", taxLevel: "MUNICIPAL", ratePercent: "5", status: "ACTIVE", approvedBy: actorId, approvedAt },
      { yardId, scopeType: "YARD", taxLevel: "STATE", ratePercent: "12", status: "ACTIVE", approvedBy: actorId, approvedAt },
    ]),
  };
}
