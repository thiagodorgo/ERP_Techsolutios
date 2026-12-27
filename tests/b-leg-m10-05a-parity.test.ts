import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildM10ParitySnapshot,
  LegacyM10ParityService,
} from "../src/modules/legacy-import/reconciliation-m10-parity.service.js";
import type { PrismaClient } from "@prisma/client";
import { PrismaLegacyM10ParityRepository } from "../src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.js";
import { LEGACY_M02_TABLE_SPECS } from "../src/modules/legacy-import/importers/m02.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import type { M10ParityArchiveRecord, M10ParityMap } from "../src/modules/legacy-import/reconciliation.types.js";

const batchId = "00000000-0000-4000-8000-000000000001";
const historicalId = "00000000-0000-4000-8000-000000000002";
const targetId = "00000000-0000-4000-8000-000000000003";
const supplierId = "00000000-0000-4000-8000-000000000004";
const actorId = "00000000-0000-4000-8000-000000000005";
const tenantId = "00000000-0000-4000-8000-000000000006";
const privateValue = "valor-privado-que-nao-pode-sair";
const privateSourceKey = "chave-privada-que-nao-pode-sair";

function archive(sourceTable: string, payload: Record<string, unknown>, sourceKey = privateSourceKey): M10ParityArchiveRecord {
  return { id: historicalId, source_system: "legacy", source_table: sourceTable, source_key: sourceKey, branch_id: null, payload };
}

function map(source_table: string, target_model: string, source_key = privateSourceKey, target_id = targetId): M10ParityMap {
  return { source_system: "legacy", source_table, source_key, target_model, target_id, import_batch_id: batchId };
}

