import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryInsurancePolicyRepository } from "../src/modules/insurance-policies/insurance-policy.repository.js";
import { InsurancePolicyService } from "../src/modules/insurance-policies/insurance-policy.service.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const body = { vehicle_id: randomUUID(), seguradora: "Seguradora", numero_apolice: "123", vigencia_inicio: "2026-01-01", vigencia_fim: "2027-01-01", valor: 100 };
const missing = (error: unknown) => {
  const e = error as { statusCode: number; reason: string };
  assert.equal(e.statusCode, 422);
  assert.equal(e.reason, "coverage_required");
  return true;
};

test("apólice exige cobertura na criação e na edição", async () => {
  const repository = new InMemoryInsurancePolicyRepository();
  const service = new InsurancePolicyService(repository, { resolveVehicle: async () => true });
  await assert.rejects(() => service.create(actor, body), missing);
  const policy = await service.create(actor, { ...body, cobertura: "Colisão" });
  await assert.rejects(() => service.update(actor, policy.id, { cobertura: "  " }), missing);
  assert.equal((await service.get(actor, policy.id)).cobertura, "Colisão");
});
