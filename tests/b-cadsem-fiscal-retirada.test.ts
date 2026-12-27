import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";

test("código de classificação retirada pode ser reutilizado", async () => {
  const service = new FiscalService(new InMemoryFiscalRepository());
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  const body = { serviceCode: "A", description: "Servico", allBranches: true, effectiveFrom: "2026-01-01" };
  const old = await service.createServiceClassification(actor, body);
  Object.assign(old, { status: "RETIRED" });
  const replacement = await service.createServiceClassification(actor, body);
  assert.notEqual(replacement.id, old.id);
});
