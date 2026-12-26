import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryJurisdictionService } from "../src/modules/jurisdiction/jurisdiction.service.js";

test("novo convenio exige declaracao de aplicacao", async () => {
  const service = createMemoryJurisdictionService();
  await assert.rejects(
    () => service.create({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] }, { name: "Convenio", scope: "PUBLIC_AGREEMENT" }),
    (error: any) => error.reason === "jurisdiction_scope_required",
  );
});


test("todos os patios exige declaracao explicita", async () => {
  const service = createMemoryJurisdictionService();
  const profile = await service.create({ tenantId: "00000000-0000-4000-8000-000000000003", userId: "00000000-0000-4000-8000-000000000004", roles: [], permissions: [] }, { name: "Todos", scope: "PUBLIC_AGREEMENT", appliesToAllYards: true });
  assert.equal(profile.name, "Todos");
});

test("pátios específicos persistem e a edição não remove o último vínculo", async () => {
  const service = createMemoryJurisdictionService();
  const actor = { tenantId: "00000000-0000-4000-8000-000000000011", userId: "00000000-0000-4000-8000-000000000012", roles: [], permissions: [] };
  const yardId = "00000000-0000-4000-8000-000000000013";
  const profile = await service.create(actor, { name: "Específico", scope: "PUBLIC_AGREEMENT", appliesToAllYards: false, yardIds: [yardId] });
  assert.equal(profile.appliesToAllYards, false);
  assert.deepEqual(profile.yardIds, [yardId]);
  await assert.rejects(() => service.update(actor, profile.id, { yardIds: [] }), (error: any) => error.statusCode === 422 && error.reason === "jurisdiction_scope_required");
  assert.deepEqual((await service.get(actor, profile.id)).yardIds, [yardId]);
});
