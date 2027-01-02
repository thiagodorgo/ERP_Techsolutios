import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  test("T-E05 autorização persistida e RLS exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-E05 autorização persistida e RLS: papéis do banco, JWT real, recorte e organizações isolados", async () => {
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
      (globalThis as { prisma?: unknown }).prisma = role.client;

      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, catalogModule, tariffModule, priceModule, impoundRepoModule, { ImpoundService }, { DEFAULT_ROLES, ROLE_PERMISSIONS }] = await Promise.all([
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
        import("../src/modules/core-saas/permissions/catalog.js"),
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
        const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
        const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio ${label} ${marca}`, address: "Rua Sintética, 1" } });
        const otherYard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio alheio ${label} ${marca}`, address: "Rua Sintética, 2" } });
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
      const seeded = new Set(systemRoles.map((r) => r.key));
      const grants = ROLE_PERMISSIONS as Record<string, readonly string[]>;
      const gate = (key: string) => (grants[key] ?? []).includes("charging:entry_items") && (grants[key] ?? []).includes("screen:impound_charges");
      const expected200 = DEFAULT_ROLES.filter((key) => seeded.has(key) && gate(key)).sort();
      // R1-A1: a interseção do catálogo é de 7 papéis; o banco provisiona os semeados (platform_admin não é semeado).
      assert.deepEqual(DEFAULT_ROLES.filter(gate).sort(), ["legacy_release_operator", "legacy_unit_authority_manager", "legacy_unit_manager", "legacy_yard_operator", "legacy_yard_supervisor", "manager", "platform_admin", "super_admin", "tenant_admin"]);
      assert.ok(seeded.has("legacy_release_operator"), "papel de liberação semeado");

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
      const snapshotB = async () =>
        JSON.stringify(
          await Promise.all(
            ["service_catalog", "tariffs", "price_tables", "impound_processes", "process_charges", "custody_events"].map((table) =>
              admin.$queryRawUnsafe(`SELECT * FROM ${table} WHERE tenant_id = $1::uuid ORDER BY id`, b.id),
            ),
          ),
        );
      const beforeB = await snapshotB();

      const adminRole = systemRoles.find((r) => r.key === "tenant_admin")!;
      const adminA = await userWith(a.id, adminRole);
      // 200 positivo ANTES de qualquer 404: o caminho permitido existe, pelo banco.
      const positive = await options(adminA.token, a.processId);
      assert.equal(positive.status, 200, JSON.stringify(positive.body));
      assert.deepEqual(positive.body.data?.items.map((item) => [item.serviceCatalogId, item.serviceCatalogName]), [[a.itemId, "Remoção a"]]);

      const got200: string[] = [];
      for (const roleRow of systemRoles) {
        const { token } = await userWith(a.id, roleRow);
        const result = await options(token, a.processId);
        assert.ok(result.status === 200 || result.status === 403, `${roleRow.key}: ${result.status} ${JSON.stringify(result.body)}`);
        assert.equal(result.status, gate(roleRow.key) ? 200 : 403, `${roleRow.key} → ${result.status}`);
        if (result.status === 200) got200.push(roleRow.key);
      }
      assert.deepEqual(got200.sort(), expected200);
      assert.equal(got200.includes("legacy_release_operator"), true);

      const forged = await options("token-forjado", a.processId);
      assert.equal(forged.status, 401, JSON.stringify(forged.body));

      const cross = await options(adminA.token, b.processId);
      const absent = await options(adminA.token, randomUUID());
      assert.equal(cross.status, 404, JSON.stringify(cross.body));
      assert.equal(absent.status, 404, JSON.stringify(absent.body));
      assert.equal(cross.body.error?.reason, absent.body.error?.reason);
      assert.equal(JSON.stringify(cross.body).includes("Remoção b"), false);

      // Recorte persistido: o mesmo papel que deu 200 com a organização inteira, agora só com um pátio que não é o do
      // processo → 404 igual ao ausente.
      const supervisorRole = systemRoles.find((r) => r.key === "legacy_yard_supervisor")!;
      const supervisor = await userWith(a.id, supervisorRole, a.otherYardId);
      const outside = await options(supervisor.token, a.processId);
      assert.equal(outside.status, 404, JSON.stringify(outside.body));
      assert.equal(outside.body.error?.reason, absent.body.error?.reason);

      const adminB = await userWith(b.id, adminRole);
      const bOwn = await options(adminB.token, b.processId);
      assert.equal(bOwn.status, 200, JSON.stringify(bOwn.body));
      assert.deepEqual(bOwn.body.data?.items.map((item) => item.serviceCatalogId), [b.itemId]);
      assert.equal(await snapshotB(), beforeB, "tabelas de B intactas depois das leituras");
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
