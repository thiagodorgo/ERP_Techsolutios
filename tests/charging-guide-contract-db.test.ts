import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M03-03e-a — T-E18 (parte F-3 e saldo da M-E07): o nome do catálogo e o saldo atravessam o repositório
// Prisma real e a ROTA, sob papel efêmero NOSUPERUSER NOBYPASSRLS, com JWT real e RBAC do banco. A leitura não
// escreve nada: o instantâneo do banco é igual antes e depois. A parte F-2 (422 com índice) é da 03e-b.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-E18 guia em Prisma exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-E18 nome do catálogo e saldo do servidor pela rota em Prisma; a leitura não grava", async () => {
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

      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, catalogModule, impoundRepoModule, { ImpoundService }, { RlsPrismaChargeRepository }] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/auth/index.js"),
        import("../src/modules/service-catalog/service-catalog-prisma.repository.js"),
        import("../src/modules/impound/impound-prisma.repository.js"),
        import("../src/modules/impound/impound.service.js"),
        import("../src/modules/charging/charge-prisma.repository.js"),
      ]);

      const marca = randomUUID().slice(0, 8);
      const tenant = await admin.tenant.create({ data: { name: `E18 ${marca}`, slug: `e18-${marca}`, modules: ["patios"] } });
      tenants.push(tenant.id);
      const owner = await admin.user.create({ data: { tenant_id: tenant.id, name: "E18", email: `e18-${marca}@example.com` } });
      const tenantAdmin = (await admin.$queryRawUnsafe<Array<{ id: string }>>("SELECT id FROM roles WHERE tenant_id IS NULL AND key = 'tenant_admin'"))[0]!;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: owner.id, role_id: tenantAdmin.id } });
      await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: owner.id, scope_type: "ORGANIZATION", created_by: owner.id, updated_by: owner.id } });
      const profile = await admin.jurisdictionProfile.create({
        data: { tenant_id: tenant.id, name: `Perfil E18 ${marca}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" },
      });
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, name: `Pátio E18 ${marca}`, address: "Rua Sintética, 1" } });
      const impound = new ImpoundService(new impoundRepoModule.RlsPrismaImpoundRepository(admin));
      const processo = await impound.create({ tenantId: tenant.id, userId: owner.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create"] } as never, {
        profile_id: profile.id,
        origin_authority: "Autoridade solicitante",
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria de recepção",
        vehicle_brand: "Fiat",
        vehicle_model: "Uno",
        vehicle_color: "Prata",
        removal_document_number: "REM-E18",
        yard_id: yard.id,
      });
      const t0 = new Date(Date.now() - 3_600_000);
      await admin.impoundProcess.update({ where: { id: processo.id }, data: { entered_at: t0, status: "ACTIVE_CUSTODY" } });

      // F-3: encargo de item SEM descrição (o rótulo só pode vir do catálogo) e uma linha antiga sem item.
      const catalog = new catalogModule.RlsPrismaServiceCatalogRepository(admin);
      const item = await catalog.create({ tenantId: tenant.id, name: "Guincho leve", requiresDestination: false, status: "active" });
      const charges = new RlsPrismaChargeRepository(admin);
      await charges.createChargeWithItem({ tenantId: tenant.id, processId: processo.id, kind: "ADDITIONAL", serviceCatalogId: item.id, billingMode: "UNIT", informedQuantity: "1.00", franchise: null, itemCap: null, unitAmount: "40.00", currency: "BRL", occurredAt: t0 });
      await charges.createManualCharge({ tenantId: tenant.id, processId: processo.id, kind: "ADDITIONAL", description: "Linha antiga sem item", quantity: "1.00", unitAmount: "59.99", totalAmount: "59.99", currency: "BRL", occurredAt: t0 } as never);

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
      const token = await signAccessToken({ user_id: owner.id, tenant_id: tenant.id, email: owner.email, roles: ["tenant_admin"] });
      const get = async (path: string) => {
        const response = await fetch(`${base}/api/v1/impound-processes/${processo.id}/${path}`, { headers: { authorization: `Bearer ${token}` } });
        return { status: response.status, body: (await response.json()) as GuideBody };
      };
      const snapshot = async () =>
        JSON.stringify(
          await Promise.all(
            ["process_charges", "custody_events", "impound_processes", "service_catalog", "daily_accrual_runs"].map((table) =>
              admin.$queryRawUnsafe(`SELECT * FROM ${table} WHERE tenant_id = $1::uuid ORDER BY id`, tenant.id),
            ),
          ),
        );
      const before = await snapshot();

      const list = await get("charges");
      assert.equal(list.status, 200, JSON.stringify(list.body));
      const statement = await get("charges/statement");
      assert.equal(statement.status, 200, JSON.stringify(statement.body));
      const named = (lines: readonly GuideLine[] | undefined) => (lines ?? []).map((line) => [line.totalAmount, line.description ?? null, line.serviceCatalogName]);
      const expected = [["40.00", null, "Guincho leve"], ["59.99", "Linha antiga sem item", null]];
      assert.deepEqual(named(list.body.items), expected, "F-3 pelo repositório Prisma na lista");
      assert.deepEqual(named(statement.body.lines), expected, "F-3 pelo repositório Prisma no statement");
      // M-E07: o saldo é o que o servidor calculou sobre o ledger semeado (40,00 + 59,99, nada pago), em centavos.
      assert.equal(statement.body.total, "99.99");
      assert.equal(statement.body.paidTotal, "0.00");
      assert.equal(statement.body.balance, "99.99", "saldo do servidor pela rota, não falsificado");
      assert.equal(await snapshot(), before, "ler a guia não grava nada no banco");
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      const tables = await admin.$queryRawUnsafe<Array<{ table_name: string }>>(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'",
      );
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const { table_name } of tables) {
            if (table_name === "roles") continue;
            await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        });
      }
      delete (globalThis as { prisma?: unknown }).prisma;
      await role.drop();
      await admin.$disconnect();
    }
  });
}

type GuideLine = { serviceCatalogName: string | null; description?: string | null; totalAmount: string };
type GuideBody = { items?: GuideLine[]; lines?: GuideLine[]; total?: string; paidTotal?: string; balance?: string };
