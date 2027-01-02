import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { describe, before, after } from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// B-LEG-M03-03e-a/b — T-E08/T-E09/T-E18/T-EB-PAT (parte em Prisma real, sob papel efêmero NOSUPERUSER NOBYPASSRLS,
// com JWT real e RBAC do banco). A leitura não escreve nada e os erros da entrada não gravam: o instantâneo do banco
// é igual antes e depois. A organização B fica intacta.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-E18 guia em Prisma exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  describe("charging-guide-contract-db (B-LEG-M03-03e-b)", () => {
    let deps: Deps | undefined;

    before(async () => {
      deps = await setup();
    });

    after(async () => {
      if (deps) await teardown(deps);
    });

    test("T-E08 retrato não retroage no detalhe", async () => {
      const d = deps!;
      const requiredDetail = await d.detail(d.processoId);
      assert.equal(requiredDetail.status, 200, JSON.stringify(requiredDetail.body));
      assert.equal((requiredDetail.body.data as Record<string, unknown>).regimeEntryCompositionRequired, true, "T-E08 preserva o retrato true");
      const optionalDetail = await d.detail(d.processoSemExigenciaId);
      assert.equal(optionalDetail.status, 200, JSON.stringify(optionalDetail.body));
      assert.equal((optionalDetail.body.data as Record<string, unknown>).regimeEntryCompositionRequired, false, "T-E08 processo novo herda false");
    });

    test("T-EB-PAT detalhe com retrato só no pátio do recorte", async () => {
      const d = deps!;
      const allowedByYard = await d.detail(d.processoId, d.yardToken);
      const deniedByYard = await d.detail(d.processoSemExigenciaId, d.yardToken);
      const deniedByTenant = await d.detail(d.processoBId, d.yardToken);
      const unknown = await d.detail(randomUUID(), d.yardToken);
      assert.equal(allowedByYard.status, 200, JSON.stringify(allowedByYard.body));
      assert.equal(deniedByYard.status, 404, JSON.stringify(deniedByYard.body));
      assert.equal(deniedByTenant.status, 404, JSON.stringify(deniedByTenant.body));
      assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
      assert.deepEqual(deniedByYard.body, unknown.body, "T-EB-PAT usa o mesmo 404 do id desconhecido");
      assert.deepEqual(deniedByTenant.body, unknown.body, "T-EB-PAT usa o mesmo 404 de outra organização");
    });

    test("T-E18 422 com índice também em Prisma", async () => {
      const d = deps!;
      const beforeEntryFailures = await d.snapshot();
      const missingTariff = await d.postEntry({
        clientActionId: randomUUID(),
        items: [{ serviceCatalogId: d.itemId }, { serviceCatalogId: d.missingTariffItemId }],
      });
      assert.equal(missingTariff.status, 422, JSON.stringify(missingTariff.body));
      const missingError = missingTariff.body.error as Record<string, unknown>;
      assert.equal(missingError.reason, "no_current_tariff");
      assert.deepEqual(missingError.details, { itemIndex: 1, serviceCatalogId: d.missingTariffItemId }, "T-E18 F-2 atravessa a rota Prisma");
      assert.equal(await d.snapshot(), beforeEntryFailures, "T-E18 F-2 sem estado parcial no repositório real");
    });

    test("T-E09 erro não grava pela rota", async () => {
      const d = deps!;
      const beforeEntryFailures = await d.snapshot();
      const beforeTenantB = await d.snapshot(d.tenantBId);
      const missingTariff = await d.postEntry({
        clientActionId: randomUUID(),
        items: [{ serviceCatalogId: d.itemId }, { serviceCatalogId: d.missingTariffItemId }],
      });
      assert.equal(missingTariff.status, 422, JSON.stringify(missingTariff.body));
      assert.equal(await d.snapshot(), beforeEntryFailures, "T-E09 no_current_tariff no 2º item não grava");

      const injected = await d.postEntry({ clientActionId: randomUUID(), items: [{ serviceCatalogId: d.itemId }] });
      assert.notEqual(injected.status, 201, `T-E09 a falha injetada depois do recibo não registra (obteve ${injected.status}): ${JSON.stringify(injected.body)}`);
      assert.equal(await d.snapshot(), beforeEntryFailures, "T-E09 falha depois do recibo faz rollback de encargos, recibo e eventos");
      assert.equal(await d.snapshot(d.tenantBId), beforeTenantB, "T-E09 organização B intacta");
    });

    test("T-E18 nome do catálogo e saldo do servidor pela rota em Prisma; a leitura não grava", async () => {
      const d = deps!;
      const before = await d.snapshot();
      const list = await d.get("charges");
      assert.equal(list.status, 200, JSON.stringify(list.body));
      const statement = await d.get("charges/statement");
      assert.equal(statement.status, 200, JSON.stringify(statement.body));
      const named = (lines: readonly GuideLine[] | undefined) => (lines ?? []).map((line) => [line.totalAmount, line.description ?? null, line.serviceCatalogName]);
      const expected = [["40.00", null, "Guincho leve"], ["59.99", "Linha antiga sem item", null]];
      assert.deepEqual(named(list.body.items), expected, "F-3 pelo repositório Prisma na lista");
      assert.deepEqual(named(statement.body.lines), expected, "F-3 pelo repositório Prisma no statement");
      // M-E07: o saldo é o que o servidor calculou sobre o ledger semeado (40,00 + 59,99, nada pago), em centavos.
      assert.equal(statement.body.total, "99.99");
      assert.equal(statement.body.paidTotal, "0.00");
      assert.equal(statement.body.balance, "99.99", "saldo do servidor pela rota, não falsificado");
      assert.equal(await d.snapshot(), before, "ler a guia não grava nada no banco");
    });
  });
}

