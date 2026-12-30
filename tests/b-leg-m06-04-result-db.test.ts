import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

// B-LEG-M06-04 (fatia 04a) — suíte PostgreSQL real do "resultado do certame e congelamento no arremate".
// Cobre o estado de DADOS da migração 20261213000000_add_auction_result_and_freeze sobre as TRÊS rotas de
// resultado (manual por lote, manual por certame via recordResults e importação CSV via importResults):
//   - T-11 · origem/identidade por rota: recordSale → origin MANUAL; recordResults → MANUAL; importResults → FILE_IMPORT.
//           Lot_number/external_ref/fotografia da dívida (debt_snapshot_amount>=0, debt_snapshot_at não-nulo) e
//           AUCTIONED+frozen_at gravados numa linha `auction_attempts` SOLD por processo (nunca duas).
//   - T-12 · dois recordSale CONCORRENTES na mesma rodada → exatamente um created:true; exatamente 1 SOLD;
//           FOR UPDATE do repo (idempotência) não deixa duplicata.
//   - T-13 · isolamento entre 3 tenants + RLS FORCE real numa role NOSUPERUSER/NOBYPASSRLS (sem GUC → 0 linhas;
//           com GUC → só as do tenant; INSERT cross-tenant rejeitado) e recordSale cross-tenant → 404 sem vazar.
//   - T-14 · prova por NOME + TEXTO (CHECK não-negativo, 4 índices parciais-únicos) e por DADO (external_ref
//           duplicado → 23505; file_sha256 duplicado → 23505; debt_snapshot_amount<0 → 23514).
//   - T-R6 · import CSV terminal re-executado (mesmo sha) → created:false com o MESMO batch/contadores e 1 SOLD só.
// Molde do arnês e do seed: tests/b-leg-m06-04-freeze-db.test.ts (mesma base -db; T-R2/T-R3 já verdes).

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;

