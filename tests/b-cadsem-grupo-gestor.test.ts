import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryEconomicGroupsRepository } from "../src/modules/subscription-billing/economic-groups/economic-groups.repository.js";
import { EconomicGroupsService } from "../src/modules/subscription-billing/economic-groups/economic-groups.service.js";

test("grupo sem gestor é recusado sem gravar", async () => {
  const repository = new InMemoryEconomicGroupsRepository();
  const service = new EconomicGroupsService(repository, { getTenant: async () => null, listTenantIds: async () => [] });
  await assert.rejects(() => service.createGroup({ name: "Grupo", actorId: null }), (error: any) => error.statusCode === 422 && error.reason === "manager_required");
  assert.deepEqual(await repository.listGroups(), []);
});
