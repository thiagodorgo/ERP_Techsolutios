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
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-FROTA-INTERLIGADA F3 — pátio do dia do gasto, recorte por pátio dos abastecimentos, cartão da frota e faturas, pela rota
// HTTP e sob papel sem superusuário nem bypass de RLS.
const databaseUrl = process.env.DATABASE_URL;
const FLEET = ["fuel_logs:create", "fuel_logs:read", "fuel_logs:update", "screen:fleet.fuel", "fines:create", "fines:read", "screen:fleet.fines"] as const;
const FINANCE = [
  "financial_accounts:create", "financial_accounts:read", "financial_accounts:update", "financial_entries:create", "financial_entries:read",
  "financial_payables:read", "financial_titles:read",
] as const;
type Actor = { readonly userId: string; readonly token: string };

if (!databaseUrl) {
  test("B-FROTA-INTERLIGADA-F3 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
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

  async function call(actor: Actor, method: string, path: string, body?: unknown) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }
  type Reply = Awaited<ReturnType<typeof call>>;
  const ok = (reply: Reply, status = 200) => {
    assert.equal(reply.status, status, JSON.stringify(reply.body));
    return reply.body;
  };
  /** A recusa por pátio é a mesma do inexistente. */
  const refusal = ({ status, body }: Reply) => [status, body.error?.code, body.error?.reason, body.error?.message];

  async function organization() {
    const slug = `frota-f3-${randomUUID()}`;
    const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug, modules: ["vehicles", "finance"] } });
    tenants.push(tenantId);
    const operator = await admin.role.create({ data: { tenant_id: tenantId, key: "operator", name: "Operação", scope: "tenant" } });
    const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "F3" } });
    const yard = async (name: string) =>
      (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name, address: "Endereço de teste" } })).id;
    const [north, south] = [await yard("Pátio Norte"), await yard("Pátio Sul")];

    async function user(scope: "org" | readonly string[], permissions: readonly Permission[] = [...FLEET, ...FINANCE]): Promise<Actor> {
      const { signAccessToken } = await import("../src/modules/auth/index.js");
      const email = `${randomUUID()}@example.invalid`;
      const { id: userId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Pessoa de teste", email, status: "active" } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: operator.id } });
      for (const key of permissions) {
        const permission = await ensurePermission(admin, key);
        await admin.userPermissionGrant.create({ data: {
          tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: "allow",
          starts_at: new Date(Date.now() - 60_000), expires_at: new Date(Date.now() + 86_400_000), reason: "Fixture F3", created_by: userId, updated_by: userId,
        } });
      }
      for (const yardId of scope === "org" ? [null] : scope) {
        await admin.userAccessScope.create({ data: {
          tenant_id: tenantId, user_id: userId, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId, created_by: userId, updated_by: userId,
        } });
      }
      return { userId, token: await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["operator"] }) };
    }

    /** Viatura com as bases dadas, cada uma valendo a partir do instante informado. A última é a de hoje. */
    async function vehicle(...bases: ReadonlyArray<readonly [yardId: string | null, from: string]>) {
      const { id } = await admin.vehicle.create({ data: {
        tenant_id: tenantId, plate: randomUUID().slice(0, 7).toUpperCase(), model: "Viatura de teste", base_yard_id: bases.at(-1)?.[0] ?? null,
      } });
      await admin.vehicleBaseYardHistory.deleteMany({ where: { tenant_id: tenantId, vehicle_id: id } });
      for (const [base_yard_id, from] of bases) {
        await admin.vehicleBaseYardHistory.create({ data: { tenant_id: tenantId, vehicle_id: id, base_yard_id, effective_at: new Date(from) } });
      }
      return id;
    }

    async function account(yardId: string) {
      const { id } = await admin.financialAccount.create({ data: { tenant_id: tenantId, kind: "bank", name: `Conta ${randomUUID()}`, currency: "BRL" } });
      await admin.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: id, yard_id: yardId } });
      return id;
    }

    let odometer = 1000;
    const fuel = (actor: Actor, vehicleId: string, fueledAt: string, extra: Record<string, unknown> = {}) => ({
      vehicle_id: vehicleId, operator_id: actor.userId, fueled_at: fueledAt, fuel_type: "diesel", liters: 10, total_value: 100,
      odometer: odometer += 10, ...extra,
    });
    const titleOf = (sourceId: string) => admin.financialTitle.findFirst({ where: { tenant_id: tenantId, source_id: sourceId, deleted_at: null } });
    const count = async () => ({
      logs: await admin.fuelLog.count({ where: { tenant_id: tenantId } }), titles: await admin.financialTitle.count({ where: { tenant_id: tenantId } }),
    });
    return { tenantId, north, south, user, vehicle, account, fuel, titleOf, count };
  }

  const cardInput = (extra: Record<string, unknown> = {}) => ({
    label: `Cartão ${randomUUID().replace(/\d/g, "x")}`, operator_name: "Operadora de teste", closing_day: 10, due_day: 20, last_digits: "0042", ...extra,
  });

  test("F3H-GATILHO-db toda porta que cria a viatura ou troca a base entra no histórico; outra alteração não", async () => {
    const o = await organization();
    const { id } = await admin.vehicle.create({ data: { tenant_id: o.tenantId, plate: "TSTF301", model: "Teste", base_yard_id: o.north } });
    await admin.vehicle.update({ where: { id }, data: { model: "Outro nome" } });
    await admin.vehicle.updateMany({ where: { id }, data: { base_yard_id: o.south } });
    await admin.vehicle.update({ where: { id }, data: { base_yard_id: null } });
    const rows = await admin.vehicleBaseYardHistory.findMany({ where: { vehicle_id: id }, orderBy: { effective_at: "asc" } });
    assert.deepEqual(rows.map((row) => [row.tenant_id, row.base_yard_id]), [[o.tenantId, o.north], [o.tenantId, o.south], [o.tenantId, null]]);
    const other = await organization();
    const seen = await role!.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${other.tenantId}, true)`;
      return tx.vehicleBaseYardHistory.count({ where: { vehicle_id: id } });
    });
    assert.equal(seen, 0, "o histórico de uma organização não aparece para outra");
  });

  test("F3H-DIA-db abastecimento retroativo e multa nascem no pátio do dia; trocar a base não muda a conta", async () => {
    const o = await organization();
    const actor = await o.user("org");
    // 23h59 do dia 10 em São Paulo: a base do dia 10 já é a nova.
    const vehicleId = await o.vehicle([o.north, "2026-07-01T12:00:00Z"], [o.south, "2026-07-11T02:59:00Z"]);
    const launch = async (day: string) => ok(await call(actor, "POST", "/fuel-logs", o.fuel(actor, vehicleId, day)), 201).data.id as string;
    const july9 = await launch("2026-07-10T02:59:59Z");
    assert.equal((await o.titleOf(july9))?.yard_id, o.north);
    assert.equal((await o.titleOf(await launch("2026-07-10T12:00:00Z")))?.yard_id, o.south);
    const before = await o.titleOf(await launch("2026-06-30T12:00:00Z"));
    assert.ok(before);
    assert.equal(before.yard_id, null, "base desconhecida no dia: conta sem pátio");

    const profile = await admin.operatorProfile.create({ data: { tenant_id: o.tenantId, user_id: actor.userId, full_name: "Condutor de teste" } });
    const fine = ok(await call(actor, "POST", "/fines", {
      vehicle_id: vehicleId, responsible_operator_profile_id: profile.id, numero_auto: "F3-DIA", orgao: "Órgão de teste",
      data_infracao: "2026-07-05T13:00:00.000Z", prazo_pagamento: "2026-08-30T13:00:00.000Z", valor: 120.5,
    }), 201).data;
    assert.equal((await o.titleOf(fine.id))?.yard_id, o.north);

    await admin.vehicle.update({ where: { id: vehicleId }, data: { base_yard_id: null } });
    ok(await call(actor, "PATCH", `/fuel-logs/${july9}`, { total_value: 90 }));
    const kept = await o.titleOf(july9);
    assert.deepEqual([Number(kept?.amount), kept?.yard_id], [90, o.north]);
  });

  test("F3V-RECORTE-db cada pátio vê os seus abastecimentos; o de fora é igual ao inexistente e nada é gravado", async () => {
    const o = await organization();
    const [org, north] = [await o.user("org"), await o.user([o.north])];
    const [mine, theirs, loose] = [await o.vehicle([o.north, "2026-01-01T00:00:00Z"]), await o.vehicle([o.south, "2026-01-01T00:00:00Z"]), await o.vehicle()];
    const launch = async (vehicleId: string, value: number) =>
      ok(await call(org, "POST", "/fuel-logs", o.fuel(org, vehicleId, "2026-07-10T12:00:00Z", { total_value: value })), 201).data.id as string;
    const [a, b, c] = [await launch(mine, 10), await launch(theirs, 1000), await launch(loose, 5)];

    const list = ok(await call(north, "GET", "/fuel-logs"));
    assert.deepEqual(list.items.map((row: { id: string }) => row.id).sort(), [a, c].sort());
    assert.equal(list.pagination.total, 2);
    assert.equal(ok(await call(org, "GET", "/fuel-logs")).pagination.total, 3);
    // Em centavos: R$ 10,00 da própria viatura e R$ 5,00 da sem base; os R$ 1.000,00 da alheia não entram em soma nenhuma.
    const summary = ok(await call(north, "GET", "/fuel-logs/summary")).data;
    assert.deepEqual(
      summary.byVehicle.map((row: { vehicleId: string; totalValueCents: number }) => [row.vehicleId, row.totalValueCents]).sort(),
      [[mine, 1000], [loose, 500]].sort(),
    );
    for (const { totalValueCents } of [summary, ...summary.byMonth, ...summary.byStation, ...summary.byPaymentMode]) assert.equal(totalValueCents, 1500);
    assert.ok(!JSON.stringify(summary).includes(theirs), "a viatura de fora não aparece");
    assert.equal(ok(await call(org, "GET", "/fuel-logs/summary")).data.totalValueCents, 101_500);

    const unknown = randomUUID();
    assert.deepEqual(refusal(await call(north, "GET", `/fuel-logs/${b}`)), refusal(await call(north, "GET", `/fuel-logs/${unknown}`)));
    assert.equal((await call(north, "GET", `/fuel-logs/${b}`)).status, 404);
    assert.deepEqual(refusal(await call(north, "PATCH", `/fuel-logs/${b}`, { total_value: 1 })), refusal(await call(north, "PATCH", `/fuel-logs/${unknown}`, { total_value: 1 })));
    assert.equal(Number((await o.titleOf(b))?.amount), 1000);

    const was = await o.count();
    const fora = await call(north, "POST", "/fuel-logs", o.fuel(north, theirs, "2026-07-10T12:00:00Z"));
    assert.equal(fora.status, 400);
    assert.deepEqual(refusal(fora), refusal(await call(north, "POST", "/fuel-logs", o.fuel(north, unknown, "2026-07-10T12:00:00Z"))));
    assert.deepEqual(await o.count(), was);
    ok(await call(north, "POST", "/fuel-logs", o.fuel(north, mine, "2026-07-10T12:00:00Z")), 201);
  });

  test("F3C-CADASTRO-db só a empresa inteira cadastra; apelido único sob corrida; o banco recusa número de cartão", async () => {
    const o = await organization();
    const [org, north] = [await o.user("org"), await o.user([o.north])];
    assert.equal((await call(north, "POST", "/fleet-cards", cardInput())).status, 403);
    const input = cardInput({ label: "Diesel Norte" });
    const race = await Promise.all([call(org, "POST", "/fleet-cards", input), call(org, "POST", "/fleet-cards", { ...input, label: "diesel norte" })]);
    assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
    const card = race.find(({ status }) => status === 201)!.body.data;
    assert.equal((await call(north, "PATCH", `/fleet-cards/${card.id}`, { due_day: 1 })).status, 403);
    assert.equal(ok(await call(org, "PATCH", `/fleet-cards/${card.id}`, { due_day: 25 })).data.dueDay, 25);
    assert.equal((await call(org, "POST", "/fleet-cards", cardInput({ card_number: "0000000000000000" }))).body.error.reason, "card_number_forbidden");
    for (const data of [{ label: "0000 0000 0000 0000" }, { last_digits: "00000" }, { closing_day: 32 }]) {
      await assert.rejects(admin.fleetCard.update({ where: { id: card.id }, data }));
    }
    const other = await organization();
    const stranger = await other.user("org");
    assert.deepEqual(ok(await call(stranger, "GET", "/fleet-cards")).items, []);
    assert.equal((await call(stranger, "PATCH", `/fleet-cards/${card.id}`, { due_day: 1 })).status, 404);
    const vehicleId = await other.vehicle();
    const foreign = await call(stranger, "POST", "/fuel-logs", other.fuel(stranger, vehicleId, "2026-07-10T12:00:00Z", { payment_mode: "fleet_card", fleet_card_id: card.id }));
    assert.deepEqual([foreign.status, foreign.body.error.reason], [422, "fleet_card_unavailable"]);
  });

  test("F3R-SIMULTANEO-db dois pedidos iguais ao mesmo tempo geram uma conta na fatura; outro cartão com a mesma chave é conflito", async () => {
    const o = await organization();
    const org = await o.user("org");
    const [card, other] = [ok(await call(org, "POST", "/fleet-cards", cardInput()), 201).data, ok(await call(org, "POST", "/fleet-cards", cardInput()), 201).data];
    const request = o.fuel(org, await o.vehicle([o.north, "2026-01-01T00:00:00Z"]), "2026-07-11T12:00:00Z", {
      payment_mode: "fleet_card", fleet_card_id: card.id, client_action_id: randomUUID(),
    });
    const replies = await Promise.all([call(org, "POST", "/fuel-logs", request), call(org, "POST", "/fuel-logs", request)]);
    assert.deepEqual(replies.map(({ status }) => status).sort(), [200, 201], JSON.stringify(replies));
    assert.equal(replies[0]!.body.data.id, replies[1]!.body.data.id);
    assert.deepEqual(await o.count(), { logs: 1, titles: 1 });
    const title = await o.titleOf(replies[0]!.body.data.id);
    assert.deepEqual([title?.yard_id, title?.due_date.toISOString().slice(0, 10)], [o.north, "2026-08-20"]);
    assert.equal((await call(org, "POST", "/fuel-logs", { ...request, fleet_card_id: other.id })).status, 409);
  });

  test("F3FAT-db a fatura é por pátio, paga pela baixa agrupada uma vez só, e conta paga não troca de cartão", async () => {
    const o = await organization();
    const [org, north] = [await o.user("org"), await o.user([o.north])];
    const card = ok(await call(org, "POST", "/fleet-cards", cardInput()), 201).data;
    const twin = ok(await call(org, "POST", "/fleet-cards", cardInput()), 201).data;
    const [a, b, loose] = [await o.vehicle([o.north, "2026-01-01T00:00:00Z"]), await o.vehicle([o.south, "2026-01-01T00:00:00Z"]), await o.vehicle()];
    const buy = async (vehicleId: string, value: number, day = "2026-07-10T12:00:00Z") => ok(await call(org, "POST", "/fuel-logs", o.fuel(org, vehicleId, day, {
      payment_mode: "fleet_card", fleet_card_id: card.id, total_value: value,
    })), 201).data.id as string;
    const first = await buy(a, 10.1);
    await buy(a, 20.2, "2026-07-10T13:00:00Z");
    await buy(b, 1000);
    await buy(loose, 500);
    await buy(a, 7, "2026-07-11T12:00:00Z");

    const all = ok(await call(org, "GET", `/fleet-cards/invoices?fleet_card_id=${card.id}`));
    assert.equal(all.pagination.total, 4);
    const page = ok(await call(north, "GET", "/fleet-cards/invoices"));
    assert.deepEqual(page.items.map((row: Record<string, unknown>) => [row.dueDate, row.yardId, row.yardName, row.purchases, row.totalCents, row.openCents]), [
      ["2026-08-20", o.north, "Pátio Norte", 1, 700, 700], ["2026-07-20", o.north, "Pátio Norte", 2, 3030, 3030],
    ]);
    const cents = Object.values(page.summary as Record<string, { cents: number }>).reduce((sum, row) => sum + row.cents, 0);
    assert.equal(cents, 3730, "o indicador também é só do pátio");

    const titles = (yardId?: string) => `/fleet-cards/invoices/titles?fleet_card_id=${card.id}&due_date=2026-07-20${yardId ? `&yard_id=${yardId}` : ""}`;
    const missing = refusal(await call(north, "GET", titles(randomUUID())));
    assert.equal(missing[0], 404);
    assert.deepEqual(refusal(await call(north, "GET", titles(o.south))), missing);
    assert.deepEqual(refusal(await call(north, "GET", titles())), missing, "conta sem pátio, só a empresa inteira");
    assert.equal(ok(await call(org, "GET", titles())).items.length, 1);
    const items = ok(await call(north, "GET", titles(o.north))).items as Array<{ id: string; amount: number }>;
    assert.deepEqual(items.map(({ amount }) => amount), [10.1, 20.2]);

    const accountId = await o.account(o.north);
    const settle = (client_action_id: string) => call(north, "POST", "/financial-title-settlement-batches", {
      yard_id: o.north, client_action_id, occurred_at: new Date().toISOString(), direction: "out",
      titles: items.map(({ id, amount }) => ({ financial_title_id: id, parts: [{ account_id: accountId, amount, payment_method: "pix" }] })),
    });
    const replies = await Promise.all([settle(randomUUID()), settle(randomUUID())]);
    assert.equal(replies.filter(({ status }) => status === 201).length, 1, JSON.stringify(replies));
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: o.tenantId } }), 2, "a fatura foi paga uma vez");
    const paid = ok(await call(north, "GET", "/fleet-cards/invoices?status=paid"));
    assert.deepEqual(paid.items.map((row: Record<string, unknown>) => [row.dueDate, row.openCents, row.status]), [["2026-07-20", 0, "paid"]]);
    assert.deepEqual(paid.summary.paid, { invoices: 1, cents: 3030 });

    const swap = await call(org, "PATCH", `/fuel-logs/${first}`, { fleet_card_id: twin.id });
    assert.deepEqual([swap.status, swap.body.error.reason], [409, "fleet_cost_already_paid"]);
    assert.equal((await admin.fuelLog.findUniqueOrThrow({ where: { id: first } })).fleet_card_id, card.id);
  });
}
