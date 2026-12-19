// B-PERM-LEILAO-ENVIO-ADMIN — camada SEM banco: catálogo (CA-6) e resolvedor persistente (T-R2-UNIT, T-R2-ORDEM).
// Decisão do dono 18 (`auction:send_lot`: "admin e gestor e quem mais tiver acesso"), confirmada em 19/12, com as
// respostas Q-LEILAO-1 (gestor envia: manager e os gestores do legado), Q-LEILAO-2 (plataforma NÃO envia; quem
// acumula papel da organização envia por ele), Q-LEILAO-3 (sem alçada) e Q-LEILAO-4 (o Supervisor de pátio envia).
// Os casos exercitam o PRODUTO: `ROLE_PERMISSIONS` real e o `PersistentAuthorizationService` real com repositórios em
// memória alimentados pelo catálogo — nenhum valor esperado sai de constante do teste além da regra do dono.
import assert from "node:assert/strict";
import test from "node:test";

import * as catalog from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

const KEY = "auction:send_lot";
// Os 5 papéis que recebem a chave POR PAPEL (decisão 18 + R1 + R3). Plataforma nunca.
const AUTHORIZED_ROLES = [
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "legacy_yard_supervisor",
  "manager",
  "tenant_admin",
] as const;

const rolePermissions = (role: string): readonly string[] =>
  ((catalog.ROLE_PERMISSIONS as Record<string, readonly string[]>)[role] ?? []) as readonly string[];

test("B-PERM-LEILAO CA-6: a chave está, por papel, EXATAMENTE nos 5 papéis autorizados (conjunto gerado de DEFAULT_ROLES)", () => {
  const holders = (catalog.DEFAULT_ROLES as readonly string[]).filter((role) => rolePermissions(role).includes(KEY)).sort();
  assert.deepEqual(holders, [...AUTHORIZED_ROLES].sort());
  for (const role of ["super_admin", "platform_admin"]) {
    assert.equal(rolePermissions(role).includes(KEY), false, `${role} não recebe ${KEY} por papel (Q-LEILAO-2)`);
  }
});

test("B-PERM-LEILAO CA-6: em cada papel autorizado a chave vem logo após auction:reclaim (inserção ancorada)", () => {
  for (const role of AUTHORIZED_ROLES) {
    const list = rolePermissions(role);
    const anchor = list.indexOf("auction:reclaim");
    assert.notEqual(anchor, -1, `${role} tem auction:reclaim`);
    assert.equal(list[anchor + 1], KEY, `${role}: ${KEY} logo após auction:reclaim`);
    assert.equal(list.filter((key) => key === KEY).length, 1, `${role}: ${KEY} uma vez só`);
  }
});

test("B-PERM-LEILAO CA-6: a exclusão de DEFAULT_ADMIN_PERMISSIONS continua (a plataforma não deriva a chave)", () => {
  assert.equal((catalog.DEFAULT_ADMIN_PERMISSIONS as readonly string[]).includes(KEY), false);
  assert.equal((catalog.PERMISSION_CATALOG as readonly string[]).includes(KEY), true, "a chave segue no catálogo");
});

type Grant = { readonly key: string; readonly effect: "allow" | "deny" };

