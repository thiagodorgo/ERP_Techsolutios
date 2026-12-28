import assert from "node:assert/strict";
import test from "node:test";

import {
  payloadSchemaVersion,
  type LegacyArchiveSourceTable,
} from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  resolveHistoricalServiceMap,
  type HistoricalServiceMapRow,
} from "../src/modules/reports/billing/billing-service-history-map.js";

const origin = { tenant_id: "tenant-test", source_system: "patio_legacy" };
const firstId = "114ef37b-1e5f-4fa4-9b4c-9eb5ee2b74f1";
const secondId = "a347845c-6a41-4b83-b679-e9c4840207e6";

function archive(source_table: LegacyArchiveSourceTable, key: string, payload: Record<string, unknown>) {
  return { source_table, source_key: encodeURIComponent(key), payload_schema_version: payloadSchemaVersion(source_table), payload };
}

function evidence(key: string) {
  const sectorId = "sector/" + key;
  return {
    item: archive("veiculos_itens", "1", {
      vei_empresa: 7, vei_id_planilha_setor: sectorId, vei_item: key, vei_descricao: "Apoio",
    }),
    sectors: [archive("itens_planilha_setor", sectorId, {
      its_id: sectorId, its_empresa: "7", its_item: key, its_apagado: "N",
    })],
    catalogs: [archive("itens_planilha", key, {
      it_id: key, it_empresa: "7", it_descricao: "Apoio", it_apagado: "N",
    })],
  };
}

function mapping(source_key: string, target_id: string): HistoricalServiceMapRow {
  return { ...origin, source_key, target_id, source_table: "itens_planilha", target_model: "ServiceCatalog", relation_type: "1:1" };
}

const key = "A|%2F";
const otherKey = "A|/";
const maps = [mapping(key, firstId), mapping(otherKey, secondId)];

test("T-H1-1 homônimos resolvem UUIDs distintos pela chave exata do mapa", () => {
  const unrelated = [
    { ...mapping(key, secondId), target_model: "HistoricalRecord" },
    { ...mapping(key, secondId), tenant_id: "other-tenant" },
    { ...mapping(key, secondId), source_system: "other-source" },
    { ...mapping(key, secondId), source_table: "itens_planilha_setor" },
    { ...mapping(key, secondId), relation_type: "1:N" },
  ];
  assert.deepEqual(resolveHistoricalServiceMap(origin, evidence(key), [...maps, ...unrelated]),
    { kind: "resolved", serviceId: firstId });
  assert.deepEqual(resolveHistoricalServiceMap(origin, evidence(otherKey), maps),
    { kind: "resolved", serviceId: secondId });
});

test("T-H1-2 origem ausente, divergente ou ambígua e mapa ausente ou ambíguo ficam pendentes", () => {
  const input = evidence(key);
  const [sector] = input.sectors;
  const [catalog] = input.catalogs;
  const cases = [
    [{ ...input, item: null }, "item_missing"],
    [{ ...input, sectors: [] }, "sector_missing"],
    [{ ...input, sectors: [sector!, sector!] }, "sector_ambiguous"],
    [{ ...input, catalogs: [] }, "catalog_missing"],
    [{ ...input, catalogs: [catalog!, catalog!] }, "catalog_ambiguous"],
    [{ ...input, sectors: [{ ...sector!, payload: { ...sector!.payload, its_id: "other" } }] }, "sector_mismatch"],
    [{ ...input, sectors: [{ ...sector!, payload: { ...sector!.payload, its_empresa: "8" } }] }, "sector_mismatch"],
    [{ ...input, catalogs: [{ ...catalog!, payload: { ...catalog!.payload, it_empresa: "8" } }] }, "catalog_mismatch"],
    [{ ...input, catalogs: [{ ...catalog!, payload: { ...catalog!.payload, it_empresa: undefined } }] }, "catalog_company_missing"],
    [{ ...input, catalogs: [{ ...catalog!, payload_schema_version: "itens_planilha@9" }] }, "catalog_mismatch"],
  ] as const;
  for (const [rows, reason] of cases) {
    assert.deepEqual(resolveHistoricalServiceMap(origin, rows, maps), { kind: "pending_review", reason });
  }
  assert.deepEqual(resolveHistoricalServiceMap(origin, input, [mapping(otherKey, secondId)]),
    { kind: "pending_review", reason: "map_missing" });
  assert.deepEqual(resolveHistoricalServiceMap(origin, input, [...maps, mapping(key, secondId)]),
    { kind: "pending_review", reason: "map_ambiguous" });
});

test("T-H1-2 item do setor precisa concordar com vei_item", () => {
  const input = evidence(key);
  const sector = input.sectors[0]!;
  assert.deepEqual(resolveHistoricalServiceMap(origin, {
    ...input, sectors: [{ ...sector, payload: { ...sector.payload, its_item: otherKey } }],
  }, maps), { kind: "pending_review", reason: "sector_mismatch" });
});
