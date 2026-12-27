import assert from "node:assert/strict";
import test from "node:test";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import { FiscalError } from "../src/modules/fiscal/fiscal.types.js";

test("cadastro local não depende de listagem fiscal herdada com fonte inválida", async () => {
  const repository = {
    async list() { throw new FiscalError(409, "FISCAL_GROUP_SOURCE_INVALID", "invalid_group_source", "Fiscal group source is invalid."); },
    async createServiceClassification(input: any) { return { ...input, id: "new", status: "DRAFT", createdAt: new Date() }; },
  };
  const reader = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" as const }]; } };
  const service = new FiscalService(repository as any, undefined, undefined, undefined, reader);
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  const created = await service.createServiceClassification(actor, { serviceCode: "A", description: "Servico", allBranches: true, effectiveFrom: "2026-01-01" });
  assert.equal(created.id, "new");
});

test("repositório continua recusando classificação duplicada", async () => {
  const { InMemoryFiscalRepository } = await import("../src/modules/fiscal/fiscal.repository.js");
  const service = new FiscalService(new InMemoryFiscalRepository());
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  const body = { serviceCode: "A", description: "Servico", allBranches: true, effectiveFrom: "2026-01-01" };
  await service.createServiceClassification(actor, body);
  await assert.rejects(service.createServiceClassification(actor, body), (error: any) => error.statusCode === 409 && error.reason === "fiscal_service_code_exists");
});
