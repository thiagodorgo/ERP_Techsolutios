import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const connectionString = process.env.DATABASE_URL;

after(async () => {
  if (sharedHarness) await cleanup(await sharedHarness);
});

if (!connectionString) {
  test("B-LEG-M09-03c exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T-03c-01: tarifa maior na abertura cria diferença positiva independente", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "70.00", "100.00");
      const view = await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const rows = await h.client.$queryRaw<Array<{ total_amount: string; adjustment_of_charge_id: string | null; client_action_id: string | null }>>`
        SELECT total_amount::text, adjustment_of_charge_id, client_action_id
        FROM process_charges
        WHERE tenant_id = ${seed.tenantId}::uuid AND process_id = ${seed.processId}::uuid AND kind = 'ADJUSTMENT'
      `;
      assert.deepEqual(rows, [{ total_amount: "30.00", adjustment_of_charge_id: seed.removalId, client_action_id: view.release.id }]);
      const itemized = await h.charge.getPublicItemizedSummary(seed.tenantId, seed.processId);
      assert.equal(itemized.totalDueCents, 10_000);
      assert.deepEqual(itemized.items.find((item) => item.kind === "REMOVAL"), { kind: "REMOVAL", subtotalCents: 10_000, count: 1 });
      const ledger = await h.charge.list(seed.actor, seed.processId);
      const [{ stockCappedDueCents }, { buildChargeTermItems }] = await Promise.all([
        import("../src/modules/charging/charge.stock.js"),
        import("../src/modules/charging/charge.term-items.js"),
      ]);
      assert.equal(stockCappedDueCents(ledger, 180), 10_000);
      const term = buildChargeTermItems({ lines: ledger, comments: [], catalog: new Map(), dailyItemCap: 0 });
      assert.equal(term.total, "100.00");
      assert.equal(term.items.find((item) => item.name === "Remoção")?.total, "100.00");
      const attributes = await h.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", h.roleName,
      );
      assert.deepEqual(attributes, [{ rolsuper: false, rolbypassrls: false }]);
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-02: tarifa igual ou menor não cria ajuste nem valor negativo", async () => {
    const h = await bootstrap(connectionString);
    try {
      for (const [entry, exit] of [["100.00", "100.00"], ["100.00", "70.00"]] as const) {
        const seed = await seedProcess(h, entry, exit);
        await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
        const rows = await adjustmentRows(h, seed);
        assert.deepEqual(rows, [], `${entry} → ${exit} não lança ajuste`);
      }
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-03: abrir, revogar e reabrir não dobra a diferença", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "70.00", "100.00");
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      await h.client.$transaction(async (tx) => {
        await tx.impoundRelease.updateMany({ where: { tenant_id: seed.tenantId, process_id: seed.processId }, data: { status: "REVOKED" } });
        await tx.impoundProcess.update({ where: { id: seed.processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
      });
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const rows = await adjustmentRows(h, seed);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.total_amount, "30.00");
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-04: processo sem REMOVAL abre liberação sem ajuste", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "70.00", "100.00");
      await h.client.processCharge.delete({ where: { id: seed.removalId } });
      const view = await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.equal(view.release.status, "IN_PROGRESS");
      assert.deepEqual(await adjustmentRows(h, seed), []);
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-05: outra organização e outro pátio recebem 404 sem ajuste", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "70.00", "100.00");
      await assert.rejects(
        h.release.start({ ...seed.actor, tenantId: randomUUID() }, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" }),
        (error: unknown) => reasonOf(error) === "process_not_found",
      );
      const outsider = await h.withTenantRls(h.client, seed.tenantId, async (tx) => {
        const user = await tx.user.create({ data: { tenant_id: seed.tenantId, name: "Fora do pátio", email: `fora-${randomUUID()}@example.test`, status: "active" } });
        await tx.userAccessScope.create({ data: { tenant_id: seed.tenantId, user_id: user.id, scope_type: "YARD", yard_id: seed.otherYardId, created_by: user.id, updated_by: user.id } });
        return user;
      });
      await assert.rejects(
        h.release.start({ tenantId: seed.tenantId, userId: outsider.id }, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" }),
        (error: unknown) => reasonOf(error) === "process_not_found",
      );
      assert.deepEqual(await adjustmentRows(h, seed), []);
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-06-db: falha diferida no start desfaz dossiê, ajuste, eventos e estado", async () => {
    const h = await bootstrap(connectionString);
    const suffix = randomUUID().replaceAll("-", "");
    const functionName = `m0903c_fail_${suffix}`;
    const triggerName = `m0903c_fail_${suffix}`;
    try {
      const seed = await seedProcess(h, "70.00", "100.00");
      const before = await atomicSnapshot(h, seed);
      await h.client.$executeRawUnsafe(`
        CREATE FUNCTION public.${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.tenant_id = '${seed.tenantId}'::uuid THEN RAISE EXCEPTION 'm0903c controlled failure'; END IF;
          RETURN NEW;
        END $$`);
      await h.client.$executeRawUnsafe(`
        CREATE CONSTRAINT TRIGGER ${triggerName}
        AFTER INSERT ON impound_releases DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION public.${functionName}()`);
      const response = await postJson(h, seed, `/impound-processes/${seed.processId}/release/start`, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.ok(response.status >= 400, `falha controlada precisa responder erro: ${JSON.stringify(response.body)}`);
      assert.deepEqual(await atomicSnapshot(h, seed), before);
    } finally {
      await h.client.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON impound_releases`);
      await h.client.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public.${functionName}()`);
      await teardown(h);
    }
  });

  test("T-03c-07-db: REMOVAL quitada mantém carimbo e diferença tem saldo e quitação próprios", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "70.00", "100.00");
      const accountId = await seedAccount(h, seed.tenantId);
      assert.equal((await settleViaRoute(h, seed, accountId, "70.00", [seed.removalId])).status, 200);
      const removalBefore = await removalSnapshot(h, seed);
      const started = await postJson(h, seed, `/impound-processes/${seed.processId}/release/start`, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.equal(started.status, 201);
      assert.equal((await postJson(h, seed, `/impound-processes/${seed.processId}/release/recipient`, { recipient_phone: "11987654321", recipient_street: "Rua Um" })).status, 200);
      const releaseRows = await h.client.$queryRawUnsafe<Array<{ id: string }>>(
        "SELECT id FROM impound_releases WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND status IN ('IN_PROGRESS','AUTHORIZED')",
        seed.tenantId,
        seed.processId,
      );
      assert.equal(releaseRows.length, 1);
      assert.equal((await postJson(h, seed, `/impound-processes/${seed.processId}/release/approve`, { authority_reference: "AUT-03C", ...(await attachReleaseDocument(seed, seed.processId, h.client)) })).status, 200);
      const adjustments = await adjustmentRows(h, seed);
      assert.equal(adjustments.length, 1);
      assert.equal(adjustments[0]!.total_amount, "30.00");
      const statement = await h.charge.getStatement(seed.actor, seed.processId);
      assert.equal(statement.balance, "30.00");
      assert.equal(statement.subtotals.find((item) => item.kind === "ADJUSTMENT")?.balance, "30.00");
      const blocked = await postJson(h, seed, `/impound-processes/${seed.processId}/release/consume`, {});
      assert.equal(blocked.status, 409);
      assert.equal(errorReason(blocked.body), "release_debts_unsettled");
      assert.equal((await settleViaRoute(h, seed, accountId, "30.00", [await adjustmentId(h, seed)])).status, 200);
      const completed = await postJson(h, seed, `/impound-processes/${seed.processId}/release/consume`, {});
      assert.equal(completed.status, 200);
      assert.deepEqual(await removalSnapshot(h, seed), removalBefore);
      const paidAdjustment = await adjustmentRows(h, seed);
      assert.ok(paidAdjustment[0]!.settled_at);
      assert.equal(releaseRows[0]!.id, adjustments[0]!.client_action_id);
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-08-db: tarifa sobe entre start e consume, diferença persiste e bloqueia a saída", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "70.00", "70.00");
      const accountId = await seedAccount(h, seed.tenantId);
      assert.equal((await settleViaRoute(h, seed, accountId, "70.00", [seed.removalId])).status, 200);
      assert.equal((await postJson(h, seed, `/impound-processes/${seed.processId}/release/start`, { ...recipientForStart, recipient_name: "Pessoa recebedora" })).status, 201);
      assert.equal((await postJson(h, seed, `/impound-processes/${seed.processId}/release/recipient`, { recipient_phone: "11987654321", recipient_street: "Rua Um" })).status, 200);
      assert.equal((await postJson(h, seed, `/impound-processes/${seed.processId}/release/approve`, { authority_reference: "AUT-03C", ...(await attachReleaseDocument(seed, seed.processId, h.client)) })).status, 200);
      assert.deepEqual(await adjustmentRows(h, seed), []);
      await rezoneTariff(h, seed, "100.00");
      const blocked = await postJson(h, seed, `/impound-processes/${seed.processId}/release/consume`, {});
      assert.equal(blocked.status, 409);
      assert.equal(errorReason(blocked.body), "release_debts_unsettled");
      const adjustments = await adjustmentRows(h, seed);
      assert.equal(adjustments.length, 1);
      assert.equal(adjustments[0]!.total_amount, "30.00");
      assert.equal((await settleViaRoute(h, seed, accountId, "30.00", [await adjustmentId(h, seed)])).status, 200);
      const completed = await postJson(h, seed, `/impound-processes/${seed.processId}/release/consume`, {});
      assert.equal(completed.status, 200);
      assert.equal((await adjustmentRows(h, seed)).length, 1, "retry não dobra a diferença");
    } finally {
      await teardown(h);
    }
  });

  // EMENDA EM-QUITADA-2 (A-01, PR #939): ajuste manual (client_action_id NULL) fica fora da base do reajuste de saída.
  const revertRelease = async (h: Harness, seed: { tenantId: string; processId: string }) => {
    await h.client.$transaction(async (tx) => {
      await tx.impoundRelease.updateMany({ where: { tenant_id: seed.tenantId, process_id: seed.processId }, data: { status: "REVOKED" } });
      await tx.impoundProcess.update({ where: { id: seed.processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
    });
  };
  const shape = (rows: Awaited<ReturnType<typeof adjustmentRows>>) => rows.map((r) => [r.total_amount, r.client_action_id !== null]);

  test("T-03c-PROBE-A: desconto manual preservado + tarifa igual não muda o saldo", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "100.00", "100.00");
      await h.charge.createManual(seed.actor, seed.processId, { kind: "ADJUSTMENT", unit_amount: "20.00", total_amount: "-20.00", adjustment_of_charge_id: seed.removalId, description: "desconto autorizado" });
      const antes = await h.charge.getStatement(seed.actor, seed.processId);
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const depois = await h.charge.getStatement(seed.actor, seed.processId);
      assert.equal(antes.balance, "80.00");
      assert.equal(depois.balance, "80.00", "tarifa igual não pode desfazer o desconto");
      assert.deepEqual(shape(await adjustmentRows(h, seed)), [["-20.00", false]], "desconto intacto e nenhum reajuste");
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-PROBE-B: estorno total manual preservado + tarifa igual não muda o saldo", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "100.00", "100.00");
      await h.charge.createManual(seed.actor, seed.processId, { kind: "ADJUSTMENT", unit_amount: "100.00", total_amount: "-100.00", adjustment_of_charge_id: seed.removalId, description: "remoção indevida estornada" });
      const antes = await h.charge.getStatement(seed.actor, seed.processId);
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const depois = await h.charge.getStatement(seed.actor, seed.processId);
      assert.equal(antes.balance, "0.00");
      assert.equal(depois.balance, "0.00", "tarifa igual não pode desfazer o estorno");
      assert.deepEqual(shape(await adjustmentRows(h, seed)), [["-100.00", false]], "estorno intacto e nenhum reajuste");
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-PROBE-C: acréscimo manual + tarifa maior cobra só a diferença de tarifa", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "100.00", "130.00");
      await h.charge.createManual(seed.actor, seed.processId, { kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "50.00", adjustment_of_charge_id: seed.removalId, description: "acréscimo autorizado" });
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const rows = await adjustmentRows(h, seed);
      assert.deepEqual(rows.filter((r) => r.client_action_id !== null).map((r) => r.total_amount), ["30.00"], "só a diferença de tarifa");
      assert.deepEqual(rows.filter((r) => r.client_action_id === null).map((r) => r.total_amount), ["50.00"], "acréscimo manual intacto");
      assert.equal((await h.charge.getStatement(seed.actor, seed.processId)).balance, "180.00");
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-PROBE-D: desconto manual + tarifa maior cobra só a diferença e mantém o desconto", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "100.00", "130.00");
      await h.charge.createManual(seed.actor, seed.processId, { kind: "ADJUSTMENT", unit_amount: "20.00", total_amount: "-20.00", adjustment_of_charge_id: seed.removalId, description: "desconto autorizado" });
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.deepEqual(shape(await adjustmentRows(h, seed)), [["-20.00", false], ["30.00", true]]);
      assert.equal((await h.charge.getStatement(seed.actor, seed.processId)).balance, "110.00");
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-PROBE-E: desconto manual + tarifa maior, abrir→revogar→abrir não dobra nem re-soma", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "100.00", "130.00");
      await h.charge.createManual(seed.actor, seed.processId, { kind: "ADJUSTMENT", unit_amount: "20.00", total_amount: "-20.00", adjustment_of_charge_id: seed.removalId, description: "desconto autorizado" });
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      await revertRelease(h, seed);
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.deepEqual(shape(await adjustmentRows(h, seed)), [["-20.00", false], ["30.00", true]]);
      assert.equal((await h.charge.getStatement(seed.actor, seed.processId)).balance, "110.00");
    } finally {
      await teardown(h);
    }
  });

  test("T-03c-PROBE-F: dispensa manual do reajuste sobrevive a revogar→abrir", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seed = await seedProcess(h, "100.00", "130.00");
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.equal(typeof (await adjustmentId(h, seed)), "string");
      await h.charge.createManual(seed.actor, seed.processId, { kind: "ADJUSTMENT", unit_amount: "30.00", total_amount: "-30.00", adjustment_of_charge_id: seed.removalId, description: "dispensa do reajuste de saída" });
      const antes = await h.charge.getStatement(seed.actor, seed.processId);
      await revertRelease(h, seed);
      await h.release.start(seed.actor, seed.processId, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const depois = await h.charge.getStatement(seed.actor, seed.processId);
      assert.equal(antes.balance, "100.00");
      assert.equal(depois.balance, "100.00", "a dispensa manual não pode ser desfeita");
      assert.deepEqual(shape(await adjustmentRows(h, seed)), [["30.00", true], ["-30.00", false]]);
    } finally {
      await teardown(h);
    }
  });
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;
let sharedHarness: Promise<Awaited<ReturnType<typeof bootstrapFresh>>> | undefined;