if (!connectionString) {
  test("b-leg-m06-04-result-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const client = createPrismaClient(connectionString);

  type Ctx = { tenantId: string; processId: string; profileId: string; userId: string; yardId: string | null; enteredAt: Date };

  const created: string[] = [];

  function actor(ctx: Ctx): { tenantId: string; userId: string; roles: string[]; permissions: string[] } {
    return {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      roles: ["manager"],
      permissions: [
        "impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise",
        "auction:reclaim", "charging:settle", "release:process", "release:approve",
      ],
    };
  }

  function ago(days: number, extraMs = 2 * HOUR): Date {
    return new Date(Date.now() - days * MS_PER_DAY - extraMs);
  }

  async function seedPricing(ctx: Ctx): Promise<void> {
    const service = await client.serviceCatalog.create({ data: { tenant_id: ctx.tenantId, name: `Diária ${randomUUID().slice(0, 6)}` } });
    await client.$executeRawUnsafe("UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid", service.id, ctx.tenantId, ctx.profileId);
    const table = await client.priceTable.create({ data: { tenant_id: ctx.tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true } });
    await client.tariff.create({ data: { tenant_id: ctx.tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
  }

  async function assignYard(ctx: Ctx): Promise<void> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(client, ctx.tenantId);
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES (${ctx.tenantId}::uuid, ${branchId}::uuid, 'Pátio Central', 'Rua X, 1', 'America/Sao_Paulo') RETURNING id`;
      await tx.$executeRaw`UPDATE impound_processes SET yard_id = ${yard.id}::uuid WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`;
      ctx.yardId = yard.id;
    });
  }

  async function completeInspection(ctx: Ctx): Promise<void> {
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const [inspection] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
        VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, ${new Date(ctx.enteredAt.getTime() + HOUR)}, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), ${ctx.userId}::uuid)
        RETURNING id`;
      await tx.$executeRaw`
        INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
        VALUES (${ctx.tenantId}::uuid, 'impound_intake_inspection', ${inspection.id}::uuid, 'https://arquivos.invalid/frente.jpg', 'stored', ${JSON.stringify({ set: "FRONT" })}::jsonb)`;
    });
  }

  async function addRemoval(ctx: Ctx): Promise<void> {
    await withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
        VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, 'REMOVAL', 1, 150.00, 150.00, null)`,
    );
  }

  async function completeTrail(ctx: Ctx): Promise<void> {
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
        await tx.$executeRaw`
          INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
          VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, ${kind}, 'ISSUED', now(), now(), 'POSTAL')`;
      }
    });
  }

  async function seed(label: string, status: "ACTIVE_CUSTODY" | "AUCTION_ELIGIBLE" = "ACTIVE_CUSTODY"): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await client.tenant.create({ data: { name: `Resultado Certame ${suffix}`, slug: `resultado-certame-${suffix}` } });
    created.push(tenant.id);
    const enteredAt = ago(90);
    const ids = await withTenantRls(client, tenant.id, async (tx) => {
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
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
        VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa adulterada', ${status}, ${enteredAt}, 0, NULL)
        RETURNING id`;
      const payload = { from: null, to: "IN_REMOVAL" };
      const prevHash = genesisHash(tenant.id, process.id);
      const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
      const [event] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
        VALUES (${tenant.id}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${enteredAt}, ${prevHash}, ${hash})
        RETURNING id`;
      await tx.$executeRaw`UPDATE impound_processes SET custody_seq_head = 1, custody_hash_head = ${hash} WHERE id = ${process.id}::uuid`;
      await tx.$executeRaw`
        INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata)
        VALUES (${tenant.id}::uuid, 'impound.custody_event.appended', 'custody_event', ${event.id}, ${JSON.stringify({ processId: process.id, seq: 1, hash })}::jsonb)`;
      return { profileId: profile.id, userId: user.id, processId: process.id };
    });
    const ctx: Ctx = { tenantId: tenant.id, processId: ids.processId, profileId: ids.profileId, userId: ids.userId, yardId: null, enteredAt };
    await seedPricing(ctx);
    await assignYard(ctx);
    await completeInspection(ctx);
    await addRemoval(ctx);
    await completeTrail(ctx);
    return ctx;
  }

  async function teardown(tenantId: string): Promise<void> {
    const tables = await client.$queryRaw<Array<{ table_name: string }>>`
      SELECT DISTINCT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND c.table_name <> 'tenants'`;
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const { table_name: table } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
    await client.branch.deleteMany({ where: { tenant_id: tenantId } });
    await client.tenant.deleteMany({ where: { id: tenantId } });
  }

  afterEach(async () => {
    for (const tenantId of created.splice(0)) {
      await teardown(tenantId);
    }
  });

  after(async () => {
    await client.$disconnect();
  });

  const edictBody = (round = 1) => ({
    round_number: round, classification: "CONSERVED", edict_reference: `EDITAL-${round}/2026`,
    published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15,
  });

  async function toLotted(ctx: Ctx, round = 1): Promise<void> {
    const auction = await createDefaultAuctionService();
    await auction.registerEdict(actor(ctx), ctx.processId, edictBody(round));
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: round, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: round });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: round });
  }

  async function row(ctx: Ctx): Promise<{ status: string; frozen_at: Date | null }> {
    const rows = await withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ status: string; frozen_at: Date | null }>>`
        SELECT status, frozen_at FROM impound_processes WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`,
    );
    assert.ok(rows[0], "o processo existe");
    return rows[0];
  }

  type Attempt = {
    outcome: string; origin: string; round_number: number;
    lot_number: string | null; external_ref: string | null;
    debt_snapshot_amount: string | null; debt_snapshot_at: Date | null;
  };
  async function attempts(ctx: Ctx): Promise<Attempt[]> {
    return withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$queryRaw<Attempt[]>`SELECT outcome, origin, round_number, lot_number, external_ref,
        debt_snapshot_amount::text AS debt_snapshot_amount, debt_snapshot_at
        FROM auction_attempts WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid
        ORDER BY round_number ASC`,
    );
  }

  // Evento de certame real: auction_result_imports.event_id tem FK (tenant_id,event_id)→auction_events(tenant_id,id),
  // então a rota de import (diferente do recordSale/recordResults, que só validam o eventId como UUID) precisa dele.
  async function createEvent(ctx: Ctx): Promise<string> {
    const rows = await withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, 'Leilão Resultado', ${localDateStr(new Date(), "America/Sao_Paulo")}::date, 'DRAFT', 1, gen_random_uuid(), ${ctx.userId}::uuid, ${ctx.userId}::uuid)
        RETURNING id`,
    );
    assert.ok(rows[0]?.id, "evento de certame criado");
    return rows[0]!.id;
  }

  // B-GRV-LEILAO-SEGREGACAO — o resultado pelo evento só vale para processo em lote ativo dele.
  async function lotInEvent(ctx: Ctx, eventId: string): Promise<void> {
    await withTenantRls(client, ctx.tenantId, (tx) => tx.$executeRaw`
      INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
      VALUES (${ctx.tenantId}::uuid, ${eventId}::uuid, ${ctx.processId}::uuid, 'PLANNED', ${ctx.userId}::uuid, ${ctx.userId}::uuid)`);
  }

  function assertSingleSold(ctx: Ctx, list: Attempt[], expected: { origin: string; lotNumber: string; externalRef: string | null }): void {
    assert.equal(list.length, 1, "exatamente 1 linha auction_attempts SOLD por processo");
    const a = list[0]!;
    assert.equal(a.outcome, "SOLD", "outcome deve ser SOLD");
    assert.equal(a.origin, expected.origin, `origin deve ser ${expected.origin}`);
    assert.equal(a.lot_number, expected.lotNumber, "lot_number deve ser gravado");
    assert.equal(a.external_ref, expected.externalRef, "external_ref deve ser gravado");
    assert.ok(a.debt_snapshot_amount !== null, "debt_snapshot_amount deve ser gravado (fotografia da dívida)");
    assert.ok(Number(a.debt_snapshot_amount) >= 0, "debt_snapshot_amount deve ser >= 0");
    assert.ok(a.debt_snapshot_at !== null, "debt_snapshot_at deve ser gravado");
    void ctx;
  }

  // ────────────────────────────── T-11 · origem/identidade por rota ──────────────────────────────
  test("T-11 · recordSale/recordResults/importResults gravam origem MANUAL/MANUAL/FILE_IMPORT + fotografia da dívida e congelamento", async () => {
    const auction = await createDefaultAuctionService();

    // A — recordSale direto (origin implícito MANUAL).
    const ctxA = await seed("T-11-A", "AUCTION_ELIGIBLE");
    await toLotted(ctxA, 1);
    const saleInput = {
      round_number: 1, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), winner_ref: "Arrematante A", sold_amount: "8000.00", sale_note_reference: "NF-A",
      lot_number: "L-A-1", external_ref: "EXT-A",
    };
    const created = await auction.recordSale(actor(ctxA), ctxA.processId, saleInput);
    const frozenAt = (await row(ctxA)).frozen_at;
    assert.ok(frozenAt);
    assert.deepEqual(created.frozenAt, frozenAt);
    const replayed = await auction.recordSale(actor(ctxA), ctxA.processId, saleInput);
    assert.deepEqual(replayed, { ...created, created: false });
    const listA = await attempts(ctxA);
    assertSingleSold(ctxA, listA, { origin: "MANUAL", lotNumber: "L-A-1", externalRef: "EXT-A" });

    // B — recordResults (origin MANUAL explícito + lot_number/external_ref via itemBody).
    const ctxB = await seed("T-11-B", "AUCTION_ELIGIBLE");
    await toLotted(ctxB, 1);
    const eventB = await createEvent(ctxB);
    await lotInEvent(ctxB, eventB);
    const b = await auction.recordResults(actor(ctxB), eventB, {
      results: [{ process_id: ctxB.processId, round_number: 1, outcome: "SOLD", sold_amount: "8000.00", winner_ref: "Arrematante B", sale_note_reference: "NF-B", lot_number: "L-B-1", external_ref: "EXT-B" }],
    });
    assert.equal(b.appliedCount, 1, "recordResults SOLD deve aplicar");
    assert.equal(b.failedCount, 0, "recordResults SOLD não deve falhar");
    assertSingleSold(ctxB, await attempts(ctxB), { origin: "MANUAL", lotNumber: "L-B-1", externalRef: "EXT-B" });

    // C — importResults CSV (origin FILE_IMPORT com lot_number/external_ref do arquivo).
    const ctxC = await seed("T-11-C", "AUCTION_ELIGIBLE");
    await toLotted(ctxC, 1);
    const eventC = await createEvent(ctxC);
    await lotInEvent(ctxC, eventC);
    const csv = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL-C-1,,EXT-C,,,SOLD,1,8000.00,Arrematante C,NF-C,${ctxC.processId}\n`;
    const c = await auction.importResults(actor(ctxC), eventC, { content: csv, file_name: "resultado-c.csv" });
    assert.equal(c.status, "COMPLETE", "import com 1 linha SOLD deve fechar COMPLETE");
    assert.equal(c.appliedCount, 1, "import SOLD deve aplicar 1");
    assert.equal(c.created, true, "primeiro import do sha deve criar o batch");
    assertSingleSold(ctxC, await attempts(ctxC), { origin: "FILE_IMPORT", lotNumber: "L-C-1", externalRef: "EXT-C" });

    // Congelamento no arremate nas três rotas.
    for (const ctx of [ctxA, ctxB, ctxC]) {
      assert.deepEqual(await row(ctx), { status: "AUCTIONED", frozen_at: (await row(ctx)).frozen_at }, "processo AUCTIONED");
      assert.ok((await row(ctx)).frozen_at, "frozen_at gravado no arremate");
      assert.equal((await row(ctx)).status, "AUCTIONED", "status AUCTIONED");
    }
  });

  // ────────────────────────────── T-12 · arremates concorrentes ──────────────────────────────
  test("T-12 · dois recordSale concorrentes na mesma rodada: exatamente um created:true e exatamente 1 SOLD", async () => {
    const ctx = await seed("T-12", "AUCTION_ELIGIBLE");
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    const body = { round_number: 1, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), winner_ref: "Arrematante", sold_amount: "8000.00", sale_note_reference: "NF-CONC" };

    const [a, b] = await Promise.allSettled([
      auction.recordSale(actor(ctx), ctx.processId, body),
      auction.recordSale(actor(ctx), ctx.processId, body),
    ]);
    const fulfilled = [a, b].filter((s): s is PromiseFulfilledResult<{ created: boolean }> => s.status === "fulfilled");
    assert.ok(fulfilled.length >= 1, "pelo menos um recordSale conclui");
    const createdTrue = fulfilled.filter((f) => f.value.created === true).length;
    const createdFalse = fulfilled.filter((f) => f.value.created === false).length;
    assert.equal(createdTrue, 1, "exatamente um recordSale cria a venda");
    assert.equal(createdFalse, fulfilled.length - 1, "os demais retornam created:false (idempotência sob FOR UPDATE)");

    const list = await attempts(ctx);
    assert.equal(list.length, 1, "exatamente 1 linha SOLD (sem duplicata sob concorrência)");
    assert.equal(list[0]?.outcome, "SOLD");
    assert.equal((await row(ctx)).status, "AUCTIONED", "status AUCTIONED");
    assert.ok((await row(ctx)).frozen_at, "frozen_at gravado");
  });

  // ────────────────────────────── T-13 · isolamento entre tenants + RLS FORCE real ──────────────────────────────
  test("T-13 · 3 tenants sem vazamento; RLS FORCE filtra sem GUC; INSERT cross-tenant rejeitado; recordSale cross-tenant 404", async () => {
    const role = await createEphemeralRole(client, connectionString);
    try {
      // Postura da role efêmera: única em que o RLS realmente existe.
      const posture = await client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
      assert.equal(posture[0]?.rolsuper, false, "role deve ser NOSUPERUSER");
      assert.equal(posture[0]?.rolbypassrls, false, "role deve ser NOBYPASSRLS");

      const ctxA = await seed("T-13-A", "AUCTION_ELIGIBLE");
      await toLotted(ctxA, 1);
      const ctxB = await seed("T-13-B");
      const ctxC = await seed("T-13-C");

      // Cada tenant ganha 1 batch de import + 1 recibo (grave pela conexão privilegiada).
      const eventA = await createEvent(ctxA);
      const shaA = `sha-a-${randomUUID().slice(0, 8)}`;
      const importA = await withTenantRls(client, ctxA.tenantId, async (tx) => {
        const [imp] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
          VALUES (${ctxA.tenantId}::uuid, ${eventA}::uuid, ${shaA}, 'a.csv', 1, 'COMPLETE', ${ctxA.userId}::uuid) RETURNING id`;
        await tx.$executeRaw`INSERT INTO auction_result_import_rows (tenant_id, import_id, row_number, outcome, status)
          VALUES (${ctxA.tenantId}::uuid, ${imp.id}::uuid, 2, 'SOLD', 'APPLIED')`;
        return imp.id;
      });
      void importA;
      for (const [label, ctx, ev] of [["B", ctxB, await createEvent(ctxB)], ["C", ctxC, await createEvent(ctxC)]] as const) {
        await withTenantRls(client, ctx.tenantId, async (tx) => {
          const [imp] = await tx.$queryRaw<Array<{ id: string }>>`
            INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
            VALUES (${ctx.tenantId}::uuid, ${ev}::uuid, ${`sha-${label.toLowerCase()}-${randomUUID().slice(0, 8)}`}, 'x.csv', 1, 'COMPLETE', ${ctx.userId}::uuid) RETURNING id`;
          await tx.$executeRaw`INSERT INTO auction_result_import_rows (tenant_id, import_id, row_number, outcome, status)
            VALUES (${ctx.tenantId}::uuid, ${imp.id}::uuid, 2, 'DESERTED', 'APPLIED')`;
        });
      }

      async function visible(clientLike: typeof client, tenantId: string): Promise<{ imports: number; rows: number }> {
        return withTenantRls(clientLike, tenantId, async (tx) => {
          const [imp] = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM auction_result_imports`;
          const [rows] = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM auction_result_import_rows`;
          return { imports: imp?.n ?? 0, rows: rows?.n ?? 0 };
        });
      }

      // Sem GUC de tenant, o FORCE esconde TUDO (mesmo com grants de DML em todas as tabelas).
      const noGuc = await role.client.$queryRaw<Array<{ imports: number; rows: number }>>`
        SELECT (SELECT count(*)::int FROM auction_result_imports) AS imports,
               (SELECT count(*)::int FROM auction_result_import_rows) AS rows`;
      assert.deepEqual(noGuc[0], { imports: 0, rows: 0 }, "sem GUC de tenant o RLS FORCE filtra 100%");

      // Com GUC por tenant, cada um enxerga exatamente o seu batch.
      assert.deepEqual(await visible(role.client, ctxA.tenantId), { imports: 1, rows: 1 }, "tenant A vê só o próprio batch");
      assert.deepEqual(await visible(role.client, ctxB.tenantId), { imports: 1, rows: 1 }, "tenant B vê só o próprio batch");
      assert.deepEqual(await visible(role.client, ctxC.tenantId), { imports: 1, rows: 1 }, "tenant C vê só o próprio batch");

      // Escrita cross-tenant: sob GUC do tenant B, INSERT com tenant_id do A → rejeitado pelo RLS (USING age como WITH CHECK).
      const isRlsViolation = (err: unknown): boolean => {
        const msg = String((err as { message?: string }).message ?? err);
        return /row[- ]?level security/i.test(msg) || msg.includes("42501");
      };
      await assert.rejects(
        () => withTenantRls(role.client, ctxB.tenantId, (tx) =>
          tx.$executeRaw`
            INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
            VALUES (${ctxA.tenantId}::uuid, ${eventA}::uuid, 'sha-cross-tenant', 'x.csv', 1, 'COMPLETE', ${ctxA.userId}::uuid)`),
        isRlsViolation,
        "INSERT cross-tenant deve ser rejeitado pelo RLS FORCE",
      );

      // recordSale do tenant B no processId do tenant A → 404 sem vazar dado e ZERO escrita.
      const auction = await createDefaultAuctionService();
      await assert.rejects(
        () => auction.recordSale(actor(ctxB), ctxA.processId, { round_number: 1, winner_ref: "X", sold_amount: "8000.00", auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sale_note_reference: "NF-X" }),
        (err: unknown) => (err as { statusCode?: number; reason?: string }).statusCode === 404 && (err as { reason?: string }).reason === "process_not_found",
        "recordSale cross-tenant deve dar 404 process_not_found",
      );
      assert.equal((await row(ctxA)).status, "LOTTED", "o processo do tenant A permanece LOTTED (zero escrita)");
      assert.equal((await attempts(ctxA)).length, 0, "nenhum attempt do tenant A foi gravado por tenant B");
    } finally {
      await role.drop();
    }
  });

  // ────────────────────────────── T-14 · prova por NOME+TEXTO e por DADO (23505/23514) ──────────────────────────────
  test("T-14 · CHECK não-negativo + 4 índices parciais-únicos por nome/texto; external_ref/sha duplicado 23505; dívida<0 23514", async () => {
    // ── por NOME e TEXTO no catálogo vivo (migração já aplicada à base -db) ──
    const debtCk = await client.$queryRaw<Array<{ conname: string; def: string }>>`
      SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'auction_attempts'::regclass AND conname = 'auction_attempts_debt_snapshot_nonnegative_ck'`;
    assert.equal(debtCk.length, 1, "CHECK debt_snapshot_nonnegative deve existir pelo nome exato");
    assert.ok(
      debtCk[0]!.def.includes("debt_snapshot_amount") && (debtCk[0]!.def.includes(">= 0") || debtCk[0]!.def.includes(">= (0)")),
      `CHECK nonnegative deve referenciar debt_snapshot_amount e >= 0; got: ${debtCk[0]!.def}`,
    );

    const normalize = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
    const idxRows = await client.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('auction_attempts_external_ref_idem_key', 'auction_lots_event_lot_number_key',
                        'auction_result_imports_file_idem_key', 'auction_result_import_rows_row_key')
      ORDER BY indexname`;
    assert.equal(idxRows.length, 4, "os 4 índices de idempotência devem existir pelo nome exato");
    const idxByName = new Map(idxRows.map((r) => [r.indexname, normalize(r.indexdef)]));
    assert.ok(idxByName.get("auction_attempts_external_ref_idem_key")?.includes("where (external_ref is not null)"), "índice external_ref PARCIAL (WHERE external_ref IS NOT NULL)");
    assert.ok(idxByName.get("auction_attempts_external_ref_idem_key")?.includes("unique index"), "índice external_ref UNIQUE");
    assert.ok(idxByName.get("auction_result_imports_file_idem_key")?.includes("(tenant_id, event_id, file_sha256)"), "índice file_idem cobre (tenant_id,event_id,file_sha256)");
    assert.ok(idxByName.get("auction_result_import_rows_row_key")?.includes("(tenant_id, import_id, row_number)"), "índice row_key cobre (tenant_id,import_id,row_number)");

    // ── por DADO ──
    const ctx = await seed("T-14");
    const eventId = await createEvent(ctx);

    // external_ref duplicado (mesmo tenant+process+external_ref, rodadas DIFERENTES para não colidir no round_idem) → 23505.
    await client.$executeRawUnsafe(
      `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, external_ref) VALUES ($1::uuid, $2::uuid, 1, 'SOLD', 'DUP-EXT')`,
      ctx.tenantId, ctx.processId,
    );
    let threwExternalRef = false;
    try {
      await client.$executeRawUnsafe(
        `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, external_ref) VALUES ($1::uuid, $2::uuid, 2, 'SOLD', 'DUP-EXT')`,
        ctx.tenantId, ctx.processId,
      );
    } catch (err: unknown) {
      threwExternalRef = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23505") || msg.includes("duplicate") || msg.includes("auction_attempts_external_ref_idem"),
        `external_ref duplicado deve rejeitar com 23505; got: ${msg}`);
    }
    assert.ok(threwExternalRef, "INSERT com external_ref duplicado deve falhar com violação de único");

    // debt_snapshot_amount < 0 → 23514 (CHECK). Rodada 3 e external_ref NULL para não esbarrar em índice.
    let threwNegative = false;
    try {
      await client.$executeRawUnsafe(
        `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, debt_snapshot_amount) VALUES ($1::uuid, $2::uuid, 3, 'SOLD', -1.00)`,
        ctx.tenantId, ctx.processId,
      );
    } catch (err: unknown) {
      threwNegative = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23514") || msg.includes("check") || msg.includes("auction_attempts_debt_snapshot_nonneg"),
        `debt_snapshot_amount < 0 deve rejeitar com 23514; got: ${msg}`);
    }
    assert.ok(threwNegative, "INSERT com debt_snapshot_amount < 0 deve falhar com violação de CHECK");

    // file_sha256 duplicado (mesmo tenant+event+sha) → 23505.
    const shaDup = `sha-${randomUUID().slice(0, 8)}`;
    await client.$executeRawUnsafe(
      `INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
       VALUES ($1::uuid, $2::uuid, $3, 'ok.csv', 1, 'COMPLETE', $4::uuid)`,
      ctx.tenantId, eventId, shaDup, ctx.userId,
    );
    let threwSha = false;
    try {
      await client.$executeRawUnsafe(
        `INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
         VALUES ($1::uuid, $2::uuid, $3, 'ok2.csv', 1, 'COMPLETE', $4::uuid)`,
        ctx.tenantId, eventId, shaDup, ctx.userId,
      );
    } catch (err: unknown) {
      threwSha = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23505") || msg.includes("duplicate") || msg.includes("auction_result_imports_file_idem"),
        `file_sha256 duplicado deve rejeitar com 23505; got: ${msg}`);
    }
    assert.ok(threwSha, "INSERT com (tenant,event,sha) duplicado deve falhar com violação de único");
  });

  // ────────────────────────────── T-R6 · replay de import CSV terminal ──────────────────────────────
  test("T-R6 · import CSV re-executado (mesmo sha) → created:false, MESMO batch/contadores e 1 SOLD só", async () => {
    const ctx = await seed("T-R6", "AUCTION_ELIGIBLE");
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    const eventId = await createEvent(ctx);
    await lotInEvent(ctx, eventId);
    const csv = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL-R6,,EXT-R6,,,SOLD,1,8000.00,Arrematante R6,NF-R6,${ctx.processId}\n`;

    const first = await auction.importResults(actor(ctx), eventId, { content: csv, file_name: "r6.csv" });
    assert.equal(first.status, "COMPLETE", "primeiro import fechou COMPLETE");
    assert.equal(first.created, true, "primeiro import criou o batch");
    assert.equal(first.appliedCount, 1, "primeiro import aplicou 1");

    const second = await auction.importResults(actor(ctx), eventId, { content: csv, file_name: "r6.csv" });
    assert.equal(second.created, false, "replay do mesmo sha devolve created:false");
    assert.equal(second.importId, first.importId, "replay devolve o MESMO batch (importId idêntico)");
    assert.equal(second.appliedCount, first.appliedCount, "replay preserva appliedCount");
    assert.equal(second.status, first.status, "replay preserva o status terminal");
    const receipt = second.rows[0] as { row: number; status: string };
    assert.equal(receipt.row, 2, "recibo re-executado aponta para a linha 2");
    assert.ok(receipt.status === "APPLIED" || receipt.status === "REPLAYED", `recibo com veredito terminal (${receipt.status})`);

    const list = await attempts(ctx);
    assert.equal(list.length, 1, "replay não duplica o arremate: exatamente 1 SOLD");
    assert.equal(list[0]?.origin, "FILE_IMPORT", "a linha SOLD do arquivo tem origin FILE_IMPORT");
  });
  test("T-04B-HIST-DB: histórico persiste, pagina e filtra o evento sem selecionar dados privados", async () => {
    const ctx = await seed("historico-importacao");
    const eventId = await createEvent(ctx), otherEventId = await createEvent(ctx);
    const ids = Array.from({ length: 23 }, () => randomUUID()).sort().reverse();
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      await tx.auctionResultImport.createMany({ data: [...ids.map((id, index) => ({
        id, tenant_id: ctx.tenantId, event_id: eventId, file_sha256: String(index).padStart(64, "0"),
        file_name: "nao-expor.csv", row_count: 3, applied_count: 1, replayed_count: 1, rejected_count: 1,
        status: "PARTIAL", created_by: ctx.userId, created_at: new Date("2026-12-20T12:00:00Z"),
      })), { id: randomUUID(), tenant_id: ctx.tenantId, event_id: otherEventId, file_sha256: "f".repeat(64),
        file_name: "outro-evento.csv", row_count: 1, applied_count: 1, replayed_count: 0, rejected_count: 0,
        status: "COMPLETE", created_by: ctx.userId, created_at: new Date("2026-12-20T12:00:00Z") }] });
    });
    const service = await createDefaultAuctionService();
    const who = { ...actor(ctx), permissions: [...actor(ctx).permissions, "screen:patios.auctions"] } as Parameters<typeof service.listResultImportHistory>[0];
    const page = await service.listResultImportHistory(who, eventId, { limit: 20, offset: 0 });
    assert.deepEqual(page.items.map((row) => row.id), ids.slice(0, 20));
    assert.equal(page.hasMore, true);
    assert.deepEqual(Object.keys(page.items[0]!).sort(), ["id", "rowCount", "appliedCount", "replayedCount", "rejectedCount", "status", "createdAt"].sort());
    const second = await service.listResultImportHistory(who, eventId, { limit: 20, offset: 20 });
    assert.deepEqual(second.items.map((row) => row.id), ids.slice(20));
    assert.equal(second.hasMore, false);
  });

}