type GuideLine = { serviceCatalogName: string | null; description?: string | null; totalAmount: string };
type GuideBody = { items?: GuideLine[]; lines?: GuideLine[]; total?: string; paidTotal?: string; balance?: string };

type DetailResponse = { status: number; body: Record<string, unknown> };
type GetResponse = { status: number; body: GuideBody };

type Deps = {
  admin: any;
  role: EphemeralRole;
  tenants: string[];
  server: Server;
  token: string;
  yardToken: string;
  processoId: string;
  processoSemExigenciaId: string;
  processoBId: string;
  tenantBId: string;
  itemId: string;
  missingTariffItemId: string;
  snapshot: (tenantId?: unknown) => Promise<string>;
  detail: (id: string, accessToken?: string) => Promise<DetailResponse>;
  postEntry: (body: Record<string, unknown>) => Promise<DetailResponse>;
  get: (path: string) => Promise<GetResponse>;
};

type EphemeralRole = { roleName: string; client: unknown; drop: () => Promise<void> };

async function setup(): Promise<Deps> {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const tenants: string[] = [];
  let server: Server | undefined;
  try {
    const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      role.roleName,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    // T-E09: a rota da entrada precisa receber o cliente RLS que LANÇA depois de gravar o recibo, para provar o
    // rollback. Como `database/prisma.js` captura `globalThis.prisma` na PRIMEIRA importação — e as importações
    // dinamicas abaixo acontecem DEPOIS desta linha — o Proxy tem de entrar AQUI, antes de o singleton congelar.
    (globalThis as { prisma?: unknown }).prisma = receiptFailingClient(role.client);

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
    await seedVehicleType(admin, tenant.id);
    tenants.push(tenant.id);
    const owner = await admin.user.create({ data: { tenant_id: tenant.id, name: "E18", email: `e18-${marca}@example.com` } });
    // Papel e concessões da própria organização: banco só migrado (job sem seed) não tem o papel de sistema, e o que
    // um vizinho deixou nele não entra na conta. O teardown apaga os dois junto com a organização.
    const tenantAdmin = await admin.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    for (const key of ["impound:read", "impound:create", "charging:read", "charging:create", "charging:entry_items", "screen:impound_charges"] as const) {
      assert.ok(ROLE_PERMISSIONS.tenant_admin.includes(key), `${key} é do tenant_admin no catálogo`);
      const permission = await ensurePermission(admin, key);
      await admin.rolePermission.create({ data: { role_id: tenantAdmin.id, permission_id: permission.id } });
    }
    await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: owner.id, role_id: tenantAdmin.id } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: owner.id, scope_type: "ORGANIZATION", created_by: owner.id, updated_by: owner.id } });
    const profile = await admin.jurisdictionProfile.create({
      data: {
        tenant_id: tenant.id,
        name: `Perfil E18 ${marca}`,
        scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS",
        entry_composition_required: true,
      },
    });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio E18 ${marca}`, address: "Rua Sintética, 1" } });
    const otherYard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio E18 Y ${marca}`, address: "Rua Sintética, 2" } });
    const yardReader = await admin.user.create({ data: { tenant_id: tenant.id, name: "Leitor do pátio", email: `e18-yard-${marca}@example.com` } });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: yardReader.id, role_id: tenantAdmin.id } });
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: yardReader.id, scope_type: "YARD", yard_id: yard.id, created_by: owner.id, updated_by: owner.id },
    });
    const impound = new ImpoundService(new impoundRepoModule.RlsPrismaImpoundRepository(admin));
    const processo = await impound.create({ tenantId: tenant.id, userId: owner.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create"] } as never, withSeededVehicleType({ tenantId: tenant.id, userId: owner.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create"] }, {
      profile_id: profile.id,
      origin_authority: "Autoridade solicitante",
      vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
      vehicle_unidentified: true,
      unidentified_reason: "Aguardando vistoria de recepção",
      vehicle_brand: "Fiat",
      owner_name: "Proprietario de teste",
      vehicle_model: "Uno",
      vehicle_color: "Prata",
      removal_document_number: "REM-E18",
      yard_id: yard.id,
    }));
    await admin.jurisdictionProfile.update({ where: { id: profile.id }, data: { entry_composition_required: false } });
    const processoSemExigencia = await impound.create({ tenantId: tenant.id, userId: owner.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create"] } as never, withSeededVehicleType({ tenantId: tenant.id, userId: owner.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create"] }, {
      profile_id: profile.id,
      origin_authority: "Autoridade solicitante",
      vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
      vehicle_unidentified: true,
      unidentified_reason: "Aguardando vistoria de recepção",
      vehicle_brand: "Fiat",
      owner_name: "Proprietario de teste",
      vehicle_model: "Uno",
      vehicle_color: "Branco",
      removal_document_number: "REM-E18-Y",
      yard_id: otherYard.id,
    }));
    const tenantB = await admin.tenant.create({ data: { name: `E18 B ${marca}`, slug: `e18-b-${marca}`, modules: ["patios"] } });
    tenants.push(tenantB.id);
    const profileB = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: `Perfil B ${marca}`, scope: "PUBLIC_AGREEMENT" } });
    const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB.id);
    const yardB = await admin.yard.create({ data: { tenant_id: tenantB.id, branch_id: branchB, name: `Pátio B ${marca}`, address: "Rua Sintética, 3" } });
    const processoB = await admin.impoundProcess.create({
      data: {
        tenant_id: tenantB.id,
        profile_id: profileB.id,
        yard_id: yardB.id,
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria",
        origin_authority: "Autoridade B",
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
      },
    });
    const t0 = new Date(Date.now() - 3_600_000);
    await admin.impoundProcess.update({ where: { id: processo.id }, data: { entered_at: t0, status: "ACTIVE_CUSTODY" } });

    // F-3: encargo de item SEM descrição (o rótulo só pode vir do catálogo) e uma linha antiga sem item.
    const catalog = new catalogModule.RlsPrismaServiceCatalogRepository(admin);
    const item = await catalog.create({ tenantId: tenant.id, name: "Guincho leve", requiresDestination: false, status: "active" });
    const missingTariffItem = await catalog.create({ tenantId: tenant.id, name: "Serviço sem tarifa", requiresDestination: false, status: "active" });
    const priceTable = await admin.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela E18 ${marca}`, status: "published" } });
    await admin.tariff.create({
      data: {
        tenant_id: tenant.id,
        price_table_id: priceTable.id,
        service_catalog_id: item.id,
        name: `Tarifa E18 ${marca}`,
        unit_price: "40.00",
        currency: "BRL",
        origin: "test",
        status: "active",
        billing_mode: "UNIT",
      },
    });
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
    const yardToken = await signAccessToken({ user_id: yardReader.id, tenant_id: tenant.id, email: yardReader.email, roles: ["tenant_admin"] });
    const get = async (path: string) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${processo.id}/${path}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: response.status, body: (await response.json()) as GuideBody };
    };
    const snapshot = async (tenantId: unknown = tenant.id) =>
      JSON.stringify(
        await Promise.all(
          (
            [
              ["process_charges", "id"],
              ["charge_entry_receipts", "created_at"],
              ["custody_events", "id"],
              ["impound_processes", "id"],
              ["service_catalog", "id"],
              ["daily_accrual_runs", "id"],
            ] as const
          ).map(([table, orderBy]) =>
            admin.$queryRawUnsafe(`SELECT * FROM ${table} WHERE tenant_id = $1::uuid ORDER BY ${orderBy}`, tenantId),
          ),
        ),
      );
    const detail = async (id: string, accessToken = token) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${id}`, { headers: { authorization: `Bearer ${accessToken}` } });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const postEntry = async (body: Record<string, unknown>) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${processo.id}/entry-charges`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };

    return {
      admin,
      role,
      tenants,
      server,
      token,
      yardToken,
      processoId: processo.id,
      processoSemExigenciaId: processoSemExigencia.id,
      processoBId: processoB.id,
      tenantBId: tenantB.id,
      itemId: item.id,
      missingTariffItemId: missingTariffItem.id,
      snapshot,
      detail,
      postEntry,
      get,
    };
  } catch (error) {
    await teardown({ admin, role, tenants, server: server as Server });
    throw error;
  }
}

async function teardown(deps: { admin: any; role: EphemeralRole; tenants: string[]; server: Server }): Promise<void> {
  const { admin, role, tenants, server } = deps;
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
  await drainCloudUsageBestEffortForTests();
  const tables = await admin.$queryRawUnsafe<Array<{ table_name: string }>>(
    "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'",
  );
  for (const tenantId of tenants) {
    await admin.$transaction(async (tx: any) => {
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

function receiptFailingClient(client: any): any {
  const bind = (target: any, value: any) => typeof value === "function" ? value.bind(target) : value;
  return new Proxy(client, {
    get(target, property) {
      if (property !== "$transaction") return bind(target, Reflect.get(target, property));
      return async (work: any, options?: any) => {
        if (typeof work !== "function") return target.$transaction(work, options);
        return target.$transaction(async (tx: any) => work(new Proxy(tx, {
          get(transaction, modelName) {
            if (modelName !== "chargeEntryReceipt") return bind(transaction, Reflect.get(transaction, modelName));
            return new Proxy(transaction.chargeEntryReceipt, {
              get(model, operation) {
                if (operation !== "create") return bind(model, Reflect.get(model, operation));
                return async (args: any) => {
                  await model.create(args);
                  throw new Error("receipt_write_injected_failure");
                };
              },
            });
          },
        })), options);
      };
    },
  });
}