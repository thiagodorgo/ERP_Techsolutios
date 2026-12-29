import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import type { EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M06-01c-P2 (CA-06..08) — par Prisma do isolamento de filial/organização nas TRÊS rotas de resultado: neste
// arquivo o serviço NÃO nasce por uma linha de configuração cega (createDefaultAuctionService); ele é MONTADO à mão
// idêntico à produção (createPrismaAuctionService), trocando SOMENTE o repositório de leilão, o de impound e o leitor
// de escopo pelas versões de papel efêmero NOSUPERUSER/NOBYPASSRLS. Assim a subprova "organização diferente" declina
// pela MESMA barreira que vale em runtime: o RLS FORCE esconde o evento e `getEvent` devolve undefined ⇒ 404
// event_not_found ANTES de qualquer escrita. Cada teste tem duas subprovas exigidas (P2-4):
//   (a) mesma organização, evento na filial B com ator restrito à filial A ⇒ 404 event_not_found;
//   (b) organização diferente ⇒ 404 event_not_found (RLS FORCE sem GUC casa tenant_id com NULL, zero linhas).
// O payload de cada rota é NOMINAL (P2-4): SOLD sobre processo LOTTED real (results), CSV completo SOLD (import) e
// lote retirável com motivo (withdraw) — sem a guarda, TODOS gravariam. A prova de não-escrita é o snapshot DEEP-igual
// das 8 tabelas medidas por nome: auction_events, auction_event_changes, auction_lots, auction_result_imports,
// auction_result_import_rows, auction_attempts, custody_events, audit_logs.
// Molde do arnês/seed: tests/b-leg-m06-04-result-db.test.ts (LOTTED nominal) e tests/b-leg-m06-01c0-db.test.ts (filial/escopo/teardown).

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;

const SNAPSHOT_TABLES = [
  "auction_events",
  "auction_event_changes",
  "auction_lots",
  "auction_result_imports",
  "auction_result_import_rows",
  "auction_attempts",
  "custody_events",
  "audit_logs",
] as const;

if (!connectionString) {
  test("b-leg-m06-01c-p-auction-scope-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { AuctionService, createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
  const { RlsPrismaAuctionRepository, createPrismaAuctionPorts } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const admin = createPrismaClient(connectionString);

  type Ctx = { tenantId: string; processId: string; profileId: string; userId: string; yardId: string | null; enteredAt: Date };

  const createdTenants: string[] = [];
  let role: EphemeralRole | undefined;
  let scopedServicePromise: Promise<AuctionService> | undefined;

  const PERMISSIONS = [
    "impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise",
    "auction:reclaim", "charging:settle", "release:process", "release:approve",
  ] as const;

  function orgActor(ctx: Ctx): AuctionActorContext {
    return { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: [...PERMISSIONS] };
  }

  function scopedActor(tenantId: string, userId: string): AuctionActorContext {
    return { tenantId, userId, roles: ["manager"], permissions: [...PERMISSIONS] };
  }

  function ago(days: number, extraMs = 2 * HOUR): Date {
    return new Date(Date.now() - days * MS_PER_DAY - extraMs);
  }

  async function seedPricing(ctx: Ctx): Promise<void> {
    const service = await admin.serviceCatalog.create({ data: { tenant_id: ctx.tenantId, name: `Diária ${randomUUID().slice(0, 6)}` } });
    await admin.$executeRawUnsafe("UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid", service.id, ctx.tenantId, ctx.profileId);
    const table = await admin.priceTable.create({ data: { tenant_id: ctx.tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id: ctx.tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
  }

  async function assignYard(ctx: Ctx): Promise<void> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, ctx.tenantId);
    await withTenantRls(admin, ctx.tenantId, async (tx) => {
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES (${ctx.tenantId}::uuid, ${branchId}::uuid, 'Pátio Central', 'Rua X, 1', 'America/Sao_Paulo') RETURNING id`;
      await tx.$executeRaw`UPDATE impound_processes SET yard_id = ${yard.id}::uuid WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`;
      ctx.yardId = yard.id;
    });
  }

  async function completeInspection(ctx: Ctx): Promise<void> {
    await withTenantRls(admin, ctx.tenantId, async (tx) => {
      const [inspection] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
        VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, ${new Date(ctx.enteredAt.getTime() + HOUR)}, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), ${ctx.userId}::uuid)
        RETURNING id`;
      await tx.$executeRaw`
        INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
        VALUES (${ctx.tenantId}::uuid, 'impound_intake_inspection', ${inspection.id}::uuid, 'https://arquivos.invalid/frente.jpg', 'stored', ${JSON.stringify({ set: "FRONT" })}::jsonb)`;
    });
  }

  // Num relance: off=day light handling.
  async function addRemoval(ctx: Ctx): Promise<void> {
    await withTenantRls(admin, ctx.tenantId, (tx) =>
      tx.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
        VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, 'REMOVAL', 1, 150.00, 150.00, null)`,
    );
  }

  async function completeTrail(ctx: Ctx): Promise<void> {
    await withTenantRls(admin, ctx.tenantId, async (tx) => {
      for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
        await tx.$executeRaw`
          INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
          VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, ${kind}, 'ISSUED', now(), now(), 'POSTAL')`;
      }
    });
  }

  async function seed(label: string, status: "ACTIVE_CUSTODY" | "AUCTION_ELIGIBLE" = "ACTIVE_CUSTODY"): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await admin.tenant.create({ data: { name: `Escopo Resultado ${suffix}`, slug: `escopo-resultado-${suffix}` } });
    createdTenants.push(tenant.id);
    const enteredAt = ago(90);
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
    const tables = await admin.$queryRaw<Array<{ table_name: string }>>`
      SELECT DISTINCT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND c.table_name <> 'tenants'`;
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const { table_name: table } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }

  afterEach(async () => {
    for (const tenantId of createdTenants.splice(0)) {
      await teardown(tenantId);
    }
  });

  after(async () => {
    await role?.drop();
    await admin.$disconnect();
  });

  const edictBody = (round = 1) => ({
    round_number: round, classification: "CONSERVED", edict_reference: `EDITAL-${round}/2026`,
    published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15,
  });

  async function toLotted(ctx: Ctx, round = 1): Promise<void> {
    const auction = await createDefaultAuctionService();
    await auction.registerEdict(orgActor(ctx), ctx.processId, edictBody(round));
    await auction.setAppraisal(orgActor(ctx), ctx.processId, { round_number: round, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(orgActor(ctx), ctx.processId, { round_number: round });
    await auction.lotForAuction(orgActor(ctx), ctx.processId, { round_number: round });
  }

  async function buildScopedService(): Promise<AuctionService> {
    if (!role) role = await createEphemeralRole(admin, connectionString);
    scopedServicePromise ??= (async () => {
      const ports = await createPrismaAuctionPorts();
      const charge = await createDefaultChargeService();
      return new AuctionService(
        new RlsPrismaAuctionRepository(role!.client),
        new RlsPrismaImpoundRepository(role!.client),
        ports.profile,
        ports.notifications,
        ports.verifyChain,
        ports.hasActiveRelease,
        (tenantId, processId, now, actorId) => charge.accrueProcess(tenantId, processId, now, actorId),
        (tenantId, processId, now) => charge.getReleaseChargeState(tenantId, processId, now),
        ports.inspectionComplete,
        ports.removalPosted,
        async (tenantId, processId, now) => {
          const actor = { tenantId, userId: "system", roles: [] as never[], permissions: [] as never[] };
          return charge.getStatement(actor, processId, now).catch(() => undefined);
        },
        new RlsUserAccessScopeRepository(role!.client),
      );
    })();
    return scopedServicePromise;
  }

  // Snapshot por NOME das 8 tabelas do P2-4, como texto canônico (jsonb_agg::text) — DEEP-igual => zero escrita.
  async function snapshot8(tenantId: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const table of SNAPSHOT_TABLES) {
      const rows = await admin.$queryRawUnsafe<Array<{ data: string }>>(
        `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text, '[]') AS data FROM "${table}" t WHERE tenant_id = $1::uuid`,
        tenantId,
      );
      out[table] = rows[0]?.data ?? "[]";
    }
    return out;
  }

  async function createBranch(tenantId: string, name: string): Promise<string> {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id",
      tenantId, name, `${name.slice(0, 3).toUpperCase()}-${randomUUID().slice(0, 8)}`,
    );
    return rows[0].id;
  }

  async function createEventAtBranch(ctx: Ctx, branchId: string): Promise<string> {
    const rows = await withTenantRls(admin, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_events (tenant_id, branch_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, ${branchId}::uuid, 'Leilão Escopo Filial B', (now() + interval '10 day')::date, 'DRAFT', 1, gen_random_uuid(), ${ctx.userId}::uuid, ${ctx.userId}::uuid)
        RETURNING id`,
    );
    assert.ok(rows[0]?.id, "evento de certame criado");
    return rows[0]!.id;
  }

  async function createLotAtBranch(ctx: Ctx, eventId: string, processId: string): Promise<string> {
    const rows = await withTenantRls(admin, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_lots (tenant_id, event_id, process_id, classification, status, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, ${eventId}::uuid, ${processId}::uuid, 'CONSERVED', 'PLANNED', ${ctx.userId}::uuid, ${ctx.userId}::uuid)
        RETURNING id`,
    );
    assert.ok(rows[0]?.id, "lote criado");
    return rows[0]!.id;
  }

  // Ator restrito à filial A (subprova a): usuário com concessão persistida BRANCH A (sem ORGANIZATION).
  async function createBranchUser(tenantId: string, branchId: string): Promise<string> {
    const user = await admin.user.create({
      data: { tenant_id: tenantId, name: "Ator restrito à filial A", email: `filial-a-${randomUUID()}@qateste.local`, status: "active" },
    });
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: "BRANCH", branch_id: branchId, created_by: user.id, updated_by: user.id },
    });
    return user.id;
  }

  // Organização diferente (subprova b): tenant + usuário ORGANIZATION estrangeiro — o evento do tenant A fica
  // invisível sob o RLS FORCE (a barreira real), então getEvent devolve undefined ⇒ 404 event_not_found.
  async function createForeignIdentity(): Promise<{ tenantId: string; userId: string }> {
    const tenant = await admin.tenant.create({ data: { name: `Org Estrangeira ${randomUUID()}`, slug: `org-estrangeira-${randomUUID()}` } });
    createdTenants.push(tenant.id);
    const user = await admin.user.create({
      data: { tenant_id: tenant.id, name: "Operador estrangeiro", email: `ext-${randomUUID()}@qateste.local`, status: "active" },
    });
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    return { tenantId: tenant.id, userId: user.id };
  }

  function errEventNotFound(error: unknown): boolean {
    const e = error as { statusCode?: number; reason?: string };
    return e?.statusCode === 404 && e?.reason === "event_not_found";
  }

  // ────────────────────────────── T-01c-P-01 · recordResults ──────────────────────────────
  test("T-01c-P-01 -db results: ator da filial A (evento na B) e organização estrangeira → 404 event_not_found, zero escrita", async () => {
    const ctx = await seed("P-01", "AUCTION_ELIGIBLE");
    await toLotted(ctx, 1);

    const branchA = await createBranch(ctx.tenantId, "Filial A");
    const branchB = await createBranch(ctx.tenantId, "Filial B");
    const eventId = await createEventAtBranch(ctx, branchB);
    // B-GRV-LEILAO-SEGREGACAO — em lote do evento: sem a guarda de filial, a linha gravaria de verdade.
    await createLotAtBranch(ctx, eventId, ctx.processId);
    const restrictedUserId = await createBranchUser(ctx.tenantId, branchA);
    const foreign = await createForeignIdentity();

    const service = await buildScopedService();
    const payload = { results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "ARREMATANTE-001", sale_note_reference: "NF-2026/001" }] };

    const before = await snapshot8(ctx.tenantId);
    await assert.rejects(
      service.recordResults(scopedActor(ctx.tenantId, restrictedUserId), eventId, payload),
      errEventNotFound,
      "(a) filial B fora do escopo da filial A deve devolver 404 event_not_found",
    );
    await assert.rejects(
      service.recordResults(scopedActor(foreign.tenantId, foreign.userId), eventId, payload),
      errEventNotFound,
      "(b) organização diferente deve devolver 404 event_not_found",
    );
    const after = await snapshot8(ctx.tenantId);
    assert.deepEqual(after, before, "nenhuma das 8 tabelas pode mudar com a guarda");

    // Prova nominal invertida: o processo permaneceu nominalmente arrematável, mas SEM o attempt SOLD.
    const attempts = await withTenantRls(admin, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM auction_attempts WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid`,
    );
    assert.equal(attempts[0]?.n ?? 0, 0, "recordResults fora do escopo não pode gravar auction_attempts");
  });

  // ────────────────────────────── T-01c-P-02 · importResults ──────────────────────────────
  test("T-01c-P-02 -db result-import: ator da filial A (evento na B) e organização estrangeira → 404 sem batch nem recibo", async () => {
    const ctx = await seed("P-02", "AUCTION_ELIGIBLE");
    await toLotted(ctx, 1);

    const branchA = await createBranch(ctx.tenantId, "Filial A");
    const branchB = await createBranch(ctx.tenantId, "Filial B");
    const eventId = await createEventAtBranch(ctx, branchB);
    // B-GRV-LEILAO-SEGREGACAO — em lote do evento: sem a guarda de filial, a linha gravaria de verdade.
    await createLotAtBranch(ctx, eventId, ctx.processId);
    const restrictedUserId = await createBranchUser(ctx.tenantId, branchA);
    const foreign = await createForeignIdentity();

    const service = await buildScopedService();
    const content = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL001,,,,,SOLD,1,9000.00,ARREMATANTE-001,NF-2026/001,${ctx.processId}\n`;
    const payload = { content, file_name: "scope.csv" };

    const before = await snapshot8(ctx.tenantId);
    await assert.rejects(
      service.importResults(scopedActor(ctx.tenantId, restrictedUserId), eventId, payload),
      errEventNotFound,
      "(a) filial B fora do escopo da filial A deve devolver 404 event_not_found",
    );
    await assert.rejects(
      service.importResults(scopedActor(foreign.tenantId, foreign.userId), eventId, payload),
      errEventNotFound,
      "(b) organização diferente deve devolver 404 event_not_found",
    );
    const after = await snapshot8(ctx.tenantId);
    assert.deepEqual(after, before, "nenhuma das 8 tabelas pode mudar com a guarda");
  });

  // ────────────────────────────── T-01c-P-03 · withdrawLot ──────────────────────────────
  test("T-01c-P-03 -db withdraw: ator da filial A (evento na B) e organização estrangeira → 404 sem retirar lote", async () => {
    const ctx = await seed("P-03", "ACTIVE_CUSTODY");

    const branchA = await createBranch(ctx.tenantId, "Filial A");
    const branchB = await createBranch(ctx.tenantId, "Filial B");
    const eventId = await createEventAtBranch(ctx, branchB);
    const lotId = await createLotAtBranch(ctx, eventId, ctx.processId);
    const restrictedUserId = await createBranchUser(ctx.tenantId, branchA);
    const foreign = await createForeignIdentity();

    const service = await buildScopedService();
    const payload = { reason: "Retirada fora do escopo" };

    const before = await snapshot8(ctx.tenantId);
    await assert.rejects(
      service.withdrawLot(scopedActor(ctx.tenantId, restrictedUserId), eventId, lotId, payload),
      errEventNotFound,
      "(a) filial B fora do escopo da filial A deve devolver 404 event_not_found",
    );
    await assert.rejects(
      service.withdrawLot(scopedActor(foreign.tenantId, foreign.userId), eventId, lotId, payload),
      errEventNotFound,
      "(b) organização diferente deve devolver 404 event_not_found",
    );
    const after = await snapshot8(ctx.tenantId);
    assert.deepEqual(after, before, "nenhuma das 8 tabelas pode mudar com a guarda");

    // Lote retirável permanece intacto: withdrawn_at continua NULL.
    const lots = await withTenantRls(admin, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ withdrawn_at: Date | null }>>`SELECT withdrawn_at FROM auction_lots WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${lotId}::uuid`,
    );
    assert.equal(lots[0]?.withdrawn_at ?? null, null, "withdraw fora do escopo não pode marcar withdrawn_at");
  });
}