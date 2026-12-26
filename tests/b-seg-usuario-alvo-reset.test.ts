import assert from "node:assert/strict";
import test from "node:test";
import { IdentityLinkService } from "../src/modules/auth/services/identity-link.service.js";

for (const method of ["resetPasswordByAdmin", "resetSecondFactorByAdmin"] as const) for (const scenario of ["invisivel", "visivel-fora", "gerenciavel"] as const) test(`${method}: alvo ${scenario} inativo respeita alcance antes do estado`, async () => {
  const autor = "11111111-1111-4111-8111-111111111111";
  const alvo = "22222222-2222-4222-8222-222222222222";
  let writes = 0;
  const tx = {
    $executeRaw: async () => 0,
    user: { findFirst: async () => ({ id: alvo, email: "alvo@example.test", status: "inactive" }) },
    userAccessScope: { findMany: async ({ where }: any) => {
      const ids = where.user_id === autor || scenario === "gerenciavel" ? ["a"] : scenario === "invisivel" ? ["b"] : ["a", "b"];
      return ids.map((yard_id) => ({ id: `scope-${yard_id}`, tenant_id: "org", user_id: where.user_id, scope_type: "YARD", yard_id, branch_id: null, team_id: null, jurisdiction_profile_id: null }));
    } },
    userRoleAssignment: { findMany: async () => [] },
    authSession: { updateMany: async () => { writes++; return { count: 0 }; } },
  };
  const prisma = { $transaction: async (work: (tx: unknown) => unknown) => work(tx) };
  const service = new IdentityLinkService(prisma as never, async () => null as never);
  const actor = { tenantId: "org", userId: autor, roles: [], permissions: [] } as never;
    await assert.rejects(() => service[method](actor, alvo), (error: any) => {
      assert.equal(error.statusCode, scenario === "invisivel" ? 404 : scenario === "visivel-fora" ? 403 : 409);
      assert.equal(error.reason, scenario === "invisivel" ? "user_not_found" : scenario === "visivel-fora" ? "target_not_manageable" : "user_inactive");
      return true;
    });
  assert.equal(writes, 0);
});