// Resolvedor REAL com repositórios em memória: cada papel traz as permissões que o catálogo declara para ele;
// `extraRolePermissions` simula linha de role_permissions gravada à mão (divergência no banco).
async function resolve(
  roles: readonly string[],
  grants: readonly Grant[] = [],
  extraRolePermissions: Readonly<Record<string, readonly string[]>> = {},
): Promise<readonly string[]> {
  const past = new Date(Date.now() - 60_000);
  const service = new PersistentAuthorizationService(
    {
      async listByUserForTenant() {
        return roles.map((key) => ({ role: { id: `role-${key}`, key } })) as never;
      },
    },
    {
      async listPermissionsByRoleId(roleId: string) {
        const key = roleId.replace(/^role-/, "");
        return [...rolePermissions(key), ...(extraRolePermissions[key] ?? [])].map((permission) => ({ permission: { key: permission } })) as never;
      },
    },
    { async findStatusForTenant() { return { status: "active" }; } },
    {
      async listByUserForTenant() {
        return grants.map((grant) => ({
          effect: grant.effect,
          starts_at: past,
          expires_at: null,
          revoked_at: null,
          permission: { key: grant.key },
        })) as never;
      },
    },
  );
  const result = await service.resolveForActor({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" });
  return result.permissions;
}

const ALLOW: Grant = { key: KEY, effect: "allow" };
const DENY: Grant = { key: KEY, effect: "deny" };

test("B-PERM-LEILAO T-R2-UNIT (a): super_admin + allow individual → SEM a chave", async () => {
  assert.equal((await resolve(["super_admin"], [ALLOW])).includes(KEY), false);
});

test("B-PERM-LEILAO T-R2-UNIT (b): platform_admin + allow individual → SEM a chave", async () => {
  assert.equal((await resolve(["platform_admin"], [ALLOW])).includes(KEY), false);
});

test("B-PERM-LEILAO T-R2-UNIT (c): super_admin + tenant_admin (papel da organização com a chave) → COM a chave", async () => {
  assert.equal((await resolve(["super_admin", "tenant_admin"])).includes(KEY), true);
});

test("B-PERM-LEILAO T-R2-UNIT (d): operator + allow individual (sem papel de plataforma) → COM a chave", async () => {
  const permissions = await resolve(["operator"], [ALLOW]);
  assert.equal(permissions.includes(KEY), true);
  assert.equal((await resolve(["operator"])).includes(KEY), false, "o operador sem concessão não tem a chave");
});

test("B-PERM-LEILAO T-R2-UNIT (e): super_admin + tenant_admin + deny individual → SEM a chave (o deny vence)", async () => {
  assert.equal((await resolve(["super_admin", "tenant_admin"], [DENY])).includes(KEY), false);
});

test("B-PERM-LEILAO T-R2-UNIT (f): manager sem concessão → COM a chave", async () => {
  assert.equal((await resolve(["manager"])).includes(KEY), true);
});

test("B-PERM-LEILAO T-R2-UNIT (g): super_admin com linha de role_permissions da chave no próprio papel → SEM a chave", async () => {
  assert.equal((await resolve(["super_admin"], [], { super_admin: [KEY] })).includes(KEY), false);
  assert.equal((await resolve(["platform_admin"], [ALLOW], { platform_admin: [KEY] })).includes(KEY), false);
});

test("B-PERM-LEILAO T-R2-ORDEM: o fechamento é LOCAL deste bloco (exportados do catálogo), independente da PERM-NOVA", async () => {
  const exported = catalog as unknown as {
    ORG_ROLE_SOURCE_ONLY_PERMISSIONS?: ReadonlySet<string>;
    orgRoleSourceOnlyViolations?: (effective: readonly string[], roles: readonly string[], source: ReadonlySet<string>) => string[];
  };
  assert.ok(exported.ORG_ROLE_SOURCE_ONLY_PERMISSIONS instanceof Set, "ORG_ROLE_SOURCE_ONLY_PERMISSIONS exportado");
  assert.equal(exported.ORG_ROLE_SOURCE_ONLY_PERMISSIONS.has(KEY), true);
  assert.equal(typeof exported.orgRoleSourceOnlyViolations, "function");
  assert.deepEqual(exported.orgRoleSourceOnlyViolations!([KEY, "auction:manage"], ["super_admin"], new Set()), [KEY]);
  assert.deepEqual(exported.orgRoleSourceOnlyViolations!([KEY], ["super_admin", "tenant_admin"], new Set([KEY])), []);
  assert.deepEqual(exported.orgRoleSourceOnlyViolations!([KEY], ["operator"], new Set()), [], "sem papel de plataforma: não filtra");
  // Se a E6 da PERM-NOVA estiver no head (ADMIN_EXPLICIT_GRANTS exportado), os casos (a) e (b) dão o mesmo resultado.
  if ("ADMIN_EXPLICIT_GRANTS" in (catalog as object)) {
    assert.equal((await resolve(["super_admin"], [ALLOW])).includes(KEY), false);
    assert.equal((await resolve(["platform_admin"], [ALLOW])).includes(KEY), false);
  }
});
