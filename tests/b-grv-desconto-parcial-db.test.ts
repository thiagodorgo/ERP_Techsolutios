import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-GRV-DESCONTO-PARCIAL, fatia F2, no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS. A correção da entrada passa pela ROTA
// (PATCH /impound-processes/:id); prévia, quitação e saída pelos serviços de produção. Tudo é semeado aqui: roda em banco só
// migrado. Congelado em 22/06/2026 10:00 de São Paulo; remoção R$ 200,00, diária R$ 50,00; valores contados à mão.
const connectionString = process.env.DATABASE_URL;
const at = (local: string): Date => new Date(`${local}:00-03:00`);

if (!connectionString) {
  test("B-GRV-DESCONTO-PARCIAL F2 db exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let tenantId = "";
  let accountId = "";
  let yardId = "";
  let profileId = "";
  let tariffId = "";
  let operator: ChargeActorContext & { userId: string };
  let charge: import("../src/modules/charging/charge.service.js").ChargeService;
  let release: import("../src/modules/release/release.service.js").ReleaseService;
  let impound: import("../src/modules/impound/impound.service.js").ImpoundService;

  const one = async (sql: string, ...params: unknown[]): Promise<string> => ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName);
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, chargeModule, releaseModule] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/release/release.service.js"),
    ]);
    charge = await chargeModule.createDefaultChargeService();
    release = await releaseModule.createDefaultReleaseService();
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const slug = `desconto-parcial-${randomUUID().slice(0, 8)}`;
    tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    accountId = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active) VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    yardId = await one(`INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $3::uuid, 'Pátio', 'Rua 1', $2::uuid) RETURNING id`, tenantId, accountId, branchId);
    const user = (name: string) => one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
    const [userId, approverId] = [await user("operador"), await user("autoriza")];
    for (const id of [userId, approverId]) {
      await admin.$executeRawUnsafe(`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`, tenantId, id);
    }
    operator = {
      tenantId, userId, roles: ["manager"],
      permissions: ["impound:read", "impound:update", "impound:transition", "impound:correct_entry_date", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
    };
    const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
    impound = await createDefaultImpoundService();
    await impound.grantLateEntry(
      { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] } as never,
      { requester_user_id: userId, reason: "Documento recebido após conferência" });
    const catalogId = await one(`INSERT INTO service_catalog (tenant_id, name) VALUES ($1::uuid, 'Diária') RETURNING id`, tenantId);
    const tableId = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    tariffId = await one(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 50, 'test', 'DAILY') RETURNING id`, tenantId, tableId, catalogId);
    profileId = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $2::uuid) RETURNING id`, tenantId, catalogId);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    await role?.drop();
    if (tenantId) {
      const tables = (await admin.$queryRawUnsafe(
        `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
          WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'`,
      )) as Array<{ table_name: string }>;
      await admin.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const { table_name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
      }, { timeout: 60_000 });
    }
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  const E12 = at("2026-06-12T09:00").toISOString();
  const E12_LATER = at("2026-06-12T15:00").toISOString();
  const E14 = at("2026-06-14T09:00").toISOString();

  // Congelado em 22/06 10:00, liberação aberta e aprovada, com as diárias lançadas até o congelamento.
  async function openRelease(entry: string): Promise<string> {
    const processId = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', $4, $5, 'Órgão') RETURNING id`,
      tenantId, profileId, yardId, new Date(entry), at("2026-06-22T10:00"));
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 200, 200, 'BRL')`, tenantId, processId);
    await release.start(operator, processId, { ...recipientForStart, recipient_name: "Quem retira" });
    // Telefone e rua de quem retira: a saída passa a exigi-los (#1061).
    await release.setRecipient(operator, processId, { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" });
    await release.approve(operator, processId, { authority_reference: "AUT", ...(await attachReleaseDocument(operator, processId, admin)) });
    return processId;
  }

  async function correctByRoute(processId: string, enteredAt: string): Promise<{ status: number; body: any }> {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": operator.userId,
        "x-role": "tenant_admin", "x-permissions": operator.permissions.join(","),
      },
      body: JSON.stringify({ entered_at: enteredAt, entry_date_reason: "Correção documental" }),
    });
    return { status: response.status, body: await response.json() };
  }
  async function correct(processId: string, enteredAt: string): Promise<void> {
    const corrected = await correctByRoute(processId, enteredAt);
    assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  }
  const lastDaily = async (processId: string, date: string) =>
    (await charge.list(operator, processId)).filter((line) => line.kind === "DAILY" && line.refDate === date).at(-1)!;
  const adjust = async (processId: string, date: string, amount: string) => charge.createManual(operator, processId, {
    kind: "ADJUSTMENT", unit_amount: amount.replace("-", ""), total_amount: amount, description: "Ajuste autorizado",
    adjustment_of_charge_id: (await lastDaily(processId, date)).id,
  });
  const due = async (processId: string) => (await charge.getSettleableDueCents(tenantId, processId))!.dueCents;
  const pay = (processId: string, amount: string) =>
    charge.settle(operator, processId, { client_action_id: randomUUID(), amount, account_id: accountId, payment_method: "pix" });
  const ledger = (processId: string) => admin.$queryRawUnsafe(
    `SELECT id, kind, period_seq, ref_date::text AS day, description, total_amount::text AS total, adjustment_of_charge_id AS target, settled_at
       FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid ORDER BY id`, tenantId, processId) as Promise<Array<Record<string, any>>>;
  const picture = async (processId: string) => ({
    ledger: await ledger(processId),
    process: await admin.$queryRawUnsafe(
      `SELECT p.entered_at, p.custody_seq_head, p.custody_hash_head, (SELECT count(*)::int FROM custody_events e WHERE e.process_id = p.id) AS events
         FROM impound_processes p WHERE p.id = $1::uuid`, processId),
  });

  type Step = readonly ["entry", string] | readonly ["adjust", string, string];
  test("desconto: casos 1, 2, 5 e 7 no banco, ate a saida", async (t) => {
    const cases: ReadonlyArray<{ label: string; entry: string; steps: readonly Step[]; cents: number; days: readonly number[]; extra: number }> = [
      // 12/06 15:00 a 22/06 10:00: 9 voltas (12 a 20), o 13 dispensado. 200 + 8 × 50.
      { label: "caso 1", entry: E14, steps: [["entry", E12], ["adjust", "2026-06-13", "-50.00"], ["entry", E12_LATER]], cents: 60_000, days: [12, 14, 15, 16, 17, 18, 19, 20], extra: 1 },
      // 200 + 8 × 50 + 30.
      { label: "caso 2", entry: E14, steps: [["entry", E12], ["adjust", "2026-06-13", "-20.00"], ["entry", E12_LATER]], cents: 63_000, days: [12, 13, 14, 15, 16, 17, 18, 19, 20], extra: 1 },
      // 12/06 09:00: 10 voltas (12 a 21). 200 + 9 × 50 + 30.
      { label: "caso 5", entry: E12, steps: [["adjust", "2026-06-13", "-20.00"], ["entry", E14], ["entry", E12]], cents: 68_000, days: [12, 13, 14, 15, 16, 17, 18, 19, 20, 21], extra: 0 },
      // O desconto era do 21, que saiu do período. 200 + 9 × 50.
      { label: "caso 7", entry: E14, steps: [["adjust", "2026-06-21", "-20.00"], ["entry", E12_LATER]], cents: 65_000, days: [12, 13, 14, 15, 16, 17, 18, 19, 20], extra: 1 },
    ];
    for (const item of cases) {
      await t.test(item.label, async () => {
        const processId = await openRelease(item.entry);
        for (const step of item.steps) {
          if (step[0] === "entry") await correct(processId, step[1]);
          else await adjust(processId, step[1], step[2]);
        }
        const amount = (item.cents / 100).toFixed(2);
        assert.equal(await due(processId), item.cents);
        assert.equal((await charge.getStatement(operator, processId)).overAccruedDailies, item.extra, "a mais, na guia");
        const preview = await charge.getSettlementPreview(operator, processId);
        assert.deepEqual([preview.amount, preview.chargeCount, preview.reversedDailyCount], [amount, item.days.length + 1, item.extra]);
        const paid = await pay(processId, amount);
        assert.ok(paid.kind === "settlement" && paid.receipt.version === 2);
        assert.equal(paid.receipt.amount, amount);
        assert.deepEqual(
          paid.receipt.lines.filter((line) => line.kind === "DAILY").map((line) => Number(line.refDate!.slice(-2))).sort((a, b) => a - b), item.days);
        assert.equal((await release.consume(operator, processId)).release.status, "COMPLETED");
      });
    }
  });

  test("T-G02-db: a diária recusa desconto novo acima do líquido, e o histórico cobra o valor da guia", async () => {
    const processId = await openRelease(E14);
    const daily = await lastDaily(processId, "2026-06-14");
    assert.ok(daily);
    const original = await picture(processId);
    await assert.rejects(adjust(processId, "2026-06-14", "-50.01"), {
      statusCode: 422, reason: "charge_discount_exceeds_net", message: /R\$ 50,00/,
    });
    assert.deepEqual(await picture(processId), original);
    assert.equal((await charge.getSettlementPreview(operator, processId)).amount, "600.00");

    await admin.processCharge.create({ data: {
      tenant_id: tenantId, process_id: processId, kind: "ADJUSTMENT", description: "Desconto antigo",
      adjustment_of_charge_id: daily.id, unit_amount: 60, total_amount: -60,
    } });
    const statement = await charge.getStatement(operator, processId);
    assert.deepEqual([statement.total, statement.balance], ["540.00", "550.00"]);
    // Desconto antigo já lançado não trava a cobrança: a guia, a prévia e o recibo dizem o mesmo valor.
    assert.equal((await charge.getSettlementPreview(operator, processId)).amount, "550.00");
    const paid = await pay(processId, "550.00");
    assert.ok(paid.kind === "settlement");
    assert.equal(paid.receipt.amount, "550.00");
  });

  test("desconto: o ajuste mantido e um so, com trilha", async () => {
    const processId = await openRelease(E12);
    await adjust(processId, "2026-06-13", "-20.00");
    await correct(processId, E14);
    await correct(processId, E12);
    const line = await lastDaily(processId, "2026-06-13");
    const adjustmentsOfLine = async (id: string) =>
      (await ledger(processId)).filter((row) => row.target === id).map((row) => [row.description, row.total]);
    assert.deepEqual(await adjustmentsOfLine(line.id), [["Ajuste mantido do dia 13/06/2026", "-20.00"]]);
    const [events] = await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS total, min(payload ->> 'totalAmount') AS amount FROM custody_events
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND type = 'ADJUSTMENT' AND payload ->> 'adjustmentOf' = $3`, tenantId, processId, line.id);
    assert.deepEqual(events, { total: 1, amount: "-20.00" }, "um evento próprio");
    const chain = await impound.verify(operator as never, processId);
    assert.equal(chain.valid, true, JSON.stringify(chain));
    const before = await picture(processId);
    for (const pass of [1, 2]) {
      assert.deepEqual(await charge.accrueProcess(tenantId, processId, new Date()), { examined: true, accrued: 0, errors: 0 }, `varredura ${pass}`);
    }
    assert.deepEqual(await picture(processId), before, "duas varreduras não gravam nada");

    // Outro desconto depois da volta: 30 ao todo, uma vez só. 200 + 9 × 50 + 20.
    await adjust(processId, "2026-06-13", "-10.00");
    await correct(processId, E14);
    await correct(processId, E12);
    assert.deepEqual(await adjustmentsOfLine((await lastDaily(processId, "2026-06-13")).id), [["Ajuste mantido do dia 13/06/2026", "-30.00"]]);
    assert.equal(await due(processId), 67_000);
  });

  test("desconto: tarifa nova menor que o desconto nao deixa o dia negativo", async () => {
    const processId = await openRelease(E12);
    await adjust(processId, "2026-06-13", "-20.00");
    await correct(processId, E14);
    await admin.$executeRawUnsafe(`UPDATE tariffs SET unit_price = 15 WHERE id = $1::uuid`, tariffId);
    try {
      await correct(processId, E12);
    } finally {
      await admin.$executeRawUnsafe(`UPDATE tariffs SET unit_price = 50 WHERE id = $1::uuid`, tariffId);
    }
    // 200 + o 12 a 15 + o 13 a zero (15 − 15) + 14 a 21, 8 × 50.
    assert.equal(await due(processId), 61_500);
    await pay(processId, "615.00");
    assert.equal((await release.consume(operator, processId)).release.status, "COMPLETED");
  });

  test("desconto: nota fiscal viva desfaz a correcao inteira", async () => {
    const processId = await openRelease(E12);
    await adjust(processId, "2026-06-13", "-20.00");
    await correct(processId, E14);
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"); // só para a nota não exigir o cadastro fiscal
      await tx.$executeRawUnsafe(
        `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount, currency, recipient_role, recipient_snapshot,
           classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', 'DRAFT', 10.00, 'BRL', 'OWNER', $5::jsonb, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           '{"serviceCode":"06.04"}'::jsonb, $6::uuid, $7, repeat('a', 64), 'PENDING', $6::uuid, $6::uuid)`,
        tenantId, processId, (await lastDaily(processId, "2026-06-20")).id, yardId, JSON.stringify({ name: "Fulano", documentType: "CPF", document: "52998224725" }),
        operator.userId, `nota-${randomUUID()}`,
      );
    });
    const before = await picture(processId);
    const refused = await correctByRoute(processId, E12);
    assert.deepEqual([refused.status, refused.body.error?.reason], [422, "fiscal_rito_required"], JSON.stringify(refused.body));
    assert.deepEqual(await picture(processId), before, "a entrada, o livro e a trilha ficam como estavam: nem o dia 12 entra");
  });

  test("estorno: caso 1 pago se desfaz e se quita de novo pelo mesmo valor, no banco", async () => {
    const processId = await openRelease(E14);
    await correct(processId, E12);
    await adjust(processId, "2026-06-13", "-50.00");
    await correct(processId, E12_LATER);
    const paid = await pay(processId, "600.00");
    assert.ok(paid.kind === "settlement");
    await charge.reverseSettlement(operator, processId, paid.receipt.settlementId, { client_action_id: randomUUID(), reason: "Quitação lançada por engano" });
    assert.equal(await due(processId), 60_000);
    await pay(processId, "600.00");
    assert.equal((await release.consume(operator, processId)).release.status, "COMPLETED");
  });
}
