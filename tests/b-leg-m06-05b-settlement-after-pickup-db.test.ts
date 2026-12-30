import { seedDbConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
// B-LEG-M06-05b · Liquidar o leilão DEPOIS da retirada pelo arrematante — DINHEIRO sob PostgreSQL 16 real.
// A suíte de memória (auction-settlement-after-pickup.test.ts) prova o CONTRATO; aqui a autoridade é o banco, onde a
// prova da saída pela retirada tem de ser relida NA MESMA TX da distribuição, sob o FOR UPDATE do processo:
//   T-DB-01 retirada antes e liquidação depois distribui OS MESMOS CENTAVOS da ordem normal (martelo, tiers, saldo,
//           falta), o estado do processo NÃO volta nem muda (segue TRANSFERRED_OUT), o reenvio NÃO duplica
//           (idempotência) e a trilha é UM evento AUCTION_SETTLEMENT com o MESMO payload canônico da ordem normal;
//   T-DB-02 saída por OUTRO motivo (TRANSFERRED_OUT sem retirada) recusa 409 settlement_wrong_state sem escrever —
//           no serviço E no repositório direto (a relida na tx é a autoridade, não o gate do serviço);
//   T-DB-03 retirada de OUTRO arremate recusa: rodada forjada no input direto (venda efetiva segue a 1) e rodada 2
//           que vira a venda efetiva com autorização da 1 — serviço e repositório, banco idêntico;
//   T-DB-04 outra organização NÃO alcança o processo retirado (404 process_not_found uniforme, sem escrita).
// Disciplina do lar: tenant descartável por teste, asserções escopadas ao tenant, teardown em ordem de FK, nenhum
// assert.fail fixo — todo caso exercita o produto de verdade (serviço de liquidação com portas reais de charging).
import "dotenv/config";

import assert from "node:assert/strict";
import { seedAuctionReleaseTermData } from "./helpers/auction-release-term-fixture.js";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import type { DistributeSettlementInput, DistributeSettlementResult } from "../src/modules/auction/auction.settlement.types.js";
import type { EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const DAY = 86_400_000;

const SNAPSHOT_TABLES = [
  "impound_processes",
  "custody_events",
  "auction_attempts",
  "auction_pickup_authorizations",
  "auction_pickups",
  "process_exits",
  "process_charges",
  "settlements",
  "settlement_allocations",
  "impound_outbox_events",
  "yard_spots",
] as const;

if (!connectionString) {
  test("b-leg-m06-05b-settlement-after-pickup-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { AuctionService } = await import("../src/modules/auction/auction.service.js");
  const { RlsPrismaAuctionRepository, createPrismaAuctionPorts } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { AuctionSettlementService } = await import("../src/modules/auction/auction.settlement.service.js");
  const { RlsPrismaAuctionSettlementRepository } = await import("../src/modules/auction/auction-settlement-prisma.repository.js");
  const { AuctionSettlementError } = await import("../src/modules/auction/auction.settlement.types.js");
  const { AuctionError } = await import("../src/modules/auction/auction.types.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  type Auction = InstanceType<typeof AuctionService>;
  type Settlement = InstanceType<typeof AuctionSettlementService>;
  type Repository = InstanceType<typeof RlsPrismaAuctionSettlementRepository>;
  type Ctx = { tenantId: string; processId: string; userId: string; winnerId: string; frozenAt: Date };

  const admin = createPrismaClient(connectionString);
  const createdTenants: string[] = [];
  let role: EphemeralRole | undefined;
  let servicesPromise: Promise<{ auction: Auction; settlement: Settlement; repository: Repository }> | undefined;
  let documentSeq = 0;

  function actorOf(tenantId: string, userId: string): AuctionActorContext {
    return { tenantId, userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:pickup"] };
  }

  async function buildServices(): Promise<{ auction: Auction; settlement: Settlement; repository: Repository }> {
    if (!role) role = await createEphemeralRole(admin, connectionString!);
    servicesPromise ??= (async () => {
      const ports = await createPrismaAuctionPorts();
      const charge = await createDefaultChargeService();
      const auction = new AuctionService(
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
      const repository = new RlsPrismaAuctionSettlementRepository(role!.client);
      const settlement = new AuctionSettlementService(
        repository,
        new RlsPrismaImpoundRepository(role!.client),
        new RlsPrismaAuctionRepository(role!.client),
        (tenantId, processId) => charge.getCascadeExpenseClaim(tenantId, processId),
        (tenantId, processId, now, actorId) => charge.accrueProcess(tenantId, processId, now, actorId),
        (tenantId, processId, now) => charge.getReleaseChargeState(tenantId, processId, now),
        new RlsUserAccessScopeRepository(role!.client),
      );
      return { auction, settlement, repository };
    })();
    return servicesPromise;
  }

  async function createUser(tenantId: string, label: string): Promise<string> {
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Usuário ${label}`, email: `${label}-${randomUUID()}@liquidacao.invalid`, status: "active" } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    return user.id;
  }

  async function createParty(tenantId: string, label: string): Promise<string> {
    documentSeq += 1;
    const key = `${Date.now() % 1_000_000}${String(documentSeq).padStart(5, "0")}`.padStart(11, "0").slice(-11);
    const party = await admin.party.create({
      data: {
        tenant_id: tenantId, kind: "PERSON", display_name: `Pessoa Teste ${label}`,
        document_type: "CPF", document_key: key, identity_confidence: "CONFIRMED", is_active: true,
      },
    });
    return party.id;
  }

  async function seedProcess(tenantId: string, profileId: string, status: string) {
    const enteredAt = new Date(Date.now() - 90 * DAY);
    const frozenAt = new Date(Date.now() - 2 * DAY);
    return withTenantRls(admin, tenantId, async (tx) => {
      const fixtureBranchId = await insertFilialSql(tx, tenantId);
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address, timezone, branch_id) VALUES (${tenantId}::uuid, 'Pátio Liquidação', 'Rua Y, 2', 'America/Sao_Paulo', ${fixtureBranchId}::uuid) RETURNING id`;
      const [area] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES (${tenantId}::uuid, ${yard.id}::uuid, 'BLOCK', 'Q1') RETURNING id`;
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
        VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Placa adulterada', ${status}, ${enteredAt},
                ${frozenAt}, 0, NULL)
        RETURNING id`;
      const [spot] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yard_spots (tenant_id, area_id, code, status, current_process_id)
        VALUES (${tenantId}::uuid, ${area.id}::uuid, ${`S-${randomUUID().slice(0, 6)}`}, 'OCCUPIED', ${process.id}::uuid) RETURNING id`;
      const payload = { from: null, to: "IN_REMOVAL" };
      const prevHash = genesisHash(tenantId, process.id);
      const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
      await tx.$executeRaw`
        INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
        VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${enteredAt}, ${prevHash}, ${hash})`;
      await tx.$executeRaw`UPDATE impound_processes SET custody_seq_head = 1, custody_hash_head = ${hash} WHERE id = ${process.id}::uuid`;
      // Venda efetiva da rodada 1; o autor NÃO é o operador do teste (segregação: a retirada é de outra pessoa).
      await tx.$executeRaw`
        INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, winner_ref, sold_amount, recorded_by)
        VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'SOLD', 'Arrematante 01', 9500.00, ${randomUUID()}::uuid)`;
      await tx.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
        VALUES (${tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', 1, 150.00, 150.00, now())`;
      return { processId: process.id, spotId: spot.id, frozenAt };
    });
  }

  // G1 (j1liqaposretirada-2712-voto-c1) — diária PROVISIONADA (molde de b-correcao-depois-da-saida-db/04a): a
  // distribuição FECHA as diárias do período (enteredAt→frozenAt) via closeDailies/accrueProcess; sem o serviço de
  // diária + tarifa publicada, o accrual é fail-closed (errors>0 ⇒ 409 SETTLEMENT_GUARD_FAILED) e a liquidação —
  // o objeto do teste — nunca é alcançada. A guarda do produto segue INTACTA: a fixture provê o que lhe faltava.
  async function seedDailyPricing(tenantId: string): Promise<string> {
    const service = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diária ${randomUUID().slice(0, 6)}` } });
    const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({
      data: {
        tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id,
        name: "Diária", billing_mode: "DAILY", unit_price: "50.00", currency: "BRL", origin: "test", status: "active", is_active: true,
      },
    });
    return service.id;
  }

  async function seed(label: string, status = "AUCTION_CLOSED"): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await admin.tenant.create({ data: { name: `Liquidação Pós-Retirada ${suffix}`, slug: `liq-pos-retirada-${suffix}` } });
    createdTenants.push(tenant.id);
    const dailyServiceId = await seedDailyPricing(tenant.id);
    const [profile] = await withTenantRls(admin, tenant.id, (tx) => tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id, required_photo_sets)
      VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', ${dailyServiceId}::uuid, ${JSON.stringify(["FRONT"])}::jsonb) RETURNING id`);
    const userId = await createUser(tenant.id, "operador");
    const ids = await seedProcess(tenant.id, profile.id, status);
    const winnerId = await createParty(tenant.id, "Arrematante");
    await withTenantRls(admin, tenant.id, tx => seedDbConfirmedWinner(tx, tenant.id, ids.processId, winnerId));
    return { tenantId: tenant.id, userId, ...ids, winnerId };
  }

  // Retirada pelo arrematante (o ato do M06-05a): autoriza e registra — o processo SAI para TRANSFERRED_OUT.
  async function pickup(auction: Auction, ctx: Ctx): Promise<void> {
    const actor = actorOf(ctx.tenantId, ctx.userId);
    await auction.authorizePickup(actor, ctx.processId, {
      winner_party_id: ctx.winnerId, collector_party_id: ctx.winnerId,
      transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" },
    });
    await seedAuctionReleaseTermData(admin, ctx.tenantId, ctx.processId, ctx.userId);
    const result = await auction.recordPickup(actor, ctx.processId);
    assert.equal(result.created, true);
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
    }, { timeout: 120_000 });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }

  afterEach(async () => {
    for (const tenantId of createdTenants.splice(0)) await teardown(tenantId);
  });

  after(async () => {
    await role?.drop();
    await admin.$disconnect();
  });

  async function snapshot(tenantId: string): Promise<Record<string, string>> {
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

  async function count(table: string, tenantId: string): Promise<number> {
    const rows = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
    return rows[0]!.n;
  }

  function isSettlement(statusCode: number, reason: string) {
    return (error: unknown): boolean => {
      if (error instanceof AuctionSettlementError && error.statusCode === statusCode && error.reason === reason) return true;
      throw error;
    };
  }

  // G2 (j1liqaposretirada-2712-voto-c1) — a recusa de ALCANCE é AuctionError 404 process_not_found
  // (auctionLotProcessNotFound, auction.repository.ts:195): o portão assertSettlementProcessScope roda ANTES de
  // qualquer tipo de liquidação, e processo inexistente/fora do alcance é indistinguível (não vaza existência).
  function isAuctionProcessNotFound(error: unknown): boolean {
    if (
      error instanceof AuctionError && error.statusCode === 404 &&
      error.code === "AUCTION_PROCESS_NOT_FOUND" && error.reason === "process_not_found"
    ) return true;
    throw error;
  }

  // Input DIRETO de repositório (contorna o gate do serviço — mede a relida NA TX, que é a autoridade da prova).
  function directInput(ctx: Ctx, soldRound: number, hammerCents: number): DistributeSettlementInput {
    const now = new Date();
    return {
      tenantId: ctx.tenantId, processId: ctx.processId, expectedFrom: "AUCTION_CLOSED", soldRound,
      hammerCents, allocations: [], ownerBalanceCents: hammerCents, shortfallCents: 0,
      chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: ctx.frozenAt },
      auctionCostCents: 0, removalStorageCents: 0, currency: "BRL",
      ownerNotifyDueAt: now, ownerClaimExpiresAt: now, occurredAt: now,
    };
  }

  function amounts(result: DistributeSettlementResult) {
    return {
      hammer: result.settlement.hammerAmount,
      owner: result.settlement.ownerBalanceAmount,
      shortfall: result.settlement.shortfallAmount,
      tiers: result.allocations.map((a) => [a.beneficiaryKind, a.amount, a.claimAmount ?? null]),
    };
  }

  test("T-DB-01 — retirada antes da liquidação distribui os mesmos centavos da ordem normal, sem duplicar no reenvio", async () => {
    const { auction, settlement } = await buildServices();
    const normal = await seed("db01-normal");
    const inverted = await seed("db01-retirada");
    const body = { auction_cost: "50.01", vehicle_taxes: "12.07" };
    // ORDEM NORMAL (controle dos centavos): distribui em AUCTION_CLOSED.
    const expected = await settlement.distribute(actorOf(normal.tenantId, normal.userId), normal.processId, body);
    assert.equal(expected.created, true);
    // ORDEM INVERTIDA (o objeto do mandato): a retirada SAI o processo; a liquidação distribui depois.
    await pickup(auction, inverted);
    const actor = actorOf(inverted.tenantId, inverted.userId);
    const result = await settlement.distribute(actor, inverted.processId, body);
    assert.equal(result.created, true);
    assert.deepEqual(amounts(result), amounts(expected), "os mesmos centavos da ordem normal");
    assert.equal(result.settlement.hammerAmount, "9500.00");
    // O estado do processo NÃO volta nem muda: só o dinheiro foi distribuído.
    const processRow = await admin.impoundProcess.findFirstOrThrow({ where: { id: inverted.processId } });
    assert.equal(processRow.status, "TRANSFERRED_OUT");
    // REPETIÇÃO do pedido NÃO duplica: devolve a existente, 1 liquidação, as mesmas alocações, 1 evento de interop.
    const replay = await settlement.distribute(actor, inverted.processId, body);
    assert.equal(replay.created, false);
    assert.equal(replay.settlement.id, result.settlement.id);
    assert.equal(await count("settlements", inverted.tenantId), 1);
    assert.equal(await count("settlement_allocations", inverted.tenantId), result.allocations.length);
    const outboxRows = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      "SELECT count(*)::int AS n FROM impound_outbox_events WHERE tenant_id = $1::uuid AND event_type = 'AUCTION_SETTLEMENT_DISTRIBUTED'", inverted.tenantId);
    assert.equal(outboxRows[0]!.n, 1);
    // TRILHA: UM evento AUCTION_SETTLEMENT com o MESMO payload canônico da ordem normal (§2.8, sem PII).
    const settlementEvents = async (tenantId: string, processId: string) =>
      admin.custodyEvent.findMany({ where: { tenant_id: tenantId, process_id: processId, type: "AUCTION_SETTLEMENT" }, orderBy: { seq: "asc" } });
    const invertedEvents = await settlementEvents(inverted.tenantId, inverted.processId);
    const normalEvents = await settlementEvents(normal.tenantId, normal.processId);
    assert.equal(invertedEvents.length, 1);
    assert.deepEqual(invertedEvents[0]!.payload, normalEvents[0]!.payload);
  });

  test("T-DB-02 — saída por outro motivo recusa 409 sem escrever (serviço e repositório direto)", async () => {
    const { settlement, repository } = await buildServices();
    const ctx = await seed("db02", "TRANSFERRED_OUT");
    const before = await snapshot(ctx.tenantId);
    await assert.rejects(
      settlement.distribute(actorOf(ctx.tenantId, ctx.userId), ctx.processId, {}),
      isSettlement(409, "settlement_wrong_state"),
    );
    // Repositório DIRETO (sem o gate do serviço): a relida na tx também recusa — a prova mora no banco.
    await assert.rejects(
      repository.distributeSettlementAtomic(directInput(ctx, 1, 950000)),
      isSettlement(409, "settlement_wrong_state"),
    );
    assert.deepEqual(await snapshot(ctx.tenantId), before, "recusas não escrevem nada");
  });

  test("T-DB-03 — retirada de outro arremate recusa: rodada forjada e rodada superveniente", async () => {
    const { auction, settlement, repository } = await buildServices();
    const ctx = await seed("db03");
    await pickup(auction, ctx);
    const before = await snapshot(ctx.tenantId);
    // (a) RODADA FORJADA no input direto (a venda efetiva segue a 1): a relida da base na tx recusa.
    await assert.rejects(
      repository.distributeSettlementAtomic(directInput(ctx, 2, 950000)),
      isSettlement(409, "settlement_wrong_state"),
    );
    assert.deepEqual(await snapshot(ctx.tenantId), before, "rodada forjada não escreve");
    // (b) RODADA DIVERSA: um novo arremate (rodada 2) vira a venda efetiva; a retirada autorizou a 1 ⇒ a saída NÃO é
    // pela retirada do arremate vigente — serviço E repositório recusam (no banco, mata a mutação que remove a
    // conferência authorization.sold_round == venda efetiva: sem ela, o caso (b) gravaria no repositório direto).
    await withTenantRls(admin, ctx.tenantId, (tx) => tx.$executeRaw`
      INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, winner_ref, sold_amount, recorded_by)
      VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, 2, 'SOLD', 'Arrematante 02', 8000.00, ${randomUUID()}::uuid)`);
    const afterResale = await snapshot(ctx.tenantId);
    await assert.rejects(
      settlement.distribute(actorOf(ctx.tenantId, ctx.userId), ctx.processId, {}),
      isSettlement(409, "settlement_wrong_state"),
    );
    await assert.rejects(
      repository.distributeSettlementAtomic(directInput(ctx, 2, 800000)),
      isSettlement(409, "settlement_wrong_state"),
    );
    assert.deepEqual(await snapshot(ctx.tenantId), afterResale, "arremate diverso não escreve");
    assert.equal(await count("settlements", ctx.tenantId), 0);
  });

  test("T-DB-04 — outra organização não alcança o processo retirado", async () => {
    const { auction, settlement } = await buildServices();
    const ctx = await seed("db04");
    await pickup(auction, ctx);
    const foreign = await seed("db04-estrangeira");
    const before = await snapshot(ctx.tenantId);
    await assert.rejects(
      settlement.distribute(actorOf(foreign.tenantId, foreign.userId), ctx.processId, {}),
      isAuctionProcessNotFound,
    );
    assert.deepEqual(await snapshot(ctx.tenantId), before, "organização estrangeira não escreve");
    assert.equal(await count("settlements", foreign.tenantId), 0);
  });
}
