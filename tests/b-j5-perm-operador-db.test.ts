import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// B-LEG-M03-03e-a — T-E05: as opções de lançamento pela ROTA real, em Prisma, com autenticação real (JWT) e o RBAC
// provisionado no banco (papéis de sistema semeados, atribuídos a usuários persistidos). O app roda sob um papel
// efêmero NOSUPERUSER NOBYPASSRLS; a semeadura e a limpeza usam a conexão privilegiada do teste. O modo de
// persistência é ligado ANTES de qualquer import de src (todo src entra por import dinâmico).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-J5-PERM exige DATABASE_URL", () => assert.ok(process.env.DATABASE_URL, "Defina DATABASE_URL para a suíte -db."));
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("B-J5-PERM T-PO-01/02/04/05/06/09: lançamento, isenção e lista vazia com JWT e RBAC persistido", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenants: string[] = [];
    let server: Server | undefined;
    try {
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      if (process.env.B_J5_BYPASS_APPLICATION === "1") {
        const privileged = await admin.$queryRawUnsafe<Array<{ bypass: boolean }>>("SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user");
        assert.deepEqual(privileged, [{ bypass: true }]);
      }
      (globalThis as { prisma?: unknown }).prisma = process.env.B_J5_BYPASS_APPLICATION === "1" ? admin : role.client;

      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, catalogModule, tariffModule, priceModule, impoundRepoModule, { ImpoundService }] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/auth/index.js"),
        import("../src/modules/service-catalog/service-catalog-prisma.repository.js"),
        import("../src/modules/tariffs/tariff-prisma.repository.js"),
        import("../src/modules/price-tables/price-table-prisma.repository.js"),
        import("../src/modules/impound/impound-prisma.repository.js"),
        import("../src/modules/impound/impound.service.js"),
      ]);

      const marca = randomUUID().slice(0, 8);
      const seedTenant = async (label: string) => {
        const tenant = await admin.tenant.create({ data: { name: `E05 ${label} ${marca}`, slug: `e05-${label}-${marca}`, modules: ["patios"] } });
        await seedVehicleType(admin, tenant.id);
        tenants.push(tenant.id);
        const owner = await admin.user.create({ data: { tenant_id: tenant.id, name: `E05 ${label}`, email: `e05-${label}-${marca}@example.com` } });
        const profile = await admin.jurisdictionProfile.create({
          data: { tenant_id: tenant.id, name: `Perfil ${label} ${marca}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" },
        });
        const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id), name: `Pátio ${label} ${marca}`, address: "Rua Sintética, 1" } });
        const otherYard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id), name: `Pátio alheio ${label} ${marca}`, address: "Rua Sintética, 2" } });
        const actor = { tenantId: tenant.id, userId: owner.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create"] };
        const impound = new ImpoundService(new impoundRepoModule.RlsPrismaImpoundRepository(admin));
        const processo = await impound.create(actor as never, withSeededVehicleType(actor, {
          profile_id: profile.id,
          origin_authority: "Autoridade solicitante",
          vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
          vehicle_unidentified: true,
          unidentified_reason: "Aguardando vistoria de recepção",
          vehicle_brand: "Fiat",
          owner_name: "Proprietario de teste",
          vehicle_model: "Uno",
          vehicle_color: "Prata",
          removal_document_number: `REM-E05-${label}`,
          yard_id: yard.id,
        }));
        const catalog = new catalogModule.RlsPrismaServiceCatalogRepository(admin);
        const item = await catalog.create({ tenantId: tenant.id, name: `Remoção ${label}`, requiresDestination: false, status: "active" });
        const table = await new priceModule.RlsPrismaPriceTableRepository(admin).create({ tenantId: tenant.id, name: `Tabela ${label} ${marca}`, currency: "BRL", version: 1, status: "published" });
        await new tariffModule.RlsPrismaTariffRepository(admin).create({ tenantId: tenant.id, priceTableId: table.id, serviceCatalogId: item.id, name: `Tarifa ${label}`, billingMode: "UNIT", unitPrice: 10, currency: "BRL", origin: "test", status: "active" });
        return { id: tenant.id, owner, processId: processo.id, itemId: item.id, otherYardId: otherYard.id };
      };
      const a = await seedTenant("a");
      const b = await seedTenant("b");

      // O job `backend` não tem seed: a suíte provisiona os papéis do banco (idempotente, sob a trava do próprio
      // script), em vez de contar com o que outro arquivo da fatia tenha deixado.
      execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: process.env, stdio: "pipe" });

      const systemRoles = await admin.$queryRawUnsafe<Array<{ id: string; key: string }>>("SELECT id, key FROM roles WHERE tenant_id IS NULL ORDER BY key");
      // Recorte fail-closed: sem linha de escopo o usuário não vê nada; o padrão aqui é a organização inteira.
      const owners = new Map([[a.id, a.owner.id], [b.id, b.owner.id]]);
      const userWith = async (tenantId: string, roleRow: { id: string; key: string }, yardId?: string) => {
        const user = await admin.user.create({ data: { tenant_id: tenantId, name: `E05 ${roleRow.key}`, email: `e05-${roleRow.key}-${randomUUID().slice(0, 8)}@example.com` } });
        await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: roleRow.id } });
        const owner = owners.get(tenantId)!;
        await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId ?? null, created_by: owner, updated_by: owner } });
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [roleRow.key] });
        return { user, token };
      };

      const service = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          admin,
          new repositories.TenantRepository(admin),
          new repositories.UserRepository(admin),
          new repositories.RoleRepository(admin),
          new repositories.UserRoleRepository(admin),
          new repositories.AuditLogRepository(admin),
        ),
      );
      server = createApp(service).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const options = async (token: string, processId: string) => {
        const response = await fetch(`${base}/api/v1/impound-processes/${processId}/entry-charge-options`, { headers: { authorization: `Bearer ${token}` } });
        return { status: response.status, body: (await response.json()) as { data?: { items: Array<{ serviceCatalogId: string; serviceCatalogName: string }> }; error?: { reason?: string } } };
      };
      const invoke = async (token: string, processId: string, method: string, body?: unknown) => {
        const response = await fetch(`${base}/api/v1/impound-processes/${processId}/entry-charges`, {
          method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() as any };
      };
      const operatorRole = systemRoles.find((r) => r.key === "legacy_yard_operator");
      assert.ok(operatorRole);
      const outsideOrg = await userWith(b.id, operatorRole);
      const outsideYard = await userWith(a.id, operatorRole, a.otherYardId);
      const snapshotIsolation = async () => Promise.all([a.id, b.id].flatMap(tenantId =>
        ["process_charges", "charge_entry_receipts", "custody_events"].map(table =>
          admin.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT count(*)::bigint AS count FROM ${table} WHERE tenant_id=$1::uuid`, tenantId),
        ),
      ));
      const assertInaccessible = async (token: string, target: string, item: string) => {
        const before = await snapshotIsolation();
        const nonexistent = randomUUID();
        for (const endpoint of ["POST", "GET", "OPTIONS"] as const) {
          const request = (id: string) => endpoint === "OPTIONS" ? options(token, id)
            : invoke(token, id, endpoint, endpoint === "POST" ? { clientActionId: randomUUID(), items: [{ serviceCatalogId: item }] } : undefined);
          const missing = await request(nonexistent);
          const result = await request(target);
          assert.equal(missing.status, 404, `inexistente ${endpoint}: ${JSON.stringify(missing.body)}`);
          assert.equal(result.status, 404, `fora do recorte ${endpoint}: ${JSON.stringify(result.body)}`);
          assert.equal(result.body.error.reason, "process_not_found");
          assert.deepEqual(result.body.error, missing.body.error);
        }
        assert.deepEqual(await snapshotIsolation(), before, "não pode gravar encargos, recibos ou eventos");
      };
      await t.test("B-J5-PERM CA-4: outra organização = 404 uniforme e zero escrita", async () => {
        await assertInaccessible(outsideOrg.token, a.processId, a.itemId);
      });
      if (process.env.B_J5_BYPASS_APPLICATION === "1") return;
      await t.test("B-J5-PERM CA-5: outro pátio da mesma organização = 404 e zero escrita", async () => {
        await assertInaccessible(outsideYard.token, a.processId, a.itemId);
      });
      const compositionCounts = async (fixture: { id: string; processId: string }) => {
        const counts = await admin.$queryRaw<Array<{ charges: bigint; receipts: bigint; events: bigint }>>`
          SELECT
            (SELECT count(*) FROM process_charges WHERE tenant_id = ${fixture.id}::uuid AND process_id = ${fixture.processId}::uuid) AS charges,
            (SELECT count(*) FROM charge_entry_receipts WHERE tenant_id = ${fixture.id}::uuid AND process_id = ${fixture.processId}::uuid) AS receipts,
            (SELECT count(*) FROM custody_events WHERE tenant_id = ${fixture.id}::uuid AND process_id = ${fixture.processId}::uuid) AS events
        `;
        assert.equal(counts.length, 1);
        return counts[0]!;
      };
      // Papéis que já lançavam mantêm o POST; papéis sem a chave continuam negados.
      for (const key of ["tenant_admin", "super_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "operator", "auditor", "finance", "field_technician"]) {
        const roleRow = systemRoles.find((r) => r.key === key);
        assert.ok(roleRow, `papel ausente: ${key}`);
        const fixture = await seedTenant(`role-${key}`);
        owners.set(fixture.id, fixture.owner.id);
        const { token } = await userWith(fixture.id, roleRow);
        if (key === "manager") {
          const before = await compositionCounts(fixture);
          const empty = await invoke(token, fixture.processId, "POST", { clientActionId: randomUUID(), items: [] });
          assert.equal(empty.status, 422, JSON.stringify(empty.body));
          assert.equal(empty.body.error.reason, "no_charge_items");
          assert.deepEqual(await compositionCounts(fixture), before);
        }
        const result = await invoke(token, fixture.processId, "POST", { clientActionId: randomUUID(), items: [{ serviceCatalogId: fixture.itemId }] });
        const expected = ["operator", "auditor", "finance", "field_technician"].includes(key) ? 403 : 201;
        assert.equal(result.status, expected, `${key}: ${JSON.stringify(result.body)}`);
      }
      // Executa o INSERT da migração para o tenant desta fixture, preservando o predicado real de allow/deny.
      const migrationSql = readFileSync(new URL("../prisma/migrations/20261227100000_grant_charging_entry_items/migration.sql", import.meta.url), "utf8");
      const copyStart = migrationSql.indexOf("INSERT INTO user_permission_grants");
      const copyEnd = migrationSql.indexOf("ON CONFLICT (tenant_id, user_id, permission_id, effect) DO NOTHING;", copyStart);
      assert.ok(copyStart >= 0 && copyEnd > copyStart, "INSERT de cópia não encontrado");
      const conflict = "ON CONFLICT (tenant_id, user_id, permission_id, effect) DO NOTHING;";
      const copySql = migrationSql.slice(copyStart, copyEnd + conflict.length).replace(
        "AND g.revoked_at IS NULL", "AND g.revoked_at IS NULL AND g.tenant_id = $1::uuid",
      );
      assert.ok(copySql.includes("g.tenant_id = $1::uuid"), "filtro da fixture ausente");
      const createPermission = await admin.permission.findUniqueOrThrow({ where: { key: "charging:create" } });
      const screenPermission = await admin.permission.findUniqueOrThrow({ where: { key: "screen:impound_charges" } });
      for (const [effect, roleKey, expected] of [["allow", "field_technician", 201], ["deny", "manager", 403]] as const) {
        const fixture = await seedTenant(`individual-${effect}`);
        owners.set(fixture.id, fixture.owner.id);
        const roleRow = systemRoles.find((r) => r.key === roleKey);
        assert.ok(roleRow);
        const { user, token } = await userWith(fixture.id, roleRow);
        await admin.userPermissionGrant.create({ data: {
          tenant_id: fixture.id, user_id: user.id, permission_id: createPermission.id, effect,
          expires_at: new Date(Date.now() + 86_400_000), reason: "teste", created_by: fixture.owner.id, updated_by: fixture.owner.id,
        } });
        if (effect === "allow") await admin.userPermissionGrant.create({ data: {
          tenant_id: fixture.id, user_id: user.id, permission_id: screenPermission.id, effect: "allow",
          expires_at: new Date(Date.now() + 86_400_000), reason: "teste", created_by: fixture.owner.id, updated_by: fixture.owner.id,
        } });
        await admin.$executeRawUnsafe(copySql, fixture.id);
        const result = await invoke(token, fixture.processId, "POST", { clientActionId: randomUUID(), items: [{ serviceCatalogId: fixture.itemId }] });
        assert.equal(result.status, expected, `${effect}: ${JSON.stringify(result.body)}`);
      }
      const exemptFixture = await seedTenant("manager-exemption");
      owners.set(exemptFixture.id, exemptFixture.owner.id);
      const managerRole = systemRoles.find((r) => r.key === "manager");
      assert.ok(managerRole);
      const exemptManager = await userWith(exemptFixture.id, managerRole);
      const permittedExemption = await invoke(exemptManager.token, exemptFixture.processId, "POST", { clientActionId: randomUUID(), exemptionReason: "Motivo administrativo válido" });
      assert.equal(permittedExemption.status, 201, JSON.stringify(permittedExemption.body));
      for (const [key, fixture] of [["legacy_yard_operator", a], ["legacy_release_operator", b]] as const) {
        const roleRow = systemRoles.find((r) => r.key === key);
        assert.ok(roleRow, `papel ausente: ${key}`);
        const { token } = await userWith(fixture.id, roleRow);
        const available = await options(token, fixture.processId);
        assert.equal(available.status, 200, JSON.stringify(available.body));
        assert.ok(available.body.data?.items.some(item => item.serviceCatalogId === fixture.itemId));
        const beforeComposition = await compositionCounts(fixture);
        const created = await invoke(token, fixture.processId, "POST", { clientActionId: randomUUID(), items: [{ serviceCatalogId: fixture.itemId }] });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        assert.equal(created.body.data.charges.length, 1);
        assert.equal(created.body.data.charges[0].totalAmount, "10.00");
        const receipt = await invoke(token, fixture.processId, "GET");
        assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
        assert.equal(receipt.body.data.registered, true);
        const beforeRefusals = await compositionCounts(fixture);
        assert.equal(beforeRefusals.charges, beforeComposition.charges + 1n);
        assert.equal(beforeRefusals.receipts, beforeComposition.receipts + 1n);
        if (key === "legacy_yard_operator") {
          const route = `${base}/api/v1/impound-processes/${fixture.processId}`;
          const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
          const comments = await fetch(`${route}/charge-comments`, { headers });
          assert.equal(comments.status, 200);
          const beforeComments = await comments.json();
          const writes = [
            ["charges", { kind: "ADDITIONAL", serviceCatalogId: fixture.itemId, informedQuantity: "1.00" }],
            ["charges/removal", { client_action_id: randomUUID() }],
            ["charge-comments", { body: "Observação de teste" }],
            ["charges/settle", {}],
          ] as const;
          for (const [endpoint, body] of writes) {
            const response = await fetch(`${route}/${endpoint}`, {
              method: "POST", headers, body: JSON.stringify(body),
            });
            assert.equal(response.status, 403, `${endpoint}: ${await response.text()}`);
          }
          for (const endpoint of ["charges", "charges/statement"]) {
            const response = await fetch(`${route}/${endpoint}`, { headers });
            assert.equal(response.status, 200, `${endpoint}: ${await response.text()}`);
          }
          const afterComments = await fetch(`${route}/charge-comments`, { headers });
          assert.equal(afterComments.status, 200);
          assert.deepEqual(await afterComments.json(), beforeComments);
        }
        const exempt = await invoke(token, fixture.processId, "POST", { clientActionId: randomUUID(), exemptionReason: "Motivo administrativo válido" });
        assert.equal(exempt.status, 403, JSON.stringify(exempt.body));
        assert.equal(exempt.body.error.reason, "entry_exemption_forbidden");
        const empty = await invoke(token, fixture.processId, "POST", { clientActionId: randomUUID(), items: [] });
        assert.equal(empty.status, 422, JSON.stringify(empty.body));
        assert.equal(empty.body.error.reason, "no_charge_items");
        assert.deepEqual(await compositionCounts(fixture), beforeRefusals);
      }
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      const tables = await admin.$queryRawUnsafe<Array<{ table_name: string }>>(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'",
      );
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const { table_name } of tables) {
            if (table_name === "roles") continue;
            await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        });
      }
      delete (globalThis as { prisma?: unknown }).prisma;
      await role.drop();
      await admin.$disconnect();
    }
  });
}
