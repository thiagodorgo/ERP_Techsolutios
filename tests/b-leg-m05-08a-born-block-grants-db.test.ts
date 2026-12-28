import { withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";
// B-LEG-M05-08a (em-1915 G-1B + EMENDA 2 + R4) — camada -db do born-block: resolvedor REAL de produção
// (createPersistentAuthorizationResolver) + rota, sob papel efêmero NOSUPERUSER NOBYPASSRLS. O banco é envenenado DE
// PROPÓSITO (papéis de administrador COM as 4 chaves em role_permissions e grants allow gravados): o born-block precisa
// vencer mesmo assim para super_admin/platform_admin. tenant_admin foi LIBERADO (decisoes-dono.md:1393) e conserva as 4.
// platform_admin NUNCA é semeado como papel global (R-1866).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const connectionString = process.env.DATABASE_URL?.trim();
const KEYS = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"] as const;
const GATES = ["impound:transition", "release:process", "impound:read"] as const;

if (!connectionString) {
  test("B-LEG-M05-08a born-block -db exige DATABASE_URL", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  test("M05-08a T-A16/T-A17 -db: super_admin, papel misto e grant allow NÃO recebem as chaves; criação 403 + zero escrita; manager cria e tenant_admin não leva 403 no complete", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const tenantId = randomUUID();
    let server: Server | undefined;
    try {
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      assert.equal((await role.client.$queryRawUnsafe<Array<{ current_user: string }>>("SELECT current_user"))[0]?.current_user, role.roleName);
      await withPlatformAdminFixtureLock(admin, async () => {
        assert.equal(Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM roles WHERE key='platform_admin' AND tenant_id IS NULL"))[0]?.n), 0, "platform_admin não é papel global semeado");
      });

      const perms = new Map<string, string>();
      for (const key of [...KEYS, ...GATES]) perms.set(key, (await ensurePermission(admin, key)).id);

      await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tenantId, `m0508a-bb-${tenantId.slice(0, 8)}`);
      const profileId = randomUUID();
      await admin.$executeRawUnsafe("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, 'Perfil born-block', 'PUBLIC_AGREEMENT')", profileId, tenantId);

      // Papéis da organização envenenados: super_admin (blocked), tenant_admin (liberado) e manager com TUDO
      // (4 chaves + portões antigos) em role_permissions.
      const roleIds: Record<string, string> = {};
      for (const key of ["super_admin", "tenant_admin", "manager"]) {
        roleIds[key] = randomUUID();
        await admin.$executeRawUnsafe("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $3, 'tenant')", roleIds[key], tenantId, key);
        for (const permissionKey of [...KEYS, ...GATES]) {
          await admin.$executeRawUnsafe("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)", roleIds[key], perms.get(permissionKey));
        }
      }
      const makeUser = async (label: string, roles: string[], grants: readonly string[] = []) => {
        const userId = randomUUID();
        await admin.$executeRawUnsafe("INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')", userId, tenantId, label, `${label}-${userId}@example.invalid`);
        for (const roleKey of roles) await admin.$executeRawUnsafe("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", tenantId, userId, roleIds[roleKey]);
        for (const key of grants) {
          await admin.$executeRawUnsafe(
            "INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by) VALUES ($1::uuid,$2::uuid,$3::uuid,'allow', now() + interval '30 days','Concessão sintética de teste',$2::uuid,$2::uuid)",
            tenantId, userId, perms.get(key),
          );
        }
        return userId;
      };
      const mixed = await makeUser("mixed", ["super_admin", "manager"]);
      const adminWithGrants = await makeUser("admin-grants", ["super_admin"], KEYS);
      const mixedWithGrants = await makeUser("mixed-grants", ["super_admin", "manager"], KEYS);
      const managerOnly = await makeUser("manager", ["manager"]);
      const adminOnly = await makeUser("admin", ["super_admin"]);
      const tenantAdminOnly = await makeUser("tenant-admin", ["tenant_admin"]);

      // Resolvedor REAL (a fiação de produção), com o cliente do papel restrito.
      const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
      const resolver = createPersistentAuthorizationResolver(role.client);
      for (const [label, userId] of [["super_admin+manager", mixed], ["super_admin + grants", adminWithGrants], ["super_admin+manager + grants", mixedWithGrants], ["super_admin", adminOnly]] as const) {
        const effective = await resolver({ tenantId, userId });
        for (const key of KEYS) assert.equal(effective.permissions.includes(key), false, `${label}: sem ${key} no efetivo`);
        assert.equal(effective.permissions.includes("impound:transition"), true, `${label}: o resto do efetivo segue (portões antigos)`);
      }
      const managerEffective = await resolver({ tenantId, userId: managerOnly });
      for (const key of KEYS) assert.equal(managerEffective.permissions.includes(key), true, `manager sozinho conserva ${key}`);
      // tenant_admin foi liberado (decisoes-dono.md:1393): conserva as 4 chaves mesmo envenenado e com grants allow.
      for (const [label, userId] of [["tenant_admin", tenantAdminOnly]] as const) {
        const effective = await resolver({ tenantId, userId });
        for (const key of KEYS) assert.equal(effective.permissions.includes(key), true, `${label}: conserva ${key}`);
      }

      // Rota: app com o resolvedor de produção (singleton injetado) e o ator JWT simulado.
      const [{ default: express }, { createImpoundRouter }] = await Promise.all([import("express"), import("../src/modules/impound/impound.routes.js")]);
      let currentUser = mixed;
      const app = express();
      app.use(express.json());
      app.use((request, _response, next) => {
        request.actor = { tenantId, userId: currentUser, email: `m0508a-${currentUser}@example.invalid`, authType: "jwt", roles: ["manager"], permissions: [] } as typeof request.actor;
        next();
      });
      app.use("/api/v1", createImpoundRouter());
      server = app.listen(0);
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const post = async (userId: string, path: string, body: unknown = {}) => {
        currentUser = userId;
        const response = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: response.status, json: await response.json().catch(() => undefined) as any };
      };
      const snapshot = async () => (await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM impound_presentations WHERE tenant_id=$1::uuid", tenantId))[0]!.n;

      // O processo nasce num pátio, e o gestor alcança esse pátio: sem isso a rota responde 404 (não é o que este teste prova).
      const branchId = randomUUID();
      const yardId = randomUUID();
      await admin.$executeRawUnsafe("INSERT INTO branches (id, tenant_id, name, code) VALUES ($1::uuid,$2::uuid,'Filial sintética','F-SINT')", branchId, tenantId);
      await admin.$executeRawUnsafe("INSERT INTO yards (id, tenant_id, branch_id, name, address, timezone) VALUES ($1::uuid,$2::uuid,$3::uuid,'Pátio sintético','Rua 1','America/Sao_Paulo')", yardId, tenantId, branchId);
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: managerOnly, scope_type: "YARD", yard_id: yardId, created_by: managerOnly, updated_by: managerOnly } });

      const processId = randomUUID();
      await admin.$executeRawUnsafe(
        "INSERT INTO impound_processes (id, tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, status, entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'TST1B23','Autoridade Sintética',false,'RELEASED_FOR_REPAIR',now() - interval '5 days')",
        processId, tenantId, profileId, yardId,
      );
      await admin.$executeRawUnsafe("INSERT INTO impound_releases (tenant_id, process_id, kind, status, repair_deadline) VALUES ($1::uuid,$2::uuid,'FOR_REPAIR','AUTHORIZED', now() + interval '10 days')", tenantId, processId);

      const before = await snapshot();
      for (const [label, userId] of [["super_admin+manager sem grant", mixed], ["super_admin + grants", adminWithGrants], ["super_admin+manager + grants", mixedWithGrants], ["super_admin", adminOnly]] as const) {
        const denied = await post(userId, `/impound-processes/${processId}/presentations`);
        assert.equal(denied.status, 403, `${label}: criação -> ${JSON.stringify(denied.json)}`);
        const complete = await post(userId, `/impound-processes/${processId}/presentations/${randomUUID()}/complete`);
        assert.equal(complete.status, 403, `${label}: complete`);
      }
      assert.equal(await snapshot(), before, "zero escrita por conexão independente");

      // Controle positivo: manager sozinho cria (o resolvedor persistente NÃO desligou o mecanismo).
      const created = await post(managerOnly, `/impound-processes/${processId}/presentations`);
      assert.equal(created.status, 201, JSON.stringify(created.json));
      // tenant_admin foi liberado (decisoes-dono.md:1393): conserva as 4 chaves e NÃO leva 403 no complete
      // (o gate `presentation:manage` do complete roda antes do controller; 404 de presentationId sintético prova
      // que o ator ATRAVESSOU o gate — sem a chave, o middleware responderia 403 antes).
      const tenantComplete = await post(tenantAdminOnly, `/impound-processes/${processId}/presentations/${randomUUID()}/complete`);
      assert.notEqual(tenantComplete.status, 403, `tenant_admin complete -> ${JSON.stringify(tenantComplete.json)}`);
      assert.equal(Number(await snapshot()), Number(before) + 1);
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRaw`DELETE FROM impound_presentation_versions WHERE tenant_id = ${tenantId}::uuid`;
        await tx.$executeRaw`DELETE FROM impound_presentations WHERE tenant_id = ${tenantId}::uuid`;
      });
      await admin.$executeRawUnsafe("DELETE FROM impound_releases WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM custody_events WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } }).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM yards WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM user_permission_grants WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM user_role_assignments WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id=$1::uuid)", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM users WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id=$1::uuid", tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id=$1::uuid", tenantId).catch(() => undefined);
      await role.drop();
      await admin.$disconnect();
    }
  });
}
