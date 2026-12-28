import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PLATFORM_ROLES, RoleNotAssignableError } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

// -----------------------------------------------------------------------------------------------
// B-GRAVE-HIERARQUIA-ACESSO, Fatia B1 — só administrador da organização ou plataforma atribui o
// perfil `tenant_admin`, em criação e edição. TB-01..TB-09 exercitam o caminho MEMÓRIA e as
// funções puras da decisão; TB-10..TB-14 (suíte -db) exercitam a rota real sobre o Postgres.
// -----------------------------------------------------------------------------------------------

function ator(tenantId: string, userId: string, roles: string[]): AuthenticatedActor {
  return {
    tenantId,
    userId,
    roles: roles as AuthenticatedActor["roles"],
    permissions: ["users.manage"] as AuthenticatedActor["permissions"],
    explicitPermissions: true,
  };
}

function isRoleNotAssignable(error: unknown): boolean {
  const candidate = error as { statusCode?: unknown; reason?: unknown };
  return candidate.statusCode === 403 && candidate.reason === "role_not_assignable";
}

test("TB-01 funcoes puras", async () => {
  const { actorAssignsTenantAdmin, assertTenantAdminAssignmentAllowed } = await import(
    "../src/modules/core-saas/services/tenant-admin-guard.js"
  );

  assert.equal(actorAssignsTenantAdmin(["tenant_admin"]), true);
  assert.equal(actorAssignsTenantAdmin(["finance", "tenant_admin"]), true);
  for (const role of PLATFORM_ROLES) {
    assert.equal(actorAssignsTenantAdmin([role]), true, `plataforma ${role} atribui`);
  }
  assert.equal(actorAssignsTenantAdmin(["manager"]), false);
  assert.equal(actorAssignsTenantAdmin(["legacy_unit_manager"]), false);
  assert.equal(actorAssignsTenantAdmin([]), false);
  assert.equal(actorAssignsTenantAdmin(["TENANT_ADMIN"]), false);

  assert.doesNotThrow(() =>
    assertTenantAdminAssignmentAllowed({ actorRoles: undefined, currentRoles: [], nextRoles: ["tenant_admin"] }),
  );
  assert.doesNotThrow(() =>
    assertTenantAdminAssignmentAllowed({ actorRoles: ["tenant_admin"], currentRoles: [], nextRoles: ["tenant_admin"] }),
  );
  assert.doesNotThrow(() =>
    assertTenantAdminAssignmentAllowed({ actorRoles: ["super_admin"], currentRoles: [], nextRoles: ["tenant_admin"] }),
  );
  assert.doesNotThrow(() =>
    assertTenantAdminAssignmentAllowed({ actorRoles: ["finance"], currentRoles: [], nextRoles: ["finance"] }),
  );
  assert.doesNotThrow(() =>
    assertTenantAdminAssignmentAllowed({ actorRoles: ["finance"], currentRoles: [], nextRoles: undefined }),
  );
  assert.doesNotThrow(() =>
    assertTenantAdminAssignmentAllowed({ actorRoles: ["finance"], currentRoles: ["tenant_admin"], nextRoles: ["tenant_admin"] }),
  );

  assert.throws(
    () => assertTenantAdminAssignmentAllowed({ actorRoles: ["finance"], currentRoles: [], nextRoles: ["tenant_admin"] }),
    (error: unknown) => error instanceof RoleNotAssignableError && error.reason === "role_not_assignable",
  );
  assert.throws(
    () => assertTenantAdminAssignmentAllowed({ actorRoles: ["legacy_unit_manager"], currentRoles: [], nextRoles: ["tenant_admin"] }),
    RoleNotAssignableError,
  );
  assert.throws(
    () => assertTenantAdminAssignmentAllowed({ actorRoles: ["finance"], currentRoles: ["manager"], nextRoles: ["manager", "tenant_admin"] }),
    RoleNotAssignableError,
  );
});

