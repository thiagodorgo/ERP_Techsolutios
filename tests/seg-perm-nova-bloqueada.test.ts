import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { ADMIN_INHERITANCE_BASELINE } from "../src/modules/core-saas/permissions/admin-inheritance.baseline.js";
import {
  ADMIN_BASELINE,
  ADMIN_EXPLICIT_GRANTS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  deriveAdminPermissions,
  isAdminPermissionAllowedForRole,
  isNominallyApproved,
  type AdminRole,
} from "../src/modules/core-saas/permissions/catalog.js";
import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";

const ADMINS = ["super_admin", "platform_admin", "tenant_admin"] as const;
const E7_KEYS = [
  "impound:read_other_destinations",
  "impound:read_judicial_removals",
  "screen:patios.otherDestinations",
  "screen:patios.judicialRemovals",
  "impound:read_dashboard",
  "screen:reports.processMovements",
  "screen:reports.removals",
  "users:grant_organization_view",
] as const;
const PROBE = "zz_probe:segperm";

test("T-BL-1: marco fixo contém 406 chaves na ordem do catálogo original", () => {
  assert.equal(ADMIN_INHERITANCE_BASELINE.length, 406);
  assert.equal(new Set(ADMIN_INHERITANCE_BASELINE).size, 406);
  assert.equal(
    createHash("sha256").update(JSON.stringify(ADMIN_INHERITANCE_BASELINE)).digest("hex"),
    "073bc12d712d71df27532ff2c200fed33bcf36e96be9b1939fc2ae5d48e0dede",
  );
  assert.equal(ADMIN_BASELINE.size, 406);
});

test("T-NOVA-1: toda chave pós-marco exige aprovação nominal do papel", () => {
  const post = PERMISSION_CATALOG.filter((permission) => !ADMIN_BASELINE.has(permission));
  assert.ok(post.length > 0, "o controle não pode ser vazio");
  for (const permission of post) {
    for (const role of ADMINS) {
      assert.equal(
        ROLE_PERMISSIONS[role].includes(permission),
        isNominallyApproved(role, permission),
        `${role}: ${permission}`,
      );
    }
  }
  assert.ok(post.includes("financial_entries:reverse"));
});

test("T-NOVA-3: aprovação é somente do papel nominal e não ativa chave futura", () => {
  assert.equal(ADMIN_EXPLICIT_GRANTS.length, 13);
  for (const grant of ADMIN_EXPLICIT_GRANTS) {
    assert.deepEqual(grant.roles, ["tenant_admin"], grant.permission);
    assert.match(grant.decisionRef, /^decisoes-dono\.md:(1186|1206|1216)$/);
    for (const role of ADMINS) {
      const derived = deriveAdminPermissions(role, [grant.permission]);
      assert.equal(derived.includes(grant.permission), role === "tenant_admin", `${role}: ${grant.permission}`);
    }
    if (!PERMISSION_CATALOG.includes(grant.permission as never)) {
      for (const role of ADMINS) assert.equal(ROLE_PERMISSIONS[role].includes(grant.permission as never), false);
    }
  }
  assert.equal(deriveAdminPermissions("tenant_admin", ["platform:zz_probe"]).length, 0);
});

let actor: { role: AdminRole | "finance"; permissions: string[] } = { role: "super_admin", permissions: [] };
let handlerCalls = 0;
const app = express();
app.use(express.json());
app.use((request, _response, next) => {
  request.tenantContext = {
    tenantId: "segperm-test",
    userId: "segperm-actor",
    roles: [actor.role],
    permissions: actor.permissions,
    explicitPermissions: false,
  } as never;
  next();
});
app.post("/api/v1/segperm-probe", (request, response, next) => {
  void requirePermission(request.body.permission as never)(request, response, next);
}, (_request, response) => {
  handlerCalls += 1;
  response.status(200).json({ ok: true });
});
const server = app.listen(0, "127.0.0.1");
let baseUrl = "";
test.before(async () => {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function gate(role: AdminRole | "finance", permission: string, catalog: readonly string[]): Promise<number> {
  assert.ok(catalog.includes(permission), `controle de 403 vácuo: ${permission} deve ser válida`);
  actor = { role, permissions: role === "finance"
    ? [...ROLE_PERMISSIONS.finance]
    : deriveAdminPermissions(role, catalog) };
  const before = handlerCalls;
  const response = await fetch(`${baseUrl}/api/v1/segperm-probe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ permission }),
  });
  assert.equal(handlerCalls - before, response.status === 200 ? 1 : 0, `${role}: handler ${permission}`);
  return response.status;
}

test("T-NOVA-2: sonda válida fora do marco recebe 403 nos três administradores", async () => {
  const catalog = [...PERMISSION_CATALOG, PROBE];
  assert.equal(ADMIN_BASELINE.has(PROBE), false);
  assert.equal(ADMIN_EXPLICIT_GRANTS.some((grant) => grant.permission === PROBE), false);
  for (const role of ADMINS) assert.equal(await gate(role, PROBE, catalog), 403, role);
});

test("T-403-ALL: cada chave real pós-marco passa pelo gate por papel", async () => {
  for (const permission of PERMISSION_CATALOG.filter((key) => !ADMIN_BASELINE.has(key))) {
    for (const role of ADMINS) {
      const expected = isAdminPermissionAllowedForRole(role, permission) ? 200 : 403;
      assert.equal(await gate(role, permission, PERMISSION_CATALOG), expected, `${role}: ${permission}`);
    }
  }
});

for (const [index, permission] of E7_KEYS.entries()) {
  test(`T-E7-${String(index + 1).padStart(2, "0")}: ${permission} dá 403/403/200 por decisão nominal`, async () => {
    const catalog = [...PERMISSION_CATALOG, permission];
    assert.equal(await gate("super_admin", permission, catalog), 403);
    assert.equal(await gate("platform_admin", permission, catalog), 403);
    assert.equal(await gate("tenant_admin", permission, catalog), 200);
  });
}

test("T-403-REV: estorno fica bloqueado para administradores de plataforma", () => {
  for (const role of ["super_admin", "platform_admin"] as const) {
    assert.equal(
      ROLE_PERMISSIONS[role].includes("financial_entries:reverse" as never),
      false,
      `${role} ainda herdou financial_entries:reverse`,
    );
  }
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("financial_entries:reverse" as never), true);
  assert.equal(ROLE_PERMISSIONS.finance.includes("financial_entries:reverse" as never), true);
});
