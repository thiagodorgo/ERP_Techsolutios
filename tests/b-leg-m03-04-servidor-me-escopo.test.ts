import assert from "node:assert/strict";
import test from "node:test";

import { meAccessScopeField, resolveAccessScopeActor } from "../src/modules/auth/routes/me.routes.js";

test("me devolve accessScope.organizationWide do resolvedor", async () => {
  assert.deepEqual(meAccessScopeField(await resolveAccessScopeActor(async () => ({ organizationWide: true }), "tenant", "user")), {
    accessScope: { organizationWide: true },
  });
  assert.deepEqual(meAccessScopeField(await resolveAccessScopeActor(async () => ({ organizationWide: false }), "tenant", "user")), {
    accessScope: { organizationWide: false },
  });
});

test("me devolve accessScope null quando o escopo falha", async () => {
  assert.deepEqual(meAccessScopeField(await resolveAccessScopeActor(undefined, "tenant", "user")), { accessScope: null });
  assert.deepEqual(meAccessScopeField(await resolveAccessScopeActor(async () => { throw new Error("offline"); }, "tenant", "user")), { accessScope: null });
});