async function bootstrap(databaseUrl: string) {
  sharedHarness ??= bootstrapFresh(databaseUrl);
  return sharedHarness;
}

async function bootstrapFresh(databaseUrl: string) {
  const [{ createPrismaClient }, { withTenantRls }, { createEphemeralRole }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("./helpers/auth-identity-fixture.js"),
  ]);
  const admin = createPrismaClient(databaseUrl);
  const role = await createEphemeralRole(admin, databaseUrl);
  (globalThis as { prisma?: unknown }).prisma = role.client;
  const [releaseModule, chargeModule] = await Promise.all([
    import("../src/modules/release/release.service.js"),
    import("../src/modules/charging/charge.service.js"),
  ]);
  releaseModule.resetReleaseRuntimeForTests();
  chargeModule.resetChargeRuntimeForTests();
  const release = await releaseModule.createDefaultReleaseService();
  const charge = await chargeModule.createDefaultChargeService();
  const [{ default: express }, { createReleaseRouter }, { createChargeRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/release/release.routes.js"),
    import("../src/modules/charging/charge.routes.js"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createReleaseRouter(async () => release));
  app.use("/api/v1", createChargeRouter(async () => charge));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as { port: number };
  return {
    client: admin,
    role,
    roleName: role.roleName,
    withTenantRls,
    release,
    charge,
    server,
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    tenantIds: [] as string[],
  };
}

async function seedProcess(h: Harness, removalAmount: string, exitAmount: string) {
  const marker = randomUUID().replaceAll("-", "").slice(0, 12);
  const tenant = await h.client.tenant.create({ data: { name: `M0903c ${marker}`, slug: `m0903c-${marker}` } });
  h.tenantIds.push(tenant.id);
  return h.withTenantRls(h.client, tenant.id, async (tx) => {
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Perfil ${marker}`, scope: "PUBLIC_AGREEMENT" } });
    const branch = await tx.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${marker}`, code: `F-${marker}`, kind: "FILIAL", status: "active" } });
    const yard = await tx.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: `Patio ${marker}`, address: "Endereco A" } });
    const otherYard = await tx.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: `Outro patio ${marker}`, address: "Endereco B" } });
    const service = await tx.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Remocao ${marker}`, service_type: "reboque", custody_profile_id: profile.id } });
    const table = await tx.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela ${marker}`, currency: "BRL", status: "published", is_active: true } });
    const tariff = await tx.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id, service_catalog_id: service.id, name: "Remocao", unit_price: exitAmount, currency: "BRL", origin: "test", status: "active", is_active: true } });
    const process = await tx.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_plate: "ABC1D23",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      tenant_id: tenant.id, profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade", vehicle_unidentified: true,
      unidentified_reason: "Teste", status: "ACTIVE_CUSTODY", entered_at: new Date(), custody_seq_head: 1,
      custody_hash_head: "b".repeat(64), regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5,
      regime_notice_edict_day: 10, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    await tx.custodyEvent.create({ data: { tenant_id: tenant.id, process_id: process.id, seq: 1, type: "STATUS_CHANGE", payload: { from: null, to: "ACTIVE_CUSTODY" }, occurred_at: new Date(), prev_hash: "a".repeat(64), hash: "b".repeat(64) } });
    const user = await tx.user.create({ data: { tenant_id: tenant.id, name: "Operador", email: `operador-${marker}@example.test`, status: "active" } });
    await tx.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const removal = await tx.processCharge.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: removalAmount, total_amount: removalAmount, currency: "BRL", tariff_id: tariff.id, service_catalog_id: service.id, client_action_id: randomUUID(), created_by: user.id, updated_by: user.id } });
    return {
      tenantId: tenant.id,
      processId: process.id,
      removalId: removal.id,
      tariffId: tariff.id,
      serviceId: service.id,
      tableId: table.id,
      yardId: yard.id,
      otherYardId: otherYard.id,
      actor: { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "charging:settle", "screen:impound_charges", "screen:impound_settlement"] },
    };
  });
}