test("TB-02 autopromocao memoria", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org autopromoção memória" });
  const financier = service.createUser({
    tenantId: tenant.id,
    name: "Financeiro",
    email: "financeiro@example.com",
    roles: ["finance"],
  });

  assert.throws(
    () =>
      service.updateUser(
        { userId: financier.id, tenantId: tenant.id, roles: ["finance", "tenant_admin"] },
        ator(tenant.id, financier.id, ["finance"]),
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );

  assert.deepEqual(service.getUserForTenant(financier.id, tenant.id).roles, ["finance"]);
});

test("TB-03 outro usuario e criacao memoria", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org outro e criação memória" });
  const financier = service.createUser({
    tenantId: tenant.id,
    name: "Financeiro",
    email: "financeiro@example.com",
    roles: ["finance"],
  });
  const victim = service.createUser({
    tenantId: tenant.id,
    name: "Operador",
    email: "operador@example.com",
    roles: ["operator"],
  });
  const act = ator(tenant.id, financier.id, ["finance"]);
  const usersBefore = service.listUsersForTenant(tenant.id).length;

  assert.throws(
    () =>
      service.updateUser(
        { userId: victim.id, tenantId: tenant.id, roles: ["operator", "tenant_admin"] },
        act,
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );
  assert.deepEqual(service.getUserForTenant(victim.id, tenant.id).roles, ["operator"]);

  assert.throws(
    () =>
      service.createUser(
        { tenantId: tenant.id, name: "Escalador", email: "escalador@example.com", roles: ["tenant_admin"] },
        act,
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );

  assert.equal(service.listUsersForTenant(tenant.id).length, usersBefore, "nenhum usuário novo");
});

test("TB-04 gestor de unidade memoria", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org gestor de unidade memória" });
  const gestor = service.createUser({
    tenantId: tenant.id,
    name: "Gestor de unidade",
    email: "gestor@example.com",
    roles: ["legacy_unit_manager"],
  });
  const victim = service.createUser({
    tenantId: tenant.id,
    name: "Financeiro",
    email: "financeiro@example.com",
    roles: ["finance"],
  });
  const act = ator(tenant.id, gestor.id, ["legacy_unit_manager"]);
  const usersBefore = service.listUsersForTenant(tenant.id).length;

  assert.throws(
    () =>
      service.updateUser(
        { userId: gestor.id, tenantId: tenant.id, roles: ["legacy_unit_manager", "tenant_admin"] },
        act,
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );
  assert.throws(
    () =>
      service.updateUser(
        { userId: victim.id, tenantId: tenant.id, roles: ["finance", "tenant_admin"] },
        act,
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );
  assert.throws(
    () =>
      service.createUser(
        { tenantId: tenant.id, name: "Novo admin", email: "novo@example.com", roles: ["tenant_admin"] },
        act,
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );

  assert.deepEqual(service.getUserForTenant(gestor.id, tenant.id).roles, ["legacy_unit_manager"]);
  assert.deepEqual(service.getUserForTenant(victim.id, tenant.id).roles, ["finance"]);
  assert.equal(service.listUsersForTenant(tenant.id).length, usersBefore);
});

test("TB-05 administrador e plataforma atribuem", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org admin e plataforma memória" });

  const admin = service.createUser({
    tenantId: tenant.id,
    name: "Admin",
    email: "admin@example.com",
    roles: ["tenant_admin"],
  });
  const createdByAdmin = service.createUser(
    { tenantId: tenant.id, name: "Subadmin", email: "subadmin@example.com", roles: ["tenant_admin"] },
    ator(tenant.id, admin.id, ["tenant_admin"]),
  );
  assert.deepEqual(createdByAdmin.roles, ["tenant_admin"]);

  const promoted = service.createUser({
    tenantId: tenant.id,
    name: "Gestor",
    email: "gestor@example.com",
    roles: ["manager"],
  });
  const updatedByAdmin = service.updateUser(
    { userId: promoted.id, tenantId: tenant.id, roles: ["manager", "tenant_admin"] },
    ator(tenant.id, admin.id, ["tenant_admin"]),
  );
  assert.deepEqual(updatedByAdmin.roles, ["manager", "tenant_admin"]);

  for (const platformRole of PLATFORM_ROLES) {
    const byPlatform = service.createUser(
      { tenantId: tenant.id, name: `Plat ${platformRole}`, email: `${platformRole}@example.com`, roles: ["tenant_admin"] },
      ator(tenant.id, `plataforma-${platformRole}`, [platformRole]),
    );
    assert.deepEqual(byPlatform.roles, ["tenant_admin"], `plataforma ${platformRole} atribui`);
  }
});

test("TB-06 manter nao e atribuir", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org manter memória" });
  const admin = service.createUser({
    tenantId: tenant.id,
    name: "Admin",
    email: "admin@example.com",
    roles: ["tenant_admin"],
  });
  const financier = service.createUser({
    tenantId: tenant.id,
    name: "Financeiro",
    email: "financeiro@example.com",
    roles: ["finance"],
  });

  const pedido = { userId: admin.id, tenantId: tenant.id, name: "Admin Renomeado", roles: ["tenant_admin" as const] };

  // B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2): quem está abaixo não renomeia o administrador.
  assert.throws(
    () => service.updateUser(pedido, ator(tenant.id, financier.id, ["finance"])),
    (error: unknown) => (error as { reason?: string }).reason === "target_not_manageable",
  );
  assert.deepEqual(service.getUserForTenant(admin.id, tenant.id), admin, "nada muda");

  const updated = service.updateUser(pedido, ator(tenant.id, admin.id, ["tenant_admin"]));

  assert.equal(updated.name, "Admin Renomeado");
  assert.deepEqual(updated.roles, ["tenant_admin"]);
});

test("TB-07 chave com espaco e maiuscula", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org chave com espaço memória" });
  const financier = service.createUser({
    tenantId: tenant.id,
    name: "Financeiro",
    email: "financeiro@example.com",
    roles: ["finance"],
  });

  assert.throws(
    () =>
      service.updateUser(
        { userId: financier.id, tenantId: tenant.id, roles: ["finance", " TENANT_ADMIN "] },
        ator(tenant.id, financier.id, ["finance"]),
      ),
    (error: unknown) => isRoleNotAssignable(error),
  );

  assert.deepEqual(service.getUserForTenant(financier.id, tenant.id).roles, ["finance"]);
});

