import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import { snapshotRoleLockWaiters } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;
const fueledAt = new Date("2026-01-02T10:00:00Z");
const FROTA = ["fuel_logs:create", "fuel_logs:read", "fuel_logs:update", "screen:fleet.fuel"] as const;
const FINANCEIRO = ["financial_entries:read", "financial_payables:read"] as const;
type Actor = { userId: string; token: string };

if (!databaseUrl) {
  test("B-FROTA-INTERLIGADA-F1 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl: string;
  const tenants: string[] = [];

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(databaseUrl);
    role = await createEphemeralRole(admin, databaseUrl);

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const { env } = await import("../src/config/env.js");
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    const [{ createApp }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    try {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      if (!admin) return;
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          await sweepTenant(tx, tenantId, []);
        }, { timeout: 60_000 });
      }
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin?.$disconnect();
        delete (globalThis as { prisma?: unknown }).prisma;
      }
    }
  });

  async function seedTenant(extraModules: readonly string[] = []) {
    const slug = `frota-f1-${randomUUID()}`;
    const tenant = await admin.tenant.create({
      data: { name: slug, slug, modules: ["vehicles", "finance", ...extraModules] },
    });
    const tenantId = tenant.id;
    tenants.push(tenantId);
    const operatorRole = await admin.role.create({
      data: { tenant_id: tenantId, key: "operator", name: "Operação", scope: "tenant" },
    });
    const vehicle = await admin.vehicle.create({
      data: { tenant_id: tenantId, plate: "TST4F11", model: "Viatura de teste" },
    });

    async function seedActor(name: string, permissions: readonly Permission[]): Promise<Actor> {
      const { signAccessToken } = await import("../src/modules/auth/index.js");
      const email = `${randomUUID()}@example.invalid`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name, email, status: "active" } });
      await admin.userRoleAssignment.create({
        data: { tenant_id: tenantId, user_id: user.id, role_id: operatorRole.id },
      });
      for (const key of permissions) {
        const permission = await ensurePermission(admin, key);
        await admin.userPermissionGrant.create({
          data: {
            tenant_id: tenantId, user_id: user.id, permission_id: permission.id, effect: "allow",
            starts_at: new Date(Date.now() - 60_000), expires_at: new Date(Date.now() + 86_400_000),
            reason: "Fixture F1", created_by: user.id, updated_by: user.id,
          },
        });
      }
      return {
        userId: user.id,
        token: await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["operator"] }),
      };
    }

    const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "F1" } });
    return { tenantId, vehicle, seedActor, branchId: branch.id };
  }

  function call(actor: Actor, path: string, method = "GET", body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function json(expectedStatus: number, pending: Promise<Response>) {
    const response = await pending;
    const text = await response.text();
    assert.equal(response.status, expectedStatus, `${response.url}: ${text}`);
    return JSON.parse(text);
  }

  function fuelInput(vehicleId: string, operatorId: string) {
    return {
      vehicle_id: vehicleId, operator_id: operatorId, fueled_at: fueledAt.toISOString(),
      fuel_type: "diesel", liters: 10, total_value: 312.9, odometer: 50000,
    };
  }

  function fuelTitles(tenantId: string) {
    return { tenant_id: tenantId, source_type: "fuel_log" };
  }

  test("T-F5-ABASTECIMENTO-db: gasto tardio a prazo não modifica o fechamento", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-08-13T12:00:00Z") });
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const author = await seedActor("Autor da Frota", FROTA);
    await concederOrganizacao(admin, tenantId, author.userId);
    const snapshot = { latest: { amount: 100 }, history: [] };
    const close = await admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: "2026-07", status: "closed", closed_at: new Date(), closed_by: author.userId, snapshot },
    });
    const request = {
      ...fuelInput(vehicle.id, author.userId), fueled_at: "2026-07-10T12:00:00.000Z",
      client_action_id: randomUUID(), payment_due_date: "2026-07-31",
    };
    const first = await json(201, call(author, "/fuel-logs", "POST", request));
    const retry = await json(200, call(author, "/fuel-logs", "POST", request));
    assert.equal(first.data.fueledAt, request.fueled_at);
    assert.deepEqual(first.data.accountingPosting, { incurredPeriod: "2026-07", postedPeriod: "2026-08" });
    assert.deepEqual(retry.data, first.data);
    const rows = await admin.financialTitle.findMany({ where: { ...fuelTitles(tenantId), source_id: first.data.id } });
    assert.deepEqual(rows.map((row) => [row.competencia, row.due_date.toISOString().slice(0, 10), Number(row.amount)]), [
      ["2026-08", "2026-07-31", 312.9],
    ]);
    assert.deepEqual((await admin.financialPeriodClose.findUniqueOrThrow({ where: { id: close.id } })).snapshot, snapshot);
  });

  test("T-F3-BAIXA-db: pátio e conta corretos, reenvio e rollback da baixa", async () => {
    const { tenantId, vehicle, seedActor, branchId } = await seedTenant();
    const author = await seedActor("Financeiro da Frota", [...FROTA, "financial_entries:create"]);
    const operator = await seedActor("Operador", FROTA);
    await concederOrganizacao(admin, tenantId, author.userId);
    await concederOrganizacao(admin, tenantId, operator.userId);
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio F3", address: "Endereço F3" } });
    await admin.vehicle.update({ where: { id: vehicle.id }, data: { base_yard_id: yard.id } });
    const account = await admin.financialAccount.create({ data: { tenant_id: tenantId, kind: "bank", name: "Conta F3", currency: "BRL" } });
    const otherAccount = await admin.financialAccount.create({ data: { tenant_id: tenantId, kind: "bank", name: "Outra conta F3", currency: "BRL" } });
    await admin.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: account.id, yard_id: yard.id } });
    const request = {
      ...fuelInput(vehicle.id, author.userId), fueled_at: new Date().toISOString(), client_action_id: randomUUID(),
      payment_mode: "paid_now", payment_method: "pix", financial_account_id: account.id,
    };
    const post = (actor: Actor, body: unknown) => call(actor, "/fuel-logs", "POST", body);
    const rejected = await post(author, { ...request, financial_account_id: otherAccount.id });
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).error.reason, "account_not_linked_to_yard");
    const scope = { tenant_id: tenantId };
    assert.equal(await admin.fuelLog.count({ where: scope }), 0);
    assert.equal(await admin.financialTitle.count({ where: fuelTitles(tenantId) }), 0);
    assert.equal(await admin.financialEntry.count({ where: scope }), 0);

    const { data } = await json(201, post(author, request));
    const title = await admin.financialTitle.findFirstOrThrow({ where: { ...fuelTitles(tenantId), source_id: data.id } });
    assert.equal(title.status, "paid");
    assert.equal(Number(title.paid_amount), 312.9);
    const entry = await admin.financialEntry.findFirstOrThrow({ where: { ...scope, title_id: title.id } });
    assert.deepEqual([entry.account_id, entry.yard_id, entry.direction, Number(entry.amount)], [account.id, yard.id, "out", 312.9]);
    const replay = await json(200, post(author, request));
    assert.equal(replay.data.id, data.id);
    await json(409, post(author, { ...request, financial_account_id: otherAccount.id }));
    assert.equal(await admin.financialEntry.count({ where: scope }), 1);

    const pending = { ...request, client_action_id: randomUUID(), operator_id: operator.userId, financial_account_id: undefined, payment_method: undefined };
    await json(403, post(operator, { ...request, client_action_id: randomUUID(), operator_id: operator.userId }));
    const { data: recorded } = await json(201, post(operator, pending));
    const open = await admin.financialTitle.findFirstOrThrow({ where: { ...fuelTitles(tenantId), source_id: recorded.id } });
    assert.equal(open.status, "open");
    assert.equal(await admin.financialEntry.count({ where: scope }), 1);
  });

  test("T-F3-PAGO-NA-HORA-TARDIO-db: pago na hora tardio com e sem conta, com OS e pátio, entra no mês aberto e reenvio não duplica", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-08-13T12:00:00Z") });
    const { tenantId, vehicle, seedActor, branchId } = await seedTenant();
    const author = await seedActor("Financeiro da Frota", [...FROTA, "financial_entries:create"]);
    const operator = await seedActor("Operador da Frota", FROTA);
    await concederOrganizacao(admin, tenantId, author.userId);
    await concederOrganizacao(admin, tenantId, operator.userId);
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio F3 tardio", address: "Endereço F3 tardio" } });
    await admin.vehicle.update({ where: { id: vehicle.id }, data: { base_yard_id: yard.id } });
    const account = await admin.financialAccount.create({ data: { tenant_id: tenantId, kind: "bank", name: "Conta F3 tardia", currency: "BRL" } });
    await admin.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: account.id, yard_id: yard.id } });
    await admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: "2026-07", status: "closed", closed_at: new Date(), closed_by: author.userId, snapshot: { latest: { amount: 0 }, history: [] } },
    });

    const base = {
      ...fuelInput(vehicle.id, author.userId), fueled_at: "2026-07-10T12:00:00.000Z",
      payment_mode: "paid_now", work_order_id: randomUUID(),
    };

    // COM conta (Financeiro): 201, título pago no mês corrente e a baixa lançada no mês corrente, nunca no fechado.
    const withKey = randomUUID();
    const first = await json(201, call(author, "/fuel-logs", "POST", { ...base, client_action_id: withKey, payment_method: "pix", financial_account_id: account.id }));
    assert.equal(first.data.fueledAt, base.fueled_at);
    assert.deepEqual(first.data.accountingPosting, { incurredPeriod: "2026-07", postedPeriod: "2026-08" });
    const title = await admin.financialTitle.findFirstOrThrow({ where: { ...fuelTitles(tenantId), source_id: first.data.id } });
    assert.equal(title.status, "paid");
    assert.equal(title.competencia, "2026-08");
    const entry = await admin.financialEntry.findFirstOrThrow({ where: { tenant_id: tenantId, title_id: title.id } });
    assert.equal(entry.competencia, "2026-08");
    assert.equal(entry.occurred_at.toISOString(), "2026-08-13T12:00:00.000Z");
    const replay = await json(200, call(author, "/fuel-logs", "POST", { ...base, client_action_id: withKey, payment_method: "pix", financial_account_id: account.id }));
    assert.equal(replay.data.id, first.data.id);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: tenantId, title_id: title.id } }), 1);

    // SEM conta (operador sem alçada): 201, título aberto no mês corrente, sem lançamento de baixa.
    const openKey = randomUUID();
    const recorded = await json(201, call(operator, "/fuel-logs", "POST", { ...base, operator_id: operator.userId, client_action_id: openKey }));
    assert.deepEqual(recorded.data.accountingPosting, { incurredPeriod: "2026-07", postedPeriod: "2026-08" });
    const openTitle = await admin.financialTitle.findFirstOrThrow({ where: { ...fuelTitles(tenantId), source_id: recorded.data.id } });
    assert.equal(openTitle.status, "open");
    assert.equal(openTitle.competencia, "2026-08");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: tenantId, title_id: openTitle.id } }), 0);
    const openReplay = await json(200, call(operator, "/fuel-logs", "POST", { ...base, operator_id: operator.userId, client_action_id: openKey }));
    assert.equal(openReplay.data.id, recorded.data.id);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: tenantId, title_id: openTitle.id } }), 0);
  });

  test("T-F6-CUSTO-db: painel lê valores em centavos no período e só da organização da sessão", async () => {
    const organization = await seedTenant();
    const other = await seedTenant();
    const actor = await organization.seedActor("Leitor da Frota", FROTA);
    await concederOrganizacao(admin, organization.tenantId, actor.userId);
    for (const [org, date, amount] of [
      [organization, "2026-12-01T02:59:59.000Z", 20],
      [organization, "2026-12-01T03:00:00.000Z", 12.35],
      [other, "2026-12-01T03:00:00.000Z", 99],
    ] as const) {
      await admin.fuelLog.create({
        data: {
          tenant_id: org.tenantId, vehicle_id: org.vehicle.id, fueled_at: new Date(date),
          total_value: amount, odometer: 2500, liters: 5,
        },
      });
    }
    const { data } = await json(200, call(actor, "/fuel-logs/fleet-consumption?from=2026-12-01&through=2026-12-01"));
    assert.equal(data.costCents, 1235);
    assert.deepEqual(data.groups, [{
      month: "2026-12", vehicleId: organization.vehicle.id, yardId: null,
      costCents: 1235, recoveredCents: 0, netCents: 1235,
    }]);
  });

  test("Consumo soma uma manutenção do RDV antes e depois de aprovar o relatório", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const actor = await seedActor("Leitor do gasto em campo", FROTA);
    await concederOrganizacao(admin, tenantId, actor.userId);
    const date = new Date("2026-12-01T15:00:00.000Z");
    const report = await admin.expenseReport.create({ data: {
      tenant_id: tenantId, employee_user_id: actor.userId, created_by: actor.userId,
      origin: "mobile", period_start: date, period_end: date, cost_center: "Operação",
    } });
    const item = await admin.expenseItem.create({ data: {
      tenant_id: tenantId, report_id: report.id, category_key: "maintenance", spent_at: date,
      amount: 124.25, vehicle_id: vehicle.id, maintenance_description: "Conserto de pneu",
    } });
    const order = await admin.maintenanceOrder.create({ data: {
      tenant_id: tenantId, vehicle_id: vehicle.id, expense_item_id: item.id,
      type: "corretiva", status: "concluida", workshop_status: "done", completed_at: date,
      cost: 124.25, description: "Conserto de pneu", supplier: "Oficina não informada",
    } });
    await admin.expenseItem.update({ where: { id: item.id }, data: { fleet_effect_kind: "maintenance_order", fleet_effect_id: order.id } });
    const read = async () => (await json(200, call(actor, "/fuel-logs/fleet-consumption?from=2026-12-01&through=2026-12-01"))).data;
    assert.equal((await read()).costCents, 12425);
    await admin.expenseReport.update({ where: { id: report.id }, data: { status: "approved_manager" } });
    assert.equal((await read()).costCents, 12425);
  });

  test("T-F6-OS-COMPOSICAO-db: os mesmos lançamentos saem com valores só para Frota ou Financeiro", async () => {
    const { tenantId, vehicle, branchId, seedActor } = await seedTenant(["work_orders"]);
    const operational = await seedActor("Leitura da OS", ["work_orders:read"]);
    const fleet = await seedActor("Leitura da OS e Abastecimento", ["work_orders:read", ...FROTA]);
    const finance = await seedActor("Leitura da OS e Financeiro", ["work_orders:read", ...FINANCEIRO]);
    for (const reader of [operational, fleet, finance]) await concederOrganizacao(admin, tenantId, reader.userId);

    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio de teste", address: "Endereço de teste" } });
    const order = await admin.workOrder.create({ data: {
      tenant_id: tenantId, yard_id: yard.id, code: "OS-CUSTO", title: "Serviço de teste", assigned_user_id: operational.userId,
    } });
    const fuel = await admin.fuelLog.create({ data: {
      tenant_id: tenantId, vehicle_id: vehicle.id, work_order_id: order.id, fueled_at: fueledAt,
      total_value: 137.59, odometer: 2500, liters: 5,
    } });
    const path = `/work-orders/${order.id}/fleet-cost`;
    const group = { id: "fuel_log", label: "Abastecimento" };
    const line = { sourceType: "fuel_log", sourceId: fuel.id, label: "Abastecimento" };
    assert.deepEqual((await json(200, call(operational, path))).data, { byType: [group], lines: [line] });
    for (const reader of [fleet, finance]) {
      assert.deepEqual((await json(200, call(reader, path))).data, {
        costCents: 13759, unpricedFuelCount: 0,
        byType: [{ ...group, costCents: 13759 }], lines: [{ ...line, amountCents: 13759 }],
      });
    }
  });

  test("[F3-PATIO-db] títulos automáticos preservam o pátio do lançamento", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date() });
    const { tenantId, vehicle, seedActor, branchId } = await seedTenant();
    const author = await seedActor("Autor", FROTA);
    await concederOrganizacao(admin, tenantId, author.userId);
    const firstYard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Primeiro pátio", address: "Endereço de teste" } });
    const secondYard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Segundo pátio", address: "Endereço de teste" } });
    const setVehicleYard = (yardId: string) => admin.vehicle.update({ where: { id: vehicle.id }, data: { base_yard_id: yardId } });
    const title = (id: string) => admin.financialTitle.findFirstOrThrow({ where: { ...fuelTitles(tenantId), source_id: id } });
    const input = { ...fuelInput(vehicle.id, author.userId), fueled_at: new Date().toISOString() };

    await setVehicleYard(firstYard.id);
    const { data: first } = await json(201, call(author, "/fuel-logs", "POST", input));
    assert.equal((await title(first.id)).yard_id, firstYard.id);

    await setVehicleYard(secondYard.id);
    await json(200, call(author, `/fuel-logs/${first.id}`, "PATCH", { total_value: 310 }));
    assert.equal((await title(first.id)).yard_id, firstYard.id);
    assert.equal((await title(first.id)).amount.toFixed(2), "310.00");
    const { data: second } = await json(201, call(author, "/fuel-logs", "POST", { ...input, odometer: 50001 }));
    assert.equal((await title(second.id)).yard_id, secondYard.id);

    const northernReader = await seedActor("Consulta do primeiro pátio", FROTA);
    await admin.userAccessScope.create({
      data: {
        tenant_id: tenantId, user_id: northernReader.userId, scope_type: "YARD", yard_id: firstYard.id,
        created_by: author.userId, updated_by: author.userId,
      },
    });
    const route = "/fuel-logs/fleet-consumption";
    const north = (await json(200, call(northernReader, route))).data;
    assert.equal(north.costCents, 31000);
    assert.deepEqual(north.byType, [{ id: "fuel_log", label: "Abastecimento", costCents: 31000 }]);
    assert.deepEqual(north.byVehicle, [{
      id: vehicle.id, label: vehicle.plate, costCents: 31000, recoveredCents: 0, netCents: 31000,
    }]);
    assert.deepEqual(north.byYard, [{
      id: firstYard.id, label: firstYard.name, costCents: 31000, recoveredCents: 0, netCents: 31000,
    }]);

    const all = (await json(200, call(author, route))).data;
    assert.equal(all.costCents, 62290);
    assert.deepEqual(all.byYard.map((yard: { id: string; costCents: number }) => [yard.id, yard.costCents]), [
      [secondYard.id, 31290], [firstYard.id, 31000],
    ]);
  });

  test("[FI-02-db] replay concorrente de posto externo grava um abastecimento e um título, sem movimento", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const author = await seedActor("Autor", FROTA);
    const input = { ...fuelInput(vehicle.id, author.userId), client_action_id: randomUUID() };
    const replies = await Promise.all([
      call(author, "/fuel-logs", "POST", input),
      call(author, "/fuel-logs", "POST", input),
    ]);
    const [created, replay] = await Promise.all(replies.sort((a, b) => b.status - a.status)
      .map((reply, index) => json(index === 0 ? 201 : 200, Promise.resolve(reply))));
    assert.equal(replay.replayed, true);
    assert.equal(replay.data.id, created.data.id);

    const logs = await admin.fuelLog.findMany({ where: { tenant_id: tenantId }, select: { id: true } });
    assert.deepEqual(logs, [{ id: created.data.id }]);
    const titles = await admin.financialTitle.findMany({
      where: fuelTitles(tenantId),
      select: { source_id: true, amount: true, deleted_at: true },
    });
    assert.deepEqual(titles.map((row) => [row.source_id, row.amount.toFixed(2), row.deleted_at]),
      [[created.data.id, "312.90", null]]);
    assert.equal(await admin.stockMovement.count({ where: { tenant_id: tenantId } }), 0);
  });

  test("[FI-03-db] duas correções escrevem o histórico encadeado do mesmo título", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const author = await seedActor("Autor", FROTA);
    const { data: fuel } = await json(201, call(author, "/fuel-logs", "POST", fuelInput(vehicle.id, author.userId)));
    const original = await admin.financialTitle.findFirstOrThrow({ where: fuelTitles(tenantId) });
    const path = `/fuel-logs/${fuel.id}`;

    await Promise.all([300, 275].map((total_value) => json(200, call(author, path, "PATCH", { total_value }))));

    const titles = await admin.financialTitle.findMany({ where: fuelTitles(tenantId) });
    assert.equal(titles.length, 1);
    const [title] = titles;
    assert.equal(title!.id, original.id);
    assert.equal(title!.deleted_at, null);
    const stored = await admin.fuelLog.findUniqueOrThrow({ where: { id: fuel.id } });
    assert.equal(title!.amount.toFixed(2), stored.total_value.toFixed(2));

    const history = await admin.financialTitleChange.findMany({
      where: { tenant_id: tenantId, title_id: original.id, kind: "updated" },
      select: { actor_user_id: true, changes: true },
    });
    const finalAmount = Number(title!.amount);
    assert.ok([300, 275].includes(finalAmount));
    const intermediate = finalAmount === 300 ? 275 : 300;
    assert.deepEqual(new Set(history), new Set([
      { actor_user_id: author.userId, changes: { amount: { from: 312.9, to: intermediate } } },
      { actor_user_id: author.userId, changes: { amount: { from: intermediate, to: finalAmount } } },
    ]));
  });

  test("[FI-06-db] tanque próprio, RDV e registro antigo não criam conta", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant(["expense_management"]);
    const author = await seedActor("Autor", [
      ...FROTA, "expense_report:create", "expense_report:read_own", "expense_report:update",
    ]);
    const tank = await admin.inventoryItem.create({
      data: { tenant_id: tenantId, sku: "DIESEL", name: "Diesel", unit: "L", is_fuel: true, avg_cost: 5.5 },
    });
    await admin.stockMovement.create({
      data: { tenant_id: tenantId, item_id: tank.id, type: "entrada", quantidade_sinalizada: 1000, unit_cost: 5.5 },
    });
    const input = fuelInput(vehicle.id, author.userId);
    const { data: internal } = await json(201, call(author, "/fuel-logs", "POST", {
      ...input, station_type: "internal", stock_item_id: tank.id, payment_mode: "internal",
    }));
    const output = await admin.stockMovement.findFirstOrThrow({
      where: { tenant_id: tenantId, item_id: tank.id, source_type: "fuel_log", source_id: internal.id },
    });
    assert.equal(output.quantidade_sinalizada.toString(), "-10");
    assert.equal(await admin.financialTitle.count({ where: fuelTitles(tenantId) }), 0, "saída do tanque");
    await json(400, call(author, "/fuel-logs", "POST", { ...input, payment_mode: "expense_report" }));

    const { data: report } = await json(201, call(author, "/expense-reports", "POST", {
      periodStart: "2026-01-01", periodEnd: "2026-01-31", origin: "field", cost_center: "Operação",
    }));
    const { data: item } = await json(201, call(author, `/expense-reports/${report.id}/items`, "POST", {
      categoryKey: "fuel", spentAt: "2026-01-03T10:00:00Z", amount: 150,
      vehicleId: vehicle.id, fuelLiters: "20.5", odometerKm: "50010",
    }));
    const rdv = await admin.expenseItem.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(rdv.fleet_effect_kind, "fuel_log");
    assert.ok(rdv.fleet_effect_id);
    const rdvFuel = await admin.fuelLog.findUniqueOrThrow({ where: { id: rdv.fleet_effect_id } });
    assert.equal(rdvFuel.payment_mode, "expense_report");
    assert.equal(rdvFuel.total_value.toString(), "150");
    assert.equal(await admin.financialTitle.count({ where: fuelTitles(tenantId) }), 0, "despesa do RDV");

    const legacy = await admin.fuelLog.create({
      data: {
        tenant_id: tenantId, vehicle_id: vehicle.id, operator_id: author.userId,
        fueled_at: new Date("2026-01-01T10:00:00Z"), liters: 10, total_value: 80, odometer: 49900,
        created_by: author.userId, payment_mode: "not_informed",
      },
    });
    await json(200, call(author, `/fuel-logs/${legacy.id}`, "PATCH", { notes: "Conferido", total_value: 95 }));
    const changed = await admin.fuelLog.findUniqueOrThrow({ where: { id: legacy.id } });
    assert.equal(changed.payment_mode, "not_informed");
    assert.equal(changed.total_value.toString(), "95");

    await json(200, call(author, `/fuel-logs/${legacy.id}`, "PATCH", { payment_mode: "on_account" }));
    const reviewed = await admin.fuelLog.findUniqueOrThrow({ where: { id: legacy.id } });
    assert.equal(reviewed.payment_mode, "on_account");
    assert.equal(await admin.fuelLog.count({ where: { tenant_id: tenantId } }), 3);
    assert.equal(await admin.financialTitle.count({ where: fuelTitles(tenantId) }), 0, "correção do legado");
  });

  test("T-F7-POSTO-db — revisões separam conta inativa e confirmam só a seleção", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const actor = await seedActor("Conferente", ["fuel_logs:read", "screen:fleet.fuel", "financial_titles:create"]);
    await concederOrganizacao(admin, tenantId, actor.userId);
    const data = {
      tenant_id: tenantId, vehicle_id: vehicle.id, operator_id: actor.userId, created_by: actor.userId,
      fueled_at: new Date("2026-11-08T13:00:00Z"), liters: 20, total_value: 123.45, odometer: 1000,
      payment_mode: "not_informed", payment_due_date: new Date("2026-12-08T00:00:00Z"),
    };
    const fuel = await admin.fuelLog.create({ data });
    const inactive = await admin.fuelLog.create({ data: { ...data, is_active: false } });
    const paidNow = await admin.fuelLog.create({ data: { ...data, payment_mode: "paid_now", total_value: 37.5, payment_due_date: data.fueled_at } });
    const kept = await admin.financialTitle.create({
      data: {
        tenant_id: tenantId, direction: "payable", party_type: "other", party_name: "Posto",
        description: "Conta antiga", amount: 123.45, currency: "BRL", status: "open",
        issue_date: data.fueled_at, due_date: data.payment_due_date, competencia: "2026-11",
        source_type: "fuel_log", source_id: inactive.id, created_by: actor.userId, updated_by: actor.userId,
      },
    });
    const path = "/fuel-logs/payable-review";
    const page = await json(200, call(actor, path));
    assert.deepEqual(page.items.map(({ id }: { id: string }) => id), [fuel.id]);
    assert.deepEqual(page.inactiveWithPayable.map(({ id }: { id: string }) => id), [inactive.id]);
    assert.deepEqual(page.needsSettlementReview, [{
      id: paidNow.id, sourceType: "fuel_log", incurredAt: data.fueled_at.toISOString(), amountCents: 3750,
    }]);
    const refused = await json(409, call(actor, `/fuel-logs/${paidNow.id}/payable`, "POST", {
      amount: 37.5, due_date: "2026-11-09",
    }));
    assert.equal(refused.error.reason, "fuel_log_settlement_review_required");
    assert.equal(await admin.financialTitle.count({ where: { ...fuelTitles(tenantId), source_id: paidNow.id } }), 0);
    assert.deepEqual(await admin.fuelLog.findUniqueOrThrow({ where: { id: paidNow.id } }), paidNow);

    const first = await json(200, call(actor, path, "POST", { items: page.items }));
    const replay = await json(200, call(actor, path, "POST", { items: page.items }));
    assert.deepEqual(replay.data, first.data);
    assert.equal(await admin.financialTitle.count({ where: fuelTitles(tenantId) }), 2);
    assert.equal((await admin.financialTitle.findUniqueOrThrow({ where: { id: kept.id } })).status, "open");
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId, kind: "launched" } }), 1);
  });

  test("T-F6-CENTRO-db — título usa o centro Frota ativo da organização", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const author = await seedActor("Responsável pelo abastecimento", FROTA);
    await concederOrganizacao(admin, tenantId, author.userId);
    const center = await admin.costCenter.create({
      data: { tenant_id: tenantId, name: "Frota", is_active: false },
    });
    const getTitle = (id: string) =>
      admin.financialTitle.findFirstOrThrow({ where: { ...fuelTitles(tenantId), source_id: id } });
    const input = fuelInput(vehicle.id, author.userId);

    const { data: before } = await json(201, call(author, "/fuel-logs", "POST", input));
    assert.equal((await getTitle(before.id)).cost_center_id, null);

    await admin.costCenter.update({ where: { id: center.id }, data: { is_active: true } });
    const { data: after } = await json(201, call(author, "/fuel-logs", "POST", { ...input, odometer: input.odometer + 1 }));
    assert.equal((await getTitle(after.id)).cost_center_id, center.id);
    assert.equal((await getTitle(before.id)).cost_center_id, null);
  });

  test("T-F7-CARTAO-db — confirmar cartão legado preserva o vencimento da fatura e cria uma única conta", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const actor = await seedActor("Conferente do cartão", ["fuel_logs:read", "screen:fleet.fuel", "financial_titles:create"]);
    await concederOrganizacao(admin, tenantId, actor.userId);
    const dueDate = new Date("2026-12-08T03:00:00Z");
    const fuel = await admin.fuelLog.create({
      data: {
        tenant_id: tenantId, vehicle_id: vehicle.id, operator_id: actor.userId, created_by: actor.userId,
        fueled_at: new Date("2026-11-08T13:00:00Z"), liters: 20, total_value: 123.45, odometer: 1000,
        station_type: "external", payment_mode: "fleet_card", payment_due_date: dueDate,
      },
    });

    const path = "/fuel-logs/payable-review";
    const page = await json(200, call(actor, path));
    assert.deepEqual(page.items.map(({ id }: { id: string }) => id), [fuel.id]);
    const where = { ...fuelTitles(tenantId), source_id: fuel.id };
    assert.equal(await admin.financialTitle.count({ where }), 0);

    const first = await json(200, call(actor, path, "POST", { items: page.items }));
    const replay = await json(200, call(actor, path, "POST", { items: page.items }));
    const titles = await admin.financialTitle.findMany({ where });
    assert.equal(titles.length, 1);
    assert.deepEqual(first.data, [{ id: fuel.id, titleId: titles[0].id }]);
    assert.deepEqual(replay.data, first.data);
    assert.equal(titles[0].amount.toString(), "123.45");
    assert.equal(titles[0].due_date.toISOString(), dueDate.toISOString());
    assert.equal((await admin.fuelLog.findUniqueOrThrow({ where: { id: fuel.id } })).payment_mode, "fleet_card");
  });

  test("T-F5-RDV-db — aprovação usa sessão persistida, respeita pátio e registra um único ato", async () => {
    const { tenantId, seedActor, branchId } = await seedTenant(["expense_management"]);
    const approve = ["expense_report:read", "expense_report:approve_manager"] as const;
    const author = await seedActor("Autor RDV", [
      ...approve, "expense_report:create", "expense_report:update", "expense_report:submit",
    ]);
    const manager = await seedActor("Gestor RDV", approve);
    const outsider = await seedActor("Gestor de outro pátio", approve);
    const reader = await seedActor("Leitor RDV", ["expense_report:read"]);
    await concederOrganizacao(admin, tenantId, reader.userId);

    for (const [label, actors] of [["Norte", [author, manager]], ["Sul", [outsider]]] as const) {
      const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: label, address: label } });
      for (const actor of actors) {
        await admin.userAccessScope.create({
          data: {
            tenant_id: tenantId, user_id: actor.userId, scope_type: "YARD", yard_id: yard.id,
            created_by: actor.userId, updated_by: actor.userId,
          },
        });
      }
    }

    const { data: report } = await json(201, call(author, "/expense-reports", "POST", {
      periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operação",
      advanceAmount: 50,
    }));
    const path = `/expense-reports/${report.id}`;
    await json(201, call(author, `${path}/items`, "POST", { categoryKey: "meal", spentAt: "2026-06-11T10:00:00Z", amount: 120 }));
    await json(200, call(author, `${path}/submit`, "POST"));
    const decide = (actor: Actor) => call(actor, `${path}/manager-approval`, "POST");

    await json(403, decide(reader));
    assert.equal((await json(403, decide(author))).error.reason, "self_approval_forbidden");
    assert.equal((await json(404, decide(outsider))).error.reason, "not_found");
    assert.equal((await admin.expenseReport.findUniqueOrThrow({ where: { id: report.id } })).status, "submitted");
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data } = await json(200, decide(manager));
      assert.equal(data.status, "approved_manager");
      assert.equal(data.reimbursementAmount, 70);
    }

    const events = await admin.expenseEvent.findMany({
      where: { tenant_id: tenantId, aggregate_id: report.id, event_type: "expense_report.approved_manager" },
    });
    assert.deepEqual(events.map(({ actor_user_id }) => actor_user_id), [manager.userId]);
    const { data: advanceToReturn } = await json(201, call(author, "/expense-reports", "POST", {
      periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operação",
      advanceAmount: 50,
    }));
    const returnPath = `/expense-reports/${advanceToReturn.id}`;
    await json(201, call(author, `${returnPath}/items`, "POST", { categoryKey: "meal", spentAt: "2026-06-11T10:00:00Z", amount: 30 }));
    await json(200, call(author, `${returnPath}/submit`, "POST"));
    // Simula a coluna salva pela versão anterior, que guardava a diferença em módulo.
    await admin.expenseReport.update({ where: { id: advanceToReturn.id }, data: { reimbursement_amount: 20 } });
    const { data: returned } = await json(200, call(manager, `${returnPath}/manager-approval`, "POST"));
    assert.equal(returned.reimbursementAmount, 0);
    assert.equal(returned.advanceReturnAmount, 20);
    assert.equal((await admin.expenseReport.findUniqueOrThrow({ where: { id: advanceToReturn.id } })).reimbursement_amount.toFixed(2), "0.00");
    assert.equal(await admin.financialTitle.count({ where: { tenant_id: tenantId } }), 0);
  });

  test("T-RDV-FIN-db — dois pedidos ao mesmo tempo geram uma conta, no pátio da OS, e tudo volta atrás com o mês fechado", async () => {
    const { tenantId, seedActor, branchId } = await seedTenant(["expense_management", "work_orders"]);
    const author = await seedActor("Autor do gasto", ["expense_report:read_own", "expense_report:create", "expense_report:update", "expense_report:submit"]);
    const decide = ["expense_report:read", "expense_report:approve_manager", "expense_report:approve_finance", "expense_report:return", "expense_report:reject"] as const;
    const chief = await seedActor("Financeiro da empresa", decide);
    const north = await seedActor("Financeiro Norte", decide.filter((key) => key !== "expense_report:approve_manager"));
    const south = await seedActor("Financeiro Sul", decide.filter((key) => key !== "expense_report:approve_manager"));
    await concederOrganizacao(admin, tenantId, chief.userId);
    const yards = await Promise.all((["Norte", "Sul"] as const).map((name) =>
      admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: name } })));
    for (const [index, actor] of [north, south].entries()) {
      await admin.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: actor.userId, scope_type: "YARD", yard_id: yards[index]!.id, created_by: actor.userId, updated_by: actor.userId },
      });
    }
    const workOrder = await admin.workOrder.create({
      data: { tenant_id: tenantId, code: `OS-${randomUUID().slice(0, 8)}`, title: "Remoção", created_by: author.userId, yard_id: yards[0]!.id },
    });
    const submitted = async () => {
      const report = await admin.expenseReport.create({
        data: {
          tenant_id: tenantId, employee_user_id: author.userId, created_by: author.userId, status: "submitted", origin: "mobile",
          period_start: new Date("2026-06-01"), period_end: new Date("2026-06-30"), cost_center: "Operação", work_order_id: workOrder.id,
          total_amount: 120, advance_amount: 50, reimbursement_amount: 70,
        },
      });
      await admin.expenseItem.create({
        data: { tenant_id: tenantId, report_id: report.id, category_key: "maintenance", maintenance_description: "Conserto de pneu", spent_at: fueledAt, amount: 120 },
      });
      return `/expense-reports/${report.id}`;
    };
    const titles = () => admin.financialTitle.findMany({ where: { tenant_id: tenantId, source_type: "expense_report" } });
    const body = { dueDate: "2026-12-10" };

    const path = await submitted();
    await json(200, call(chief, `${path}/manager-approval`, "POST"));
    assert.equal((await json(404, call(south, `${path}?view=review`))).error.reason, "not_found");
    for (const [action, payload] of [["finance-approval", body], ["return", { reason: "Fora" }], ["rejection", { reason: "Fora" }]] as const) {
      await json(404, call(south, `${path}/${action}`, "POST", payload));
    }
    assert.deepEqual(await titles(), []);
    await Promise.all([0, 1].map(() => json(200, call(north, `${path}/finance-approval`, "POST", body))));
    const [title, ...others] = await titles();
    assert.deepEqual(others, []);
    assert.equal(title!.amount.toFixed(2), "70.00");
    assert.equal(title!.yard_id, yards[0]!.id);
    assert.equal(title!.party_name, "Autor do gasto");
    const steps = await admin.expenseApprovalStep.findMany({ where: { tenant_id: tenantId } });
    assert.deepEqual(steps.map(({ step_type, decision, actor_user_id }) => [step_type, decision, actor_user_id]), [["finance", "approved", north.userId]]);
    const { data: review } = await json(200, call(chief, `${path}?view=review`));
    assert.deepEqual([review.employeeName, review.lastDecision.actorName, review.reimbursement.titleId, review.actions],
      ["Autor do gasto", "Financeiro Norte", title!.id, []]);

    const refused = await submitted();
    await json(200, call(chief, `${refused}/manager-approval`, "POST"));
    const { deriveCompetencia } = await import("../src/config/business-time.js");
    await admin.financialPeriodClose.create({ data: { tenant_id: tenantId, period: deriveCompetencia(new Date()), status: "closed", closed_at: new Date(), closed_by: chief.userId } });
    await json(422, call(north, `${refused}/finance-approval`, "POST", body));
    assert.equal((await admin.expenseReport.findUniqueOrThrow({ where: { id: refused.split("/").at(-1)! } })).status, "approved_manager");
    assert.equal((await titles()).length, 1);
    assert.equal(await admin.expenseApprovalStep.count({ where: { tenant_id: tenantId } }), 1);

    // O aplicativo acompanha a situação: só o próprio autor, com o motivo e sem o nome de quem avaliou.
    await json(200, call(north, `${refused}/return`, "POST", { reason: "Falta o recibo" }));
    const own = await json(200, call(author, `/expense-reports?view=own&report_ids=${refused.split("/").at(-1)}`));
    assert.deepEqual(own.items.map((row: any) => [row.id, row.status, row.lastDecision.reason, "actorName" in row.lastDecision]),
      [[refused.split("/").at(-1), "returned", "Falta o recibo", false]]);
    assert.deepEqual((await json(200, call(chief, `/expense-reports?view=own&report_ids=${refused.split("/").at(-1)}`))).items, []);
  });

  /** Relatório devolvido com os gastos pedidos, na Frota de verdade, pelas rotas do aplicativo. */
  async function returnedReport(...items: Record<string, unknown>[]) {
    const seeded = await seedTenant(["expense_management"]);
    const { tenantId, vehicle, seedActor } = seeded;
    const author = await seedActor("Autor da retirada", [
      "expense_report:read_own", "expense_report:create", "expense_report:update", "expense_report:submit", "expense_sync:write",
    ]);
    const chief = await seedActor("Avaliador", [
      "expense_report:read", "expense_report:approve_manager", "expense_report:approve_finance", "expense_report:return", ...FROTA, ...FINANCEIRO,
      "damages:update", "screen:fleet.damages", "maintenance_orders:update", "screen:fleet.maintenance",
    ]);
    await concederOrganizacao(admin, tenantId, chief.userId);
    const { data: created } = await json(201, call(author, "/expense-reports", "POST", {
      periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operação", advanceAmount: 0,
    }));
    const path = `/expense-reports/${created.id}`;
    const add = async (item: Record<string, unknown>) => String((await json(201, call(author, `${path}/items`, "POST", {
      spentAt: "2026-06-11T10:00:00Z", vehicleId: vehicle.id, ...item,
    }))).data.id);
    const ids: string[] = [];
    for (const item of items) ids.push(await add(item));
    await json(200, call(author, `${path}/submit`, "POST"));
    await json(200, call(chief, `${path}/return`, "POST", { reason: "Corrija o gasto" }));
    const withdraw = (itemId: string, key: string = randomUUID()) => call(author, "/mobile/sync/expense-actions", "POST", {
      actions: [{ clientActionId: key, type: "expense_item.withdraw", payload: { report_id: created.id, item_id: itemId, reason: "Valor digitado errado" } }],
    });
    const state = async () => {
      const [report, rows, fuel, damages, orders, titles] = await Promise.all([
        admin.expenseReport.findUniqueOrThrow({ where: { id: created.id } }),
        admin.expenseItem.findMany({ where: { tenant_id: tenantId }, orderBy: [{ amount: "asc" }, { id: "asc" }] }),
        admin.fuelLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
        admin.damage.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
        admin.maintenanceOrder.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
        admin.financialTitle.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      ]);
      return { report, rows, fuel, damages, orders, titles };
    };
    return { ...seeded, author, chief, path, reportId: String(created.id), ids, add, withdraw, state };
  }
  const fuelItem = { categoryKey: "fuel", amount: 70, fuelLiters: "10", odometerKm: "90000" };
  const damageItem = { categoryKey: "damage", amount: 80, damageDescription: "Retrovisor quebrado" };
  const orderItem = { categoryKey: "maintenance", amount: 90, maintenanceDescription: "Conserto de pneu", odometerKm: "90000" };

  test("T-RDV-RETIRADA-db — a retirada desfaz abastecimento, dano e manutenção no mesmo ato, preserva as linhas e aceita a leitura certa", async () => {
    const scene = await returnedReport(fuelItem, damageItem, orderItem);
    const { tenantId, author, chief, ids, add, withdraw, state, path } = scene;
    const consumption = async () => (await json(200, call(chief, "/fuel-logs/fleet-consumption?from=2026-06-01&through=2026-06-30"))).data.costCents;
    assert.equal(await consumption(), 16_000, "abastecimento e manutenção contam; o dano espera a aprovação");

    for (const id of ids) {
      const key = randomUUID();
      const first = (await json(200, withdraw(id, key))).data.results[0];
      const replay = (await json(200, withdraw(id, key))).data.results[0];
      assert.deepEqual([first.status, first.resultRef, first.replayed, replay.resultRef, replay.replayed], ["processed", id, false, id, true]);
      assert.equal((await json(409, withdraw(id))).error.reason, "item_already_withdrawn");
    }

    const after = await state();
    assert.deepEqual([after.fuel, after.damages, after.orders].map((rows) => rows.map((row) => row.is_active)), [[false], [false], [false]]);
    assert.equal(after.rows.length, 3, "a linha do gasto nunca é apagada");
    for (const row of after.rows) {
      assert.ok(row.withdrawn_at);
      assert.deepEqual([row.withdrawn_by, row.withdrawal_reason], [author.userId, "Valor digitado errado"]);
    }
    assert.equal(after.report.total_amount.toString(), "0");
    assert.equal(await consumption(), 0);
    for (const [route, rows] of [["fuel-logs", after.fuel], ["damages", after.damages], ["maintenance-orders", after.orders]] as const) {
      assert.equal((await json(409, call(chief, `/${route}/${rows[0]!.id}`, "PATCH", { is_active: true }))).error.reason, "expense_withdrawn", route);
    }
    assert.deepEqual(await state(), after, "a reativação recusada não muda nada");
    const audits = await admin.auditLog.findMany({ where: { tenant_id: tenantId, action: "expense_item.withdrawn" } });
    assert.deepEqual(audits.map((row) => row.entity_id).sort(), [...ids].sort(), "uma auditoria por retirada, nenhuma no reenvio");

    assert.equal((await json(422, call(author, `${path}/submit`, "POST"))).error.reason, "empty_report");
    await add({ ...fuelItem, amount: 71, odometerKm: "9000" });
    await add({ ...orderItem, amount: 91, odometerKm: "9000" });
    const { data: sent } = await json(200, call(author, `${path}/submit`, "POST"));
    assert.deepEqual([sent.status, sent.totalAmount], ["submitted", 162]);
  });

  test("T-RDV-RETIRADA-db — quando a Frota ou o Financeiro já avançou, a retirada é recusada e nada muda", async () => {
    type Scene = Awaited<ReturnType<typeof returnedReport>>;
    const paidTitle = (source: "fuel_log" | "maintenance_order", amount: number) => async ({ tenantId, state }: Scene) => {
      const { fuel, orders } = await state();
      await admin.financialTitle.create({
        data: {
          tenant_id: tenantId, direction: "payable", party_type: "other", party_name: "Fornecedor de teste", amount, paid_amount: amount,
          status: "paid", issue_date: new Date("2026-06-11T10:00:00Z"), due_date: new Date("2026-06-11T10:00:00Z"), competencia: "2026-06",
          source_type: source, source_id: (source === "fuel_log" ? fuel : orders)[0]!.id,
        },
      });
    };
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, (scene: Scene) => Promise<unknown>, string]> = [
      ["dano com ordem de conserto", damageItem, async ({ tenantId, vehicle, state }) => admin.maintenanceOrder.create({
        data: { tenant_id: tenantId, vehicle_id: vehicle.id, damage_id: (await state()).damages[0]!.id, type: "corretiva", status: "agendada", description: "Trocar o retrovisor" },
      }), "fleet_effect_advanced"],
      ["dano em tratativa", damageItem, ({ tenantId }) => admin.damage.updateMany({ where: { tenant_id: tenantId }, data: { status: "em_tratativa" } }), "fleet_effect_advanced"],
      ["manutenção com serviço lançado", orderItem, async ({ tenantId, state }) => admin.maintenanceOrderItem.create({
        data: { tenant_id: tenantId, maintenance_order_id: (await state()).orders[0]!.id, item_type: "service", description: "Mão de obra", quantity: 1, unit_value: 30 },
      }), "fleet_effect_advanced"],
      ["conta do abastecimento paga", fuelItem, paidTitle("fuel_log", 70), "fleet_effect_advanced"],
      ["conta da manutenção paga", orderItem, paidTitle("maintenance_order", 90), "fleet_effect_advanced"],
      ["período fechado", fuelItem, ({ tenantId, chief }) => admin.financialPeriodClose.create({ data: { tenant_id: tenantId, period: "2026-06", status: "closed", closed_at: new Date(), closed_by: chief.userId } }), "period_closed"],
    ];
    for (const [label, item, advance, reason] of cases) {
      const scene = await returnedReport(item);
      await advance(scene);
      const before = await scene.state();
      const { error } = await json(409, scene.withdraw(scene.ids[0]!));
      assert.equal(error.reason, reason, label);
      assert.match(error.message, /O gasto não foi retirado; fale com o gestor\./, label);
      assert.deepEqual(await scene.state(), before, `${label}: nada muda`);
    }
  });

  test("T-RDV-RETIRADA-db — retirada × reenvio × aprovação: quem chega depois decide sobre o relatório já atualizado", async () => {
    const { RlsPrismaExpenseManagementRepository } = await import("../src/modules/expense-management/expense-management-prisma.repository.js");
    /**
     * Segura a linha do relatório, enfileira os pedidos um a um na trava e solta: a ordem é a da fila.
     * A trava do produto desiste em 2 s. Por isso cada pedido faz antes o que não depende dela (sessão, permissão) e
     * espera na porta da transação; só com todos na porta eles entram na fila, na ordem.
     */
    const queued = async (reportId: string, requests: ReadonlyArray<() => Promise<Response>>) => {
      const until = async (ready: () => boolean | Promise<boolean>, message: string) => {
        const deadline = Date.now() + 10_000;
        while (!(await ready())) {
          assert.ok(Date.now() < deadline, message);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      };
      const original = RlsPrismaExpenseManagementRepository.prototype.withSyncTransaction;
      const doors: Array<() => void> = [];
      const pending: Promise<Response>[] = [];
      RlsPrismaExpenseManagementRepository.prototype.withSyncTransaction = async function (tenantId, work) {
        if (doors.length < requests.length) await new Promise<void>((resolve) => doors.push(resolve));
        return original.call(this, tenantId, work) as ReturnType<typeof work>;
      };
      try {
        for (const request of requests) {
          pending.push(request());
          await until(() => doors.length === pending.length, `o pedido ${pending.length} não chegou à transação`);
        }
        await admin.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM expense_reports WHERE id = ${reportId}::uuid FOR UPDATE`;
          for (const [index, open] of doors.entries()) {
            open();
            await until(async () => (await snapshotRoleLockWaiters(admin, role!.roleName)).length === index + 1, `o pedido ${index + 1} não chegou à trava do relatório`);
          }
        }, { timeout: 40_000 });
        return (await Promise.all(pending)).map((response) => response.status);
      } finally {
        RlsPrismaExpenseManagementRepository.prototype.withSyncTransaction = original;
        doors.forEach((open) => open());
        await Promise.allSettled(pending);
      }
    };

    // A retirada chega primeiro: reenvio e aprovação já enxergam o total sem ela.
    const first = await returnedReport(fuelItem, orderItem);
    assert.deepEqual(await queued(first.reportId, [
      () => first.withdraw(first.ids[0]!),
      () => call(first.author, `${first.path}/submit`, "POST"),
      () => call(first.chief, `${first.path}/manager-approval`, "POST"),
    ]), [200, 200, 200]);
    let after = await first.state();
    assert.deepEqual([after.report.status, after.report.total_amount.toString(), after.report.reimbursement_amount.toString()], ["approved_manager", "90", "90"]);
    assert.deepEqual([after.fuel[0]!.is_active, after.orders[0]!.is_active], [false, true]);

    // O reenvio chega primeiro: a retirada é recusada e a Frota fica como estava.
    const second = await returnedReport(fuelItem, orderItem);
    assert.deepEqual(await queued(second.reportId, [
      () => call(second.author, `${second.path}/submit`, "POST"),
      () => second.withdraw(second.ids[0]!),
    ]), [200, 409]);
    after = await second.state();
    assert.deepEqual([after.report.status, after.report.total_amount.toString(), after.fuel[0]!.is_active], ["submitted", "160", true]);

    // A aprovação chega primeiro.
    assert.deepEqual(await queued(second.reportId, [
      () => call(second.chief, `${second.path}/manager-approval`, "POST"),
      () => second.withdraw(second.ids[0]!),
    ]), [200, 409]);
    after = await second.state();
    assert.deepEqual([after.report.status, after.report.total_amount.toString(), after.fuel[0]!.is_active], ["approved_manager", "160", true]);

    // Sobrou só o gasto retirado: o reenvio que esperava não manda o relatório vazio.
    const last = await returnedReport(fuelItem);
    assert.deepEqual(await queued(last.reportId, [
      () => last.withdraw(last.ids[0]!),
      () => call(last.author, `${last.path}/submit`, "POST"),
    ]), [200, 422]);
    assert.equal((await last.state()).report.status, "returned");
  });

  test("[FI-09-db] cada organização vê no resumo apenas seus próprios abastecimentos e títulos", async () => {
    const first = await seedTenant();
    const second = await seedTenant();
    const firstAuthor = await first.seedActor("Autor A", [...FROTA, ...FINANCEIRO]);
    const secondAuthor = await second.seedActor("Autor B", [...FROTA, ...FINANCEIRO]);
    await concederOrganizacao(admin, first.tenantId, firstAuthor.userId);
    await concederOrganizacao(admin, second.tenantId, secondAuthor.userId);

    const { data: firstFuel } = await json(201, call(firstAuthor, "/fuel-logs", "POST", {
      ...fuelInput(first.vehicle.id, firstAuthor.userId), total_value: 125.1,
    }));
    const { data: secondFuel } = await json(201, call(secondAuthor, "/fuel-logs", "POST", {
      ...fuelInput(second.vehicle.id, secondAuthor.userId), total_value: 83.27,
    }));
    await json(200, call(firstAuthor, `/fuel-logs/${firstFuel.id}`, "PATCH", { total_value: 92.15 }));

    for (const [actor, fuelId, cents] of [[firstAuthor, firstFuel.id, 9215], [secondAuthor, secondFuel.id, 8327]] as const) {
      const page = await json(200, call(actor, "/fuel-logs"));
      assert.deepEqual(page.items.map(({ id }: { id: string }) => id), [fuelId]);
      const { data: fuelSummary } = await json(200, call(actor, "/fuel-logs/summary"));
      assert.equal(fuelSummary.totalValueCents, cents);
      const { data: financialSummary } = await json(200, call(actor, "/financial-summary"));
      assert.equal(financialSummary.fleet.openAmount, cents / 100);
    }
  });

  test("[FI-10-db] o resumo financeiro soma os títulos do recorte e exclui o cancelado", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const reader = await seedActor("Leitor", [...FROTA, ...FINANCEIRO]);
    await concederOrganizacao(admin, tenantId, reader.userId);
    const logs = Array.from({ length: 120 }, (_, index) => ({
      id: randomUUID(), tenant_id: tenantId, vehicle_id: vehicle.id, operator_id: reader.userId,
      fueled_at: fueledAt, liters: 1, total_value: index === 0 ? "91.23" : "0.29", odometer: 1000 + index,
      payment_mode: "paid_now", payment_due_date: fueledAt,
      station: index === 0 ? "Posto da amostra" : "Outro posto",
    }));
    await admin.fuelLog.createMany({ data: logs });
    await admin.financialTitle.createMany({
      data: logs.map((log, index) => ({
        ...fuelTitles(tenantId), source_id: log.id, direction: "payable", party_type: "other",
        party_name: "Abastecimento de teste", issue_date: fueledAt, due_date: fueledAt, competencia: "2026-01",
        amount: log.total_value, status: index === 0 ? "cancelled" : "open",
      })),
    });

    const page = await json(200, call(reader, "/fuel-logs?limit=20"));
    assert.equal(page.items.length, 20);
    assert.equal(page.pagination.total, 120);
    const { data: fuelSummary } = await json(200, call(reader, "/fuel-logs/summary?limit=20&offset=120"));
    const storedFuel = await admin.fuelLog.aggregate({
      where: { tenant_id: tenantId }, _sum: { total_value: true, liters: true },
    });
    assert.equal(fuelSummary.totalValueCents, Number(storedFuel._sum.total_value!.mul(100).toFixed(0)));
    assert.equal(fuelSummary.totalValueCents, 12_574);
    assert.equal(fuelSummary.liters, Number(storedFuel._sum.liters));

    const stationFilter = "station=Posto%20da%20amostra&payment_mode=paid_now";
    const stationPage = await json(200, call(reader, `/fuel-logs?${stationFilter}`));
    assert.deepEqual(stationPage.items.map(({ id }: { id: string }) => id), [logs[0]!.id]);
    const { data: stationSummary } = await json(200, call(reader, `/fuel-logs/summary?${stationFilter}`));
    assert.equal(stationSummary.totalValueCents, 9_123);
    const { data: differentMode } = await json(200, call(reader, "/fuel-logs/summary?payment_mode=on_account"));
    assert.equal(differentMode.totalValueCents, 0);

    const storedTitles = await admin.financialTitle.aggregate({
      where: { ...fuelTitles(tenantId), status: "open" }, _sum: { amount: true }, _count: true,
    });
    assert.equal(storedTitles._count, 119);
    assert.equal(storedTitles._sum.amount?.toFixed(2), "34.51");
    const { RlsPrismaFinancialSummaryRepository } = await import("../src/modules/financial-summary/financial-summary-prisma.repository.js");
    const finance = await new RlsPrismaFinancialSummaryRepository(role!.client).getSummary({ tenantId, now: fueledAt });
    assert.equal(finance.fleet.monthAmount, Number(storedTitles._sum.amount));
    assert.equal(finance.fleet.openAmount, Number(storedTitles._sum.amount));
    assert.deepEqual(finance.fleet.bySource.find(({ sourceType }) => sourceType === "fuel_log"), {
      sourceType: "fuel_log", monthAmount: 34.51, openAmount: 34.51,
    });
  });

  test("[FI-11-db] Financeiro recebe a conta e o autor, com motorista separado das projeções", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant(["audit", "notifications"]);
    const author = await seedActor("Autor do lançamento", [...FROTA, "users.read"]);
    const driverName = "Motorista F1 de teste";
    const driver = await seedActor(driverName, []);
    // A chave de leitura isolada prova que a permissão da tela também é exigida no resumo.
    const reader = await seedActor("Leitor financeiro", [
      ...FINANCEIRO, "fuel_logs:read", "reports:read", "reports:money:read", "reports:export",
      "audit.read", "notifications:read",
    ]);
    await concederOrganizacao(admin, tenantId, author.userId);
    await concederOrganizacao(admin, tenantId, driver.userId);
    const identifiedReader = await seedActor("Leitor com dados pessoais", [
      ...FINANCEIRO, "parties:read_personal", "reports:read", "reports:money:read", "reports:export",
    ]);
    await concederOrganizacao(admin, tenantId, identifiedReader.userId);
    await concederOrganizacao(admin, tenantId, reader.userId);
    const notice = await admin.notification.create({
      data: {
        tenant_id: tenantId, recipient_user_id: reader.userId, type: "scheduled.notification",
        title: "Aviso de teste", message: "Competência disponível", metadata: {},
      },
    });
    const liters = 32.718291;
    const odometer = 987654;
    const { data: fuel } = await json(201, call(author, "/fuel-logs", "POST", {
      ...fuelInput(vehicle.id, driver.userId), liters, odometer,
    }));
    const stored = await admin.fuelLog.findUniqueOrThrow({ where: { id: fuel.id } });
    assert.equal(stored.operator_id, driver.userId);
    assert.equal(stored.created_by, author.userId);
    const title = await admin.financialTitle.findFirstOrThrow({
      where: { ...fuelTitles(tenantId), source_id: fuel.id, deleted_at: null },
    });
    assert.equal(title.created_by, author.userId);

    const detail = await json(200, call(reader, `/financial-titles/${title.id}`));
    assert.equal(detail.data.description, "Título");
    const identified = await json(200, call(identifiedReader, `/financial-titles/${title.id}`));
    assert.equal(identified.data.description, "Abastecimento da frota");
    assert.equal(detail.data.amount, 312.9);
    assert.equal(detail.data.createdBy, author.userId);
    const list = await json(200, call(reader, "/financial-titles?direction=payable"));
    assert.deepEqual(list.items.map(({ id }: { id: string }) => id), [title.id]);
    const history = await json(200, call(reader, `/financial-titles/${title.id}/history`));
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].kind, "launched");
    assert.deepEqual(history.items[0].actor, { userId: author.userId, name: "Autor do lançamento" });
    const summary = await json(200, call(reader, "/financial-summary"));
    assert.equal(summary.data.fleet.openAmount, 312.9);
    const report = await json(200, call(reader, "/reports/financial-titles?view=payable_open"));
    assert.deepEqual(report.data.items.map(({ id }: { id: string }) => id), [title.id]);
    const exported = await call(reader, "/reports/financial-titles/export?view=payable_open&format=csv");
    const csv = await exported.text();
    assert.equal(exported.status, 200, csv);
    assert.match(exported.headers.get("content-type") ?? "", /text\/csv/);
    assert.match(csv, /;Título;312[.,]90;/);
    assert.doesNotMatch(csv, /Abastecimento da frota/);
    const identifiedExport = await call(identifiedReader, "/reports/financial-titles/export?view=payable_open&format=csv");
    const identifiedCsv = await identifiedExport.text();
    assert.equal(identifiedExport.status, 200, identifiedCsv);
    assert.ok(identifiedExport.headers.get("content-type")?.startsWith("text/csv"));
    assert.match(identifiedCsv, /Abastecimento da frota/);
    const audit = await json(200, call(reader, "/audit-events?action=fuel_log.created"));
    assert.deepEqual(audit.data.map(({ actor_user_id }: { actor_user_id: string }) => actor_user_id), [author.userId]);
    const notices = await json(200, call(reader, "/notifications"));
    assert.ok(notices.data.some(({ id }: { id: string }) => id === notice.id));

    for (const route of ["/fuel-logs/summary", `/fuel-logs/${fuel.id}`]) {
      const denied = await json(403, call(reader, route));
      assert.equal(denied.error.reason, "permission_required");
    }
    for (const [surface, body] of Object.entries({ detail, list, history, summary, report, audit, notices, csv, identifiedCsv })) {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      for (const nonFinancialValue of [vehicle.plate, driverName, driver.userId, String(liters), "32,718291", String(odometer)]) {
        assert.ok(!text.includes(nonFinancialValue), `Detalhe de abastecimento em ${surface}: ${nonFinancialValue}`);
      }
      assert.doesNotMatch(text, /"(?:operator_?id|driver_?id|driver_?name|motorista|plate|placa|liters|litros|odometer|odometer_?km|km)"\s*:/i, surface);
    }
  });

  test("T-F6-MES-DO-CUSTO-db: multa e seguro de dia 01/31 ficam no mês civil, com virada de ano, no centavo", async () => {
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const reader = await seedActor("Leitor da Frota", FROTA);
    await concederOrganizacao(admin, tenantId, reader.userId);

    const fine = (numeroAuto: string, dataInfracao: string, valor: number) => admin.fine.create({
      data: { tenant_id: tenantId, vehicle_id: vehicle.id, numero_auto: numeroAuto,
        data_infracao: new Date(`${dataInfracao}T00:00:00.000Z`), orgao: "DETRAN", valor },
    });
    await fine("A-0701", "2026-07-01", 100.00);
    await fine("A-0731", "2026-07-31", 50.00);
    await fine("A-1231", "2026-12-31", 11.11);
    await fine("A-0101", "2027-01-01", 22.22);
    await admin.insurancePolicy.create({
      data: { tenant_id: tenantId, vehicle_id: vehicle.id, seguradora: "Seguradora", numero_apolice: "P-0701",
        vigencia_inicio: new Date("2026-07-01T00:00:00.000Z"), vigencia_fim: new Date("2027-07-01T00:00:00.000Z"), valor: 200.00 },
    });

    const july = (await json(200, call(reader, "/fuel-logs/fleet-consumption?from=2026-07-01&through=2026-07-31"))).data;
    assert.equal(july.costCents, 35000); // 100.00 + 50.00 + 200.00
    assert.deepEqual(july.groups, [{
      month: "2026-07", vehicleId: vehicle.id, yardId: null, costCents: 35000, recoveredCents: 0, netCents: 35000,
    }]);
    assert.deepEqual(july.byType.map((row: { id: string; costCents: number }) => [row.id, row.costCents]), [
      ["fine", 15000], ["insurance_policy", 20000],
    ]);

    const june = (await json(200, call(reader, "/fuel-logs/fleet-consumption?from=2026-06-01&through=2026-06-30"))).data;
    assert.equal(june.costCents, 0, "a multa de 01/07 vazou para junho");

    const december = (await json(200, call(reader, "/fuel-logs/fleet-consumption?from=2026-12-01&through=2026-12-31"))).data;
    assert.equal(december.costCents, 1111); // só 31/12

    const january = (await json(200, call(reader, "/fuel-logs/fleet-consumption?from=2027-01-01&through=2027-01-31"))).data;
    assert.equal(january.costCents, 2222); // só 01/01
  });
}
