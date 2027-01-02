import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach, before, mock } from "node:test";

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
        permissions: ["impound:read", "charging:read", "charging:create", "charging:settle", "charging:reverse_settlement"],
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
      profiles: { ROLLING_24H: await profile("ROLLING_24H"), CALENDAR: await profile("CALENDAR"), DATE_BASED: await profile("DATE_BASED") },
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
       VALUES ($1::uuid, $2, '2027-01-20T13:00:00Z'::timestamptz, 'DRAFT', 1, gen_random_uuid(), $3::uuid, $3::uuid) RETURNING id`,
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


  afterEach(() => mock.timers.reset());
  // Datas fixas em São Paulo: entrada 12/12, preparação 18/12, registro 22/12 e estorno 24/12.
  // Contagem manual de dezembro: CALENDAR inclui 12, 13, 14, 15, 16, 17, 18 e 22, 23, 24 (7 + 3).
  // DATE_BASED conta 13, 14, 15, 16, 17, 18 e 22, 23, 24 (6 + 3).
  // ROLLING_24H: 6 dias e 1 hora mais 2 dias dão 8 períodos completos.
  // Remoção de 200 mais 50 por diária. Em partes, só a remoção foi estornada e somam-se as diárias após a retirada.
  const day = (n: number, hm: string): Date => new Date(at(`2026-12-24T${hm}`).getTime() + n * 86_400_000);
  const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
  const totals = async (id: string) => (await admin.$queryRawUnsafe(`SELECT (SELECT coalesce(sum(m.amount),0)::float FROM impound_manual_settlements m WHERE m.process_id=$1::uuid) pago`, id))[0];
  const cents = (c: number) => (c / 100).toFixed(2);
  const log = (...a: unknown[]) => console.log(...a);
  const full = async (id: string, now: Date, paidOn = ymd(now)) => { const d = await due(id, now); return pay(id, cents(d), paidOn, {}, now); };
  const state = async (id: string) => { const p = await picture(id); return { st: p.status, fora: p.withdrawn !== null, stop: p.stop, fim: p.ended }; };
  // 2/3: preparação; quem quita de uma vez x em partes; estorno depois da saída
  for (const [model, atPrep, esperado, fullDue, partialDue] of [
    ["ROLLING_24H", 6, 8, 60000, 30000],
    ["CALENDAR", 7, 10, 70000, 35000],
    ["DATE_BASED", 6, 9, 65000, 35000],
  ] as const) for (const mode of ["total", "partes", "paga-antes"] as const)
    test(`S3 ${model} ${mode}`, async () => {
      mock.timers.enable({ apis: ["Date"], now: day(-12, "09:00") });
      const id = await seedProcess(day(-12, "09:00"), model); await addLot(id);
      const prep = day(-6, "10:00"), now = day(-2, "10:00"); mock.timers.setTime(prep.getTime()); await sweep(id, prep); await prepareAuction(id, prep.toISOString());
      mock.timers.setTime(now.getTime());
      await sweep(id, now); const devido = await due(id, now); assert.equal(devido, 20000 + atPrep * 5000);
      let first: any;
      if (mode === "partes") {
        const rem = (await service.list(world.operator, id)).find((l) => l.kind === "REMOVAL")!;
        first = await pay(id, "200.00", ymd(now), { charge_ids: [rem.id] }, now);
        const s = await state(id); assert.deepEqual([s.fora, s.stop], [false, null], "parcial não tira nem para");
      }
      const act: any = await full(id, now, mode === "paga-antes" ? ymd(day(-4, "10:00")) : ymd(now));
      const s = await state(id); assert.equal(s.fora, true); const t = await totals(id);
      assert.equal(t.pago * 100, devido, "pagou tudo o que era devido no registro");
      const nada = [await sweep(id, day(0, "10:00")), await due(id, day(0, "10:00"))]; assert.deepEqual(nada, [0, 0]);
      const rec = (mode === "partes" ? first : act).receipt;
      mock.timers.setTime(day(0, "10:00").getTime());
      const r: any = await service.reverseSettlement({ ...world.operator }, id, rec.settlementId, { client_action_id: randomUUID(), reason: "lançada errada" });
      const s2 = await state(id); const real = day(0, "10:00"); await sweep(id, real); const d = await due(id, real);
      const diariasLivro = Number((await admin.$queryRawUnsafe(`SELECT count(*)::int n FROM process_charges WHERE process_id=$1::uuid AND kind='DAILY'`, id))[0].n);
      log("S3", model, mode, { devido, s, s2, d, diariasLivro, esperado, posted: r.reopenedChargeCount });
      assert.equal(s2.stop, null, "o estorno religa a conta"); assert.equal(diariasLivro, esperado);
      assert.equal(d, mode === "partes" ? partialDue : fullDue);
      await full(id, real); assert.deepEqual([await sweep(id, day(4, "10:00")), await due(id, day(4, "10:00"))], [0, 0]);
    });
}