async function teardown(h: Harness): Promise<void> {
  void h;
}

async function cleanup(h: Harness): Promise<void> {
  try {
    for (const tenantId of h.tenantIds) {
      await h.client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const table of ["impound_manual_settlement_lines", "impound_manual_settlements", "financial_entries", "financial_cash_sessions", "financial_titles", "financial_period_closes", "financial_accounts", "release_requirement_checks", "impound_releases", "attachments", "process_charges", "impound_outbox_events", "custody_events", "impound_processes", "tariffs", "price_tables", "service_catalog", "jurisdiction_profiles", "user_access_scopes", "users", "audit_logs", "yards", "branches"]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
        }
      });
      await h.client.tenant.deleteMany({ where: { id: tenantId } });
    }
  } finally {
    await new Promise<void>((resolve) => h.server.close(() => resolve()));
    await h.role.drop();
    delete (globalThis as { prisma?: unknown }).prisma;
    await h.client.$disconnect();
  }
}

async function adjustmentRows(h: Harness, seed: { tenantId: string; processId: string }) {
  return h.client.$queryRawUnsafe<Array<{ total_amount: string; adjustment_of_charge_id: string | null; client_action_id: string | null; settled_at: Date | null }>>(
    "SELECT total_amount::text, adjustment_of_charge_id, client_action_id, settled_at FROM process_charges WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND kind='ADJUSTMENT' ORDER BY created_at, id",
    seed.tenantId,
    seed.processId,
  );
}

function reasonOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? (error as { reason?: string }).reason : undefined;
}

async function seedAccount(h: Harness, tenantId: string): Promise<string> {
  const account = await h.withTenantRls(h.client, tenantId, (tx) => tx.financialAccount.create({ data: {
    tenant_id: tenantId, name: `Caixa ${randomUUID()}`, kind: "cash", currency: "BRL",
    opening_balance: 0, status: "active", is_active: true,
  } }));
  // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta CADASTRADA do pátio do processo; a conta do teste é a
  // conta cadastrada dos pátios da organização.
  await h.client.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account.id, tenantId);
  await abrirCaixa(h.client, tenantId, account.id); // B-J4: receber em dinheiro exige caixa (D-DONO-2212-CINCO, item 3)
  return account.id;
}

async function settle(h: Harness, seed: Awaited<ReturnType<typeof seedProcess>>, accountId: string, amount: string, chargeIds: readonly string[]) {
  return h.charge.settle(seed.actor, seed.processId, {
    account_id: accountId,
    payment_method: "cash",
    amount,
    client_action_id: randomUUID(),
    charge_ids: chargeIds,
  });
}

async function postJson(
  h: Harness,
  seed: Awaited<ReturnType<typeof seedProcess>>,
  path: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const versioned = /^(\/impound-processes\/[^/]+\/release)\/(?:recipient|transport|consume)$/.exec(path);
  if (versioned) {
    const read = await fetch(`${h.baseUrl}${versioned[1]}`, {
      headers: { "x-tenant-id": seed.tenantId, "x-user-id": seed.actor.userId, "x-role": "manager", "x-permissions": seed.actor.permissions.join(",") },
    });
    const current = await read.json() as { data?: { version?: unknown } };
    if (read.status !== 200 || typeof current.data?.version !== "string") throw new Error(`Falha lendo versão: ${read.status}`);
    body = { ...(body as Record<string, unknown>), expected_version: current.data.version };
  }
  const response = await fetch(`${h.baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tenant-id": seed.tenantId,
      "x-user-id": seed.actor.userId,
      "x-role": "manager",
      "x-permissions": seed.actor.permissions.join(","),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function settleViaRoute(h: Harness, seed: Awaited<ReturnType<typeof seedProcess>>, accountId: string, amount: string, chargeIds: readonly string[]) {
  return postJson(h, seed, `/impound-processes/${seed.processId}/charges/settle`, {
    account_id: accountId,
    payment_method: "cash",
    amount,
    client_action_id: randomUUID(),
    charge_ids: chargeIds,
  });
}

function errorReason(body: unknown): string | undefined {
  return typeof body === "object" && body !== null
    ? (body as { error?: { reason?: string } }).error?.reason
    : undefined;
}

async function adjustmentId(h: Harness, seed: { tenantId: string; processId: string }): Promise<string> {
  const rows = await h.client.$queryRawUnsafe<Array<{ id: string }>>(
    "SELECT id FROM process_charges WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND kind='ADJUSTMENT' AND client_action_id IS NOT NULL ORDER BY created_at, id",
    seed.tenantId,
    seed.processId,
  );
  assert.equal(rows.length, 1);
  return rows[0]!.id;
}

async function removalSnapshot(h: Harness, seed: { tenantId: string; removalId: string }) {
  const rows = await h.client.$queryRawUnsafe<Array<{ total_amount: string; settled_at: Date | null }>>(
    "SELECT total_amount::text, settled_at FROM process_charges WHERE tenant_id=$1::uuid AND id=$2::uuid",
    seed.tenantId,
    seed.removalId,
  );
  return rows[0];
}

async function atomicSnapshot(h: Harness, seed: { tenantId: string; processId: string }) {
  const rows = await h.client.$queryRawUnsafe<Array<Record<string, unknown>>>(`
    SELECT
      (SELECT coalesce(json_agg(x ORDER BY x.id), '[]') FROM (SELECT id, kind, total_amount::text, settled_at, client_action_id FROM process_charges WHERE tenant_id=$1::uuid AND process_id=$2::uuid) x) AS charges,
      (SELECT coalesce(json_agg(x ORDER BY x.seq), '[]') FROM (SELECT seq, type, payload, hash FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid) x) AS events,
      (SELECT coalesce(json_agg(x ORDER BY x.id), '[]') FROM (SELECT id, status FROM impound_releases WHERE tenant_id=$1::uuid AND process_id=$2::uuid) x) AS releases,
      (SELECT json_build_object('status', status, 'frozen_at', frozen_at, 'seq', custody_seq_head, 'hash', custody_hash_head) FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid) AS process,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1::uuid) AS audits
  `, seed.tenantId, seed.processId);
  return JSON.parse(JSON.stringify(rows[0]));
}

async function rezoneTariff(h: Harness, seed: Awaited<ReturnType<typeof seedProcess>>, amount: string): Promise<void> {
  const pivot = new Date(Date.now() - 1_000);
  await h.client.tariff.update({ where: { id: seed.tariffId }, data: { valid_to: pivot } });
  const table = await h.client.priceTable.create({ data: {
    tenant_id: seed.tenantId, name: `Tabela saida ${randomUUID()}`, currency: "BRL", status: "published", is_active: true,
  } });
  await h.client.tariff.create({ data: {
    tenant_id: seed.tenantId, price_table_id: table.id, service_catalog_id: seed.serviceId,
    name: "Remocao saida", unit_price: amount, currency: "BRL", origin: "test", status: "active", is_active: true,
    valid_from: pivot,
  } });
}
