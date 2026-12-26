import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryYardRepository } from "../src/modules/yard/yard.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";

test("F16 filtro de incompletos mostra somente pátios incompletos", async () => {
  const repository = new InMemoryYardRepository();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["yard:read"] };
  const base = { tenantId, branchId: randomUUID(), name: "Pátio", address: "Rua", timezone: "America/Sao_Paulo", active: true };
  const incomplete = await repository.createYard(base);
  await repository.createYard({ ...base, name: "Completo", financialAccountId: randomUUID(), cityIbgeCode: "3550308", zipCode: "01001000" });
  const result = await new YardService(repository).list(actor, { missing_complete: true });
  assert.deepEqual(result.items.map((yard) => yard.id), [incomplete.id]);
});