test("TB-08 fluxo interno sem ator", () => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Org fluxo interno memória" });

  const user = service.createUser({
    tenantId: tenant.id,
    name: "Admin de plataforma",
    email: "plataforma@example.com",
    roles: ["tenant_admin"],
  });

  assert.deepEqual(user.roles, ["tenant_admin"]);
});

test("TB-09 censo de chamadores", () => {
  const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
  const relative = (entry: string) => entry.replaceAll("\\", "/");
  const excluded = (entry: string) =>
    entry.startsWith("src/modules/core-saas/services/") ||
    entry.startsWith("src/modules/core-saas/store/");

  const offenders: string[] = [];
  let platformNoActor = 0;

  for (const entry of readdirSync(srcDir, { recursive: true, encoding: "utf8" })) {
    const rel = `src/${relative(entry)}`;
    if (!rel.endsWith(".ts")) continue;
    if (excluded(rel)) continue;

    const source = readFileSync(join(srcDir, entry), "utf8");
    const calls: Array<{ kind: "createUser" | "updateUser" | "assignRoleToUser"; block: string }> = [
      ...argumentBlocks(source, /\.createUser\s*\(/).map((block) => ({ kind: "createUser" as const, block })),
      ...argumentBlocks(source, /\.updateUser\s*\(/).map((block) => ({ kind: "updateUser" as const, block })),
      ...argumentBlocks(source, /assignRoleToUser\s*\(/).map((block) => ({ kind: "assignRoleToUser" as const, block })),
    ];

    for (const call of calls) {
      const args = splitTopLevel(call.block);
      if (call.kind === "assignRoleToUser") {
        offenders.push(`${rel}: assignRoleToUser fora do store`);
        continue;
      }
      if (args.length >= 2) continue;
      if (
        rel === "src/modules/platform/platform-organizations.service.ts" &&
        /roles:\s*\["tenant_admin"\]/.test(call.block)
      ) {
        platformNoActor += 1;
        continue;
      }
      offenders.push(`${rel}: ${call.kind} sem ator`);
    }
  }

  assert.equal(platformNoActor, 2, "exatamente os dois chamadores de plataforma sem ator");
  assert.deepEqual(
    offenders,
    [],
    "chamador de createUser/updateUser fora do módulo sem ator além da plataforma, e assignRoleToUser fora do store",
  );

  const adapterSource = readFileSync(
    new URL("../src/modules/core-saas/services/memory-core-saas.adapter.ts", import.meta.url),
    "utf8",
  );
  const createUserBody = adapterSource.slice(
    adapterSource.indexOf("async createUser("),
    adapterSource.indexOf("async updateUser("),
  );
  const adapterCreateCalls = argumentBlocks(createUserBody, /\.registry\.createUser\s*\(/);
  assert.deepEqual(adapterCreateCalls, ["input, actor", "input, actor"], "as duas ramificações repassam o ator ao registry");
  assert.equal(countOccurrences(adapterSource, "return this.registry.updateUser(input, actor);"), 1);

  const prismaServiceSource = readFileSync(
    new URL("../src/modules/core-saas/services/prisma-core-saas.service.ts", import.meta.url),
    "utf8",
  );
  const marker = "this.store.updateUser({";
  const markerIndex = prismaServiceSource.indexOf(marker);
  assert.ok(markerIndex >= 0, "repasse Prisma→store existe");
  const afterMarker = prismaServiceSource.slice(markerIndex);
  const closeIndex = afterMarker.indexOf("})");
  assert.ok(closeIndex >= 0, "fechamento do objeto do repasse Prisma→store");
  const block = afterMarker.slice(0, closeIndex + 2);
  assert.ok(block.includes("actorRoles: actor?.roles,"), "repasse Prisma→store carrega actorRoles (alvo da MB-02)");
});

function argumentBlocks(source: string, call: RegExp): string[] {
  const blocks: string[] = [];
  const regex = new RegExp(call.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const openParen = match.index + match[0].length - 1;
    let depth = 0;
    let quote: "'" | '"' | "`" | null = null;
    for (let cursor = openParen; cursor < source.length; cursor += 1) {
      const char = source[cursor];
      if (quote !== null) {
        if (char === "\\") {
          cursor += 1;
          continue;
        }
        if (char === quote) quote = null;
        continue;
      }
      if (char === "'" || char === '"' || char === "`") {
        quote = char;
        continue;
      }
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) {
          blocks.push(source.slice(openParen + 1, cursor));
          break;
        }
      }
    }
  }
  return blocks;
}

function splitTopLevel(block: string): string[] {
  const args: string[] = [];
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: "'" | '"' | "`" | null = null;
  let start = 0;

  for (let cursor = 0; cursor < block.length; cursor += 1) {
    const char = block[cursor];
    if (quote !== null) {
      if (char === "\\") {
        cursor += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") paren += 1;
    else if (char === ")") paren -= 1;
    else if (char === "{") brace += 1;
    else if (char === "}") brace -= 1;
    else if (char === "[") bracket += 1;
    else if (char === "]") bracket -= 1;
    else if (char === "," && paren === 0 && brace === 0 && bracket === 0) {
      args.push(block.slice(start, cursor).trim());
      start = cursor + 1;
    }
  }
  args.push(block.slice(start).trim());
  return args.filter((arg) => arg.length > 0);
}

function countOccurrences(source: string, needle: string): number {
  return source.split(needle).length - 1;
}