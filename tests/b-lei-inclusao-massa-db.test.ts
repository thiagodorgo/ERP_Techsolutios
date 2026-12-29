import { auctionSaleFixture } from "./helpers/auction-sale-calendar-fixture.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, afterEach } from "node:test";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEI-INCLUSAO-MASSA (L1) — suíte PostgreSQL real:
//   T-01 · pela ROTA de produção (createAuctionRouter() SEM serviço injetado → createDefaultAuctionEventService),
//          GET /auction-events/:id/eligible responde 200 com os aptos e POST /auction-events/:id/lots responde 201,
//          gravando o saldo real (não 0,00) na data do leilão. Hoje as duas dão 500 port_not_configured.
//   T-02 · P-LEILAO-VENDA-DIVIDA-ZERO: a fotografia da dívida no arremate (recordSale) grava a dívida REAL
//          (remoção e diárias da guia), e não 0,00 — lendo com o usuário da requisição (não "system").
// Molde do arnês/seed: tests/b-leg-m06-04-result-db.test.ts (pricing/yard/inspeção/removal/trilha/escopo) e
// tests/b-leg-m06-01-event-db.test.ts (withRoute com headers legados).

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("b-lei-inclusao-massa-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  const MS_PER_DAY = 86_400_000;
  const HOUR = 3_600_000;

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");

  const admin = createPrismaClient(connectionString);

  type TenantCtx = { tenantId: string; userId: string; profileId: string };
  type Ctx = TenantCtx & { processId: string; enteredAt: Date };

  const created: string[] = [];

  function actor(ctx: { tenantId: string; userId: string }) {
    return {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      roles: ["manager"] as never[],
      permissions: [
        "impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise",
        "auction:reclaim", "charging:settle", "release:process", "release:approve",
      ] as never[],
    };
  }

  function ago(days: number, extraMs = 2 * HOUR): Date {
    return new Date(Date.now() - days * MS_PER_DAY - extraMs);
  }

  async function seedTenant(label: string): Promise<TenantCtx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await admin.tenant.create({ data: { name: `Inclusão Massa ${suffix}`, slug: `inclusao-massa-${suffix}` } });
    created.push(tenant.id);
    const ids = await withTenantRls(admin, tenant.id, async (tx) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', ${JSON.stringify(["FRONT"])}::jsonb)
        RETURNING id`;
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status) VALUES (${tenant.id}::uuid, 'Operador Pátio', ${`op-${suffix}@leilao.invalid`}, 'active') RETURNING id`;
      await tx.$queryRaw`
        INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
        VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)
      `;
      return { profileId: profile.id, userId: user.id };
    });
    // Tarifa única para o perfil (compartilhada por todos os processos do tenant).
    const service = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Diária ${randomUUID().slice(0, 6)}` } });
    await admin.$executeRawUnsafe("UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid", service.id, tenant.id, ids.profileId);
    const table = await admin.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    return { tenantId: tenant.id, ...ids };
  }

  async function seedProcess(t: TenantCtx, enteredDaysAgo: number, status: "ACTIVE_CUSTODY" | "AUCTION_ELIGIBLE" = "ACTIVE_CUSTODY", enteredAt = ago(enteredDaysAgo)): Promise<Ctx> {
    const processId = await withTenantRls(admin, t.tenantId, async (tx) => {
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
        VALUES (${t.tenantId}::uuid, ${t.profileId}::uuid, 'Autoridade', true, 'Placa adulterada', ${status}, ${enteredAt}, 0, NULL)
        RETURNING id`;
      const payload = { from: null, to: "IN_REMOVAL" };
      const prevHash = genesisHash(t.tenantId, process.id);
      const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
      const [event] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
        VALUES (${t.tenantId}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${enteredAt}, ${prevHash}, ${hash})
        RETURNING id`;
      await tx.$executeRaw`UPDATE impound_processes SET custody_seq_head = 1, custody_hash_head = ${hash} WHERE id = ${process.id}::uuid`;
      await tx.$executeRaw`
        INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata)
        VALUES (${t.tenantId}::uuid, 'impound.custody_event.appended', 'custody_event', ${event.id}, ${JSON.stringify({ processId: process.id, seq: 1, hash })}::jsonb)`;
      // Pátio + inspeção + remoção + trilha, tudo sob o contexto da organização.
      const fixtureBranchId = await insertFilialSql(tx, t.tenantId);
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address, timezone, branch_id) VALUES (${t.tenantId}::uuid, 'Pátio Central', 'Rua X, 1', 'America/Sao_Paulo', ${fixtureBranchId}::uuid) RETURNING id`;
      await tx.$executeRaw`UPDATE impound_processes SET yard_id = ${yard.id}::uuid WHERE tenant_id = ${t.tenantId}::uuid AND id = ${process.id}::uuid`;
      const [inspection] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
        VALUES (${t.tenantId}::uuid, ${process.id}::uuid, ${new Date(enteredAt.getTime() + HOUR)}, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), ${t.userId}::uuid)
        RETURNING id`;
      await tx.$executeRaw`
        INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
        VALUES (${t.tenantId}::uuid, 'impound_intake_inspection', ${inspection.id}::uuid, 'https://arquivos.invalid/frente.jpg', 'stored', ${JSON.stringify({ set: "FRONT" })}::jsonb)`;
      await tx.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
        VALUES (${t.tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', 1, 150.00, 150.00, null)`;
      for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
        await tx.$executeRaw`
          INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
          VALUES (${t.tenantId}::uuid, ${process.id}::uuid, ${kind}, 'ISSUED', ${enteredAt}, ${enteredAt}, 'POSTAL')`;
      }
      await tx.$executeRaw`
        INSERT INTO process_notification_dispatches
          (tenant_id, process_id, notification_id, sequence, channel, ar_number, sent_at, returned_at, result, returned_by)
        SELECT tenant_id, process_id, id, 1, 'POSTAL', 'AR-TESTE', issued_at, issued_at, 'DELIVERED', gen_random_uuid()
        FROM process_notifications
        WHERE tenant_id = ${t.tenantId}::uuid AND process_id = ${process.id}::uuid AND kind = 'OWNER_INITIAL'`;
      return process.id;
    });
    return { ...t, processId, enteredAt };
  }

  async function createEvent(t: TenantCtx): Promise<string> {
    const rows = await withTenantRls(admin, t.tenantId, (tx) =>
      tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
        VALUES (${t.tenantId}::uuid, 'Leilão Massa', (now() + interval '30 day')::date, 'DRAFT', 1, gen_random_uuid(), ${t.userId}::uuid, ${t.userId}::uuid)
        RETURNING id`,
    );
    assert.ok(rows[0]?.id, "evento criado");
    return rows[0]!.id;
  }

  const routePermissions = "screen:patios.auctions,auction:manage,impound:read";

  // Rota REAL de leilão + autenticação por headers legados, com a FÁBRICA DE PRODUÇÃO (createAuctionRouter()
  // sem serviço injetado) — prova que as portas foram cabeadas em createDefaultAuctionEventService.
  async function withProductionRoute<T>(run: (call: (method: string, path: string, tenantId: string, actorId: string, body?: unknown) =>
    Promise<{ status: number; body: Record<string, unknown> }>) => Promise<T>): Promise<T> {
    const [{ default: express }, { attachAuthenticatedActor }, { createAuctionRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auction/auction.routes.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createAuctionRouter());
    const server: Server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return await run(async (method, path, tenantId, actorId, body) => {
        const response = await fetch(`${base}/api/v1/auction-events${path}`, {
          method,
          headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId,
            "x-role": "tenant_admin", "x-permissions": routePermissions, "x-screen-path": "/patios/leiloes" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }

  async function teardown(tenantId: string): Promise<void> {
    const tables = await admin.$queryRaw<Array<{ table_name: string }>>`
      SELECT DISTINCT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND c.table_name <> 'tenants'`;
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const { table_name: table } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    }, { timeout: 60000 });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }

  afterEach(async () => {
    for (const tenantId of created.splice(0)) {
      await teardown(tenantId);
    }
  });

  after(async () => {
    await admin.$disconnect();
  });

  test("T-01 · rota real: lista aptos e inclui em massa sem porta injetada (200 e 201; saldo real no banco)", async () => {
    const t = await seedTenant("t01");
    const apt1 = await seedProcess(t, 90);
    const apt2 = await seedProcess(t, 91);
    const apt3 = await seedProcess(t, 92);
    const ineligible = await seedProcess(t, 5); // entrou há 5 dias → deadline_not_reached
    const eventId = await createEvent(t);

    const eligibleIds = [apt1.processId, apt2.processId, apt3.processId].sort();

    await withProductionRoute(async (call) => {
      // 1. Lista de aptos: 200, só os 3 aptos (o inapto fica de fora), todos eligible:true.
      const list = await call("GET", `/${eventId}/eligible`, t.tenantId, t.userId);
      assert.equal(list.status, 200, `eligible deve ser 200; got ${list.status}: ${JSON.stringify(list.body)}`);
      const items = list.body.items as Array<{ process_id: string; eligible: boolean }>;
      assert.equal(items.length, 3, `3 aptos esperados; got ${items.length}`);
      assert.deepEqual(items.map((i) => i.process_id).sort(), eligibleIds, "ids dos aptos");
      for (const item of items) assert.equal(item.eligible, true, `${item.process_id} deve ser eligible`);

      // 2. Massa: 201, lotes criados com o saldo REAL (remoção e diárias da guia), não 0,00.
      const mass = await call("POST", `/${eventId}/lots`, t.tenantId, t.userId,
        { classification: "CONSERVED", process_ids: [apt1.processId, apt2.processId, apt3.processId] });
      assert.equal(mass.status, 201, `massa deve ser 201; got ${mass.status}: ${JSON.stringify(mass.body)}`);
      assert.equal((mass.body as { created_count: number }).created_count, 3, "3 lotes criados");
    });

    // 3. Lotes no banco com o saldo IGUAL ao da guia na data do leilão (CA-02), lido com o usuário real.
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    const charge = await createDefaultChargeService();
    const eventRow = await admin.$queryRaw<Array<{ auction_on: Date }>>`SELECT auction_on FROM auction_events WHERE tenant_id = ${t.tenantId}::uuid AND id = ${eventId}::uuid`;
    const auctionOnStr = eventRow[0]!.auction_on.toISOString().slice(0, 10);

    const lots = await admin.$queryRaw<Array<{ process_id: string; balance_snapshot: string | null; balance_as_of: Date | null; balance_as_of_source: string | null }>>`SELECT process_id::text AS process_id, balance_snapshot::text AS balance_snapshot, balance_as_of, balance_as_of_source FROM auction_lots WHERE tenant_id = ${t.tenantId}::uuid AND event_id = ${eventId}::uuid ORDER BY process_id`;
    assert.equal(lots.length, 3, "3 lotes no banco");
    for (const lot of lots) {
      const stmt = await charge.getStatement(actor(t), lot.process_id, new Date(), auctionOnStr);
      assert.ok(stmt.projection, "guia tem projeção para o veículo");
      assert.equal(lot.balance_snapshot, stmt.projection!.balance,
        `saldo gravado deve ser igual ao da guia na data do leilão; got ${lot.balance_snapshot}, expected ${stmt.projection!.balance}`);
      assert.ok(lot.balance_as_of !== null, "balance_as_of gravado");
      assert.equal(lot.balance_as_of_source, "requested", "balance_as_of_source = requested");
    }

    // 4. O inapto não tem lote.
    const inelLots = await admin.$queryRaw<Array<{ id: string }>>`SELECT id FROM auction_lots WHERE tenant_id = ${t.tenantId}::uuid AND process_id = ${ineligible.processId}::uuid`;
    assert.equal(inelLots.length, 0, "inapto não pode ter lote");
  });

  test("T-02 · P-LEILAO-VENDA-DIVIDA-ZERO: arremate grava a dívida real (guia com diárias), não 0,00", async () => {
    const { enteredAt, auctionOn, asOf } = auctionSaleFixture(90);
    const t = await seedTenant("t02");
    const ctx = await seedProcess(t, 90, "AUCTION_ELIGIBLE", enteredAt);

    const auction = await createDefaultAuctionService();
    const edict = (round = 1) => ({
      round_number: round, classification: "CONSERVED", edict_reference: `EDITAL-${round}/2026`,
      published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15,
    });
    await auction.registerEdict(actor(ctx), ctx.processId, edict(1));
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 1 });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 1 });

    // Leia antes do congelamento para obter uma referência independente.
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    const charge = await createDefaultChargeService();
    const guia = await charge.getStatement(actor(ctx), ctx.processId, asOf);
    assert.ok(Number(guia.balance) > 0, "guia deve ter dívida positiva");
    await auction.recordSale(actor(ctx), ctx.processId, {
      auction_on: auctionOn,
      round_number: 1, winner_ref: "Arrematante", sold_amount: "8000.00", sale_note_reference: "NF-A",
    });

    const attempts = await withTenantRls(admin, t.tenantId, (tx) =>
      tx.$queryRaw<Array<{ outcome: string; debt_snapshot_amount: string | null; debt_snapshot_at: Date | null }>>`
        SELECT outcome, debt_snapshot_amount::text AS debt_snapshot_amount, debt_snapshot_at
        FROM auction_attempts WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid
        ORDER BY round_number ASC`,
    );
    assert.equal(attempts.length, 1, "exatamente 1 linha SOLD");
    assert.equal(attempts[0]!.outcome, "SOLD", "outcome SOLD");
    // P-LEILAO-VENDA-DIVIDA-ZERO: a dívida fotografada é a guia REAL (REMOVAL + diárias lançadas), nunca 0,00.
    assert.equal(Math.round(Number(attempts[0]!.debt_snapshot_amount) * 100), Math.round(Number(guia.balance) * 100),
      `dívida do arremate deve ser igual à guia (${guia.balance}), não 0,00; got ${attempts[0]!.debt_snapshot_amount}`);
    assert.ok(Number(attempts[0]!.debt_snapshot_amount) > 0, "dívida real > 0 (o bug gravava 0,00)");
    assert.ok(attempts[0]!.debt_snapshot_at !== null, "debt_snapshot_at gravado");
  });
  test("CA-03/04 avulso: rejeita inapto e fotografa saldo do apto", async () => {
    const t = await seedTenant("avulso");
    const eventId = await createEvent(t);
    const apt = await seedProcess(t, 90);
    const invalid = await seedProcess(t, 5);
    await withProductionRoute(async (call) => {
      const post = (process_id: string) => call("POST", `/${eventId}/lots`, t.tenantId, t.userId, { process_id, classification: "CONSERVED" });
      assert.equal((await post(invalid.processId)).status, 422);
      assert.equal((await post(apt.processId)).status, 201);
    });
    const rows = await admin.$queryRaw<Array<{ pid: string; amount: string }>>`
      SELECT process_id::text AS pid, balance_snapshot::text AS amount FROM auction_lots
      WHERE tenant_id = ${t.tenantId}::uuid AND event_id = ${eventId}::uuid`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.pid, apt.processId);
    assert.ok(Number(rows[0]!.amount) > 0);
  });
}
