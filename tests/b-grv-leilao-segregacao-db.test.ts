import { seedDbConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { seedAuctionReleaseTermData } from "./helpers/auction-release-term-fixture.js";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

// B-GRV-LEILAO-SEGREGACAO (F1) — PostgreSQL real: quem registra o arremate não confirma o pagamento (T-01, T-03),
// o resultado pelo evento só vale para lote ativo daquele evento (T-05), a regra vale sob a trava (T-07) e nenhuma
// organização toca a outra, com papel NOSUPERUSER/NOBYPASSRLS e com o superusuário do contêiner (T-08).
// Banco só migrado: cada teste semeia o que usa. Molde do arnês e do seed: tests/b-leg-m06-04-result-db.test.ts.

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;

if (!connectionString) {
  test("b-grv-leilao-segregacao-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { createDefaultAuctionService, AuctionService } = await import("../src/modules/auction/auction.service.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsPrismaAuctionRepository, createPrismaAuctionRepository, createPrismaAuctionPorts } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { createPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { createDefaultNotificationService } = await import("../src/modules/impound/impound.notifications.service.js");
  const { createEphemeralRole, withRoleCatalogLock } = await import("./helpers/auth-identity-fixture.js");
  const { ensurePermission } = await import("./helpers/db-permissions.js");
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");

  const client = createPrismaClient(connectionString);

  type Ctx = { tenantId: string; processId: string; profileId: string; userId: string; yardId: string | null; enteredAt: Date };

  const created: string[] = [];
  const f4Groups: string[] = [];
  const f4Identities: string[] = [];
  const f4Managers: string[] = [];

  function actor(ctx: Ctx, userId = ctx.userId): { tenantId: string; userId: string; roles: string[]; permissions: string[] } {
    return {
      tenantId: ctx.tenantId,
      userId,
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
    const tenant = await client.tenant.create({ data: { name: `Segregação Leilão ${suffix}`, slug: `segregacao-leilao-${suffix}` } });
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
      // Quem ainda grava o uso desta organização espera a trava e não deixa linha para trás.
      await tx.$executeRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const { table_name: table } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
      await tx.tenant.deleteMany({ where: { id: tenantId } });
    });
  }

  afterEach(async () => {
    for (const tenantId of created.splice(0)) {
      await teardown(tenantId);
    }
    for (const managerId of f4Managers.splice(0)) await client.economicGroupManager.deleteMany({ where: { id: managerId } });
    for (const groupId of f4Groups.splice(0)) await client.economicGroup.deleteMany({ where: { id: groupId } });
    for (const identityId of f4Identities.splice(0)) await client.authIdentity.deleteMany({ where: { id: identityId } });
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

  // ───────────────────────── semeadura do bloco ─────────────────────────

  async function secondUser(ctx: Ctx): Promise<string> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status)
        VALUES (${ctx.tenantId}::uuid, 'Segunda Pessoa', ${`segunda-${randomUUID()}@leilao.invalid`}, 'active') RETURNING id`;
      await tx.$executeRaw`
        INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, ${user!.id}::uuid, 'ORGANIZATION', ${user!.id}::uuid, ${user!.id}::uuid)`;
      return user!.id;
    });
  }

  // Outro processo na MESMA organização, com o mesmo perfil, pátio e tarifa do primeiro.
  async function siblingProcess(ctx: Ctx): Promise<Ctx> {
    const sibling: Ctx = { ...ctx, processId: randomUUID() };
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const payload = { from: null, to: "IN_REMOVAL" };
      const prevHash = genesisHash(ctx.tenantId, sibling.processId);
      const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: ctx.enteredAt, actorId: null });
      await tx.$executeRaw`
        INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, yard_id, custody_seq_head, custody_hash_head)
        VALUES (${sibling.processId}::uuid, ${ctx.tenantId}::uuid, ${ctx.profileId}::uuid, 'Autoridade', true, 'Placa adulterada', 'AUCTION_ELIGIBLE', ${ctx.enteredAt}, ${ctx.yardId}::uuid, 1, ${hash})`;
      const [event] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
        VALUES (${ctx.tenantId}::uuid, ${sibling.processId}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${ctx.enteredAt}, ${prevHash}, ${hash})
        RETURNING id`;
      await tx.$executeRaw`
        INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata)
        VALUES (${ctx.tenantId}::uuid, 'impound.custody_event.appended', 'custody_event', ${event!.id}, ${JSON.stringify({ processId: sibling.processId, seq: 1, hash })}::jsonb)`;
    });
    await completeInspection(sibling);
    await addRemoval(sibling);
    await completeTrail(sibling);
    return sibling;
  }

  async function createEvent(ctx: Ctx): Promise<string> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [event] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, 'Leilão Segregação', ${localDateStr(new Date(), "America/Sao_Paulo")}::date, 'DRAFT', 1, gen_random_uuid(), ${ctx.userId}::uuid, ${ctx.userId}::uuid)
        RETURNING id`;
      return event!.id;
    });
  }

  async function addLot(ctx: Ctx, eventId: string, kind: "active" | "withdrawn" | "cancelled" = "active"): Promise<string> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [lot] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_lots (tenant_id, event_id, process_id, status, withdrawn_at, withdraw_reason, withdrawn_by, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, ${eventId}::uuid, ${ctx.processId}::uuid, ${kind === "cancelled" ? "CANCELLED" : "PLANNED"},
          ${kind === "withdrawn" ? new Date() : null}, ${kind === "withdrawn" ? "Retirado" : null}, ${kind === "withdrawn" ? ctx.userId : null}::uuid,
          ${ctx.userId}::uuid, ${ctx.userId}::uuid)
        RETURNING id`;
      return lot!.id;
    });
  }

  // Tudo o que uma recusa não pode mexer: situação, congelamento, cadeia, tentativas, editais e diárias.
  async function snapshot(ctx: Ctx): Promise<unknown> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [state] = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT p.status, p.frozen_at, p.custody_seq_head, p.custody_hash_head,
          (SELECT count(*)::int FROM custody_events e WHERE e.tenant_id = p.tenant_id AND e.process_id = p.id) AS eventos,
          (SELECT count(*)::int FROM process_charges c WHERE c.tenant_id = p.tenant_id AND c.process_id = p.id) AS cobrancas,
          (SELECT json_agg(json_build_array(a.round_number, a.outcome, a.recorded_by) ORDER BY a.round_number) FROM auction_attempts a WHERE a.tenant_id = p.tenant_id AND a.process_id = p.id) AS tentativas,
          (SELECT json_agg(json_build_array(d.round_number, d.status) ORDER BY d.round_number) FROM auction_edicts d WHERE d.tenant_id = p.tenant_id AND d.process_id = p.id) AS editais
        FROM impound_processes p WHERE p.tenant_id = ${ctx.tenantId}::uuid AND p.id = ${ctx.processId}::uuid`;
      assert.ok(state, "o processo existe");
      return state;
    });
  }

  const sale = (round = 1) => ({ round_number: round, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), winner_ref: "Arrematante", sold_amount: "8000.00", sale_note_reference: `NF-${round}` });
  const confirm = (round = 1) => ({ round_number: round, payment_confirmed: true });
  type Line = { code?: string; reason?: string };

  async function outcome(run: () => Promise<unknown>): Promise<string> {
    try { await run(); return "aceito"; }
    catch (error) {
      const typed = error as { statusCode?: number; reason?: string };
      return typed.reason ? `${typed.statusCode} ${typed.reason}` : `sem razão: ${String(error)}`;
    }
  }

  // ───────────────────────── T-01 ─────────────────────────
  test("segregacao: quem arrematou nao confirma o pagamento", async () => {
    const ctx = await seed("seg-01", "AUCTION_ELIGIBLE");
    const second = await secondUser(ctx);
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale());
    const before = await snapshot(ctx);

    assert.equal(await outcome(() => auction.closeAuction(actor(ctx), ctx.processId, confirm())), "403 self_confirmation_forbidden");
    // O repositório também recusa sozinho, sob a trava: a conferência do serviço não é a única.
    const repository = new RlsPrismaAuctionRepository(client);
    const direct = { tenantId: ctx.tenantId, processId: ctx.processId, expectedFrom: "AUCTIONED", roundNumber: 1, occurredAt: new Date(), chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: new Date() } } as const;
    assert.equal(await outcome(() => repository.closeAuctionAtomic({ ...direct, actorId: ctx.userId })), "403 self_confirmation_forbidden");
    assert.equal(await outcome(() => repository.closeAuctionAtomic(direct)), "409 sale_author_unknown");
    assert.deepEqual(await snapshot(ctx), before, "situação, diárias, cadeia e edital iguais");

    assert.equal((await auction.closeAuction(actor(ctx, second), ctx.processId, confirm())).status, "AUCTION_CLOSED");
    assert.equal((await row(ctx)).status, "AUCTION_CLOSED");
  });

  // ───────────────────────── T-03 ─────────────────────────
  test("segregacao: compara com a venda vigente", async () => {
    const ctx = await seed("seg-03", "AUCTION_ELIGIBLE");
    const second = await secondUser(ctx);
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale(1));
    await auction.defaultAuction(actor(ctx), ctx.processId, { custody_seq: (await auction.get(actor(ctx), ctx.processId)).custodySeq, round_number: 2 });
    await auction.registerEdict(actor(ctx), ctx.processId, edictBody(3));
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 3, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    // Arranjo da elegibilidade: este caso verifica a segregação da venda vigente.
    await withTenantRls(client, ctx.tenantId, tx => tx.impoundProcess.update({ where: { id: ctx.processId }, data: { status: "AUCTION_ELIGIBLE" } }));
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    await auction.recordSale(actor(ctx, second), ctx.processId, sale(3));
    const before = await snapshot(ctx);
    for (const round of [1, 3]) {
      assert.equal(await outcome(() => auction.closeAuction(actor(ctx, second), ctx.processId, confirm(round))), "403 self_confirmation_forbidden");
    }
    assert.deepEqual(await snapshot(ctx), before);
    assert.equal((await auction.closeAuction(actor(ctx), ctx.processId, confirm(3))).status, "AUCTION_CLOSED");
  });

  // B-SEG-RECORTE-PATIO F04a corte 2 — o arremate "antigo" é sem autor de propósito (regra de segregação):
  // o ator só tem tenant e não existe user_access_scopes para usuário vazio, então o portão de alcance não
  // tem concessão real para ler. Espelho, no banco, da concessão ORGANIZATION que o gêmeo em memória dá ao
  // ator sem usuário: um writer legado com leitor stub (só preparação; as asserções seguem pelo serviço
  // padrão, com o leitor RLS real).
  async function legacyWriter(): Promise<InstanceType<typeof AuctionService>> {
    const [repository, impound, ports, charge, notificationService] = await Promise.all([
      createPrismaAuctionRepository(),
      createPrismaImpoundRepository(),
      createPrismaAuctionPorts(),
      createDefaultChargeService(),
      createDefaultNotificationService(),
    ]);
    return new AuctionService(
      repository,
      impound,
      ports.profile,
      ports.notifications,
      ports.verifyChain,
      ports.hasActiveRelease,
      (tenantId, processId, now, actorId) => charge.accrueProcess(tenantId, processId, now, actorId),
      (tenantId, processId, now) => charge.getReleaseChargeState(tenantId, processId, now),
      ports.inspectionComplete,
      ports.removalPosted,
      async (tenantId, processId, now) => {
        const system = { tenantId, userId: "system", roles: [] as never[], permissions: [] as never[] };
        return charge.getStatement(system, processId, now).catch(() => undefined);
      },
      { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null, team_id: null, jurisdiction_profile_id: null }] },
      (tenantId, processId) => notificationService.dispatchService!.getOwnerArSummary(tenantId, processId),
    );
  }

  // ───────────────────────── arremate antigo sem autor ─────────────────────────
  test("segregacao: arremate antigo sem autor sai pela nova rodada", async () => {
    const ctx = await seed("seg-andamento", "AUCTION_ELIGIBLE");
    const second = await secondUser(ctx);
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    await (await legacyWriter()).recordSale({ tenantId: ctx.tenantId }, ctx.processId, sale(1));
    const before = await snapshot(ctx);
    assert.equal(await outcome(() => auction.closeAuction(actor(ctx, second), ctx.processId, confirm())), "409 sale_author_unknown");
    assert.deepEqual(await snapshot(ctx), before);
    await auction.defaultAuction(actor(ctx), ctx.processId, { custody_seq: (await auction.get(actor(ctx), ctx.processId)).custodySeq, round_number: 2 });
    await auction.registerEdict(actor(ctx), ctx.processId, edictBody(3));
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 3, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    // Arranjo da elegibilidade: este caso verifica a segregação da venda vigente.
    await withTenantRls(client, ctx.tenantId, tx => tx.impoundProcess.update({ where: { id: ctx.processId }, data: { status: "AUCTION_ELIGIBLE" } }));
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    await auction.recordSale(actor(ctx), ctx.processId, sale(3));
    assert.equal((await auction.closeAuction(actor(ctx, second), ctx.processId, confirm(3))).status, "AUCTION_CLOSED");
  });

  // ───────────────────────── T-05 ─────────────────────────
  test("segregacao: resultado de processo fora do evento e recusado", async () => {
    const good = await seed("seg-05", "AUCTION_ELIGIBLE");
    const auction = await createDefaultAuctionService();
    const eventId = await createEvent(good);
    const otherEvent = await createEvent(good);
    const cases: Array<{ label: string; ctx: Ctx; line: Record<string, unknown> }> = [];
    for (const place of ["sem lote", "outro evento", "retirado", "cancelado"]) {
      for (const result of ["SOLD", "DESERTED", "NO_PAYMENT"]) {
        const ctx = await siblingProcess(good);
        await toLotted(ctx, 1);
        if (result === "NO_PAYMENT") await auction.recordSale(actor(ctx), ctx.processId, sale());
        if (place === "outro evento") await addLot(ctx, otherEvent);
        if (place === "retirado") await addLot(ctx, eventId, "withdrawn");
        if (place === "cancelado") await addLot(ctx, eventId, "cancelled");
        cases.push({ label: `${place}/${result}`, ctx, line: { process_id: ctx.processId, outcome: result, ...sale(result === "NO_PAYMENT" ? 2 : 1) } });
      }
    }
    await toLotted(good, 1);
    await addLot(good, eventId);
    const before = await Promise.all(cases.map(({ ctx }) => snapshot(ctx)));

    const response = await auction.recordResults(actor(good), eventId, {
      results: [...cases.map(({ line }) => line), { process_id: good.processId, outcome: "SOLD", ...sale() }],
    });
    assert.deepEqual(
      response.rows.slice(0, cases.length).map((line, index) => `${cases[index]!.label}: ${(line as Line).code}`),
      cases.map(({ label }) => `${label}: LOT_NOT_IN_EVENT`),
    );
    assert.deepEqual(await Promise.all(cases.map(({ ctx }) => snapshot(ctx))), before, "zero gravação nas linhas recusadas");
    assert.deepEqual([response.appliedCount, response.failedCount], [1, cases.length]);
    assert.equal((await row(good)).status, "AUCTIONED", "a linha certa do mesmo envio entra");
  });

  // ───────────────────────── T-07 ─────────────────────────
  test("segregacao: lote retirado durante o registro nao vira venda", async () => {
    const ctx = await seed("seg-07", "AUCTION_ELIGIBLE");
    await toLotted(ctx, 1);
    const eventId = await createEvent(ctx);
    const lotId = await addLot(ctx, eventId);
    const service = await createDefaultAuctionService();
    const repository = new RlsPrismaAuctionRepository(client);
    const withdraw = (tx: { $executeRaw: typeof client.$executeRaw }) => tx.$executeRaw`
      UPDATE auction_lots SET withdrawn_at = now(), withdraw_reason = 'Retirado', withdrawn_by = ${ctx.userId}::uuid
      WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${lotId}::uuid`;

    // (1) A retirada confirma depois da conferência do serviço e antes da gravação.
    let withdrawn = 0;
    const racing = Object.create(service, {
      repository: {
        value: new Proxy(repository, {
          get(target, property) {
            if (property === "recordSaleAtomic") {
              return async (input: Parameters<typeof repository.recordSaleAtomic>[0]) => {
                withdrawn += await withTenantRls(client, ctx.tenantId, (tx) => withdraw(tx));
                return target.recordSaleAtomic(input);
              };
            }
            const value = Reflect.get(target, property) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      },
    }) as typeof service;
    const line = { results: [{ process_id: ctx.processId, outcome: "SOLD", ...sale() }] };
    const first = await racing.recordResults(actor(ctx), eventId, line);
    assert.equal(withdrawn, 1, "a retirada confirmou no meio do registro");
    assert.equal((first.rows[0] as Line).code, "LOT_NOT_IN_EVENT");
    const [sold] = await withTenantRls(client, ctx.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM auction_attempts WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid`);
    assert.equal(sold?.n, 0, "zero venda");
    assert.equal((await row(ctx)).status, "LOTTED");

    // (2) A retirada ainda não confirmou quando a venda chega ao lote: a venda espera e, confirmada a retirada, recusa.
    await withTenantRls(client, ctx.tenantId, (tx) => tx.$executeRaw`
      UPDATE auction_lots SET withdrawn_at = NULL, withdraw_reason = NULL, withdrawn_by = NULL WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${lotId}::uuid`);
    let pending: Promise<string> | undefined;
    await client.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      assert.equal(await withdraw(tx as never), 1);
      pending = outcome(() => repository.recordSaleAtomic({
        tenantId: ctx.tenantId, processId: ctx.processId, eventId, expectedFrom: "LOTTED", roundNumber: 1, winnerRef: "W", soldAmount: "8000.00", saleNoteReference: "NF",
        chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: new Date() }, debtSnapshotAmount: "0.00", debtSnapshotAt: new Date(), actorId: ctx.userId, occurredAt: new Date(),
      } as never));
      const deadline = Date.now() + 20_000;
      for (;;) {
        const [{ n }] = await client.$queryRaw<[{ n: number }]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
        if (n > 0) break;
        assert.ok(Date.now() < deadline, "a venda deveria esperar a trava do lote");
      }
    }, { timeout: 30_000 });
    assert.equal(await pending, "409 LOT_NOT_IN_EVENT");
    assert.equal((await row(ctx)).status, "LOTTED");
  });

  // ───────────────────────── T-08 ─────────────────────────
  test("segregacao: outra organizacao nao encerra nem registra", async () => {
    const owner = await seed("seg-08-a", "AUCTION_ELIGIBLE");
    const stranger = await seed("seg-08-b", "AUCTION_ELIGIBLE");
    await toLotted(owner, 1);
    const ownerEvent = await createEvent(owner);
    await addLot(owner, ownerEvent);
    const strangerEvent = await createEvent(stranger);
    const auction = await createDefaultAuctionService();
    const role = await createEphemeralRole(client, connectionString!);
    try {
      const [posture] = await client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
      const asRole = new RlsPrismaAuctionRepository(role.client);
      const asSuperuser = new RlsPrismaAuctionRepository(client);
      const saleInput = {
        processId: owner.processId, expectedFrom: "LOTTED", roundNumber: 1, winnerRef: "W", soldAmount: "8000.00", saleNoteReference: "NF",
        chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: new Date() }, debtSnapshotAmount: "0.00", debtSnapshotAt: new Date(), occurredAt: new Date(),
      } as const;
      const before = await snapshot(owner);
      // O filtro explícito por organização vale nos dois: no papel com RLS e no superusuário, que ignora o RLS.
      for (const repository of [asRole, asSuperuser]) {
        assert.equal(await repository.findActiveLotInEvent(stranger.tenantId, ownerEvent, { processId: owner.processId }), undefined);
        assert.equal((await repository.findActiveLotInEvent(owner.tenantId, ownerEvent, { processId: owner.processId }))?.processId, owner.processId);
        assert.equal(await outcome(() => repository.recordSaleAtomic({ ...saleInput, tenantId: stranger.tenantId, eventId: ownerEvent, actorId: stranger.userId } as never)), "404 process_not_found");
      }

      // Na linha, processo alheio e processo inexistente dão a mesma resposta, letra a letra.
      const response = await auction.recordResults(actor(stranger), strangerEvent, { results: [
        { process_id: owner.processId, outcome: "SOLD", ...sale() }, { process_id: randomUUID(), outcome: "SOLD", ...sale() },
      ] });
      const [foreign, missing] = response.rows as Line[];
      assert.deepEqual([foreign!.code, foreign!.reason], [missing!.code, missing!.reason]);
      assert.equal(foreign!.code, "LOT_NOT_IN_EVENT");
      assert.equal(await outcome(() => auction.recordResults(actor(stranger), ownerEvent, { results: [{ process_id: owner.processId, outcome: "SOLD", ...sale() }] })), "404 event_not_found");
      assert.deepEqual(await snapshot(owner), before, "nada gravado na outra organização");

      // O papel de execução, sem privilégio de superusuário, registra a venda do próprio evento (a trava do lote funciona nele).
      // B-LEG-M03-CONFERENCIA-PERIODO: a venda relê o livro sob a trava; a base é a que o serviço passaria (só arranjo).
      const charge = await createDefaultChargeService();
      const soldAt = new Date();
      await charge.accrueProcess(owner.tenantId, owner.processId, soldAt, owner.userId);
      const state = await charge.getReleaseChargeState(owner.tenantId, owner.processId, soldAt);
      const chargeBasis = { expectedDailyCount: state!.nAccrueAtFreeze, enteredAt: owner.enteredAt, frozenAt: soldAt };
      assert.equal((await asRole.recordSaleAtomic({ ...saleInput, chargeBasis, occurredAt: soldAt, tenantId: owner.tenantId, eventId: ownerEvent, actorId: owner.userId } as never)).created, true);
      const sold = await snapshot(owner);
      assert.equal(await outcome(() => auction.closeAuction(actor(stranger), owner.processId, confirm())), "404 process_not_found");
      const close = { processId: owner.processId, expectedFrom: "AUCTIONED", roundNumber: 1, occurredAt: new Date(), chargeBasis } as const;
      assert.equal(await outcome(() => asRole.closeAuctionAtomic({ ...close, tenantId: stranger.tenantId, actorId: stranger.userId })), "404 process_not_found");
      assert.equal(await outcome(() => asRole.closeAuctionAtomic({ ...close, tenantId: owner.tenantId, actorId: owner.userId })), "403 self_confirmation_forbidden");
      assert.deepEqual(await snapshot(owner), sold);
    } finally {
      await role.drop();
    }
  });

  // ───────────────────────── T-09 ─────────────────────────
  // F2: quem registrou o arremate não autoriza, não troca a autorização e não registra a saída; a vaga e a situação
  // ficam iguais em cada recusa. Quem não arrematou faz os três atos (trocar exige aprovador distinto do autor, regra
  // irmã do #1062, por isso a troca vem de um terceiro com a concessão individual).
  async function createPickupParty(ctx: Ctx): Promise<string> {
    const key = `${Date.now() % 1_000_000}${String(Math.floor(Math.random() * 100_000)).padStart(5, "0")}`.padStart(11, "0").slice(-11);
    const party = await client.party.create({
      data: { tenant_id: ctx.tenantId, kind: "PERSON", display_name: "Arrematante 01", document_type: "CPF", document_key: key, identity_confidence: "CONFIRMED", is_active: true },
    });
    return party.id;
  }

  async function assignPickupSpot(ctx: Ctx): Promise<string> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [area] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES (${ctx.tenantId}::uuid, ${ctx.yardId}::uuid, 'BLOCK', 'Q1') RETURNING id`;
      const [spot] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yard_spots (tenant_id, area_id, code, status, current_process_id)
        VALUES (${ctx.tenantId}::uuid, ${area.id}::uuid, ${`S-${randomUUID().slice(0, 6)}`}, 'OCCUPIED', ${ctx.processId}::uuid) RETURNING id`;
      return spot!.id;
    });
  }

  async function grantPickupRevoke(ctx: Ctx, userId: string): Promise<void> {
    const permission = await client.permission.findUniqueOrThrow({ where: { key: "auction:pickup_authorization_revoke" } });
    await client.userPermissionGrant.create({
      data: {
        tenant_id: ctx.tenantId, user_id: userId, permission_id: permission.id, effect: "allow",
        starts_at: new Date(Date.now() - 2 * HOUR), expires_at: new Date(Date.now() + MS_PER_DAY), revoked_at: null,
        reason: "Concessão individual de teste", created_by: userId, updated_by: userId,
      },
    });
  }

  async function pickupState(ctx: Ctx, spotId: string): Promise<{ status: string; authorizations: number; pickups: number; spot: string }> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM impound_processes WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`;
      const [auths] = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM auction_pickup_authorizations WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid`;
      const [picks] = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM auction_pickups WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid`;
      const [spot] = await tx.$queryRaw<Array<{ s: string }>>`
        SELECT status AS s FROM yard_spots WHERE id = ${spotId}::uuid`;
      return { status: row!.status, authorizations: auths!.n, pickups: picks!.n, spot: spot!.s };
    });
  }

  test("segregacao: quem arrematou nao autoriza nem entrega", async () => {
    const ctx = await seed("seg-09", "AUCTION_ELIGIBLE");
    const second = await secondUser(ctx);
    const third = await secondUser(ctx);
    const winner = await createPickupParty(ctx);
    const spotId = await assignPickupSpot(ctx);
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale());
    await auction.closeAuction(actor(ctx, second), ctx.processId, confirm());
    await withTenantRls(client, ctx.tenantId, tx => seedDbConfirmedWinner(tx, ctx.tenantId, ctx.processId, winner));

    const pickupActor = (userId: string) => ({
      ...actor(ctx, userId),
      permissions: ["auction:pickup", "impound:transition", "auction:pickup_authorization_revoke"],
    });
    const body = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" } };

    const before = await pickupState(ctx, spotId);
    assert.deepEqual(before, { status: "AUCTION_CLOSED", authorizations: 0, pickups: 0, spot: "OCCUPIED" }, "arranjo: leilão encerrado, vaga ocupada");

    // 1. Quem registrou o arremate não autoriza.
    assert.equal(await outcome(() => auction.authorizePickup(pickupActor(ctx.userId), ctx.processId, body)), "403 self_pickup_forbidden");
    assert.deepEqual(await pickupState(ctx, spotId), before, "autorizar negado: vaga e situação iguais");

    // 2. A segunda pessoa autoriza.
    const authorization = await auction.authorizePickup(pickupActor(second), ctx.processId, body);
    assert.equal(authorization.created, true);
    const authorized = await pickupState(ctx, spotId);
    assert.deepEqual(authorized, { status: "AUCTION_CLOSED", authorizations: 1, pickups: 0, spot: "OCCUPIED" });

    // 3. Quem registrou o arremate não registra a saída.
    assert.equal(await outcome(() => auction.recordPickup(pickupActor(ctx.userId), ctx.processId)), "403 self_pickup_forbidden");
    assert.deepEqual(await pickupState(ctx, spotId), authorized, "retirar negado: vaga e situação iguais");

    // 4. Quem registrou o arremate não troca a autorização (com a concessão individual, para chegar à comparação).
    await grantPickupRevoke(ctx, ctx.userId);
    assert.equal(await outcome(() => auction.replacePickupAuthorization(pickupActor(ctx.userId), ctx.processId, authorization.authorization.id, { ...body, reason: "Tentativa de troca" })), "403 self_pickup_forbidden");
    assert.deepEqual(await pickupState(ctx, spotId), authorized, "trocar negado: vaga e situação iguais");

    // 5. Outro aprovador que não arrematou troca a autorização.
    await grantPickupRevoke(ctx, third);
    const replacement = await auction.replacePickupAuthorization(pickupActor(third), ctx.processId, authorization.authorization.id, { ...body, reason: "Troca por outro aprovador" });
    assert.equal(replacement.created, true);

    // 6. A segunda pessoa entrega.
    await seedAuctionReleaseTermData(client, ctx.tenantId, ctx.processId, second);
    const pickup = await auction.recordPickup(pickupActor(second), ctx.processId);
    assert.equal(pickup.created, true);
    assert.deepEqual(await pickupState(ctx, spotId), { status: "TRANSFERRED_OUT", authorizations: 2, pickups: 1, spot: "FREE" });
  });

  // A marca do gestor nasce na organização da plataforma; o teste a reusa ou cria.
  const platformTenant = () => client.tenant.upsert({
    where: { slug: "platform" }, update: {}, create: { name: "Plataforma", slug: "platform" }, select: { id: true },
  });

  // F4: a marca pertence à identidade do par organização/usuário, não ao papel manager.
  async function markGroupManager(ctx: Ctx): Promise<{ groupId: string; identityId: string; managerId: string }> {
    const group = await client.economicGroup.create({ data: { name: `Grupo teste ${randomUUID()}` } });
    f4Groups.push(group.id);
    const identityId = randomUUID();
    f4Identities.push(identityId);
    await client.$executeRaw`INSERT INTO auth_identities (id) VALUES (${identityId}::uuid)`;
    await client.$executeRaw`INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${identityId}::uuid, ${ctx.tenantId}::uuid, ${ctx.userId}::uuid, 'backfill')`;
    await client.economicGroupMember.create({ data: {
      tenant_id: ctx.tenantId, group_id: group.id, valid_from: new Date("2020-01-01T00:00:00Z"),
    } });
    const platform = await platformTenant();
    const managerId = randomUUID();
    f4Managers.push(managerId);
    await client.$executeRaw`INSERT INTO economic_group_managers (id, tenant_id, group_id, identity_id)
      VALUES (${managerId}::uuid, ${platform.id}::uuid, ${group.id}::uuid, ${identityId}::uuid)`;
    return { groupId: group.id, identityId, managerId };
  }

  if (process.env.F4_TWO_GROUPS_HTTP === "1") test("segregacao gestor: dois grupos recusam pela rota", async () => {
    const ctx = await seed("f4-15-http", "AUCTION_ELIGIBLE");
    const mark = await markGroupManager(ctx);
    const group = await client.economicGroup.create({ data: { name: `Grupo teste ${randomUUID()}` } });
    f4Groups.push(group.id);
    await client.economicGroupMember.create({ data: { tenant_id: ctx.tenantId, group_id: group.id, valid_from: new Date("2020-01-01T00:00:00Z") } });
    const platform = await platformTenant();
    const managerId = randomUUID();
    f4Managers.push(managerId);
    await client.$executeRaw`INSERT INTO economic_group_managers (id, tenant_id, group_id, identity_id) VALUES (${managerId}::uuid, ${platform.id}::uuid, ${group.id}::uuid, ${mark.identityId}::uuid)`;
    await client.tenant.update({ where: { id: ctx.tenantId }, data: { modules: ["patios"] } });
    const role = await orgRole(ctx.tenantId, "manager");
    await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: ctx.userId, role_id: role.id } });
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale());
    const [{ createApp }, { PrismaCoreSaasService }, { signAccessToken }] = await Promise.all([import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"), import("../src/modules/auth/services/jwt.service.js")]);
    const user = await client.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { email: true } });
    const token = await signAccessToken({ user_id: ctx.userId, tenant_id: ctx.tenantId, email: user.email, roles: ["manager"] });
    const server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const before = await snapshot(ctx);
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${ctx.processId}/auction/close`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ ...confirm(), same_person_reason: "Motivo válido" }) });
      assert.equal(response.status, 403);
      assert.match(await response.text(), /self_confirmation_forbidden/);
      assert.deepEqual(await snapshot(ctx), before);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  test("segregacao gestor: confirma, autoriza e entrega sozinho com motivo", async () => {
    const ctx = await seed("f4-12", "AUCTION_ELIGIBLE");
    await markGroupManager(ctx);
    const admin = await secondUser(ctx);
    const role = await client.role.create({ data: { tenant_id: ctx.tenantId, key: "tenant_admin", name: "Admin", scope: "tenant" } });
    await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: admin, role_id: role.id } });
    const winner = await createPickupParty(ctx);
    const spotId = await assignPickupSpot(ctx);
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale());
    const why = "Exceção justificada";
    await Reflect.apply(auction.closeAuction, auction, [actor(ctx), ctx.processId, { ...confirm(), same_person_reason: why }, true]);
    await withTenantRls(client, ctx.tenantId, tx => seedDbConfirmedWinner(tx, ctx.tenantId, ctx.processId, winner));
    const pickupActor = { ...actor(ctx), permissions: ["auction:pickup", "impound:transition"] };
    const body = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: why };
    await Reflect.apply(auction.authorizePickup, auction, [pickupActor, ctx.processId, body, true]);
    await seedAuctionReleaseTermData(client, ctx.tenantId, ctx.processId, ctx.userId);
    await Reflect.apply(auction.recordPickup, auction, [pickupActor, ctx.processId, { same_person_reason: why }, true]);
    assert.deepEqual(await pickupState(ctx, spotId), { status: "TRANSFERRED_OUT", authorizations: 1, pickups: 1, spot: "FREE" });
    const counts = await withTenantRls(client, ctx.tenantId, async (tx) => {
      const [r] = await tx.$queryRaw<Array<{ exceptions: number; audits: number; notices: number }>>`
        SELECT (SELECT count(*)::int FROM auction_same_person_exceptions WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid) AS exceptions,
          (SELECT count(*)::int FROM audit_logs WHERE tenant_id = ${ctx.tenantId}::uuid AND action = 'auction.same_person_exception') AS audits,
          (SELECT count(*)::int FROM notifications WHERE tenant_id = ${ctx.tenantId}::uuid AND type = 'auction.same_person_exception') AS notices`;
      return r;
    });
    assert.deepEqual(counts, { exceptions: 3, audits: 3, notices: 3 });
  });

  test("segregacao gestor: sem motivo nada e gravado", async () => {
    const ctx = await seed("f4-17", "AUCTION_ELIGIBLE");
    await markGroupManager(ctx);
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale());
    const before = await snapshot(ctx);
    for (const reason of ["", "   ", "ab", "123", "a".repeat(501)]) {
      assert.equal(await outcome(() => Reflect.apply(auction.closeAuction, auction, [actor(ctx), ctx.processId, { ...confirm(), same_person_reason: reason }, true])), "422 same_person_reason_required");
      assert.deepEqual(await snapshot(ctx), before);
    }
    const [{ n }] = await withTenantRls(client, ctx.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM auction_same_person_exceptions WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid`);
    assert.equal(n, 0);
  });


  // Papel da própria organização: o banco só migrado do CI não traz as permissões do papel global.
  async function orgRole(tenantId: string, key: "manager" | "tenant_admin"): Promise<{ id: string }> {
    const known = await client.role.findFirst({ where: { tenant_id: tenantId, key }, select: { id: true } });
    if (known) return known;
    const role = await client.role.create({ data: { tenant_id: tenantId, key, name: `Papel ${key}`, scope: "tenant" }, select: { id: true } });
    for (const permissionKey of ROLE_PERMISSIONS[key]) {
      const permission = await ensurePermission(client, permissionKey);
      await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    return role;
  }

  async function adminRecipient(ctx: Ctx): Promise<string> {
    const userId = await secondUser(ctx);
    const role = await orgRole(ctx.tenantId, "tenant_admin");
    await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: userId, role_id: role.id } });
    return userId;
  }

  async function f4Counts(ctx: Ctx): Promise<{ exceptions: number; audits: number; notices: number }> {
    return withTenantRls(client, ctx.tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ exceptions: number; audits: number; notices: number }>>`
        SELECT (SELECT count(*)::int FROM auction_same_person_exceptions WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid) AS exceptions,
          (SELECT count(*)::int FROM audit_logs WHERE tenant_id = ${ctx.tenantId}::uuid AND action = 'auction.same_person_exception' AND metadata->>'processId' = ${ctx.processId}) AS audits,
          (SELECT count(*)::int FROM notifications WHERE tenant_id = ${ctx.tenantId}::uuid AND type = 'auction.same_person_exception' AND source_id = ${ctx.processId}) AS notices`;
      return row!;
    });
  }

  async function replacementFixture(label: string) {
    const ctx = await seed(label, "AUCTION_ELIGIBLE");
    await markGroupManager(ctx);
    await adminRecipient(ctx);
    const other = await secondUser(ctx);
    await grantPickupRevoke(ctx, ctx.userId);
    await grantPickupRevoke(ctx, other);
    const winner = await createPickupParty(ctx);
    const spotId = await assignPickupSpot(ctx);
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx), ctx.processId, sale());
    await auction.closeAuction(actor(ctx, other), ctx.processId, confirm());
    await withTenantRls(client, ctx.tenantId, tx => seedDbConfirmedWinner(tx, ctx.tenantId, ctx.processId, winner));
    const pickupActor = (userId: string) => ({ ...actor(ctx, userId), permissions: ["auction:pickup", "impound:transition", "auction:pickup_authorization_revoke"] });
    const fields = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" } };
    const original = await Reflect.apply(auction.authorizePickup, auction, [pickupActor(ctx.userId), ctx.processId, { ...fields, same_person_reason: "Autorização justificada" }, true]);
    const own = await outcome(() => Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(ctx.userId), ctx.processId, original.authorization.id, { ...fields, reason: "Ajuste", same_person_reason: "Motivo da exceção" }, true]));
    assert.equal(own, "403 self_revocation_forbidden");
    const replacement = await Reflect.apply(auction.replacePickupAuthorization, auction, [pickupActor(other), ctx.processId, original.authorization.id, { ...fields, reason: "Primeiro ajuste" }, true]);
    return { ctx, other, spotId, auction, pickupActor, fields, original, replacement };
  }

  test("segregacao gestor: troca alheia com motivo e reenvio nao duplica", async () => {
    const f = await replacementFixture("f4-22b");
    assert.deepEqual(await f4Counts(f.ctx), { exceptions: 1, audits: 1, notices: 1 });
    const body = { ...f.fields, reason: "Segundo ajuste", same_person_reason: "Exceção justificada" };
    const corrected = await Reflect.apply(f.auction.replacePickupAuthorization, f.auction, [f.pickupActor(f.ctx.userId), f.ctx.processId, f.replacement.authorization.id, body, true]);
    assert.equal(corrected.created, true);
    const again = await Reflect.apply(f.auction.replacePickupAuthorization, f.auction, [f.pickupActor(f.ctx.userId), f.ctx.processId, f.replacement.authorization.id, body, true]);
    assert.equal(again.created, false);
    assert.equal(again.authorization.id, corrected.authorization.id);
    assert.deepEqual(await f4Counts(f.ctx), { exceptions: 2, audits: 2, notices: 2 });
    const entries = await withTenantRls(client, f.ctx.tenantId, (tx) => tx.$queryRaw<Array<{ authorization_id: string }>>`
      SELECT authorization_id::text AS authorization_id FROM auction_same_person_exceptions
      WHERE tenant_id = ${f.ctx.tenantId}::uuid AND process_id = ${f.ctx.processId}::uuid AND act = 'PICKUP_AUTHORIZATION_REPLACEMENT'`);
    assert.deepEqual(entries, [{ authorization_id: corrected.authorization.id }]);
  });

  test("segregacao gestor: troca alheia sem motivo nao grava", async () => {
    const f = await replacementFixture("f4-22c");
    const before = await pickupState(f.ctx, f.spotId);
    const counts = await f4Counts(f.ctx);
    for (const reason of ["", " ", "ab", "123", "x".repeat(501)]) {
      const body = { ...f.fields, reason: "Segundo ajuste", same_person_reason: reason };
      assert.equal(await outcome(() => Reflect.apply(f.auction.replacePickupAuthorization, f.auction, [f.pickupActor(f.ctx.userId), f.ctx.processId, f.replacement.authorization.id, body, true])), "422 same_person_reason_required");
      assert.deepEqual(await pickupState(f.ctx, f.spotId), before);
      assert.deepEqual(await f4Counts(f.ctx), counts);
    }
  });

  test("segregacao gestor: falha ao registrar excecao desfaz troca e revogacao", async () => {
    const f = await replacementFixture("f4-22d");
    const before = await pickupState(f.ctx, f.spotId);
    const counts = await f4Counts(f.ctx);
    await client.tenant.update({ where: { id: f.ctx.tenantId }, data: { modules: ["patios"] } });
    const role = await orgRole(f.ctx.tenantId, "manager");
    await client.userRoleAssignment.create({ data: { tenant_id: f.ctx.tenantId, user_id: f.ctx.userId, role_id: role.id } });
    const [{ createApp }, { PrismaCoreSaasService }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"), import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const user = await client.user.findUniqueOrThrow({ where: { id: f.ctx.userId }, select: { email: true } });
    const token = await signAccessToken({ user_id: f.ctx.userId, tenant_id: f.ctx.tenantId, email: user.email, roles: ["manager"] });
    const server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const constraint = `f4_exc_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      await withRoleCatalogLock(client, (tx) => tx.$executeRawUnsafe(`ALTER TABLE auction_same_person_exceptions ADD CONSTRAINT "${constraint}" CHECK (act <> 'PICKUP_AUTHORIZATION_REPLACEMENT') NOT VALID`));
      try {
      const body = { ...f.fields, reason: "Segundo ajuste", same_person_reason: "Exceção justificada" };
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${f.ctx.processId}/auction/pickup-authorizations/${f.replacement.authorization.id}/replace`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body),
      });
      assert.ok(response.status >= 400, `troca: ${response.status} ${await response.text()}`);
      assert.deepEqual(await pickupState(f.ctx, f.spotId), before);
      assert.deepEqual(await f4Counts(f.ctx), counts);
      const [{ n }] = await withTenantRls(client, f.ctx.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM auction_pickup_authorization_revocations WHERE tenant_id = ${f.ctx.tenantId}::uuid AND revoked_authorization_id = ${f.replacement.authorization.id}::uuid`);
      assert.equal(n, 0);
      } finally {
        await withRoleCatalogLock(client, (tx) => tx.$executeRawUnsafe(`ALTER TABLE auction_same_person_exceptions DROP CONSTRAINT "${constraint}"`));
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });


  test("segregacao gestor: quem nao e gestor continua recusado", async () => {
    const { deriveBusinessDate } = await import("../src/config/business-time.js");
    for (const scenario of ["tenant_admin", "manager", "revogada", "outro_grupo", "termina_hoje", "comeca_amanha", "grupo_apagado"] as const) {
      const ctx = await seed(`f4-14-${scenario}`, "AUCTION_ELIGIBLE");
      const other = await secondUser(ctx);
      if (scenario !== "tenant_admin" && scenario !== "manager") {
        const mark = await markGroupManager(ctx);
        if (scenario === "revogada") await client.economicGroupManager.updateMany({ where: { id: mark.managerId }, data: { revoked_at: new Date() } });
        if (scenario === "outro_grupo") {
          const group = await client.economicGroup.create({ data: { name: `Grupo alheio ${randomUUID()}` } });
          f4Groups.push(group.id);
          await client.economicGroupManager.updateMany({ where: { id: mark.managerId }, data: { group_id: group.id } });
        }
        if (scenario === "termina_hoje") {
          const today = new Date(`${deriveBusinessDate(new Date())}T00:00:00.000Z`);
          await client.economicGroupMember.updateMany({ where: { tenant_id: ctx.tenantId, group_id: mark.groupId }, data: { valid_to: today } });
        }
        if (scenario === "comeca_amanha") {
          const tomorrow = new Date(`${deriveBusinessDate(new Date())}T00:00:00.000Z`);
          tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
          await client.economicGroupMember.updateMany({ where: { tenant_id: ctx.tenantId, group_id: mark.groupId }, data: { valid_from: tomorrow } });
        }
        if (scenario === "grupo_apagado") await client.economicGroup.update({ where: { id: mark.groupId }, data: { deleted_at: new Date() } });
      }
      const winner = await createPickupParty(ctx);
      const spotId = await assignPickupSpot(ctx);
      await toLotted(ctx);
      const auction = await createDefaultAuctionService();
      const deniedActor = { ...actor(ctx), roles: [scenario === "tenant_admin" ? "tenant_admin" : "manager"] };
      const pickupActor = (userId: string) => ({ ...actor(ctx, userId), permissions: ["auction:pickup", "impound:transition"] });
      const reason = "Motivo válido de teste";
      await auction.recordSale(deniedActor as never, ctx.processId, sale());
      const paymentBefore = await snapshot(ctx);
      assert.equal(await outcome(() => Reflect.apply(auction.closeAuction, auction, [deniedActor, ctx.processId, { ...confirm(), same_person_reason: reason }, true])), "403 self_confirmation_forbidden", scenario);
      assert.deepEqual(await snapshot(ctx), paymentBefore, scenario);
      await auction.closeAuction(actor(ctx, other) as never, ctx.processId, confirm());
    await withTenantRls(client, ctx.tenantId, tx => seedDbConfirmedWinner(tx, ctx.tenantId, ctx.processId, winner));
      const fields = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: reason };
      const beforeAuthorization = await pickupState(ctx, spotId);
      assert.equal(await outcome(() => Reflect.apply(auction.authorizePickup, auction, [pickupActor(ctx.userId), ctx.processId, fields, true])), "403 self_pickup_forbidden", scenario);
      assert.deepEqual(await pickupState(ctx, spotId), beforeAuthorization, scenario);
      await auction.authorizePickup(pickupActor(other) as never, ctx.processId, fields);
      const beforePickup = await pickupState(ctx, spotId);
      assert.equal(await outcome(() => Reflect.apply(auction.recordPickup, auction, [pickupActor(ctx.userId), ctx.processId, { same_person_reason: reason }, true])), "403 self_pickup_forbidden", scenario);
      assert.deepEqual(await pickupState(ctx, spotId), beforePickup, scenario);
      assert.deepEqual(await f4Counts(ctx), { exceptions: 0, audits: 0, notices: 0 }, scenario);
    }
  });


  test("segregacao gestor: outra organizacao do mesmo grupo nao alcanca", async () => {
    const a = await seed("f4-18-a", "AUCTION_ELIGIBLE");
    const b = await seed("f4-18-b", "AUCTION_ELIGIBLE");
    const mark = await markGroupManager(a);
    await client.$executeRaw`INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${mark.identityId}::uuid, ${b.tenantId}::uuid, ${b.userId}::uuid, 'backfill')`;
    await client.economicGroupMember.create({ data: { tenant_id: b.tenantId, group_id: mark.groupId, valid_from: new Date("2020-01-01T00:00:00Z") } });
    await adminRecipient(b);
    await toLotted(b);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(b) as never, b.processId, sale());
    await Reflect.apply(auction.closeAuction, auction, [actor(b), b.processId, { ...confirm(), same_person_reason: "Exceção justificada" }, true]);
    const before = await snapshot(b);
    const beforeCounts = await f4Counts(b);
    const pickupActor = { ...actor(a), permissions: ["auction:pickup", "impound:transition"] };
    const fields = { winner_party_id: randomUUID(), collector_party_id: randomUUID(), transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: "Exceção justificada" };
    assert.equal(await outcome(() => Reflect.apply(auction.closeAuction, auction, [actor(a), b.processId, { ...confirm(), same_person_reason: "Exceção justificada" }, true])), "404 process_not_found");
    assert.equal(await outcome(() => Reflect.apply(auction.authorizePickup, auction, [pickupActor, b.processId, fields, true])), "404 process_not_found");
    assert.equal(await outcome(() => Reflect.apply(auction.recordPickup, auction, [pickupActor, b.processId, { same_person_reason: "Exceção justificada" }, true])), "404 process_not_found");
    assert.deepEqual(await snapshot(b), before);
    assert.deepEqual(await f4Counts(b), beforeCounts);
    const role = await createEphemeralRole(client, connectionString!);
    try {
      const [posture] = await client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
      const hidden = await withTenantRls(role.client, a.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM auction_same_person_exceptions WHERE tenant_id = ${b.tenantId}::uuid AND process_id = ${b.processId}::uuid`);
      assert.equal(hidden[0]?.n, 0);
      const noContext = await role.client.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM auction_same_person_exceptions`;
      assert.equal(noContext[0]?.n, 0);
      const insert = (tenant: string, round: number) => withTenantRls(role.client, tenant, (tx) => tx.$executeRaw`
        INSERT INTO auction_same_person_exceptions (tenant_id, process_id, sold_round, act, reason, actor_id, occurred_at)
        VALUES (${b.tenantId}::uuid, ${b.processId}::uuid, ${round}, 'PICKUP', 'Motivo válido', ${b.userId}::uuid, now())`);
      assert.equal(await insert(b.tenantId, 999), 1, "controle: os mesmos dados são válidos sob a organização correta");
      await assert.rejects(insert(a.tenantId, 1000));
      const visible = await withTenantRls(role.client, b.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM auction_same_person_exceptions WHERE tenant_id = ${b.tenantId}::uuid AND process_id = ${b.processId}::uuid`);
      assert.equal(visible[0]?.n, 2);
    } finally {
      await role.drop();
    }
  });


  test("segregacao gestor: patio fora do alcance segue 404 na retirada", async () => {
    const ctx = await seed("f4-19", "AUCTION_ELIGIBLE");
    await markGroupManager(ctx);
    const winner = await createPickupParty(ctx);
    const spotId = await assignPickupSpot(ctx);
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx) as never, ctx.processId, sale());
    await Reflect.apply(auction.closeAuction, auction, [actor(ctx), ctx.processId, { ...confirm(), same_person_reason: "Exceção justificada" }, true]);
    await withTenantRls(client, ctx.tenantId, tx => seedDbConfirmedWinner(tx, ctx.tenantId, ctx.processId, winner));
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(client, ctx.tenantId);
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES (${ctx.tenantId}::uuid, ${branchId}::uuid, 'Outro pátio', 'Rua Y, 1', 'America/Sao_Paulo') RETURNING id`;
      await tx.$executeRaw`DELETE FROM user_access_scopes WHERE tenant_id = ${ctx.tenantId}::uuid AND user_id = ${ctx.userId}::uuid`;
      await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, ${ctx.userId}::uuid, 'YARD', ${yard!.id}::uuid, ${ctx.userId}::uuid, ${ctx.userId}::uuid)`;
    });
    const who = { ...actor(ctx), permissions: ["auction:pickup", "impound:transition"] };
    const body = { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: "Exceção justificada" };
    const before = await pickupState(ctx, spotId);
    const counts = await f4Counts(ctx);
    assert.equal(await outcome(() => Reflect.apply(auction.authorizePickup, auction, [who, ctx.processId, body, true])), "404 process_not_found");
    assert.equal(await outcome(() => Reflect.apply(auction.recordPickup, auction, [who, ctx.processId, { same_person_reason: body.same_person_reason }, true])), "404 process_not_found");
    const locked = new RlsPrismaAuctionRepository(client);
    const input = { tenantId: ctx.tenantId, processId: ctx.processId, actorId: ctx.userId, occurredAt: new Date(), samePerson: { reason: body.same_person_reason } };
    const fields = { winnerPartyId: winner, collectorPartyId: winner, collectorRelationship: null, authorizationDocumentReference: null,
      transport: { modality: "TOWED" as const, plate: "ABC1D23", carrierName: "Transportadora Teste" }, observation: null };
    assert.equal(await outcome(() => locked.authorizeAuctionPickupAtomic({ ...input, fields })), "404 process_not_found", "o mesmo recorte é rederivado sob lock");
    assert.equal(await outcome(() => locked.recordAuctionPickupAtomic(input)), "404 process_not_found", "a saída também rederiva o recorte sob lock");
    assert.deepEqual(await pickupState(ctx, spotId), before);
    assert.deepEqual(await f4Counts(ctx), counts);
  });


  test("segregacao gestor: ato registro auditoria e aviso sao um so", async () => {
    const ctx = await seed("f4-20", "AUCTION_ELIGIBLE");
    await markGroupManager(ctx);
    await adminRecipient(ctx);
    await client.tenant.update({ where: { id: ctx.tenantId }, data: { modules: ["patios"] } });
    const role = await orgRole(ctx.tenantId, "manager");
    await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: ctx.userId, role_id: role.id } });
    const winner = await createPickupParty(ctx);
    const spotId = await assignPickupSpot(ctx);
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx) as never, ctx.processId, sale());
    const [{ createApp }, { PrismaCoreSaasService }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"), import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const user = await client.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { email: true } });
    const token = await signAccessToken({ user_id: ctx.userId, tenant_id: ctx.tenantId, email: user.email, roles: ["manager"] });
    const server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = `http://127.0.0.1:${address.port}/api/v1/impound-processes/${ctx.processId}/auction`;
      const reason = "Motivo privado da exceção";
      const steps = [
        { path: "/close", body: { ...confirm(), same_person_reason: reason }, status: 200 },
        { path: "/pickup-authorization", body: { winner_party_id: winner, collector_party_id: winner, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, same_person_reason: reason }, status: 201 },
        { path: "/pickup", body: { same_person_reason: reason }, status: 201 },
      ];
      for (const step of steps) {
        if (step.path === "/pickup-authorization") await withTenantRls(client, ctx.tenantId, tx => seedDbConfirmedWinner(tx, ctx.tenantId, ctx.processId, winner));
        if (step.path === "/pickup") await seedAuctionReleaseTermData(client, ctx.tenantId, ctx.processId, ctx.userId);
        const call = async () => {
          const response = await fetch(`${base}${step.path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(step.body) });
          return { status: response.status, text: await response.text() };
        };
        const processBefore = await snapshot(ctx);
        const pickupBefore = await pickupState(ctx, spotId);
        const countsBefore = await f4Counts(ctx);
        const constraint = `f4_notice_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
        await withRoleCatalogLock(client, (tx) => tx.$executeRawUnsafe(`ALTER TABLE notifications ADD CONSTRAINT "${constraint}" CHECK (type <> 'auction.same_person_exception') NOT VALID`));
        try {
          const failed = await call();
          assert.ok(failed.status >= 400, `${step.path}: ${failed.status} ${failed.text}`);
          assert.deepEqual(await snapshot(ctx), processBefore, step.path);
          assert.deepEqual(await pickupState(ctx, spotId), pickupBefore, step.path);
          assert.deepEqual(await f4Counts(ctx), countsBefore, step.path);
        } finally {
          await withRoleCatalogLock(client, (tx) => tx.$executeRawUnsafe(`ALTER TABLE notifications DROP CONSTRAINT "${constraint}"`));
        }
        const accepted = await call();
        assert.equal(accepted.status, step.status, `${step.path}: ${accepted.text}`);
        assert.equal(accepted.text.includes(reason), false);
      }
      assert.deepEqual(await f4Counts(ctx), { exceptions: 3, audits: 3, notices: 3 });
      const audits = await withTenantRls(client, ctx.tenantId, (tx) => tx.$queryRaw<Array<{ metadata: Record<string, unknown> }>>`
        SELECT metadata FROM audit_logs WHERE tenant_id = ${ctx.tenantId}::uuid AND action = 'auction.same_person_exception' AND metadata->>'processId' = ${ctx.processId}`);
      assert.equal(audits.length, 3);
      for (const audit of audits) {
        assert.deepEqual(Object.keys(audit.metadata).sort(), ["act", "notifiedCount", "processId", "soldRound"]);
        assert.equal(JSON.stringify(audit.metadata).includes(reason), false);
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });


  test("segregacao gestor: aviso so aos outros administradores ativos", async () => {
    const ctx = await seed("f4-21", "AUCTION_ELIGIBLE");
    const foreign = await seed("f4-21-fora", "AUCTION_ELIGIBLE");
    await markGroupManager(ctx);
    const adminRole = await orgRole(ctx.tenantId, "tenant_admin");
    const managerRole = await orgRole(ctx.tenantId, "manager");
    await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: ctx.userId, role_id: adminRole.id } });
    const first = await adminRecipient(ctx);
    const second = await adminRecipient(ctx);
    const inactive = await adminRecipient(ctx);
    await client.user.update({ where: { id: inactive }, data: { status: "inactive" } });
    const manager = await secondUser(ctx);
    await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: manager, role_id: managerRole.id } });
    const foreignAdmin = await adminRecipient(foreign);
    await toLotted(ctx);
    const auction = await createDefaultAuctionService();
    await auction.recordSale(actor(ctx) as never, ctx.processId, sale());
    const reason = "Motivo privado de teste";
    await Reflect.apply(auction.closeAuction, auction, [actor(ctx), ctx.processId, { ...confirm(), same_person_reason: reason }, true]);
    const notices = await withTenantRls(client, ctx.tenantId, (tx) => tx.$queryRaw<Array<{ recipient: string; metadata: unknown; title: string; message: string }>>`
      SELECT recipient_user_id::text AS recipient, metadata, title, message FROM notifications
      WHERE tenant_id = ${ctx.tenantId}::uuid AND type = 'auction.same_person_exception' AND source_id = ${ctx.processId} ORDER BY recipient_user_id`);
    assert.deepEqual(notices.map((notice) => notice.recipient).sort(), [first, second].sort());
    assert.ok(!notices.some((notice) => [ctx.userId, inactive, manager, foreignAdmin].includes(notice.recipient)));
    assert.equal(JSON.stringify(notices).includes(reason), false);
    const [audit] = await withTenantRls(client, ctx.tenantId, (tx) => tx.$queryRaw<Array<{ metadata: { notifiedCount: number } }>>`
      SELECT metadata FROM audit_logs WHERE tenant_id = ${ctx.tenantId}::uuid AND action = 'auction.same_person_exception' AND metadata->>'processId' = ${ctx.processId}`);
    assert.equal(audit?.metadata.notifiedCount, 2);

    const alone = await seed("f4-21-so", "AUCTION_ELIGIBLE");
    await markGroupManager(alone);
    await client.userRoleAssignment.create({ data: { tenant_id: alone.tenantId, user_id: alone.userId, role_id: adminRole.id } });
    await toLotted(alone);
    await auction.recordSale(actor(alone) as never, alone.processId, sale());
    await Reflect.apply(auction.closeAuction, auction, [actor(alone), alone.processId, { ...confirm(), same_person_reason: reason }, true]);
    assert.deepEqual(await f4Counts(alone), { exceptions: 1, audits: 1, notices: 0 });
    const [aloneAudit] = await withTenantRls(client, alone.tenantId, (tx) => tx.$queryRaw<Array<{ metadata: { notifiedCount: number } }>>`
      SELECT metadata FROM audit_logs WHERE tenant_id = ${alone.tenantId}::uuid AND action = 'auction.same_person_exception' AND metadata->>'processId' = ${alone.processId}`);
    assert.equal(aloneAudit?.metadata.notifiedCount, 0);
  });

}
