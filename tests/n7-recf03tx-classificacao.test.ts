import test from "node:test";
import assert from "node:assert/strict";
import { PrismaFiscalRepository } from "../src/modules/fiscal/fiscal-prisma.repository.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const branchId = "33333333-3333-4333-8333-333333333333";
const input = { tenantId, createdBy: userId, branchId, allBranches: false, serviceCode: "01", description: "Service", isWithheld: false, isCte: false };
function fixture(scopes: any[], administrator = false) {
  const calls: string[] = [];
  const tx: any = {
    $queryRaw: async () => { calls.push("lock"); return [{ id: userId }]; },
    userAccessScope: { findMany: async () => { calls.push("scope"); return scopes; } },
    user: { findFirst: async () => ({ branch_id: null }) },
    yard: { findMany: async () => [] },
    userRoleAssignment: { count: async () => administrator ? 1 : 0 },
    fiscalServiceClassification: { findFirst: async () => null, create: async () => { calls.push("create"); return { id: "id", tenant_id: tenantId, branch_id: branchId, service_code: "01", description: "Service", is_withheld: false, is_cte: false, status: "DRAFT", created_by: userId, created_at: new Date() }; } },
  };
  return { repo: new PrismaFiscalRepository(tx), calls };
}
const branch = { id: "scope-branch", scope_type: "BRANCH", branch_id: branchId };
const org = { id: "scope-org", scope_type: "ORGANIZATION", branch_id: null };
test("releitura na transação precede a gravação", async () => {
  const { repo, calls } = fixture([branch]);
  await repo.createServiceClassification(input);
  assert.deepEqual(calls, ["lock", "scope", "create"]);
});
test("concessão retirada recusa sem gravar", async () => {
  const { repo, calls } = fixture([]);
  await assert.rejects(repo.createServiceClassification(input), (error: any) => error.statusCode === 403 && error.reason === "branch_scope_forbidden");
  assert.equal(calls.includes("create"), false);
});
test("classificação geral exige organização inteira", async () => {
  const denied = fixture([branch]);
  await assert.rejects(denied.repo.createServiceClassification({ ...input, branchId: undefined, allBranches: true }));
  assert.equal(denied.calls.includes("create"), false);
  const allowed = fixture([org]);
  await allowed.repo.createServiceClassification({ ...input, branchId: undefined, allBranches: true });
  assert.equal(allowed.calls.includes("create"), true);
});
test("autor é obrigatório para gravar", async () => {
  const { repo, calls } = fixture([org]);
  await assert.rejects(repo.createServiceClassification({ ...input, createdBy: "" }), (error: any) => error.statusCode === 403 && error.reason === "branch_scope_forbidden");
  assert.equal(calls.includes("create"), false);
});
