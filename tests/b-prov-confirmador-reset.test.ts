import assert from "node:assert/strict";
import test from "node:test";
import { IdentityLinkService } from "../src/modules/auth/services/identity-link.service.js";

const check = Reflect.get(IdentityLinkService, "assertTargetIsNotGroupManager");
test("P-10: reset administrativo recusa designado vivo mesmo sem grupo", async () => {
  let observed: unknown;
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    providerChangeConfirmer: { findFirst: async (input: unknown) => { observed = input; return { id: "designation" }; } },
  };
  await assert.rejects(() => check(tx, { tenantId: "org", userId: "admin", roles: ["tenant_admin"] }, "target", Date.now() + 10000),
    { message: "group_manager_reset_forbidden" });
  assert.deepEqual(observed, { where: { tenant_id: "org", user_id: "target", revoked_at: null }, select: { id: true } });
});
test("P-10: designação revogada não protege um usuário comum e a plataforma mantém seu fluxo", async () => {
  let reads = 0;
  const tx = {
    $executeRaw: async () => 0, $queryRaw: async () => [],
    providerChangeConfirmer: { findFirst: async () => { reads++; return null; } },
  };
  await check(tx, { tenantId: "org", userId: "admin", roles: ["tenant_admin"] }, "target", Date.now() + 10000);
  assert.equal(reads, 1);
  await check(tx, { tenantId: "platform", userId: "admin", roles: ["super_admin"] }, "target", Date.now() + 10000);
  assert.equal(reads, 1);
});
