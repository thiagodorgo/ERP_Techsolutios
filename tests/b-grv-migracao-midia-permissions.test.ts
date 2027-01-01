// B-GRV-MIGRACAO-MIDIA — a chave nova `legacy_import:media_upload` nasce só no tenant_admin (CA-01b) e o presigner
// fica na mesma faixa do client-s3 (CA-11).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  resolvePermissionsForRoles,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

const KEY = "legacy_import:media_upload";

function persistent(roleKeys: readonly string[], allowKeys: readonly string[]) {
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => roleKeys.map((key) => ({ role: { id: `role-${key}`, key } })) },
    { listPermissionsByRoleId: async (id: string) => (ROLE_PERMISSIONS[id.replace(/^role-/, "") as Role] ?? []).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async () => allowKeys.map((key) => ({
        effect: "allow" as const, starts_at: new Date("2026-01-01T00:00:00.000Z"), expires_at: null, revoked_at: null, permission: { key },
      })),
    },
    undefined,
    undefined,
    // A comparação integral usa alcance da organização; sem ele, a Frota fecha áreas sem pátio.
    async () => ({ organizationWide: true }),
  ).resolveForActor({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" });
}

test("efetivo de super_admin e platform_admin não tem legacy_import:media_upload", async () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(KEY), "a chave está no catálogo");
  assert.equal(DEFAULT_ADMIN_PERMISSIONS.includes(KEY as never), false, "a chave não entra no conjunto padrão de admin");

  const holders = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((role) => resolvePermissionsForRoles([role]).includes(KEY as never));
  assert.deepEqual(holders, ["tenant_admin"], "pelo catálogo, só tenant_admin tem a chave");

  for (const platformRole of ["super_admin", "platform_admin"] as const) {
    assert.equal(resolvePermissionsForRoles([platformRole]).includes(KEY as never), false, `${platformRole} pelo catálogo`);
    // papel misto: o efetivo é exatamente a união sem a chave (deepEqual do conjunto inteiro, não só o includes)
    const mixed = resolvePermissionsForRoles([platformRole, "tenant_admin"]);
    const expected = resolvePermissionsForRoles([platformRole, "tenant_admin"].filter((r) => r !== "tenant_admin") as Role[]);
    const union = [...new Set([...expected, ...resolvePermissionsForRoles(["tenant_admin"])])].filter((key) => key !== KEY);
    assert.equal(mixed.includes(KEY as never), false, `${platformRole}+tenant_admin pelo catálogo`);
    assert.deepEqual([...mixed].sort(), [...new Set([...mixed])].sort(), "sem duplicata");
    assert.deepEqual(new Set(mixed), new Set(union.filter((key) => mixed.includes(key as never))), "nada a mais");
    assert.deepEqual([...mixed].filter((key) => !union.includes(key)), [], `${platformRole}+tenant_admin: nenhuma chave fora da união sem a nova`);

    // pelo caminho persistente, com e sem grant allow da chave
    for (const roles of [[platformRole], [platformRole, "tenant_admin"]]) {
      for (const grants of [[], [KEY]]) {
        const resolved = await persistent(roles, grants);
        assert.equal(resolved.permissions.includes(KEY), false, `${roles.join("+")} grants=${grants.join(",")} persistente`);
      }
    }
  }

  // o efetivo inteiro do misto pelo persistente é o do catálogo (born-block nos dois pontos)
  for (const platformRole of ["super_admin", "platform_admin"] as const) {
    const viaPersistent = await persistent([platformRole, "tenant_admin"], []);
    assert.deepEqual([...viaPersistent.permissions].sort(), [...resolvePermissionsForRoles([platformRole, "tenant_admin"])].sort());
  }

  // controle positivo: tenant_admin tem; grant allow não leva a manager
  assert.equal((await persistent(["tenant_admin"], [])).permissions.includes(KEY), true);
  assert.equal(resolvePermissionsForRoles(["tenant_admin"]).includes(KEY as never), true);
});

test("presigner na mesma faixa do client-s3", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  const client = pkg.dependencies["@aws-sdk/client-s3"];
  const presigner = pkg.dependencies["@aws-sdk/s3-request-presigner"];
  assert.ok(client, "client-s3 declarado");
  assert.ok(presigner, "presigner declarado");
  assert.equal(presigner, client, "mesma faixa de versão");
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { version?: string }> };
  assert.equal(lock.packages["node_modules/@aws-sdk/s3-request-presigner"]?.version, lock.packages["node_modules/@aws-sdk/client-s3"]?.version, "lock na mesma versão");
});
