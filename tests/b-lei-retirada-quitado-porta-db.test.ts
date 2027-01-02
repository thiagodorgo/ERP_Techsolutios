import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEI-RETIRADA-QUITADO — a quitação no balcão e a saída do leilão no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS, pelo
// serviço de cobrança de produção: devendo até o registro, fica; quitado de verdade, sai na mesma operação e não volta a dever.
// Tudo é semeado aqui. Remoção R$ 200,00 e diária R$ 50,00; relógio do ato parado em NOW; valores contados à mão no calendário.
const connectionString = process.env.DATABASE_URL;
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const ENTRY = at("2026-06-12T09:00"); // 10 voltas de 24 h até NOW
const NOW = at("2026-06-22T10:00");
const LATER = at("2026-06-24T10:00");

if (!connectionString) {
  test("B-LEI-RETIRADA-QUITADO porta db exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  let admin: any;
  let role: EphemeralRole;
  let service: import("../src/modules/charging/charge.service.js").ChargeService;
  let world: Awaited<ReturnType<typeof seedOrganization>>;
  const tenants: string[] = [];

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function seedOrganization(tag: string) {
    const slug = `retirada-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const accountId = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const yard = (name: string) => one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
      tenantId, branch, name, accountId);
    const yardX = await yard("Pátio X");
    const user = async (name: string): Promise<ChargeActorContext & { userId: string }> => {
      const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
      await admin.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
        tenantId, userId);
      return {
        tenantId, userId, roles: ["manager"],
        permissions: ["impound:read", "charging:read", "charging:create", "charging:settle"],
      };
    };
    const catalogId = await one(`INSERT INTO service_catalog (tenant_id, name) VALUES ($1::uuid, 'Diária') RETURNING id`, tenantId);
    const tableId = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    await admin.$executeRawUnsafe(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 50, 'test', 'DAILY')`,
      tenantId, tableId, catalogId);
    const profile = (model: string) => one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id)
       VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', $2, 'SIX_MONTHS', $3::uuid) RETURNING id`, tenantId, model, catalogId);
    return {
      tenantId, yardX, accountId,
      operator: await user("operador"),
      profiles: { ROLLING_24H: await profile("ROLLING_24H"), CALENDAR: await profile("CALENDAR") },
    };
  }

  async function seedProcess(entry: Date, model: keyof typeof world.profiles = "ROLLING_24H"): Promise<string> {
    const processId = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', $4, 'Órgão') RETURNING id`,
      world.tenantId, world.profiles[model], world.yardX, entry);
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 200, 200, 'BRL')`,
      world.tenantId, processId);
    return processId;
  }

  const pay = (processId: string, amount: string, paidOn: string, extra: Record<string, unknown> = {}, now = NOW) =>
    service.settle(world.operator, processId, {
      client_action_id: randomUUID(), amount, account_id: world.accountId, payment_method: "pix", occurred_at: paidOn, ...extra,
    }, now);
  const sweep = async (processId: string, when = NOW) => (await service.accrueProcess(world.tenantId, processId, when)).accrued;
  const due = async (processId: string, when = NOW) => (await service.getSettleableDueCents(world.tenantId, processId, when))!.dueCents;

  async function addLot(processId: string): Promise<void> {
    const eventId = await one(
      `INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, $2, now() + interval '30 day', 'DRAFT', 1, gen_random_uuid(), $3::uuid, $3::uuid) RETURNING id`,
      world.tenantId, `Leilão ${randomUUID().slice(0, 8)}`, world.operator.userId);
    await one(
      `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid) RETURNING id`,
      world.tenantId, eventId, processId, world.operator.userId);
  }

  // Preparação do leilão com o período sem diária aberto. `startedAt` em texto para levar os microssegundos do banco.
  async function prepareAuction(processId: string, startedAt: string): Promise<void> {
    await admin.$executeRawUnsafe(`UPDATE impound_processes SET status = 'AUCTION_PREP' WHERE id = $1::uuid`, processId);
    await admin.$executeRawUnsafe(
      `INSERT INTO impound_daily_suspensions (tenant_id, process_id, started_at, reason) VALUES ($1::uuid, $2::uuid, $3::text::timestamptz, 'AUCTION')`,
      world.tenantId, processId, startedAt);
  }

  const picture = async (processId: string) => (await admin.$queryRawUnsafe(
    `SELECT p.status, p.daily_paid_stop_at AS stop, l.withdrawn_at AS withdrawn, s.ended_at AS ended,
            (s.ended_at IS NULL OR s.ended_at >= s.started_at) AS ordered,
            (SELECT count(*)::int FROM impound_manual_settlements m WHERE m.process_id = p.id) AS acts,
            (SELECT count(*)::int FROM custody_events e WHERE e.process_id = p.id AND e.payload->>'reason' = 'settled_before_auction') AS exits
       FROM impound_processes p JOIN auction_lots l ON l.process_id = p.id LEFT JOIN impound_daily_suspensions s ON s.process_id = p.id
      WHERE p.id = $1::uuid`, processId))[0] as {
    status: string; stop: Date | null; withdrawn: Date | null; ended: Date | null; ordered: boolean; acts: number; exits: number;
  };

  async function assertLeftOwingNothing(processId: string): Promise<void> {
    const seen = await picture(processId);
    assert.deepEqual([seen.status, seen.withdrawn !== null, seen.exits, seen.ordered], ["ACTIVE_CUSTODY", true, 1, true]);
    for (const when of [NOW, LATER]) {
      assert.equal(await sweep(processId, when), 0, "nenhuma diária nasce depois de quitado");
      assert.equal(await due(processId, when), 0);
    }
  }

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName);
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const charge = await import("../src/modules/charging/charge.service.js");
    service = await charge.createDefaultChargeService();
    world = await seedOrganization("a");
  });

  after(async () => {
    await role?.drop();
    if (tenants.length > 0) {
      const tables = (await admin.$queryRawUnsafe(
        `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
          WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'`,
      )) as Array<{ table_name: string }>;
      await admin.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const { table_name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, tenants);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
      }, { timeout: 60_000 });
    }
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  for (const posted of [true, false]) {
    test(`P-01 data para trás que deixa dia devido não tira do leilão, no banco (diárias ${posted ? "já lançadas" : "por lançar"})`, async () => {
      const processId = await seedProcess(ENTRY);
      await addLot(processId);
      assert.equal(await sweep(processId, posted ? NOW : at("2026-06-17T23:00")), posted ? 10 : 5);
      await pay(processId, "450.00", "2026-06-17");
      const seen = await picture(processId);
      assert.deepEqual([seen.withdrawn, seen.stop, seen.acts, seen.exits], [null, null, 1, 0], "o dinheiro entra; o veículo fica");
      assert.equal(await sweep(processId), 5);
      assert.equal(await due(processId), 25_000);
      await pay(processId, "250.00", "2026-06-22");
      assert.deepEqual((await picture(processId)).withdrawn, NOW);
      await assertLeftOwingNothing(processId);
    });
  }

  for (const [model, amount] of [["ROLLING_24H", "500.00"], ["CALENDAR", "550.00"]] as const) {
    test(`P-02 em preparação, quitou com data para trás: sai sem dever nada, no banco (${model})`, async () => {
      const processId = await seedProcess(ENTRY, model);
      await addLot(processId);
      await sweep(processId, at("2026-06-18T10:00"));
      await prepareAuction(processId, "2026-06-18T10:00:00-03:00");
      await pay(processId, amount, "2026-06-20");
      const seen = await picture(processId);
      assert.deepEqual([seen.withdrawn, seen.ended], [NOW, NOW], "a retirada vale no registro");
      await assertLeftOwingNothing(processId);
    });
  }

  test("P-03 pagamento anterior ao início do período sem diária: recebe; devendo, fica; quitado o resto, sai", async () => {
    const processId = await seedProcess(ENTRY);
    await addLot(processId);
    await sweep(processId, at("2026-06-18T10:00"));
    await prepareAuction(processId, "2026-06-18T10:00:00-03:00");
    await pay(processId, "400.00", "2026-06-16");
    const seen = await picture(processId);
    assert.deepEqual([seen.status, seen.withdrawn, seen.ended, seen.acts, seen.exits], ["AUCTION_PREP", null, null, 1, 0]);
    assert.equal(await sweep(processId), 2);
    await pay(processId, "100.00", "2026-06-22");
    await assertLeftOwingNothing(processId);
  });

  test("P-04 pagamento de ontem, preparação de hoje, nada mais devido: recebe e sai", async () => {
    const processId = await seedProcess(ENTRY);
    await addLot(processId);
    await sweep(processId, at("2026-06-22T08:00"));
    await prepareAuction(processId, "2026-06-22T08:00:00-03:00");
    await pay(processId, "650.00", "2026-06-21");
    assert.deepEqual((await picture(processId)).ended, NOW);
    await assertLeftOwingNothing(processId);
  });

  test("P-05 período sem diária que começa depois do registro (ato que esperou a trava): a retirada não fica antes dele", async () => {
    const processId = await seedProcess(ENTRY);
    await addLot(processId);
    await sweep(processId);
    await prepareAuction(processId, "2026-06-22T10:00:05.000400-03:00");
    await pay(processId, "700.00", "2026-06-22");
    assert.equal((await picture(processId)).acts, 1);
    await assertLeftOwingNothing(processId);
  });

  for (const missingDay of [true, false]) {
    test(`P-06 acerto de valor zero com dinheiro já pago, no banco: ${missingDay ? "falta diária a lançar, fica" : "nada devido, sai"}`, async () => {
      const processId = await seedProcess(at("2026-06-20T09:00"));
      const dayOne = at("2026-06-21T10:00");
      await addLot(processId);
      assert.equal(await sweep(processId, dayOne), 1);
      const lines = await service.list(world.operator, processId);
      const line = (kind: string) => lines.find((item) => item.kind === kind)!.id;
      await pay(processId, "200.00", "2026-06-21", { charge_ids: [line("REMOVAL")] }, dayOne);
      await service.createManual(world.operator, processId, {
        kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00", adjustment_of_charge_id: line("DAILY"), description: "Dispensa autorizada",
      });
      const when = missingDay ? NOW : dayOne;
      // Com preço disponível o acerto já lança o atraso. Neste ramo, o preço só volta antes da varredura.
      const setDailyPriceActive = (is_active: boolean) => admin.tariff.updateMany({
        where: { tenant_id: world.tenantId, billing_mode: "DAILY" },
        data: { is_active },
      });
      if (missingDay) await setDailyPriceActive(false);
      const act = await service.settle(world.operator, processId, { client_action_id: randomUUID(), amount: "0.00" }, when)
        .finally(async () => {
          if (missingDay) await setDailyPriceActive(true);
        });
      assert.equal(act.kind, "reconciliation");
      assert.equal((await picture(processId)).withdrawn !== null, !missingDay);
      if (missingDay) assert.equal((await picture(processId)).stop, null);
      assert.equal(await sweep(processId, when), missingDay ? 1 : 0);
      assert.equal(await due(processId, when), missingDay ? 5_000 : 0);
    });
  }
}
