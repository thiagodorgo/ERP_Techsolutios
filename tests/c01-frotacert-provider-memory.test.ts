import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle.repository.js";
import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";

test("CONF-4 reboques em memória preservam sem pátio e o vínculo do motorista, com alcance injetado", async () => {
  const tenantId = randomUUID(), userId = randomUUID(), yardId = randomUUID(), supplierId = randomUUID();
  const repository = new InMemoryProviderVehicleRepository(async () => () => true);
  const own = repository.seedLegacyForTests({ tenantId, plate: "TST1A01", kind: "RAMPA", yardId, supplierId });
  const noYard = repository.seedLegacyForTests({ tenantId, plate: "TST1A02", kind: "RAMPA", supplierId });
  const reach = resolveUserAccessScope([{ type: "YARD", resourceId: yardId }]);
  const readable = { organizationWide: false, branchIds: new Set<string>(), includesGlobal: true };
  const input = { tenantId, actorUserId: userId, actorReach: reach, readable, limit: 10, offset: 0 };
  const page = await repository.list(input);
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map(row => row.id).sort(), [own.id, noYard.id].sort());
  assert.equal((await repository.findVisibleById({ tenantId, userId }, noYard.id, reach, readable))?.id, noYard.id);

  const directory = getMemorySupplierRepositoryForTests().accessDirectory;
  directory.setDriver(tenantId, userId, supplierId);
  try {
    const assigned = repository.seedLegacyForTests({ tenantId, plate: "TST1A03", kind: "RAMPA", yardId: randomUUID(), supplierId });
    assert.equal((await repository.list(input)).total, 3);
    assert.equal((await repository.findVisibleById({ tenantId, userId }, assigned.id, reach, readable))?.id, assigned.id);
  } finally {
    directory.clearDriver(tenantId, userId);
  }
});
