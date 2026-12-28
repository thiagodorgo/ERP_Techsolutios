import { seedMemoryDailyPricing } from "./helpers/daily-pricing.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryJurisdictionService } from "../src/modules/jurisdiction/jurisdiction.service.js";

test("novo convenio exige declaracao de aplicacao", async () => {
  const service = createMemoryJurisdictionService();
  await assert.rejects(
    () => service.create({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] }, { name: "Convenio", scope: "PUBLIC_AGREEMENT" }),
    (error: any) => error.statusCode === 422 && error.reason === "jurisdiction_scope_required" && /pátios/.test(error.message),
  );
  const result = await service.list({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] }, {});
  assert.equal(result.total, 0);
});


test("todos os patios exige declaracao explicita", async () => {
  const service = createMemoryJurisdictionService();
  await seedMemoryDailyPricing("00000000-0000-4000-8000-000000000003");
  const profile = await service.create({ tenantId: "00000000-0000-4000-8000-000000000003", userId: "00000000-0000-4000-8000-000000000004", roles: [], permissions: [] }, { name: "Todos", scope: "PUBLIC_AGREEMENT", appliesToAllYards: true });
  assert.equal(profile.name, "Todos");
});

test("pátios específicos persistem e a edição não remove o último vínculo", async () => {
  const service = createMemoryJurisdictionService();
  const actor = { tenantId: "00000000-0000-4000-8000-000000000011", userId: "00000000-0000-4000-8000-000000000012", roles: [], permissions: [] };
  const yardId = "00000000-0000-4000-8000-000000000013";
  await seedMemoryDailyPricing(actor.tenantId);
  const profile = await service.create(actor, { name: "Específico", scope: "PUBLIC_AGREEMENT", appliesToAllYards: false, yardIds: [yardId] });
  assert.equal(profile.appliesToAllYards, false);
  assert.deepEqual(profile.yardIds, [yardId]);
  await assert.rejects(() => service.update(actor, profile.id, { yardIds: [] }), (error: any) => error.statusCode === 422 && error.reason === "jurisdiction_scope_required");
  assert.deepEqual((await service.get(actor, profile.id)).yardIds, [yardId]);
});

test("leitura respeita a aplicação por pátio", async () => {
  const { JurisdictionService } = await import("../src/modules/jurisdiction/jurisdiction.service.js");
  const { InMemoryJurisdictionRepository } = await import("../src/modules/jurisdiction/jurisdiction.repository.js");
  const repo = new InMemoryJurisdictionRepository();
  const tenantId = "00000000-0000-4000-8000-000000000021";
  const userId = "00000000-0000-4000-8000-000000000022";
  const yardA = "00000000-0000-4000-8000-000000000023";
  const yardB = "00000000-0000-4000-8000-000000000024";
  const actor = { tenantId, userId, roles: [], permissions: [] };
  const admin = new JurisdictionService(repo, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const limited = new JurisdictionService(repo, { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] });
  await seedMemoryDailyPricing(actor.tenantId);
  const visible = await admin.create(actor, { name: "Dentro", scope: "PUBLIC_AGREEMENT", yardIds: [yardA, yardB] });
  const hidden = await admin.create(actor, { name: "Fora", scope: "PUBLIC_AGREEMENT", yardIds: [yardB] });
  const listed = await limited.list(actor, {});
  assert.deepEqual(listed.items.map((item) => item.id), [visible.id]);
  assert.deepEqual(listed.items[0]!.yardIds, [yardA]);
  assert.deepEqual((await limited.get(actor, visible.id)).yardIds, [yardA]);
  await assert.rejects(() => limited.get(actor, hidden.id), (error: any) => error.statusCode === 404);
});
