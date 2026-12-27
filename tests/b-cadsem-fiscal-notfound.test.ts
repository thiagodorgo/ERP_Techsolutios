import assert from "node:assert/strict";
import test from "node:test";
import { PrismaFiscalRepository } from "../src/modules/fiscal/fiscal-prisma.repository.js";

test("filial inexistente na gravação fiscal devolve 404 uniforme", async () => {
  const tx = { async $executeRaw() { return 0; }, fiscalServiceClassification: { async findFirst() { return null; }, async create() { throw { code: "P2003" }; } } };
  const repository = new PrismaFiscalRepository(tx as any);
  await assert.rejects(repository.createServiceClassification({ tenantId: "tenant", createdBy: "user", branchId: "branch", allBranches: false, serviceCode: "A", description: "Servico", isWithheld: false, isCte: false, effectiveFrom: "2026-01-01" }), (error: any) => error.statusCode === 404 && error.reason === "not_found");
});
