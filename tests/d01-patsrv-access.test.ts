import assert from "node:assert/strict";
import test from "node:test";
import { resolveMobileYardAccess } from "../src/modules/mobile/mobile-yard-access.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { buildMobileAccess } from "../src/modules/mobile/mobile-access.js";

const actor = {
  tenantId: "organization-a", userId: "operator-a",
  permissions: ["impound:read", "impound:receive"],
};
const scope = resolveUserAccessScope([{ type: "YARD", resourceId: "yard-a" }]);
const rows = [
  { id: "yard-a", name: "Pátio A", tenantId: actor.tenantId },
  { id: "yard-b", name: "Pátio B", tenantId: actor.tenantId },
  { id: "yard-other", name: "Outro", tenantId: "organization-b" },
];
const read = async () => ({ scope, yards: rows });

test("T-1: canal do operador só publica id e nome do pátio concedido", async () => {
  assert.deepEqual(await resolveMobileYardAccess(actor, ["patios"], read), {
    enabled: true, reason: null, yards: [{ id: "yard-a", name: "Pátio A" }],
  });
});

test("T-2: cada permissão é necessária; sem ela nenhum pátio é lido", async () => {
  for (const permission of actor.permissions) {
    let reads = 0;
    const result = await resolveMobileYardAccess({
      ...actor, permissions: actor.permissions.filter((key) => key !== permission),
    }, ["patios"], async () => { reads++; return { scope, yards: rows }; });
    assert.deepEqual(result, { enabled: false, reason: "profile_without_yard_operation", yards: [] });
    assert.equal(reads, 0);
  }
});

test("T-3: ausência de módulo ou de alcance mantém o canal fechado", async () => {
  let reads = 0;
  assert.deepEqual(await resolveMobileYardAccess(actor, [], async () => {
    reads++; return { scope, yards: rows };
  }), { enabled: false, reason: "module_not_enabled", yards: [] });
  assert.equal(reads, 0);
  assert.deepEqual(await resolveMobileYardAccess(actor, ["patios"], async () => ({
    scope: resolveUserAccessScope([]), yards: rows,
  })), { enabled: false, reason: "yard_not_linked", yards: [] });
});

test("T-4: alcance organizacional continua limitado à organização autenticada", async () => {
  const result = await resolveMobileYardAccess(actor, ["patios"], async () => ({
    scope: resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]), yards: rows,
  }));
  assert.deepEqual(result.yards, rows.slice(0, 2).map(({ id, name }) => ({ id, name })));
});

test("T-5: nova leitura reflete retirada do pátio, sem cache de concessões", async () => {
  let currentScope = scope;
  const reader = async () => ({ scope: currentScope, yards: rows });
  assert.equal((await resolveMobileYardAccess(actor, ["patios"], reader)).enabled, true);
  currentScope = resolveUserAccessScope([]);
  assert.equal((await resolveMobileYardAccess(actor, ["patios"], reader)).enabled, false);
});

test("T-6: pátio abre o app sem conceder canal de guincho", async () => {
  const yard = await resolveMobileYardAccess(actor, ["patios"], read);
  const access = buildMobileAccess(actor.permissions, null, { roles: [], adminEntry: false }, yard);
  assert.deepEqual(access.yard, yard);
  assert.deepEqual(access.channel.mobile_app, { allowed: true, reason: null });
  assert.equal(access.channel.tow_app.allowed, false);
  assert.equal(access.tow, null);
  assert.deepEqual(access.screens, []);
});

test("T-7: guincheiro mantém canal e telas quando não tem operação de pátio", () => {
  const access = buildMobileAccess(["mobile:tow:access", "screen:mobile.workOrders"], null, {
    roles: ["field_technician"], adminEntry: false,
  });
  assert.equal(access.channel.mobile_app.allowed, true);
  assert.equal(access.channel.tow_app.allowed, true);
  assert.equal(access.home, "mobile.workOrders");
  assert.deepEqual(access.screens, ["mobile.workOrders"]);
  assert.equal(access.yard.enabled, false);
});

test("T-8: dados antigos do pátio não abrem canal após retirada da permissão", () => {
  const access = buildMobileAccess([], null, { roles: [], adminEntry: false }, {
    enabled: true, reason: null, yards: [{ id: "yard-a", name: "Pátio A" }],
  });
  assert.equal(access.channel.mobile_app.allowed, false);
  assert.deepEqual(access.yard, { enabled: false, reason: "profile_without_yard_operation", yards: [] });
});