test("T-R-15: comparação decimal por texto mantém precisão e classifica formato", () => {
  const result = buildM10ParitySnapshot({
    batchId,
    records: [archive("atendimento", {
      at_data: "2026-01-10", at_hora: "10:00",
      at_autoridade_latitude: "10,50", at_autoridade_longitude: "10,5",
      at_km_ate_entrega: "9007199254740992.000001",
    })],
    maps: [map("atendimento", "WorkOrder")],
    targets: new Map([["WorkOrder", new Map([[targetId, {
      service_latitude: "10.5000000", service_longitude: "10.5100000",
      tow_km_to_delivery: "9007199254740992.000002",
    }]])]]),
    inspectionMaps: [],
  });
  const find = (field: string) => result.field_parity.result.fields.find((entry) => entry.fieldCode === field)!;
  assert.equal(find("at_autoridade_latitude").normalizedEqual, 1);
  assert.equal(find("at_autoridade_longitude").different, 1);
  assert.equal(find("at_km_ate_entrega").different, 1);
  assert.equal(result.field_parity.status, "blocked");
  const comparator = readFileSync(new URL("../src/modules/legacy-import/reconciliation-m10-parity.service.ts", import.meta.url), "utf8");
  assert.doesNotMatch(comparator, /\bNumber\(/);
});

test("T-R-12: divergência e espera contêm apenas referências opacas e códigos controlados", () => {
  const result = buildM10ParitySnapshot({
    batchId,
    records: [archive("reboques", { rb_placa: privateValue, rb_auto_socorro: "supplier-private" })],
    maps: [map("reboques", "ProviderVehicle"), map("auto_socorro", "Supplier", "supplier-private", supplierId)],
    targets: new Map([
      ["ProviderVehicle", new Map([[targetId, { plate: "AAA1A23", supplier_id: supplierId }]])],
      ["Supplier", new Map([[supplierId, {}]])],
    ]),
    inspectionMaps: [],
  });
  const serialized = JSON.stringify(result);
  for (const forbidden of [privateValue, privateSourceKey, "supplier-private", "AAA1A23", "source_key", "owner_token", "tenant_id", "storage_key", "sourceValue"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(result.field_parity.result.differences.find((difference) => difference.fieldCode === "rb_placa"), {
    sourceTable: "reboques", fieldCode: "rb_placa", state: "different", historicalRecordId: historicalId, targetId,
  });
});

test("T-R-11: o serviço exige as duas permissões e só usa a identidade autenticada", async () => {
  const calls: string[][] = [];
  const service = new LegacyM10ParityService({
    async generate(tenant, batch, user) {
      calls.push([tenant, batch, user]);
      return {
        reportVersion: "m10_parity@1", status: { map_integrity: "ok", field_parity: "ok" }, overallStatus: "ok",
        integritySha256: "fixture", generatedAt: new Date(0).toISOString(),
      };
    },
  });
  const authenticated = (permissions: AuthenticatedActor["permissions"]) =>
    ({ tenantId, userId: actorId, permissions }) as AuthenticatedActor;
  await assert.rejects(service.generate(authenticated(["legacy_import:write"]), batchId, {}), { statusCode: 403 });
  await assert.rejects(service.generate(authenticated(["legacy_import:read_reconciliation"]), batchId, {}), { statusCode: 403 });
  const allowed = authenticated(["legacy_import:write", "legacy_import:read_reconciliation"]);
  for (const body of [{ tenant_id: tenantId }, { generated_by: actorId }, [], null]) {
    await assert.rejects(service.generate(allowed, batchId, body), { statusCode: 400, reason: "unexpected_body" });
  }
  await assert.rejects(service.generate(allowed, "bad-uuid", {}), { statusCode: 400, reason: "invalid_batch_id" });
  assert.deepEqual(calls, []);
  await service.generate(allowed, batchId, {});
  assert.deepEqual(calls, [[tenantId, batchId, actorId]]);
});

test("T-R-03: integridade M08 e M02 usa os mapas e o run, sem expor atributos de pessoa", () => {
  const party = archive("pessoas", { pe_id: "8", pe_razao: "Nome sintético", pe_empresa: "2" }, "8");
  const inspection = { ...archive(LEGACY_M02_TABLE_SPECS[0]!.name, {}, "9"), id: "00000000-0000-4000-8000-000000000007" };
  const records = [party, inspection];
  const inputs = { batchId, records };
  const good = buildM10ParitySnapshot({
    ...inputs,
    maps: [map("pessoas", "Party", "8")],
    inspectionMaps: [{ ...inspection, run_id: supplierId }],
    targets: new Map([["Party", new Map([[targetId, {}]])], ["ChecklistRun", new Map([[supplierId, {}]])]]),
  });
  assert.equal(good.map_integrity.status, "ok");
  assert.ok(good.map_integrity.result.maps.some((entry) => entry.owner === "M08" && entry.mapOk === 1));
  assert.ok(good.map_integrity.result.maps.some((entry) => entry.owner === "M02" && entry.mapOk === 1));

  const bad = buildM10ParitySnapshot({
    ...inputs, maps: [], inspectionMaps: [{ ...inspection, run_id: null }], targets: new Map(),
  });
  assert.equal(bad.map_integrity.status, "blocked");
  assert.ok(bad.map_integrity.result.maps.some((entry) => entry.owner === "M08" && entry.mapMissing === 1));
  assert.ok(bad.map_integrity.result.maps.some((entry) => entry.owner === "M02" && entry.targetMissing === 1));
  assert.deepEqual(bad.field_parity.result.differences, []);
  assert.doesNotMatch(JSON.stringify(bad), /Nome sintético/);
});

test("T-R-03/T-R-12: mapas duplicados não escolhem alvo e as diferenças param em 500", () => {
  const records = Array.from({ length: 510 }, (_, index) => ({
    ...archive("reboques", {}, String(index)),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  }));
  const maps = [map("reboques", "ProviderVehicle", "0"), map("reboques", "ProviderVehicle", "0", supplierId)];
  const input = { batchId, records, maps, targets: new Map(), inspectionMaps: [] };
  const snapshot = buildM10ParitySnapshot(input);
  const integrity = snapshot.map_integrity.result;
  assert.equal(snapshot.map_integrity.status, "blocked");
  assert.equal(integrity.differences.length, 500);
  assert.equal(integrity.differencesOmitted, 10);
  assert.deepEqual(integrity.differences[0], {
    sourceTable: "reboques", fieldCode: "ProviderVehicle", state: "map_duplicate",
    historicalRecordId: records[0]!.id, targetId: null,
  });
  assert.deepEqual(buildM10ParitySnapshot({ ...input, records: [...records].reverse(), maps: [...maps].reverse() }), snapshot);
});

test("T-R-02: datas conflitantes de autorizações N:1 vão todas para a espera", () => {
  const records = ["2026-01-01", "2026-02-01"].map((date, index) => ({
    ...archive("veiculos_autorizados", { va_apagado: "N", va_liberado_ate: date, va_placa_reboque: "ABC1D23" }, String(index)),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  }));
  const result = buildM10ParitySnapshot({
    batchId, records,
    maps: records.map((record) => map("veiculos_autorizados", "ProviderVehicle", record.source_key)),
    targets: new Map([["ProviderVehicle", new Map([[targetId, { plate: "ABC1D23", authorized_until: new Date("2026-02-01") }]])]]),
    inspectionMaps: [],
  });
  assert.equal(result.map_integrity.status, "ok");
  assert.equal(result.field_parity.status, "blocked");
  assert.equal(result.field_parity.result.fields.find(({ fieldCode }) => fieldCode === "va_liberado_ate+va_apagado")?.different, 2);
});

test("T-R-09/T-R-19: traduz conflitos da transação e do unique do relatório", async () => {
  function rejectTransaction(error: unknown) {
    const client = { $transaction: async () => { throw error; } } as unknown as PrismaClient;
    return new PrismaLegacyM10ParityRepository(client).generate(tenantId, batchId, actorId);
  }
  for (const error of [
    { code: "P2034" },
    { code: "P2010", meta: { code: "40001" } },
    { code: "40P01" },
    { code: "23505", constraint: "legacy_reconciliation_results_batch_dimension_key" },
    { code: "P2002", meta: { target: ["tenant_id", "import_batch_id", "report_version", "dimension"] } },
  ]) {
    await assert.rejects(rejectTransaction(error), { statusCode: 409, reason: "reconciliation_concurrent" });
  }
  await assert.rejects(
    rejectTransaction({ code: "P2002", meta: { target: ["tenant_id"] } }),
    { statusCode: 500, reason: "reconciliation_generation_failed" },
  );
});

test("T-R-02: cada normalizador M09 compara a projeção e bloqueia a alteração do destino", () => {
  const record = (table: string, key: string, fields: Record<string, unknown>) =>
    ({ ...archive(table, fields, key), id: key });
  const entries = [
    record("setores", "sector", { st_descricao: " Setor ", st_apagado: "N" }),
    record("delegacias", "delegation", { de_nome: "Delegacia", de_setor: "sector", de_apagado: "N" }),
    record("uop", "unit", { uop_nome: "Unidade", uop_delegacia: "delegation", uop_patio: "yard", uop_apagado: "S" }),
    record("reboques", "vehicle", {
      rb_placa: "ABC-1D23", rb_tipo: "Plataforma Hidráulica", rb_auto_socorro: "supplier", rb_apagado: "N", rb_empresa: null,
    }),
    record("veiculos_autorizados", "authorization", { va_placa_reboque: "ABC-1D23", va_liberado_ate: "2026-07-15", va_apagado: "N" }),
    record("motoristas", "driver", { mt_auto_socorro: "supplier", mt_placa: "ABC-1D23", mt_apagado: "N", mt_empresa: null }),
    record("autoridades", "credential", {
      au_descricao: " Agente ", au_orgao: null, au_delegacia: "delegation", au_uop: "unit", au_setor: null,
      au_registro: " 123 ", au_cart_funcional: " 456 ", au_apagado: "N",
    }),
    record("atendimento", "order", {
      at_aberto: "S", at_em_atendimento: "N", at_chegou: "N", at_data: "2026-06-15", at_hora: "10:00",
      at_tipo_ocorrencia: "A", at_endereco: " Endereço ", at_cidade: "city", at_autoridade_latitude: "1,50",
      at_autoridade_longitude: "2,50", at_km_ate_entrega: "3,50", at_autoridade: "credential", at_motorista: "driver",
      at_motorista_latitude: "4,50", at_motorista_longitude: "5,50", at_motorista_latitude_atual: "6,50",
      at_motorista_longitude_atual: "7,50", at_km_ate_chegada: "8,50",
    }),
  ];
  const maps = [
    map("setores", "AuthorityUnit", "sector", "sector"),
    map("delegacias", "AuthorityUnit", "delegation", "delegation"),
    map("uop", "AuthorityUnit", "unit", "unit"),
    map("reboques", "ProviderVehicle", "vehicle", "vehicle"),
    map("veiculos_autorizados", "ProviderVehicle", "authorization", "vehicle"),
    map("patios", "Yard", "yard", "yard"),
    map("auto_socorro", "Supplier", "supplier", "supplier"),
    map("cidades", "GeographicCode", "city", "city"),
    map("motoristas", "TowDriver", "driver", "driver"),
    map("autoridades", "AuthorityCredential", "credential", "credential"),
    map("autoridades", "AuthorityUnit", "credential", "delegation"),
    map("atendimento", "WorkOrder", "order", "order"),
    map("atendimento", "FieldDispatchEvent", "order", "dispatch"),
  ];
  const targets = new Map<string, Map<string, Record<string, unknown>>>([
    ["AuthorityUnit", new Map([
      ["sector", { name: "Setor", is_active: true }],
      ["delegation", { name: "Delegacia", parent_unit_id: "sector", is_active: true }],
      ["unit", { name: "Unidade", parent_unit_id: "delegation", default_yard_id: "yard", is_active: false }],
    ])],
    ["ProviderVehicle", new Map([["vehicle", { plate: "ABC1D23", kind: "PLATAFORMA_HIDRAULICA", supplier_id: "supplier",
      is_active: true, branch_id: null, authorized_until: new Date("2026-07-15") }]])],
    ["TowDriver", new Map([["driver", { supplier_id: "supplier", usual_vehicle_id: "vehicle", user_id: actorId, is_active: true, branch_id: null }]])],
    ["AuthorityCredential", new Map([["credential", {
      agent_name: "Agente", authority_unit_id: "delegation", registration_number: "123", functional_card: "456", status: "SUSPENDED",
    }]])],
    ["WorkOrder", new Map([["order", {
      status: "open", removal_requested_at: new Date("2026-06-15T13:00:00Z"), occurrence_type: "A", service_address: "Endereço",
      service_city: "Cidade", service_latitude: "1.5", service_longitude: "2.5", tow_km_to_delivery: "3.5", authority_unit_id: "delegation",
    }]])],
    ["FieldDispatchEvent", new Map([["dispatch", {
      operator_user_id: actorId, latitude: "4.5", longitude: "5.5", latitude_atual: "6.5", longitude_atual: "7.5", km_ate_chegada: "8.5",
    }]])],
    ["Yard", new Map([["yard", {}]])],
    ["Supplier", new Map([["supplier", {}]])],
    ["GeographicCode", new Map([["city", { name: "Cidade" }]])],
  ]);
  const input = { batchId, records: entries, maps, inspectionMaps: [], targets };
  const first = buildM10ParitySnapshot(input);
  assert.equal(first.field_parity.status, "ok");
  const compared = first.field_parity.result.fields.filter(({ normalizer }) => normalizer !== null);
  assert.ok(compared.length > 0);
  for (const entry of compared) assert.equal(entry.equal + entry.normalizedEqual, 1, entry.fieldCode);

  for (const model of ["AuthorityUnit", "ProviderVehicle", "TowDriver", "AuthorityCredential", "WorkOrder", "FieldDispatchEvent"]) {
    for (const row of targets.get(model)!.values()) {
      for (const column of Object.keys(row)) {
        if (column === "user_id") continue;
        row[column] = "valor divergente";
      }
    }
  }
  const second = buildM10ParitySnapshot(input);
  assert.equal(second.field_parity.status, "blocked");
  for (const field of second.field_parity.result.fields.filter(({ normalizer }) => normalizer !== null)) {
    assert.equal(field.different, 1, `${field.sourceTable}.${field.fieldCode}`);
  }
});
