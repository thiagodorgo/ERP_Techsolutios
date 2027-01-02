import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

// B-LEG-M06-04, R-1849 F2 (A-R2 → T-R2) e E-DONO-180 (A-R3 → T-R3): suíte PostgreSQL real da SUSPENSÃO CONTÍNUA de
// diária no caminho de leilão. T-R2 percorre prep→arremate→inadimplência→relote→re-venda→encerramento e prova o que a
// emenda exige: em nenhum instante há mais de um período de suspensão aberto; a diária NÃO acumula entre o arremate e a
// saída final; o `frozen_at` zera no default; a trilha `impound_daily_suspensions` mostra AUCTION[prep,arremate] e depois
// LEGACY_FREEZE[arremate,saída] (um por vez), nunca dois abertos. T-R3 entra um processo há ~400 dias e prova o teto de
// 180/30 em CADA freeze (arremate e fechamento — os pontos observados reais da R2-1886 E1) com `entered_at` inalterado.
// Escrita ANTES do conserto: VERMELHO na `main` porque a emenda ainda não existe (LEGACY_FREEZE fechado + "diária volta
// a correr" abriria janela; freeze re-ancorado reiniciaria a janela de 180). Nenhum caso é um `assert.fail` fixo.

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;

if (!connectionString) {
  test("b-leg-m06-04-freeze-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");

  const client = createPrismaClient(connectionString);

  type Status = "ACTIVE_CUSTODY" | "AUCTION_ELIGIBLE" | "AUCTION_PREP" | "LOTTED" | "AUCTIONED" | "AUCTION_CLOSED";
  type Ctx = { tenantId: string; processId: string; profileId: string; userId: string; yardId: string | null; enteredAt: Date; frozenAt: Date | null };
  type SeedOptions = {
    status?: Status;
    enteredAt?: Date;
    frozenAt?: Date | null;
    cap?: "SIX_MONTHS" | "THIRTY_DAYS_LEGACY" | "UNLIMITED";
    model?: "ROLLING_24H" | "CALENDAR";
    yardTimezone?: string;
  };

  const created: string[] = [];

  function actor(ctx: Ctx): { tenantId: string; userId: string; roles: string[]; permissions: string[] } {
    return { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:appraise", "charging:settle", "release:process", "release:approve"] };
  }

  // B-GRV-LEILAO-SEGREGACAO — quem registrou o arremate não confirma o pagamento: outra pessoa da organização encerra.
  async function closer(ctx: Ctx): Promise<ReturnType<typeof actor>> {
    const [user] = await withTenantRls(client, ctx.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status) VALUES (${ctx.tenantId}::uuid, 'Segunda Pessoa', ${`segunda-${randomUUID()}@leilao.invalid`}, 'active') RETURNING id`;
      // B-SEG-RECORTE-PATIO F04a corte 2: o portão do encerramento lê o alcance de quem age — a segunda
      // pessoa age pela organização inteira (só preparação).
      await tx.$executeRaw`
        INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, ${rows[0]!.id}::uuid, 'ORGANIZATION', ${rows[0]!.id}::uuid, ${rows[0]!.id}::uuid)`;
      return rows;
    });
    return { ...actor(ctx), userId: user!.id };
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

  async function assignYard(ctx: Ctx, timezone = "America/Sao_Paulo"): Promise<void> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(client, ctx.tenantId);
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES (${ctx.tenantId}::uuid, ${branchId}::uuid, 'Pátio Central', 'Rua X, 1', ${timezone}) RETURNING id`;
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

  async function seed(label: string, options: SeedOptions = {}): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await client.tenant.create({ data: { name: `Freeze Diárias ${suffix}`, slug: `freeze-diarias-${suffix}` } });
    created.push(tenant.id);
    const enteredAt = options.enteredAt ?? ago(90);
    const frozenAt = options.frozenAt ?? null;
    const ids = await withTenantRls(client, tenant.id, async (tx) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', ${options.model ?? "ROLLING_24H"}, ${options.cap ?? "SIX_MONTHS"}, ${JSON.stringify(["FRONT"])}::jsonb)
        RETURNING id`;
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status) VALUES (${tenant.id}::uuid, 'Operador Pátio', ${`op-${suffix}@leilao.invalid`}, 'active') RETURNING id`;
      await tx.$queryRaw`
        INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
        VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)
      `;
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
        VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa adulterada', ${options.status ?? "ACTIVE_CUSTODY"}, ${enteredAt}, ${frozenAt}, 0, NULL)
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
    const ctx: Ctx = { tenantId: tenant.id, processId: ids.processId, profileId: ids.profileId, userId: ids.userId, yardId: null, enteredAt, frozenAt };
    await seedPricing(ctx);
    await assignYard(ctx, options.yardTimezone);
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

  async function row(ctx: Ctx): Promise<{ status: string; frozen_at: Date | null; entered_at: Date | null }> {
    const rows = await withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ status: string; frozen_at: Date | null; entered_at: Date | null }>>`
        SELECT status, frozen_at, entered_at FROM impound_processes WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`,
    );
    assert.ok(rows[0], "o processo existe");
    return rows[0];
  }

  async function countDailies(ctx: Ctx): Promise<number> {
    const rows = await withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid AND kind = 'DAILY'`,
    );
    return rows[0]?.n ?? 0;
  }

  type Suspension = { reason: string; started_at: Date; ended_at: Date | null };
  async function suspensions(ctx: Ctx): Promise<Suspension[]> {
    return withTenantRls(client, ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ reason: string; started_at: Date; ended_at: Date | null }>>`
        SELECT reason, started_at, ended_at FROM impound_daily_suspensions
        WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid
        ORDER BY started_at ASC`,
    );
  }

  function trailShape(rows: Suspension[]): { abertos: number; trilha: string[] } {
    return { abertos: rows.filter((s) => s.ended_at === null).length, trilha: rows.map((s) => `${s.reason}:${s.ended_at === null ? "aberto" : "fechado"}`) };
  }

  async function chargeState(ctx: Ctx): Promise<{ nAccrueAtFreeze: number; dailyShortfall: number; enteredAt?: Date }> {
    const charge = await createDefaultChargeService();
    const state = await charge.getReleaseChargeState(ctx.tenantId, ctx.processId);
    assert.ok(state, "a charge state resolve");
    return { nAccrueAtFreeze: state.nAccrueAtFreeze, dailyShortfall: state.dailyShortfall, enteredAt: state.enteredAt };
  }

  const edictBody = (round = 1) => ({ round_number: round, classification: "CONSERVED", edict_reference: `EDITAL-${round}/2026`, published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15 });
  const saleBody = (amount = "8000.00", round = 1) => ({ round_number: round, auction_on: localDateStr(new Date(), "America/Sao_Paulo"), winner_ref: `Arrematante ${round}`, sold_amount: amount, sale_note_reference: `NOTA-${round}` });

  async function resaleEdictAndAppraisal(ctx: Ctx, round: number): Promise<void> {
    const auction = await createDefaultAuctionService();
    await auction.registerEdict(actor(ctx), ctx.processId, {
      round_number: round,
      classification: "CONSERVED",
      edict_reference: `EDITAL-${round}/2026`,
      published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(),
      business_days: 15,
    });
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: round, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
  }

  // ────────────────────────────── T-R2 — suspensão contínua na revenda (R-1849 F2 / A-R2) ──────────────────────────────

  test("T-R2 · prep→arremate→inadimplência→relote→re-venda→encerramento: no máximo um período aberto; ZERO diária na pausa; retomada na volta; frozen_at zerado no default; trilha AUCTION…LEGACY_FREEZE sem dois abertos", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-01T12:00:00.000Z") });
    const ctx = await seed("T-R2", { status: "AUCTION_ELIGIBLE" });
    const auction = await createDefaultAuctionService();
    const charge = await createDefaultChargeService();

    // Preparação da rodada 1 com histórico anterior à mudança.
    await auction.registerEdict(actor(ctx), ctx.processId, edictBody());
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 1 });
    // Lote antigo: a pausa já existia antes da contagem contínua.
    await withTenantRls(client, ctx.tenantId, (tx) => tx.impoundDailySuspension.create({
      data: { tenant_id: ctx.tenantId, process_id: ctx.processId, started_at: new Date(), reason: "AUCTION" },
    }));
    const afterPrep = trailShape(await suspensions(ctx));
    assert.deepEqual(afterPrep, { abertos: 1, trilha: ["AUCTION:aberto"] });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 1 });

    // Arremate (rodada 1) fecha o AUCTION no instante do arremate e congela no ato.
    await auction.recordSale(actor(ctx), ctx.processId, saleBody());
    const saleRows = await suspensions(ctx);
    const saleFrozenAt = (await row(ctx)).frozen_at;
    const afterSale = { ...trailShape(saleRows), frozen: saleFrozenAt !== null, diarias: await countDailies(ctx) };
    assert.deepEqual(afterSale, { abertos: 0, trilha: ["AUCTION:fechado"], frozen: true, diarias: 90 });
    assert.ok(saleRows[0] && saleRows[0].ended_at, "o período AUCTION fechou no arremate");
    assert.ok(saleFrozenAt, "o processo ficou congelado no arremate");
    assert.equal(new Date(saleRows[0].ended_at).getTime(), new Date(saleFrozenAt).getTime(), "AUCTION fecha exatamente no instante do arremate (T_stop)");

    // Inadimplência (rodada 2) converte o congelamento em LEGACY_FREEZE fechado na volta e zera frozen_at.
    t.mock.timers.setTime(new Date("2027-01-05T12:00:00.000Z").getTime());
    await auction.defaultAuction(actor(ctx), ctx.processId, { custody_seq: (await auction.get(actor(ctx), ctx.processId)).custodySeq, round_number: 2 });
    const defaultRows = await suspensions(ctx);
    const afterDefault = { frozen: (await row(ctx)).frozen_at !== null, estado: (await row(ctx)).status, ...trailShape(defaultRows) };
    assert.deepEqual(afterDefault, { frozen: false, estado: "ACTIVE_CUSTODY", abertos: 0, trilha: ["AUCTION:fechado", "LEGACY_FREEZE:fechado"] });
    assert.ok(defaultRows[1] && defaultRows[1].started_at, "o período LEGACY_FREEZE nasceu na inadimplência");
    assert.equal(new Date(defaultRows[1].started_at).getTime(), new Date(saleRows[0].ended_at).getTime(), "LEGACY_FREEZE continua o AUCTION a partir do arremate (sem janela)");

    // Cinco dias depois da volta: cobra só o período retomado.
    t.mock.timers.setTime(new Date("2027-01-10T12:00:00.000Z").getTime());
    const swept = await charge.accrueProcess(ctx.tenantId, ctx.processId, new Date());
    const afterSweep = { accrued: swept.accrued, diarias: await countDailies(ctx), ...trailShape(await suspensions(ctx)) };
    assert.deepEqual(afterSweep, { accrued: 5, diarias: 95, abertos: 0, trilha: ["AUCTION:fechado", "LEGACY_FREEZE:fechado"] });

    // Nova elegibilidade, preparo e lote não reabrem a pausa já encerrada.
    await resaleEdictAndAppraisal(ctx, 3);
    // Arranjo da elegibilidade: este caso mede a pausa e as cobranças da nova disputa.
    await withTenantRls(client, ctx.tenantId, tx => tx.impoundProcess.update({ where: { id: ctx.processId }, data: { status: "AUCTION_ELIGIBLE" } }));
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    assert.deepEqual(trailShape(await suspensions(ctx)), { abertos: 0, trilha: ["AUCTION:fechado", "LEGACY_FREEZE:fechado"] });

    // Re-venda (rodada 3) fecha o LEGACY_FREEZE na saída; encerramento reusa o congelamento.
    await auction.recordSale(actor(ctx), ctx.processId, saleBody("8000.00", 3));
    const afterResale = { ...trailShape(await suspensions(ctx)), diarias: await countDailies(ctx) };
    assert.deepEqual(afterResale, { abertos: 0, trilha: ["AUCTION:fechado", "LEGACY_FREEZE:fechado"], diarias: 95 });

    await auction.closeAuction(await closer(ctx), ctx.processId, { round_number: 3, payment_confirmed: true });
    assert.deepEqual({ ...trailShape(await suspensions(ctx)), diarias: await countDailies(ctx) }, { abertos: 0, trilha: ["AUCTION:fechado", "LEGACY_FREEZE:fechado"], diarias: 95 });
  });

  // ────────────────────────────── T-R3 — teto de 180/30 inviolável no caminho de leilão (E-DONO-180 / A-R3) ──────────────────────────────

  // A sequência completa (arremate → inadimplência → relote → re-venda → encerramento) para um processo entrado há ~400
  // dias. Em CADA freeze observado (arremate 1, re-venda e fechamento — R2-1886 E1) o count capado é o teto e a
  // `entered_at` permanece a entrada original (janela de 180/30 NÃO reinicia).
  async function tetoPreserved(cap: "SIX_MONTHS" | "THIRTY_DAYS_LEGACY", expected: number): Promise<void> {
    const ctx = await seed(`T-R3-${cap}`, { status: "AUCTION_ELIGIBLE", enteredAt: ago(400), cap });
    const auction = await createDefaultAuctionService();
    const enteredAtMs = ctx.enteredAt.getTime();

    await auction.registerEdict(actor(ctx), ctx.processId, edictBody());
    await auction.setAppraisal(actor(ctx), ctx.processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 1 });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 1 });

    await auction.recordSale(actor(ctx), ctx.processId, saleBody());
    const atFirstSale = await chargeState(ctx);
    const originals = { primeiroArremate: (await row(ctx)).entered_at, diarias: await countDailies(ctx), nAccrue: atFirstSale.nAccrueAtFreeze };

    await auction.defaultAuction(actor(ctx), ctx.processId, { custody_seq: (await auction.get(actor(ctx), ctx.processId)).custodySeq, round_number: 2 });
    await resaleEdictAndAppraisal(ctx, 3);
    // Arranjo da elegibilidade: este caso mede a pausa e as cobranças da nova disputa.
    await withTenantRls(client, ctx.tenantId, tx => tx.impoundProcess.update({ where: { id: ctx.processId }, data: { status: "AUCTION_ELIGIBLE" } }));
    await auction.prepareForAuction(actor(ctx), ctx.processId, { round_number: 3 });
    await auction.lotForAuction(actor(ctx), ctx.processId, { round_number: 3 });

    await auction.recordSale(actor(ctx), ctx.processId, saleBody("8000.00", 3));
    const atResale = await chargeState(ctx);
    const revenda = { entered: (await row(ctx)).entered_at, nAccrue: atResale.nAccrueAtFreeze };

    await auction.closeAuction(await closer(ctx), ctx.processId, { round_number: 3, payment_confirmed: true });
    const atClose = await chargeState(ctx);
    const fechamento = { entered: (await row(ctx)).entered_at, diarias: await countDailies(ctx), nAccrue: atClose.nAccrueAtFreeze };

    assert.deepEqual(
      { cap, originals, revenda, fechamento, entradaOriginalMs: enteredAtMs },
      {
        cap,
        originals: { primeiroArremate: new Date(enteredAtMs), diarias: expected, nAccrue: expected },
        revenda: { entered: new Date(enteredAtMs), nAccrue: expected },
        fechamento: { entered: new Date(enteredAtMs), diarias: expected, nAccrue: expected },
        entradaOriginalMs: enteredAtMs,
      },
    );
  }

  test("T-R3 · teto de 180/30 preservado em cada freeze e entered_at não re-ancorado (processo entrado há ~400 dias)", async () => {
    await tetoPreserved("SIX_MONTHS", 180);
    await tetoPreserved("THIRTY_DAYS_LEGACY", 30);
  });
}