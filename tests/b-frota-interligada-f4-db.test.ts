import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import pg from "pg";

import type { PrismaClient } from "@prisma/client";
import { deriveCompetencia } from "../src/config/business-time.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;
const FROTA = [
  "maintenance_orders:create", "maintenance_orders:read", "maintenance_orders:update", "screen:fleet.maintenance",
  "fines:create", "fines:read", "fines:update", "screen:fleet.fines", "financial_titles:create",
] as const;
type Actor = { userId: string; token: string };

if (!databaseUrl) {
  test("B-FROTA-INTERLIGADA-F4 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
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

  async function seedTenant() {
    const slug = `frota-f4-${randomUUID()}`;
    const tenant = await admin.tenant.create({
      data: { name: slug, slug, modules: ["vehicles", "finance"] },
    });
    const tenantId = tenant.id;
    tenants.push(tenantId);
    const operatorRole = await admin.role.create({
      data: { tenant_id: tenantId, key: "tenant_admin", name: "Administração", scope: "tenant" },
    });
    const vehicle = await admin.vehicle.create({
      data: { tenant_id: tenantId, plate: "TST4F42", model: "Viatura de teste" },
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
            reason: "Fixture F4", created_by: user.id, updated_by: user.id,
          },
        });
      }
      return {
        userId: user.id,
        token: await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["tenant_admin"] }),
      };
    }

    const author = await seedActor("Autor", FROTA);
    await concederOrganizacao(admin, tenantId, author.userId);
    const driver = await admin.user.create({
      data: { tenant_id: tenantId, email: `${randomUUID()}@example.invalid`, name: "Condutor", status: "active" },
    });
    const profile = await admin.operatorProfile.create({
      data: { tenant_id: tenantId, user_id: driver.id, full_name: "Condutor de teste" },
    });
    return { tenantId, vehicle, author, driver, profile, seedActor };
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

  test("CA-F13-2 banco: ordem nasce com custo ou prazo de orçamento", async () => {
    const { vehicle, author } = await seedTenant();
    const body = { vehicle_id: vehicle.id, type: "corretiva", supplier: "Oficina sintética", description: "Revisão" };
    const refused = await json(422, call(author, "/maintenance-orders", "POST", {
      ...body, next_due_at: "2027-02-21",
    }));
    assert.equal(refused.error.reason, "maintenance_budget_required");

    const invalid = await json(422, call(author, "/maintenance-orders", "POST", {
      ...body, budget_due_date: "2027-02-30",
    }));
    assert.equal(invalid.error.reason, "invalid_budget_due_date");

    const { data: created } = await json(201, call(author, "/maintenance-orders", "POST", {
      ...body, budget_due_date: "2027-02-20",
    }));
    assert.equal(created.cost, null);
    assert.equal(created.budgetDueDate, "2027-02-20");
    assert.equal(created.nextDueAt, null);
    const { data: loaded } = await json(200, call(author, `/maintenance-orders/${created.id}`, "GET"));
    assert.equal(loaded.budgetDueDate, "2027-02-20");
  });

  test("T-F4-OFICINA-db — título parcial, histórico, proteção de movimento e rollback da ordem", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const { data: order } = await json(201, call(author, "/maintenance-orders", "POST", {
      vehicle_id: vehicle.id, type: "preventiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Revisão",
    }));
    const path = `/maintenance-orders/${order.id}`;
    const source = { tenant_id: tenantId, source_type: "maintenance_order", source_id: order.id };
    for (const [item_type, unit_value] of [["service", 101.25], ["product", 27.40], ["stock", 12.35]] as const) {
      await json(201, call(author, `${path}/items`, "POST", { item_type, unit_value, quantity: 1, description: item_type }));
    }
    await json(200, call(author, path, "PATCH", { status: "em_execucao" }));

    const period = await admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: "2026-11", status: "closed", closed_at: new Date(), closed_by: author.userId },
    });
    const completion = { status: "concluida", completed_at: "2026-11-08T13:00:00Z", cost: 900 };
    const currentPeriod = deriveCompetencia(new Date());
    const currentClose = currentPeriod === period.period ? period : await admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: currentPeriod, status: "closed", closed_at: new Date(), closed_by: author.userId },
    });
    const rejected = await json(422, call(author, path, "PATCH", completion));
    assert.equal(rejected.error.reason, "period_closed");
    assert.equal((await admin.maintenanceOrder.findUniqueOrThrow({ where: { id: order.id } })).status, "em_execucao");
    assert.equal(await admin.financialTitle.count({ where: source }), 0);
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId } }), 0);

    await admin.financialPeriodClose.update({ where: { id: period.id }, data: { status: "reopened" } });
    if (currentClose.id !== period.id) {
      await admin.financialPeriodClose.update({ where: { id: currentClose.id }, data: { status: "reopened" } });
    }
    const { data: completed } = await json(200, call(author, path, "PATCH", completion));
    assert.equal(completed.totals.total, 141);
    const title = await admin.financialTitle.findFirstOrThrow({ where: source });
    assert.equal(title.amount.toFixed(2), "128.65");
    assert.equal(title.party_name, "Oficina de teste");
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId, title_id: title.id, kind: "launched" } }), 1);
    await admin.financialTitle.update({ where: { id: title.id }, data: { paid_amount: "1.00", status: "partially_paid" } });

    const blocked = await json(409, call(author, path, "PATCH", { is_active: false }));
    assert.equal(blocked.error.reason, "fleet_cost_already_paid");
    assert.equal((await admin.maintenanceOrder.findUniqueOrThrow({ where: { id: order.id } })).is_active, true);
    const preserved = await admin.financialTitle.findUniqueOrThrow({ where: { id: title.id } });
    assert.equal(preserved.paid_amount.toFixed(2), "1.00");
    assert.equal(preserved.deleted_at, null);
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId, title_id: title.id } }), 1);
  });

  test("T-F5-DANO-db: uma manutenção vinculada preserva o mês fechado e contabiliza uma vez", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-29T14:00:00Z") });
    const { tenantId, vehicle, seedActor } = await seedTenant();
    const actor = await seedActor("Oficina e danos", [...FROTA, "damages:read", "screen:fleet.damages"]);
    await concederOrganizacao(admin, tenantId, actor.userId);
    const damage = await admin.damage.create({
      data: {
        tenant_id: tenantId, vehicle_id: vehicle.id, data: new Date("2026-11-23T15:00:00Z"),
        gravidade: "leve", descricao: "Avaria de teste", discount_status: "no_driver",
      },
    });
    const snapshot = { latest: { cost: 123 }, history: [] };
    const period = await admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: "2026-11", status: "closed", closed_at: new Date(), closed_by: actor.userId, snapshot },
    });
    const body = { vehicle_id: vehicle.id, damage_id: damage.id, type: "corretiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Conserto" };
    const { data: created } = await json(201, call(actor, "/maintenance-orders", "POST", body));
    assert.equal(created.damageId, damage.id);
    const path = `/maintenance-orders/${created.id}`;
    assert.equal((await json(200, call(actor, path))).data.damageId, damage.id);
    const start = await json(200, call(actor, path, "PATCH", { status: "em_execucao" }));
    assert.equal(start.data.status, "em_execucao");
    const completion = { status: "concluida", completed_at: "2026-11-25T13:00:00Z", cost: 98.75 };
    for (const _ of [0, 1]) {
      const { data } = await json(200, call(actor, path, "PATCH", completion));
      assert.equal(data.completedAt, "2026-11-25T13:00:00.000Z");
      assert.deepEqual(data.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
    }
    const titles = await admin.financialTitle.findMany({ where: { tenant_id: tenantId, source_type: "maintenance_order", source_id: created.id } });
    assert.deepEqual(titles.map((title) => [title.competencia, Number(title.amount)]), [["2026-12", 98.75]]);
    assert.deepEqual((await admin.financialPeriodClose.findUniqueOrThrow({ where: { id: period.id } })).snapshot, snapshot);
  });

  test("T-F5-MULTA-TARDIA-db: título e recuperação ficam ligados sem alterar o mês fechado", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-29T14:00:00Z") });
    const { tenantId, vehicle, author, profile } = await seedTenant();
    const snapshot = { latest: { amount: 100 }, history: [] };
    const close = await admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: "2026-11", status: "closed", closed_at: new Date(), closed_by: author.userId, snapshot },
    });
    const { data } = await json(201, call(author, "/fines", "POST", {
      vehicle_id: vehicle.id, responsible_operator_profile_id: profile.id, numero_auto: "F5-TARDIA-DB",
      orgao: "Órgão de teste", data_infracao: "2026-11-09T13:00:00.000Z",
      prazo_pagamento: "2026-11-30T13:00:00.000Z", valor: 120.50,
    }));
    assert.equal(data.dataInfracao, "2026-11-09T13:00:00.000Z");
    assert.deepEqual(data.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
    const titles = await admin.financialTitle.findMany({ where: { tenant_id: tenantId, source_type: "fine", source_id: data.id } });
    assert.deepEqual(titles.map((row) => [row.competencia, row.due_date.toISOString(), Number(row.amount)]), [
      ["2026-12", "2026-11-30T13:00:00.000Z", 120.5],
    ]);
    const recoveries = await admin.professionalStatementEntry.findMany({
      where: { tenant_id: tenantId, source_type: "fine", source_id: data.id, deleted_at: null },
    });
    assert.equal(recoveries.length, 1);
    assert.equal(Number(recoveries[0]?.amount), 120.5);
    assert.deepEqual((await admin.financialPeriodClose.findUniqueOrThrow({ where: { id: close.id } })).snapshot, snapshot);
  });

  test("T-F5-MIGRACAO-db: prefixos revertem e a migração preserva manutenção antiga", async () => {
    const sql = await readFile(new URL("../prisma/migrations/20270110150004_fleet_maintenance_damage/migration.sql", import.meta.url), "utf8");
    const statements = sql.split(";").map((statement) => statement.trim()).filter(Boolean);
    const changes = statements.slice(1, -1);
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query("CREATE TEMP TABLE damages (tenant_id uuid, id uuid, vehicle_id uuid)");
      await db.query("CREATE TEMP TABLE maintenance_orders (tenant_id uuid, id uuid, vehicle_id uuid)");
      const row = { tenant_id: randomUUID(), id: randomUUID(), vehicle_id: randomUUID() };
      await db.query("INSERT INTO pg_temp.maintenance_orders VALUES ($1, $2, $3)", Object.values(row));
      for (let prefix = 0; prefix <= changes.length; prefix++) {
        await assert.rejects(db.query(["BEGIN", ...changes.slice(0, prefix), "SELECT 1 / 0", "COMMIT"].join(";")), { code: "22012" });
        await db.query("ROLLBACK");
        assert.deepEqual((await db.query("SELECT * FROM pg_temp.maintenance_orders")).rows, [row]);
        assert.deepEqual((await db.query("SELECT conname FROM pg_constraint WHERE conrelid = 'pg_temp.damages'::regclass")).rows, []);
      }
      await db.query(sql);
      assert.deepEqual((await db.query("SELECT * FROM pg_temp.maintenance_orders")).rows, [{ ...row, damage_id: null }]);
      const constraint = await db.query(
        "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'pg_temp.maintenance_orders'::regclass AND conname = 'maintenance_orders_damage_fkey'",
      );
      assert.deepEqual(constraint.rows.map(({ definition }) => definition.replace(/pg_temp(?:_\d+)?\./g, "")), [
        "FOREIGN KEY (tenant_id, damage_id, vehicle_id) REFERENCES damages(tenant_id, id, vehicle_id) ON UPDATE CASCADE ON DELETE RESTRICT",
      ]);
    } finally {
      await db.end();
    }
  });

  test("J1-LEGADO-db — edição de multa e reativação de manutenção continuam sem obrigação", async () => {
    const { tenantId, vehicle, author, driver } = await seedTenant();
    const fine = await admin.fine.create({
      data: {
        tenant_id: tenantId, vehicle_id: vehicle.id, driver_id: driver.id, numero_auto: "J1-LEGADO",
        data_infracao: new Date("2026-11-08T13:00:00Z"), prazo_pagamento: new Date("2026-12-08T13:00:00Z"),
        orgao: "Órgão de teste", valor: 100, status: "recebida", created_by: author.userId,
      },
    });
    const maintenance = await admin.maintenanceOrder.create({
      data: {
        tenant_id: tenantId, vehicle_id: vehicle.id, type: "corretiva", status: "concluida",
        completed_at: new Date("2026-11-08T13:00:00Z"), cost: 95, description: "Revisão antiga",
        is_active: false, created_by: author.userId,
      },
    });

    assert.equal(await admin.financialTitle.count({ where: { tenant_id: tenantId } }), 0);
    const { data: edited } = await json(200, call(author, `/fines/${fine.id}`, "PATCH", { valor: 110 }));
    assert.equal(edited.valor, 110);
    await json(200, call(author, `/maintenance-orders/${maintenance.id}`, "PATCH", { is_active: true }));
    assert.equal((await admin.maintenanceOrder.findUniqueOrThrow({ where: { id: maintenance.id } })).is_active, true);
    assert.equal(await admin.financialTitle.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId } }), 0);
  });

  test("T-F7-MULTA-db — seleção confirmada tem rollback e trilha única por origem", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const fines = [];
    for (const [numero_auto, date] of [["F7-01", "2026-10-08"], ["F7-02", "2026-11-08"]]) {
      fines.push(await admin.fine.create({
        data: {
          tenant_id: tenantId, vehicle_id: vehicle.id, numero_auto, orgao: "Órgão de teste",
          data_infracao: new Date(date + "T13:00:00Z"), prazo_pagamento: new Date("2026-12-08T13:00:00Z"),
          valor: 275.25, status: "recebida", created_by: author.userId,
        },
      }));
    }

    const path = "/fines/payable-review";
    const inventory = await json(200, call(author, path));
    const items = inventory.items as Array<{ id: string; amountCents: number; incurredAt: string }>;
    items.sort((left, right) => left.incurredAt.localeCompare(right.incurredAt));
    assert.deepEqual(items.map(({ id }) => id), fines.map(({ id }) => id));
    assert.deepEqual(items.map(({ amountCents }) => amountCents), [27525, 27525]);
    const scope = { tenant_id: tenantId };
    const period = await admin.financialPeriodClose.create({
      data: { ...scope, period: "2026-11", status: "closed", closed_at: new Date(), closed_by: author.userId },
    });
    const rejected = await json(422, call(author, path, "POST", { items }));
    assert.equal(rejected.error.reason, "period_closed");
    assert.equal(await admin.financialTitle.count({ where: scope }), 0);
    assert.equal(await admin.financialTitleChange.count({ where: scope }), 0);

    await admin.financialPeriodClose.update({ where: { id: period.id }, data: { status: "reopened" } });
    const first = await json(200, call(author, path, "POST", { items }));
    const replay = await json(200, call(author, path, "POST", { items }));
    assert.deepEqual(replay.data, first.data);
    assert.equal(await admin.financialTitle.count({ where: scope }), 2);
    assert.equal(await admin.financialTitleChange.count({ where: { ...scope, kind: "launched", actor_user_id: author.userId } }), 2);
  });

  test("T-F7-OFICINA-db — custo do estoque fica fora do título confirmado", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const order = await admin.maintenanceOrder.create({
      data: {
        tenant_id: tenantId, vehicle_id: vehicle.id, type: "corretiva", status: "concluida",
        completed_at: new Date("2026-11-08T13:00:00Z"), cost: 900, supplier: "Oficina",
        description: "Conserto antigo", created_by: author.userId,
      },
    });
    for (const [item_type, unit_value] of [["service", 101.25], ["product", 27.40], ["stock", 12.35]] as const) {
      await admin.maintenanceOrderItem.create({
        data: { tenant_id: tenantId, maintenance_order_id: order.id, item_type, unit_value, quantity: 1, description: item_type },
      });
    }
    const path = "/maintenance-orders/payable-review";
    const { items } = await json(200, call(author, path));
    assert.equal(items.length, 1);
    assert.equal(items[0].amountCents, 12865);
    const first = await json(200, call(author, path, "POST", { items }));
    const replay = await json(200, call(author, path, "POST", { items }));
    assert.deepEqual(replay.data, first.data);
    const titles = await admin.financialTitle.findMany({ where: { tenant_id: tenantId, source_type: "maintenance_order", source_id: order.id } });
    assert.deepEqual(titles.map((title) => title.amount.toFixed(2)), ["128.65"]);
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId, kind: "launched" } }), 1);
  });

  test("Manutenção já paga pelo RDV não abre conta manual nem entra na revisão", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const completedAt = new Date("2026-11-08T13:00:00Z");
    const report = await admin.expenseReport.create({ data: {
      tenant_id: tenantId, employee_user_id: author.userId, created_by: author.userId,
      origin: "mobile", period_start: completedAt, period_end: completedAt, cost_center: "Operação",
    } });
    const item = await admin.expenseItem.create({ data: {
      tenant_id: tenantId, report_id: report.id, category_key: "maintenance", spent_at: completedAt,
      amount: 124.25, vehicle_id: vehicle.id, maintenance_description: "Conserto de pneu",
    } });
    const order = await admin.maintenanceOrder.create({ data: {
      tenant_id: tenantId, vehicle_id: vehicle.id, expense_item_id: item.id,
      type: "corretiva", status: "concluida", workshop_status: "done",
      completed_at: completedAt, cost: 124.25, description: "Conserto de pneu", supplier: "Oficina não informada",
      created_by: author.userId,
    } });
    await admin.expenseItem.update({ where: { id: item.id }, data: { fleet_effect_kind: "maintenance_order", fleet_effect_id: order.id } });
    const path = `/maintenance-orders/${order.id}`;
    const reviewPath = "/maintenance-orders/payable-review";
    assert.equal((await json(200, call(author, path))).data.origin, "expense_report");
    const manual = await json(409, call(author, `${path}/payable`, "POST", {
      amount: 124.25, due_date: "2026-11-30", issue_date: "2026-11-08", party_name: "Oficina não informada", party_type: "other",
    }));
    assert.equal(manual.error.reason, "expense_report_already_paid");
    assert.deepEqual((await json(200, call(author, reviewPath))).items, []);
    await json(409, call(author, reviewPath, "POST", { items: [{
      id: order.id, sourceType: "maintenance_order", amountCents: 12425,
      incurredAt: completedAt.toISOString(), dueDate: completedAt.toISOString(),
      partyName: "Oficina não informada", description: "Manutenção da frota",
    }] }));
    await json(200, call(author, path, "PATCH", { description: "Conserto de pneu traseiro" }));
    await json(422, call(author, path, "PATCH", { status: "em_execucao" }));
    await json(200, call(author, path, "PATCH", { is_active: false }));
    await json(200, call(author, path, "PATCH", { is_active: true }));
    assert.deepEqual((await json(200, call(author, reviewPath))).items, []);
    assert.equal(await admin.financialTitle.count({ where: { tenant_id: tenantId, source_type: "maintenance_order", source_id: order.id } }), 0);
  });

  test("T-F4-MULTA-db — conta do órgão e recuperação separada, com rollback após tentativa de lançar a conta", async () => {
    const { tenantId, vehicle, author, driver, profile, seedActor } = await seedTenant();
    const statementRead = ["professional_statements:read", "screen:fleet.statement", "screen:fleet.statementDetail"] as const;
    const statementReader = await seedActor("Leitor do extrato", statementRead);
    const fineReader = await seedActor("Leitor de multas", [...statementRead, "fines:read", "screen:fleet.fines"]);
    // D-DONO-0101: tenant_admin nasce com Multas. A recusa individual mantém o cenário sem essa tela.
    const fineScreen = await ensurePermission(admin, "screen:fleet.fines");
    await admin.userPermissionGrant.create({ data: {
      tenant_id: tenantId, user_id: statementReader.userId, permission_id: fineScreen.id, effect: "deny",
      starts_at: new Date(Date.now() - 60_000), reason: "Fixture F4 sem Multas",
      created_by: statementReader.userId, updated_by: statementReader.userId,
    } });
    await concederOrganizacao(admin, tenantId, statementReader.userId);
    await concederOrganizacao(admin, tenantId, fineReader.userId);
    const input = {
      vehicle_id: vehicle.id, orgao: "Órgão de teste", valor: 132.51, pontos: 0,
      data_infracao: "2026-11-08T13:00:00Z", prazo_pagamento: "2026-12-08T13:00:00Z",
    };
    const withRecovery = { ...input, numero_auto: "TESTE-2", responsible_operator_profile_id: profile.id };
    const rejected = await json(422, call(author, "/fines", "POST", {
      ...withRecovery, valor: 0.01, responsible_installment_total: 2,
    }));
    assert.equal(rejected.error.reason, "installment_amount_too_small");
    assert.equal(await admin.fine.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.financialTitle.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.financialTitleChange.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.professionalStatementEntry.count({ where: { tenant_id: tenantId } }), 0);

    for (const body of [{ ...input, numero_auto: "TESTE-1", driver_id: driver.id }, withRecovery]) {
      const { data: fine } = await json(201, call(author, "/fines", "POST", body));
      const source = { tenant_id: tenantId, source_type: "fine", source_id: fine.id };
      const original = await admin.financialTitle.findFirstOrThrow({ where: source });
      assert.equal(original.party_name, input.orgao);
      assert.equal(original.due_date.toISOString().slice(0, 10), "2026-12-08");
      assert.equal(original.amount.toFixed(2), "132.51");
      const statement = await admin.professionalStatementEntry.findMany({ where: source });
      assert.deepEqual(statement.map((entry) => [entry.amount.toFixed(2), entry.direction]),
        body === withRecovery ? [["132.51", "debit"]] : []);
      if (body === withRecovery) {
        const groupPath = `/professional-statements/${statement[0]!.group_id}`;
        const { items } = await json(200, call(statementReader, `/professional-statements?operatorProfileId=${profile.id}`));
        assert.deepEqual(items.map(({ description, amount }: { description: string; amount: number }) =>
          [description, amount]), [["Multa", 132.51]]);
        const { data: limited } = await json(200, call(statementReader, groupPath));
        const { data: complete } = await json(200, call(fineReader, groupPath));
        assert.equal(limited.description, "Multa");
        assert.equal(limited.installments[0]?.description, "Multa");
        assert.equal(limited.totalAmount, complete.totalAmount);
        assert.match(complete.description, /TESTE-2/);
      }

      await json(200, call(author, `/fines/${fine.id}`, "PATCH", { orgao: "Órgão corrigido", prazo_pagamento: "2026-12-09T13:00:00Z" }));
      const corrected = await admin.financialTitle.findFirstOrThrow({ where: source });
      assert.equal(corrected.id, original.id);
      assert.equal(corrected.party_name, "Órgão corrigido");
      assert.equal(corrected.due_date.toISOString().slice(0, 10), "2026-12-09");
      assert.equal(await admin.financialTitle.count({ where: source }), 1);
    }
  });

  test("T-F4-OFICINA-G2-db — concluída fecha as portas de item e a corrida com a conclusão preserva o título", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const { data: order } = await json(201, call(author, "/maintenance-orders", "POST", {
      vehicle_id: vehicle.id, type: "preventiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Revisão",
    }));
    const path = `/maintenance-orders/${order.id}`;
    const piece = await admin.inventoryItem.create({
      data: { tenant_id: tenantId, sku: randomUUID(), name: "Correia", unit: "UN", avg_cost: 12.35 },
    });
    await admin.stockMovement.create({
      data: { tenant_id: tenantId, item_id: piece.id, type: "entrada", quantidade_sinalizada: 2, unit_cost: 12.35 },
    });
    for (const [item_type, unit_value] of [["service", 101.25], ["product", 27.40], ["stock", 12.35]] as const) {
      await json(201, call(author, `${path}/items`, "POST", { item_type, unit_value, quantity: 1, description: item_type, stock_item_id: item_type === "stock" ? piece.id : undefined }));
    }
    await json(200, call(author, path, "PATCH", { status: "em_execucao" }));
    await json(200, call(author, path, "PATCH", { status: "concluida", completed_at: "2026-11-08T13:00:00Z", cost: 900 }));
    const source = { tenant_id: tenantId, source_type: "maintenance_order", source_id: order.id };
    assert.equal((await admin.financialTitle.findFirstOrThrow({ where: source })).amount.toFixed(2), "128.65");
    const serviceItem = await admin.maintenanceOrderItem.findFirstOrThrow({
      where: { tenant_id: tenantId, maintenance_order_id: order.id, item_type: "service", deleted_at: null },
    });

    const stockItem = await admin.maintenanceOrderItem.findFirstOrThrow({
      where: { tenant_id: tenantId, maintenance_order_id: order.id, item_type: "stock", deleted_at: null },
    });
    const stockMovements = () => admin.stockMovement.findMany({
      where: { tenant_id: tenantId, item_id: piece.id, source_type: "maintenance_item" },
    });
    const exits = await stockMovements();
    assert.equal(exits.length, 1);
    assert.equal(exits[0]?.source_id, stockItem.id);
    assert.equal(exits[0]?.quantidade_sinalizada.toNumber(), -1);

    const writes = [
      [`${path}/items`, "POST", { item_type: "stock", unit_value: 12.35, quantity: 1, stock_item_id: piece.id, description: "extra" }],
      [`${path}/items/${serviceItem.id}`, "PATCH", { unit_value: 200, quantity: 2 }],
      [`${path}/items/${stockItem.id}`, "DELETE", undefined],
      [path, "PATCH", { supplier: "Outra oficina" }],
      [path, "PATCH", { cost: 850 }],
    ] as const;
    for (const [url, method, body] of writes) {
      const result = await json(409, call(author, url, method, body));
      assert.equal(result.error.reason, "completed_order_locked");
    }
    assert.deepEqual(await stockMovements(), exits);
    assert.equal(await admin.maintenanceOrderItem.count({ where: { tenant_id: tenantId, maintenance_order_id: order.id, deleted_at: null } }), 3);
    assert.equal((await admin.maintenanceOrderItem.findUniqueOrThrow({ where: { id: serviceItem.id } })).unit_value.toFixed(2), "101.25");
    const preserved = await admin.financialTitle.findFirstOrThrow({ where: source });
    assert.equal(preserved.amount.toFixed(2), "128.65");
    assert.equal(preserved.party_name, "Oficina de teste");

    // Corrida inclusão×conclusão: a trava da ordem decide quem vai primeiro; nos DOIS desfechos o título fecha
    // igual à soma dos itens não-estoque ativos (nunca menor que a ordem — repro do julgador).
    const { data: race } = await json(201, call(author, "/maintenance-orders", "POST", {
      vehicle_id: vehicle.id, type: "corretiva", budget_due_date: "2027-02-20", supplier: "Oficina de teste", description: "Corrida",
    }));
    const racePath = `/maintenance-orders/${race.id}`;
    await json(201, call(author, `${racePath}/items`, "POST", { item_type: "service", unit_value: 101.25, quantity: 1, description: "base" }));
    await json(200, call(author, racePath, "PATCH", { status: "em_execucao" }));
    const [completed, concurrent] = await Promise.all([
      call(author, racePath, "PATCH", { status: "concluida", completed_at: "2026-11-08T14:00:00Z", cost: 500 }),
      call(author, `${racePath}/items`, "POST", { item_type: "service", unit_value: 50, quantity: 1, description: "concorrente" }),
    ]);
    const completedText = await completed.text();
    const concurrentText = await concurrent.text();
    assert.equal(completed.status, 200, completedText);
    assert.ok(concurrent.status === 201 || concurrent.status === 409, `status inesperado ${concurrent.status}: ${concurrentText}`);
    if (concurrent.status === 409) assert.equal(JSON.parse(concurrentText).error.reason, "completed_order_locked");

    const raceItems = await admin.maintenanceOrderItem.findMany({
      where: { tenant_id: tenantId, maintenance_order_id: race.id, deleted_at: null },
    });
    const expectedCents = raceItems.filter((item) => item.item_type !== "stock")
      .reduce((sum, item) => sum + Math.round(item.unit_value.toNumber() * item.quantity.toNumber() * 100), 0);
    const raceTitle = await admin.financialTitle.findFirstOrThrow({
      where: { tenant_id: tenantId, source_type: "maintenance_order", source_id: race.id },
    });
    assert.equal(Math.round(Number(raceTitle.amount) * 100), expectedCents);
    assert.equal(raceItems.some((item) => item.description === "concorrente"), concurrent.status === 201);
  });
}
