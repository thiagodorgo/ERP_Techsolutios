import assert from "node:assert/strict";
import test from "node:test";
import { isPayoutPlatformIdentity } from "../src/modules/payouts/payout-platform-identity.js";

test("portão tenant recusa qualquer identidade de plataforma", () => {
  assert.equal(isPayoutPlatformIdentity(["tenant_admin", "platform_admin"]), true);
  assert.equal(isPayoutPlatformIdentity(["super_admin"]), true);
  assert.equal(isPayoutPlatformIdentity(["tenant_admin", "finance"]), false);
});

test("T-16: portão recusa identidades de plataforma mesmo com permissões", async () => {
  const { rejectPlatformIdentities } = await import("../src/modules/payouts/payout-platform-identity.js");
  for (const role of ["super_admin", "platform_admin"]) {
    for (const method of ["GET", "POST"]) {
      let status = 0;
      let body: unknown;
      let nextCalled = false;
      const request = { method, tenantContext: { tenantId: "t", roles: [role], permissions: ["payouts:read", "payouts:manage_rules"] } };
      const response = { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } };
      rejectPlatformIdentities(request as never, response as never, () => { nextCalled = true; });
      assert.equal(status, 403, `${role} ${method}`);
      assert.deepEqual(body, { error: { code: "FORBIDDEN", reason: "platform_identity_forbidden" } });
      assert.equal(nextCalled, false);
    }
  }
});

test("T-16: portão deixa tenant e contexto ausente para o RBAC", async () => {
  const { rejectPlatformIdentities } = await import("../src/modules/payouts/payout-platform-identity.js");
  for (const tenantContext of [undefined, { tenantId: "t", roles: ["tenant_admin", "finance"], permissions: [] }]) {
    let nextCalled = false;
    rejectPlatformIdentities({ tenantContext } as never, {} as never, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  }
});

test("T-16: identidade de plataforma do token não desaparece com contexto persistido tenant", async () => {
  const { rejectPlatformIdentities } = await import("../src/modules/payouts/payout-platform-identity.js");
  let status = 0;
  let nextCalled = false;
  const response = { status(code: number) { status = code; return this; }, json() { return this; } };
  const request = { actor: { roles: ["platform_admin"] }, tenantContext: { roles: ["tenant_admin"] } };
  rejectPlatformIdentities(request as never, response as never, () => { nextCalled = true; });
  assert.equal(status, 403);
  assert.equal(nextCalled, false);
});
