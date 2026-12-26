import "dotenv/config";

import assert from "node:assert/strict";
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
  const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const client = createPrismaClient(connectionString);

  type Ctx = { tenantId: string; processId: string; profileId: string; userId: string; yardId: string | null; enteredAt: Date };

  const created: string[] = [];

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
    await client.tariff.create({ data: { tenant_id: ctx.tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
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
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const { table_name: table } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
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
        VALUES (${ctx.tenantId}::uuid, 'Leilão Segregação', (now() + interval '10 day')::date, 'DRAFT', 1, gen_random_uuid(), ${ctx.userId}::uuid, ${ctx.userId}::uuid)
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

  const sale = (round = 1) => ({ round_number: round, winner_ref: "Arrematante", sold_amount: "8000.00", sale_note_reference: `NF-${round}` });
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
    await auction.defaultAuction(actor(ctx), ctx.processId, { round_number: 2 });
    await auction.registerEdict(actor(ctx), ctx.processId, edictBody(3));
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 3, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.relotForResale(actor(ctx), ctx.processId, { round_number: 3, custody_seq: (await auction.get(actor(ctx), ctx.processId)).custodySeq });
    await auction.recordSale(actor(ctx, second), ctx.processId, sale(3));
    const before = await snapshot(ctx);
    for (const round of [1, 3]) {
      assert.equal(await outcome(() => auction.closeAuction(actor(ctx, second), ctx.processId, confirm(round))), "403 self_confirmation_forbidden");
    }
    assert.deepEqual(await snapshot(ctx), before);
    assert.equal((await auction.closeAuction(actor(ctx), ctx.processId, confirm(3))).status, "AUCTION_CLOSED");
  });

  // ───────────────────────── arremate antigo sem autor ─────────────────────────
  test("segregacao: arremate antigo sem autor sai pela nova rodada", async () => {
    const ctx = await seed("seg-andamento", "AUCTION_ELIGIBLE");
    const second = await secondUser(ctx);
    await toLotted(ctx, 1);
    const auction = await createDefaultAuctionService();
    await auction.recordSale({ tenantId: ctx.tenantId }, ctx.processId, sale(1));
    const before = await snapshot(ctx);
    assert.equal(await outcome(() => auction.closeAuction(actor(ctx, second), ctx.processId, confirm())), "409 sale_author_unknown");
    assert.deepEqual(await snapshot(ctx), before);
    await auction.defaultAuction(actor(ctx), ctx.processId, { round_number: 2 });
    await auction.registerEdict(actor(ctx), ctx.processId, edictBody(3));
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 3, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.relotForResale(actor(ctx), ctx.processId, { round_number: 3, custody_seq: (await auction.get(actor(ctx), ctx.processId)).custodySeq });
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
    const pickup = await auction.recordPickup(pickupActor(second), ctx.processId);
    assert.equal(pickup.created, true);
    assert.deepEqual(await pickupState(ctx, spotId), { status: "TRANSFERRED_OUT", authorizations: 2, pickups: 1, spot: "FREE" });
  });
}
