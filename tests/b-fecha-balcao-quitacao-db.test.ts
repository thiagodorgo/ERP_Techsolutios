import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-FECHA-BALCAO-QUITACAO-TELA, fatia A — a conta da quitação no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS, pelos
// serviços de produção (cobrança, custódia e liberação). Tudo é semeado aqui dentro: roda em banco só migrado.
// Remoção R$ 200,00 e diária R$ 50,00; todo valor esperado foi contado à mão no calendário.
const connectionString = process.env.DATABASE_URL;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const FROZEN = at("2026-06-22T10:00");
const PAY = at("2026-06-22T10:05");

type Services = {
  readonly charge: import("../src/modules/charging/charge.service.js").ChargeService;
  readonly release: import("../src/modules/release/release.service.js").ReleaseService;
  readonly impound: import("../src/modules/impound/impound.service.js").ImpoundService;
};

if (!connectionString) {
  test("B-FECHA-BALCAO-QUITACAO db exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  let admin: any;
  let role: EphemeralRole;
  let services: Services;
  let world: Awaited<ReturnType<typeof seedOrganization>>;
  let otherOrganization: Awaited<ReturnType<typeof seedOrganization>>;
  const tenants: string[] = [];

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function seedOrganization(tag: string) {
    const slug = `balcao-${tag}-${randomUUID().slice(0, 8)}`;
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
    const yardY = await yard("Pátio Y");
    const user = async (name: string, yardId?: string): Promise<ChargeActorContext & { userId: string }> => {
      const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
      await admin.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`,
        tenantId, userId, yardId ? "YARD" : "ORGANIZATION", yardId ?? null);
      return {
        tenantId, userId, roles: ["manager"],
        permissions: [
          "impound:read", "impound:update", "impound:transition", "impound:correct_entry_date", "late_entry:grant",
          "release:process", "release:approve", "charging:read", "charging:create", "charging:settle",
        ],
      };
    };
    const catalogId = await one(`INSERT INTO service_catalog (tenant_id, name) VALUES ($1::uuid, 'Diária') RETURNING id`, tenantId);
    const tableId = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    await admin.$executeRawUnsafe(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 50, 'test', 'DAILY')`,
      tenantId, tableId, catalogId);
    const profile = (cap: string) => one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id)
       VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', $2, $3::uuid) RETURNING id`, tenantId, cap, catalogId);
    return {
      tenantId, yardX, yardY,
      operator: await user("operador"), approver: await user("autoriza"), yardUser: await user("patio-x", yardX),
      profiles: { SIX_MONTHS: await profile("SIX_MONTHS"), THIRTY_DAYS_LEGACY: await profile("THIRTY_DAYS_LEGACY") },
    };
  }
  type Organization = Awaited<ReturnType<typeof seedOrganization>>;

  async function seedProcess(org: Organization, entry: Date, yardId = org.yardX, cap: keyof Organization["profiles"] = "SIX_MONTHS"): Promise<string> {
    const processId = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', $4, 'Órgão') RETURNING id`,
      org.tenantId, org.profiles[cap], yardId, entry);
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 200, 200, 'BRL')`,
      org.tenantId, processId);
    return processId;
  }

  async function correctEntry(processId: string, entry: Date): Promise<void> {
    const grant = { requester_user_id: world.operator.userId, reason: "Documento recebido após conferência" };
    await services.impound.grantLateEntry(world.approver as never, grant);
    await services.impound.update(world.operator as never, processId, { entered_at: entry.toISOString(), entry_date_reason: "Correção documental" });
  }

  async function waive(processId: string, position: number, description?: string): Promise<void> {
    const dailies = (await services.charge.list(world.operator, processId)).filter((line) => line.kind === "DAILY");
    if (description === undefined) {
      // c89f8ef06 (DAILY_WAIVER_REQUIRES_DESCRIPTION): a criação de dispensa integral agora exige descrição;
      // as dispensas sem descrição destes casos são registros históricos, gravados direto como no caso
      // [null, ...] do teste "linha ja gravada com texto do sistema" (o mesmo critério do teste irmão
      // b-fecha-balcao-quitacao.test.ts ajustado no próprio c89f8ef06).
      await admin.$executeRawUnsafe(
        `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency, adjustment_of_charge_id)
         VALUES ($1::uuid, $2::uuid, 'ADJUSTMENT', 1, 50, -50, 'BRL', $3::uuid)`,
        world.tenantId, processId, dailies[position]!.id);
      return;
    }
    await services.charge.createManual(world.operator, processId, {
      kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00", adjustment_of_charge_id: dailies[position]!.id,
      description,
    });
  }

  const pay = (processId: string, amount: string, extra: Record<string, unknown> = {}, now?: Date) =>
    services.charge.settle(world.operator, processId, { client_action_id: randomUUID(), amount, payment_method: "pix", ...extra }, now);

  async function start(processId: string) {
    await services.release.start(world.operator, processId, { ...recipientForStart, recipient_name: "Quem retira" });
    // Telefone e rua de quem retira: a saída passa a exigi-los (#1061).
    await services.release.setRecipient(world.operator, processId, { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" });
    await services.release.approve(world.operator, processId, { authority_reference: "AUT", ...(await attachReleaseDocument(world.operator, processId, admin)) });
    await services.release.setRecipient(world.operator, processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
    return async () => (await services.release.consume(world.operator, processId)).release.status;
  }

  // Retrato de tudo o que o ato escreve, na organização inteira.
  const counts = async () => (await admin.$queryRawUnsafe(
    `SELECT (SELECT count(*)::int FROM process_charges WHERE tenant_id = $1::uuid) AS charges,
            (SELECT count(*)::int FROM process_charges WHERE tenant_id = $1::uuid AND settled_at IS NOT NULL) AS settled,
            (SELECT count(*)::int FROM financial_titles WHERE tenant_id = $1::uuid) AS titles,
            (SELECT count(*)::int FROM financial_entries WHERE tenant_id = $1::uuid) AS entries,
            (SELECT count(*)::int FROM impound_manual_settlements WHERE tenant_id = $1::uuid) AS acts,
            (SELECT count(*)::int FROM custody_events WHERE tenant_id = $1::uuid) AS events,
            (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1::uuid) AS audits,
            (SELECT max(updated_at)::text FROM impound_processes WHERE tenant_id = $1::uuid) AS touched`, world.tenantId))[0];
  const ledgerTotal = async (processId: string) => (await admin.$queryRawUnsafe(
    `SELECT sum(total_amount)::text AS total FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, world.tenantId, processId))[0].total;
  const accountOf = async (processId: string) => (await services.charge.getSettlementPreview(world.operator, processId)).account!.id;
  const failure = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      const { statusCode, code, reason, message } = error as { statusCode?: number; code?: string; reason?: string; message?: string };
      if (reason === undefined) throw error;
      return { status: statusCode, code, reason, message };
    }
    return { status: 200 };
  };

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName);
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [charge, release, impound] = await Promise.all([
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/release/release.service.js"),
      import("../src/modules/impound/impound.service.js"),
    ]);
    services = {
      charge: await charge.createDefaultChargeService(),
      release: await release.createDefaultReleaseService(),
      impound: await impound.createDefaultImpoundService(),
    };
    world = await seedOrganization("a");
    otherOrganization = await seedOrganization("b");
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

  test("estornada: da correcao da entrada ate a saida no banco", async () => {
    const entry = new Date(Date.now() - 10 * DAY - HOUR);
    const processId = await seedProcess(world, entry);
    const consume = await start(processId);
    await correctEntry(processId, new Date(entry.getTime() + 2 * DAY));
    assert.equal((await services.charge.getSettleableDueCents(world.tenantId, processId))!.dueCents, 60_000, "8 diárias e a remoção");
    const preview = await services.charge.getSettlementPreview(world.operator, processId);
    assert.deepEqual([preview.kind, preview.amount, preview.chargeCount, preview.reversedDailyCount], ["payment", "600.00", 9, 0]);
    await pay(processId, "600.00", { account_id: preview.account!.id });
    assert.equal(await ledgerTotal(processId), "600.00", "a soma do livro é o que foi pago");
    assert.equal((await services.charge.getStatement(world.operator, processId)).overAccruedDailies, 0);
    assert.equal(await consume(), "COMPLETED");
  });

  test("teto: a correcao com a liberacao aberta lanca o fim do teto no banco", async () => {
    const entry = new Date(Date.now() - 200 * DAY - HOUR);
    const processId = await seedProcess(world, entry, world.yardX, "THIRTY_DAYS_LEGACY");
    const consume = await start(processId);
    await correctEntry(processId, new Date(entry.getTime() + 2 * DAY));
    assert.equal((await services.charge.getSettleableDueCents(world.tenantId, processId))!.dueCents, 170_000, "30 diárias e a remoção");
    await pay(processId, "1700.00", { account_id: await accountOf(processId) });
    assert.equal(await consume(), "COMPLETED");
  });

  for (const [label, description] of [["com descrição livre", "Dispensa autorizada"], ["sem descrição", undefined]] as const) {
    test(`dispensa: a varredura respeita e o veiculo sai, no banco (${label})`, async () => {
      const processId = await seedProcess(world, new Date(Date.now() - 10 * DAY - HOUR));
      await services.charge.accrueProcess(world.tenantId, processId, new Date());
      await waive(processId, 3, description);
      for (const pass of [1, 2]) {
        assert.deepEqual(await services.charge.accrueProcess(world.tenantId, processId, new Date()), { examined: true, accrued: 0, errors: 0 }, `varredura ${pass}`);
      }
      const consume = await start(processId);
      const preview = await services.charge.getSettlementPreview(world.operator, processId);
      assert.deepEqual([preview.amount, preview.chargeCount], ["650.00", 10], "9 diárias e a remoção");
      await pay(processId, "650.00", { account_id: preview.account!.id });
      assert.equal(await consume(), "COMPLETED");
    });
  }

  // Entrada 12/06 09:00, 10 diárias, congelado em 22/06 10:00 e entrada corrigida para 14/06 15:00: 7 devidas, 1 a mais.
  async function withExtraDaily(): Promise<string> {
    const processId = await seedProcess(world, at("2026-06-12T09:00"));
    await services.charge.accrueProcess(world.tenantId, processId, FROZEN);
    await admin.$executeRawUnsafe(`UPDATE impound_processes SET status = 'RELEASE_IN_PROGRESS', frozen_at = $2 WHERE id = $1::uuid`, processId, FROZEN);
    await correctEntry(processId, at("2026-06-14T15:00"));
    return processId;
  }

  test("previa: diaria alem do congelamento fica fora do valor", async () => {
    const processId = await withExtraDaily();
    assert.equal((await services.charge.getStatement(world.operator, processId, PAY)).balance, "600.00", "a guia soma as 8 diárias vivas");
    const before = await counts();
    const preview = await services.charge.getSettlementPreview(world.operator, processId, PAY);
    assert.deepEqual(await counts(), before, "a prévia não grava nada");
    assert.deepEqual(
      [preview.amount, preview.chargeCount, preview.reversedDailyCount, preview.account?.name, preview.accountProblem, preview.today, preview.earliestPaidOn],
      ["550.00", 8, 1, "Conta do pátio", null, "2026-06-22", "2026-06-22"],
    );
    const account = { account_id: preview.account!.id };
    assert.equal((await failure(() => pay(processId, "600.00", account, PAY))).reason, "amount_mismatch");
    assert.equal((await failure(() => pay(processId, "550.00", { ...account, occurred_at: "2026-06-21" }, PAY))).reason, "settlement_date_before_freeze");
    assert.equal((await failure(() => pay(processId, "550.00", { ...account, occurred_at: "2026-06-23" }, PAY))).reason, "settlement_date_in_future");
    assert.deepEqual(await counts(), before, "as recusas não gravam nada");

    // Parcial: a remoção sai e a diária a mais FICA; o ato final cobra as 7 e estorna 1.
    const removal = (await services.charge.list(world.operator, processId)).find((line) => line.kind === "REMOVAL")!;
    const partial = await pay(processId, "200.00", { ...account, charge_ids: [removal.id], occurred_at: "2026-06-22" }, PAY);
    assert.ok(partial.kind === "settlement");
    assert.deepEqual([partial.receipt.estornoCount, partial.receipt.paidAt], [0, PAY.toISOString()], "nada é estornado, e hoje vale agora");
    const final = await pay(processId, "350.00", { ...account, occurred_at: "2026-06-22" }, at("2026-06-23T08:00"));
    assert.ok(final.kind === "settlement" && final.receipt.version === 2);
    assert.deepEqual(
      [final.receipt.estornoCount, final.receipt.lines.length, final.receipt.paidAt, final.receipt.billingPeriod],
      [1, 7, "2026-06-23T02:59:59.999Z", { start: "2026-06-14", end: "2026-06-20" }],
    );
    const texts = await admin.$queryRawUnsafe(
      `SELECT description FROM process_charges WHERE process_id = $1::uuid AND kind = 'ADJUSTMENT' ORDER BY created_at, id`, processId);
    // Por extenso, sem importar a lista do código: são os textos que o banco guarda.
    assert.deepEqual(texts.map((row: { description: string }) => row.description), [
      "Estorno de diária sobre-acumulada (correção da data de entrada)",
      "Estorno de diária sobre-acumulada (correção da data de entrada)",
      "Estorno de diária sobre-acumulada (reconciliação de liberação)",
    ]);
  });

  test("dispensa: fora do periodo novo nao ocupa vaga, no banco", async () => {
    // 13/06 dispensada; entrada 12 → 14/06 com a liberação aberta: 14 a 21/06, 8 diárias e a remoção.
    const processId = await seedProcess(world, at("2026-06-12T09:00"));
    await services.charge.accrueProcess(world.tenantId, processId, FROZEN);
    await waive(processId, 1, "Dispensa autorizada");
    await admin.$executeRawUnsafe(`UPDATE impound_processes SET status = 'RELEASE_IN_PROGRESS', frozen_at = $2 WHERE id = $1::uuid`, processId, FROZEN);
    await correctEntry(processId, at("2026-06-14T09:00"));
    assert.equal((await services.charge.getSettleableDueCents(world.tenantId, processId, PAY))!.dueCents, 60_000);
  });

  test("dispensa: linha ja gravada com texto do sistema libera o dia; com outro texto, nao", async () => {
    // Os três textos por extenso, como estão no banco. Entrada 12/06, 10 diárias até 22/06, a de 15/06 zerada.
    for (const [text, accrued, due] of [
      ["Estorno de diária sobre-acumulada (reconciliação de liberação)", 1, 70_000],
      ["Estorno de diária sobre-acumulada (correção da data de entrada)", 1, 70_000],
      ["Estorno: diária já cobrada pelo sistema antigo", 1, 70_000],
      ["Dispensa autorizada", 0, 65_000],
      [null, 0, 65_000],
    ] as const) {
      const processId = await seedProcess(world, at("2026-06-12T09:00"));
      await services.charge.accrueProcess(world.tenantId, processId, FROZEN);
      if (text !== null && accrued === 1) {
        const refused = await failure(() => waive(processId, 3, text));
        assert.deepEqual([refused.status, refused.reason], [422, "reserved_description"], text);
      }
      await admin.$executeRawUnsafe(
        `INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, adjustment_of_charge_id)
         SELECT tenant_id, process_id, 'ADJUSTMENT', $2, 1, 50, -50, 'BRL', id FROM process_charges
          WHERE process_id = $1::uuid AND kind = 'DAILY' AND ref_date = '2026-06-15'`, processId, text);
      assert.equal((await services.charge.accrueProcess(world.tenantId, processId, FROZEN)).accrued, accrued, String(text));
      assert.equal((await services.charge.getSettleableDueCents(world.tenantId, processId, FROZEN))!.dueCents, due, String(text));
    }
  });

  test("dispensa: o estorno automatico no banco recusa texto fora da lista", async () => {
    const processId = await withExtraDaily();
    const { createPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const repository = await createPrismaChargeRepository();
    const daily = (await services.charge.list(world.operator, processId)).filter((line) => line.kind === "DAILY").at(-1)!;
    const before = await counts();
    await assert.rejects(
      repository.reverseDailyCharges({
        tenantId: world.tenantId, processId, description: "Estorno por outro motivo", occurredAt: PAY, actorId: world.operator.userId,
        estornos: [{ dailyChargeId: daily.id, currency: "BRL" }],
      }),
      /SYSTEM_DAILY_REVERSAL_TEXTS/,
    );
    assert.deepEqual(await counts(), before);
  });

  test("previa: outro patio e outra organizacao recebem o mesmo 404", async () => {
    const mine = await seedProcess(world, new Date(Date.now() - HOUR), world.yardX);
    const neighbour = await seedProcess(world, new Date(Date.now() - HOUR), world.yardY);
    const foreign = await seedProcess(otherOrganization, new Date(Date.now() - HOUR));
    const preview = (processId: string, actor: ChargeActorContext = world.yardUser) => () => services.charge.getSettlementPreview(actor, processId);
    assert.equal((await preview(mine)()).amount, "200.00", "o próprio pátio passa");
    assert.equal((await preview(neighbour, world.operator)()).amount, "200.00", "a organização inteira alcança o pátio Y");
    const unknown = await failure(preview(randomUUID()));
    assert.deepEqual([unknown.status, unknown.reason], [404, "process_not_found"]);
    assert.deepEqual(await failure(preview(neighbour)), unknown, "outro pátio");
    assert.deepEqual(await failure(preview(foreign)), unknown, "outra organização");
    assert.deepEqual(await failure(preview(foreign, world.operator)), unknown, "outra organização, para quem vê todos os pátios");
  });
}
