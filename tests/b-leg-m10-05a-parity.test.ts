import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildM10ParitySnapshot,
  LegacyM10ParityService,
} from "../src/modules/legacy-import/reconciliation-m10-parity.service.js";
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
        reportVersion: "m10_parity@1", status: { map_integrity: "ok", field_parity: "ok" },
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
