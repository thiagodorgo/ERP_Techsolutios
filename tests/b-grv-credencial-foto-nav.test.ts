import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { app } from "../src/app.js";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { AUTHORITY_CREDENTIAL_PERMISSIONS } from "../src/modules/authority/authority-credential.routes.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const PATH = "/cadastros/credenciais-autoridade";

test("GRV-CRED-02 item do menu do servidor exige gestão e a chave de tela; manager não recebe, tenant_admin recebe", () => {
  const item = NAVIGATION_REGISTRY.find((entry) => entry.id === "registry.authorityCredentials");
  assert.ok(item);
  assert.equal(item.path, PATH);
  assert.deepEqual(item.requiredPermissions, [AUTHORITY_CREDENTIAL_PERMISSIONS.manage]);
  assert.deepEqual(item.requiredScreenPermissions, ["screen:registry.authorityCredentials"]);
  assert.equal(ROLE_PERMISSIONS.manager.includes(AUTHORITY_CREDENTIAL_PERMISSIONS.manage), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes(AUTHORITY_CREDENTIAL_PERMISSIONS.manage), true);

  const menu = (role: keyof typeof ROLE_PERMISSIONS) => getMenuForCurrentUser({
    tenantId: "11111111-1111-1111-1111-111111111111",
    roles: [role],
    permissions: ROLE_PERMISSIONS[role],
    enabledModules: ["patios"],
  }).map((entry) => entry.path);
  assert.equal(menu("manager").includes(PATH), false);
  assert.equal(menu("tenant_admin").includes(PATH), true);
});

// EM-953-CHAVE-DE-TELA — a chave de tela não alarga acesso: quem tem papel legado junto passa a precisar
// da chave (o middleware exige tela classificada a perfil legacy_*); quem não tem
// authority_credentials:manage continua 403, com ou sem a chave.
async function callList(roles: string, permissions?: readonly string[]): Promise<{ status: number; reason?: string }> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/authority-credentials`, {
      headers: {
        "x-tenant-id": randomUUID(),
        "x-user-id": randomUUID(),
        "x-roles": roles,
        "x-screen-path": PATH,
        ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
      },
    });
    const body = (await response.json()) as { error?: { reason?: string } };
    return { status: response.status, reason: body.error?.reason };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

const LEGACY_ROLES = (Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>).filter((role) =>
  role.startsWith("legacy_"),
);

test("EM-953 CA-1 admin com papel legado junto lista credenciais (200) a partir da tela; sem a chave de tela, 403 screen_permission_required", async () => {
  assert.ok(LEGACY_ROLES.length > 0);
  for (const legacy of LEGACY_ROLES) {
    const allowed = await callList(`tenant_admin,${legacy}`);
    assert.equal(allowed.status, 200, `tenant_admin+${legacy}: ${allowed.reason}`);
  }
  const withoutScreen = await callList("tenant_admin,legacy_finance", [AUTHORITY_CREDENTIAL_PERMISSIONS.manage]);
  assert.equal(withoutScreen.status, 403);
  assert.equal(withoutScreen.reason, "screen_permission_required");
});

test("EM-953 CA-2 papel legado sem authority_credentials:manage segue 403, mesmo pedindo a permissão e a chave de tela", async () => {
  for (const legacy of LEGACY_ROLES) {
    assert.equal(ROLE_PERMISSIONS[legacy].includes(AUTHORITY_CREDENTIAL_PERMISSIONS.manage), false, legacy);
    const plain = await callList(legacy);
    assert.equal(plain.status, 403, legacy);
    assert.equal(plain.reason, "permission_required", legacy);
    const asking = await callList(legacy, [AUTHORITY_CREDENTIAL_PERMISSIONS.manage, "screen:registry.authorityCredentials"]);
    assert.equal(asking.status, 403, legacy);
    assert.equal(asking.reason, "permission_required", legacy);
  }
});
