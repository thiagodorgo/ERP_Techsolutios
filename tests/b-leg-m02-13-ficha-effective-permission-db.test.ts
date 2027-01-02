import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

// B-LEG-M02-13 (13b) — EM-B02/EM-B04: o efetivo do resolvedor REAL de produção para a chave de tela
// `screen:patios:processo:ficha-avaliacao` (D-DONO-1412-RESPOSTAS). A chave é LIBERADA aos três administradores
// (fora do born-block, herança do catálogo) e distribuída por concessão explícita a manager/operator e aos cinco
// perfis legados de pátio/gestão (YARD_WORK) via catálogo + migração `20270110150003_*`.
//
// Provas (cada papel semeado como papel DE ORGANIZAÇÃO, escopo do ator):
//   EM-B02  super_admin e tenant_admin contêm a chave; a chave NÃO é born-block (não entra em
//           PRESENTATION_ADMIN_BORN_BLOCKED); manager/operator e os cinco legados contêm; papel não concedido
//           (finance) não contém. platform_admin é provado à parte, na camada do catálogo (pseudo-papel).
//   EM-B04  regressão do born-block: as QUATRO chaves antigas (presentation:read/manage/void +
//           screen:patios.presentations) permanecem bloqueadas para super_admin e conservadas por tenant_admin
//           (decisoes-dono.md:1393), byte a byte — nenhuma chave antiga é aberta pela chave nova.
// Molde: tests/b-leg-m05-08a-born-block-grants-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  ADMIN_ROLE_PERMISSIONS_UNGATED,
  isAdminPermissionAllowedForRole,
} from "../src/modules/core-saas/permissions/catalog.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";

const connectionString = process.env.DATABASE_URL?.trim();

const FICHA = "screen:patios:processo:ficha-avaliacao";
const PRESENTATION_KEYS = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"] as const;

// Camada do catálogo, sem banco: a chave nova é herança dos três administradores e NÃO é born-block.
test("EM-B02 catálogo: a chave da ficha é permitida aos três administradores fora do born-block", () => {
  for (const role of ["super_admin", "platform_admin", "tenant_admin"] as const) {
    assert.equal(isAdminPermissionAllowedForRole(role, FICHA), true, `${role}: chave fora do born-block e com aprovação nominal`);
    assert.ok(ADMIN_ROLE_PERMISSIONS_UNGATED[role].includes(FICHA), `${role}: chave no catálogo ungated`);
  }
});

if (!connectionString) {
  test("B-LEG-M02-13 ficha -db exige DATABASE_URL", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  test("EM-B02/EM-B04 -db: efetivo persistente da ficha para admins, operacionais legados e papel não concedido", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const tenantId = randomUUID();
    try {
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      await withPlatformAdminFixtureLock(admin, async () => {
        assert.equal(
          Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM roles WHERE key='platform_admin' AND tenant_id IS NULL"))[0]?.n),
          0,
          "platform_admin não é papel global semeado",
        );
      });

      const perms = new Map<string, string>();
      for (const key of [FICHA, ...PRESENTATION_KEYS]) perms.set(key, (await ensurePermission(admin, key)).id);

      await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tenantId, `m0213-ficha-${tenantId.slice(0, 8)}`);

      // Papéis DE ORGANIZAÇÃO (scope='tenant'), refletindo o que a migração/catálogo distribuem:
      //   super_admin  → ficha + as 4 chaves antigas (envenenado de propósito: o born-block remove as 4, não a ficha)
      //   tenant_admin → ficha + as 4 chaves antigas (liberado: conserva as 4, decisoes-dono.md:1393)
      //   manager/operator/5 legados → ficha (concessão explícita)
      //   finance → sem a ficha (papel não concedido)
      const seedRoles: Array<{ key: string; withFicha: boolean; withPresentation: boolean }> = [
        { key: "super_admin", withFicha: true, withPresentation: true },
        { key: "tenant_admin", withFicha: true, withPresentation: true },
        { key: "manager", withFicha: true, withPresentation: false },
        { key: "operator", withFicha: true, withPresentation: false },
        { key: "legacy_yard_operator", withFicha: true, withPresentation: false },
        { key: "legacy_release_operator", withFicha: true, withPresentation: false },
        { key: "legacy_yard_supervisor", withFicha: true, withPresentation: false },
        { key: "legacy_unit_manager", withFicha: true, withPresentation: false },
        { key: "legacy_unit_authority_manager", withFicha: true, withPresentation: false },
        { key: "finance", withFicha: false, withPresentation: false },
      ];

      const roleIds: Record<string, string> = {};
      for (const item of seedRoles) {
        roleIds[item.key] = randomUUID();
        await admin.$executeRawUnsafe(
          "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $3, 'tenant')",
          roleIds[item.key], tenantId, item.key,
        );
        const keys: string[] = [];
        if (item.withFicha) keys.push(FICHA);
        if (item.withPresentation) keys.push(...PRESENTATION_KEYS);
        for (const permissionKey of keys) {
          await admin.$executeRawUnsafe(
            "INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)",
            roleIds[item.key], perms.get(permissionKey),
          );
        }
      }

      const makeUser = async (label: string, roleKey: string) => {
        const userId = randomUUID();
        await admin.$executeRawUnsafe(
          "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')",
          userId, tenantId, label, `${label}-${userId}@example.invalid`,
        );
        await admin.$executeRawUnsafe(
          "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
          tenantId, userId, roleIds[roleKey],
        );
        return userId;
      };

      const actors = new Map<string, string>();
      for (const item of seedRoles) actors.set(item.key, await makeUser(`m0213-${item.key}`, item.key));

      const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
      const resolver = createPersistentAuthorizationResolver(role.client);

      const effectiveFor = async (roleKey: string) =>
        (await resolver({ tenantId, userId: actors.get(roleKey)! })).permissions as readonly string[];

      for (const roleKey of ["super_admin", "tenant_admin", "manager", "operator", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"]) {
        const effective = await effectiveFor(roleKey);
        assert.equal(effective.includes(FICHA), true, `${roleKey}: contém ${FICHA}`);
      }

      // Papel não concedido não contém a chave.
      const financeEffective = await effectiveFor("finance");
      assert.equal(financeEffective.includes(FICHA), false, "finance: não contém a chave da ficha");

      // EM-B04 — regressão do born-block: a chave nova não abre as quatro chaves antigas.
      const superEffective = await effectiveFor("super_admin");
      for (const key of PRESENTATION_KEYS) {
        assert.equal(superEffective.includes(key), false, `super_admin: as 4 chaves antigas seguem bloqueadas (${key})`);
      }
      const tenantEffective = await effectiveFor("tenant_admin");
      for (const key of PRESENTATION_KEYS) {
        assert.equal(tenantEffective.includes(key), true, `tenant_admin: conserva as 4 chaves antigas (${key})`);
      }
    } finally {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM user_permission_grants WHERE tenant_id=$1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM user_role_assignments WHERE tenant_id=$1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id=$1::uuid)", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id=$1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id=$1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id=$1::uuid", tenantId);
      });
      await role.drop();
      await admin.$disconnect();
    }
  });
}