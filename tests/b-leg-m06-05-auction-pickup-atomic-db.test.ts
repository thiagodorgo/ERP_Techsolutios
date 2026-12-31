import { seedDbConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { seedAuctionReleaseTermData } from "./helpers/auction-release-term-fixture.js";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import type { EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M06-05a — retirada física pelo arrematante, PostgreSQL real. O serviço é montado à mão igual à produção
// (createPrismaAuctionService), trocando SÓ o repositório de leilão, o de impound e o leitor de escopo pelas versões
// sobre um papel efêmero NOSUPERUSER/NOBYPASSRLS (molde: tests/b-leg-m06-01c-p-auction-scope-db.test.ts). A fixture e
// as fotografias de conferência usam o cliente privilegiado. Falhas injetadas: embrulho de método do protótipo do
// repositório Prisma DENTRO da transação real (sem chave de falha em HTTP), restaurado no `finally`.
// Ordem judicial: divergência (e) do diário — reusa `impound_holds` do M01 (T-A36); T-A34/35/37/39/40 ausentes com
// motivo até a emenda `P-M06-05-HOLD-EMENDA`.

const connectionString = process.env.DATABASE_URL;
const DAY = 86_400_000;
const HOUR = 3_600_000;

const SNAPSHOT_TABLES = [
  "auction_pickup_authorizations",
  "auction_pickup_authorization_revocations",
  "auction_pickups",
  "process_exits",
  "process_party_roles",
  "custody_events",
  "impound_processes",
  "yard_spots",
  "process_charges",
  "auction_attempts",
  "audit_logs",
] as const;

if (!connectionString) {
  test("b-leg-m06-05-auction-pickup-atomic-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { AuctionService } = await import("../src/modules/auction/auction.service.js");
  const { AuctionController } = await import("../src/modules/auction/auction.controller.js");
  const { AuctionError } = await import("../src/modules/auction/auction.types.js");
  const { PrismaAuctionRepository, RlsPrismaAuctionRepository, createPrismaAuctionPorts } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  type Service = InstanceType<typeof AuctionService>;
  type Ctx = {
    tenantId: string; processId: string; profileId: string; userId: string; yardId: string; spotId: string;
    winnerId: string; thirdId: string; noDocumentId: string; frozenAt: Date;
  };

  const admin = createPrismaClient(connectionString);
  const createdTenants: string[] = [];
  let role: EphemeralRole | undefined;
  let servicePromise: Promise<Service> | undefined;
  let documentSeq = 0;

  const WRITE = ["impound:read", "impound:transition", "auction:pickup"] as const;
  const REPLACE = [...WRITE, "auction:pickup_authorization_revoke"] as const;

  function actorOf(tenantId: string, userId: string, permissions: readonly string[] = WRITE): AuctionActorContext {
    return { tenantId, userId, roles: ["manager"], permissions: [...permissions] as AuctionActorContext["permissions"] };
  }

  async function buildService(): Promise<Service> {
    if (!role) role = await createEphemeralRole(admin, connectionString!);
    servicePromise ??= (async () => {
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
    return servicePromise;
  }

  async function freshService(clock?: () => Date): Promise<Service> {
    const service = await buildService();
    service.setPickupClockForTests(clock ?? (() => new Date()));
    return service;
  }

  async function createUser(tenantId: string, label: string, scope: "ORGANIZATION" | null = "ORGANIZATION"): Promise<string> {
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Usuário ${label}`, email: `${label}-${randomUUID()}@retirada.invalid`, status: "active" } });
    if (scope) {
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: scope, created_by: user.id, updated_by: user.id } });
    }
    return user.id;
  }

  async function createParty(tenantId: string, label: string, withDocument = true): Promise<string> {
    documentSeq += 1;
    const key = `${Date.now() % 1_000_000}${String(documentSeq).padStart(5, "0")}`.padStart(11, "0").slice(-11);
    const party = await admin.party.create({
      data: {
        tenant_id: tenantId, kind: "PERSON", display_name: `Pessoa Teste ${label}`,
        document_type: withDocument ? "CPF" : "NONE", document_key: withDocument ? key : null,
        identity_confidence: "CONFIRMED", is_active: true,
      },
    });
    return party.id;
  }

  async function seedProcess(tenantId: string, profileId: string, userId: string, options: { status?: string; frozen?: boolean; sold?: boolean } = {}) {
    const enteredAt = new Date(Date.now() - 90 * DAY);
    const frozenAt = new Date(Date.now() - 2 * DAY);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    return withTenantRls(admin, tenantId, async (tx) => {
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES (${tenantId}::uuid, ${branchId}::uuid, 'Pátio Leilão', 'Rua Y, 2', 'America/Sao_Paulo') RETURNING id`;
      const [area] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES (${tenantId}::uuid, ${yard.id}::uuid, 'BLOCK', 'Q1') RETURNING id`;
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
        VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Placa adulterada', ${options.status ?? "AUCTION_CLOSED"}, ${enteredAt},
                ${options.frozen === false ? null : frozenAt}, 0, NULL)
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
      if (options.sold !== false) {
        // F2: a retirada é feita por quem NÃO registrou o arremate — o autor da venda é outro usuário.
        await tx.$executeRaw`
          INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, winner_ref, sold_amount, recorded_by)
          VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'SOLD', 'Arrematante 01', 9500.00, ${randomUUID()}::uuid)`;
      }
      await tx.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
        VALUES (${tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', 1, 150.00, 150.00, now())`;
      if (options.sold !== false) await seedAuctionReleaseTermData(tx, tenantId, process.id, userId);
      return { processId: process.id, yardId: yard.id, spotId: spot.id, frozenAt };
    });
  }

  async function seed(label: string, options: { status?: string; frozen?: boolean; sold?: boolean } = {}): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await admin.tenant.create({ data: { name: `Retirada Leilão ${suffix}`, slug: `retirada-leilao-${suffix}` } });
    createdTenants.push(tenant.id);
    const [profile] = await withTenantRls(admin, tenant.id, (tx) => tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
      VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', ${JSON.stringify(["FRONT"])}::jsonb) RETURNING id`);
    const userId = await createUser(tenant.id, "operador");
    const ids = await seedProcess(tenant.id, profile.id, userId, options);
    const winnerId = await createParty(tenant.id, "Arrematante");
    await withTenantRls(admin, tenant.id, tx => seedDbConfirmedWinner(tx, tenant.id, ids.processId, winnerId));
    return {
      tenantId: tenant.id, profileId: profile.id, userId, ...ids,
      winnerId,
      thirdId: await createParty(tenant.id, "Terceiro"),
      noDocumentId: await createParty(tenant.id, "Sem Documento", false),
    };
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

  function selfBody(ctx: Ctx, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { winner_party_id: ctx.winnerId, collector_party_id: ctx.winnerId, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, ...overrides };
  }

  function thirdBody(ctx: Ctx, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { winner_party_id: ctx.winnerId, collector_party_id: ctx.thirdId, collector_relationship: "Procurador", authorization_document_reference: "PROC-2026/01", transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, ...overrides };
  }

  function isAuction(status: number, reason: string) {
    return (error: unknown): boolean => {
      if (error instanceof AuctionError && error.statusCode === status && error.reason === reason) return true;
      throw error;
    };
  }

  async function grantRevoke(ctx: Ctx, userId: string, options: { effect?: "allow" | "deny"; expiresAt?: Date | null; revokedAt?: Date | null; startsAt?: Date } = {}): Promise<void> {
    const permission = await admin.permission.findUniqueOrThrow({ where: { key: "auction:pickup_authorization_revoke" } });
    await admin.userPermissionGrant.create({
      data: {
        tenant_id: ctx.tenantId, user_id: userId, permission_id: permission.id, effect: options.effect ?? "allow",
        starts_at: options.startsAt ?? new Date(Date.now() - 2 * HOUR),
        expires_at: options.expiresAt === undefined ? new Date(Date.now() + DAY) : options.expiresAt, revoked_at: options.revokedAt ?? null,
        reason: "Concessão individual de teste", created_by: ctx.userId, updated_by: ctx.userId,
      },
    });
  }

  // Embrulha um método do protótipo do repositório Prisma (roda DENTRO da transação real) e restaura no `finally`.
  async function withPatched<T>(method: string, wrap: (original: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<unknown>, work: () => Promise<T>): Promise<T> {
    const proto = PrismaAuctionRepository.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = proto[method]!;
    proto[method] = wrap(original);
    try {
      return await work();
    } finally {
      proto[method] = original;
    }
  }

  test("T-A05 — pessoa de outra organização é 404 e não cria papel", async () => {
    const ctx = await seed("a05");
    const foreign = await seed("a05-estrangeira");
    const service = await freshService();
    const before = await snapshot(ctx.tenantId);
    await assert.rejects(() => service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, selfBody(ctx, { winner_party_id: foreign.winnerId, collector_party_id: foreign.winnerId })), isAuction(404, "party_not_found"));
    await assert.rejects(() => service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, thirdBody(ctx, { collector_party_id: foreign.thirdId })), isAuction(404, "party_not_found"));
    assert.deepEqual(await snapshot(ctx.tenantId), before, "zero autorização, zero papel, nada escrito");
    const control = await service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, selfBody(ctx));
    assert.equal(control.created, true, "controle: pessoa da própria organização autoriza");
  });

  test("T-A06 — snapshot cria AUCTION_WINNER e RECIPIENT sem tocar OWNER", async () => {
    const ctx = await seed("a06");
    const owner = await createParty(ctx.tenantId, "Proprietário");
    await admin.processPartyRole.create({ data: { tenant_id: ctx.tenantId, process_id: ctx.processId, party_id: owner, role: "OWNER", snapshot: { version: 1, displayName: "Pessoa Teste Proprietário" }, source: "MANUAL", created_by: ctx.userId } });
    const ownerBefore = await admin.$queryRawUnsafe<Array<{ data: string }>>(`SELECT to_jsonb(r)::text AS data FROM process_party_roles r WHERE tenant_id = $1::uuid AND role = 'OWNER'`, ctx.tenantId);
    const service = await freshService();
    const result = await service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, thirdBody(ctx));
    assert.equal(result.created, true);
    const roles = await admin.processPartyRole.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId }, orderBy: { role: "asc" } });
    assert.deepEqual(roles.map((row) => [row.role, row.party_id]).sort(), [["AUCTION_WINNER", ctx.winnerId], ["OWNER", owner], ["RECIPIENT", ctx.thirdId]].sort());
    const ownerAfter = await admin.$queryRawUnsafe<Array<{ data: string }>>(`SELECT to_jsonb(r)::text AS data FROM process_party_roles r WHERE tenant_id = $1::uuid AND role = 'OWNER'`, ctx.tenantId);
    assert.deepEqual(ownerAfter, ownerBefore, "OWNER byte a byte igual");
    const authorization = await admin.auctionPickupAuthorization.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    const winnerRole = roles.find((row) => row.role === "AUCTION_WINNER")!;
    const recipientRole = roles.find((row) => row.role === "RECIPIENT")!;
    assert.equal(authorization.winner_role_id, winnerRole.id, "a autorização aponta para o papel AUCTION_WINNER");
    assert.equal(authorization.collector_role_id, recipientRole.id, "e para o RECIPIENT do terceiro");
  });

  test("T-A08 — servidor define instantes e ignora campos temporais extras", async () => {
    const ctx = await seed("a08");
    const t1 = new Date("2026-12-20T13:00:00.000Z");
    const t2 = new Date("2026-12-20T15:30:00.000Z");
    let now = t1;
    const service = await freshService(() => now);
    const actor = actorOf(ctx.tenantId, ctx.userId);
    await service.authorizePickup(actor, ctx.processId, selfBody(ctx, { authorized_at: "2020-01-01T00:00:00.000Z", occurred_at: "2020-01-01T00:00:00.000Z" }));
    now = t2;
    const pickup = await service.recordPickup(actor, ctx.processId);
    assert.equal(pickup.created, true);
    const authorization = await admin.auctionPickupAuthorization.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    assert.equal(authorization.authorized_at.toISOString(), t1.toISOString(), "autorização no t1 do servidor");
    const row = await admin.auctionPickup.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    const exit = await admin.processExit.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    const event = await admin.custodyEvent.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, seq: 2 } });
    assert.equal(row.picked_up_at.toISOString(), t2.toISOString(), "retirada no t2");
    assert.equal(exit.exit_at.toISOString(), t2.toISOString(), "saída no mesmo t2");
    assert.equal(exit.recorded_at.toISOString(), t2.toISOString());
    assert.equal(event.occurred_at.toISOString(), t2.toISOString(), "evento no mesmo t2");
    now = new Date("2026-12-21T09:00:00.000Z");
    const replay = await service.recordPickup(actor, ctx.processId);
    assert.equal(replay.created, false, "reentrega = 200");
    assert.equal((await admin.auctionPickup.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } })).picked_up_at.toISOString(), t2.toISOString(), "reentrega não muda o instante");
  });

  test("T-A09 — retirada grava pickup, ProcessExit e status TRANSFERRED_OUT", async () => {
    const ctx = await seed("a09");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const chargesBefore = (await snapshot(ctx.tenantId)).process_charges;
    const attemptsBefore = (await snapshot(ctx.tenantId)).auction_attempts;
    const result = await service.recordPickup(actor, ctx.processId);
    assert.equal(result.created, true);
    assert.equal(await count("auction_pickups", ctx.tenantId), 1, "um pickup");
    assert.equal(await count("process_exits", ctx.tenantId), 1, "uma saída");
    const exit = await admin.processExit.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    assert.deepEqual([exit.kind, exit.destination_type], ["AUCTION_PICKUP", "AUCTION_WINNER"]);
    assert.equal(result.pickup.processExitId, exit.id, "pickup aponta para a saída");
    const process = await admin.impoundProcess.findFirstOrThrow({ where: { id: ctx.processId } });
    assert.equal(process.status, "TRANSFERRED_OUT");
    assert.equal(process.frozen_at?.toISOString(), ctx.frozenAt.toISOString(), "congelamento intacto");
    const events = await admin.custodyEvent.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId }, orderBy: { seq: "asc" } });
    assert.equal(events.length, 2, "exatamente um evento novo (T-A26 no banco)");
    const payload = events[1]!.payload as Record<string, unknown>;
    assert.deepEqual([events[1]!.type, payload.from, payload.to, payload.reason, payload.exitId, payload.pickupId], ["STATUS_CHANGE", "AUCTION_CLOSED", "TRANSFERRED_OUT", "auction_pickup", exit.id, result.pickup.id]);
    const spot = await admin.yardSpot.findFirstOrThrow({ where: { id: ctx.spotId } });
    assert.deepEqual([spot.status, spot.current_process_id], ["FREE", null], "a vaga foi liberada");
    const after = await snapshot(ctx.tenantId);
    assert.equal(after.process_charges, chargesBefore, "diárias/ledger intactos");
    assert.equal(after.auction_attempts, attemptsBefore, "venda intacta");
  });

  test("T-A10 — rota de erro após pickup insert faz rollback integral", async () => {
    const ctx = await seed("a10");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const before = await snapshot(ctx.tenantId);
    let fired = 0;
    await withPatched("appendEventTx", () => async () => {
      fired += 1;
      throw new Error("falha injetada depois do insert do pickup");
    }, async () => {
      await assert.rejects(() => service.recordPickup(actor, ctx.processId), /falha injetada/);
    });
    assert.equal(fired, 1, "a falha ocorreu depois das escritas do pickup e da saída");
    assert.deepEqual(await snapshot(ctx.tenantId), before, "nada sobreviveu: pickup, saída, status, vaga, eventos");
    const retry = await service.recordPickup(actor, ctx.processId);
    assert.equal(retry.created, true, "sem falha, o ato passa");
  });

  test("T-A11 — duas retiradas concorrentes produzem um único ato final", async () => {
    const ctx = await seed("a11");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let holder = 0;
    const result = await withPatched("lockPickupProcessInScope", (original) => async function (this: unknown, ...args: unknown[]) {
      const locked = await original.apply(this, args);
      holder += 1;
      if (holder === 1) await gate;
      return locked;
    }, async () => {
      const first = service.recordPickup(actor, ctx.processId);
      // Espera o 1º segurar o lock (contador do embrulho) antes de disparar o 2º.
      for (let i = 0; i < 5000 && holder === 0; i += 1) await admin.$queryRaw`SELECT 1`;
      assert.equal(holder, 1, "o primeiro segura o lock do processo");
      const second = service.recordPickup(actor, ctx.processId);
      let waiting = 0;
      for (let i = 0; i < 5000 && waiting === 0; i += 1) {
        const rows = await admin.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%auction-pickup%' AND datname = current_database()`;
        waiting = rows[0]!.n;
      }
      assert.equal(waiting, 1, "o segundo fica BLOQUEADO no FOR UPDATE do processo (lock real observado)");
      release();
      return Promise.all([first, second]);
    });
    assert.deepEqual(result.map((r) => r.created).sort(), [false, true], "201 + 200");
    assert.equal(result[0].pickup.id, result[1].pickup.id, "mesmo ID");
    const terms = await admin.impoundProcessDocument.findMany({
      where: { tenant_id: ctx.tenantId, process_id: ctx.processId, document_type: "AUCTION_RELEASE_TERM" },
      select: { version: true },
    });
    assert.deepEqual(terms, [{ version: 1 }], "uma única versão do termo acompanha a retirada");
    assert.equal(await count("auction_pickups", ctx.tenantId), 1, "um registro");
    assert.equal(await count("process_exits", ctx.tenantId), 1, "uma saída");
    assert.equal((await admin.custodyEvent.count({ where: { tenant_id: ctx.tenantId } })), 2, "um evento de transição");
  });

  test("T-A13b — auditoria da retirada e da correção leva só IDs opacos", async () => {
    const ctx = await seed("a13b");
    const service = await freshService();
    const controller = new AuctionController(async () => service);
    const request = (permissions: readonly string[], params: Record<string, string>, body: unknown = {}, userId = ctx.userId) => ({
      params, body, headers: {}, ip: "127.0.0.1", get: () => undefined, header: () => undefined,
      tenantContext: { tenantId: ctx.tenantId, userId, roles: ["manager"], permissions: [...permissions] },
      actor: { tenantId: ctx.tenantId, userId, roles: ["manager"], permissions: [...permissions] },
    }) as never;
    const authorized = await controller.authorizePickup(request(WRITE, { processId: ctx.processId }, thirdBody(ctx, { transport: { modality: "CARRIER", plate: "XYZ9K88", carrier_name: "Cegonha Teste" } })));
    const authorizationId = (authorized.body as { data: { authorizationId: string } }).data.authorizationId;
    const approver = await createUser(ctx.tenantId, "aprovador");
    await grantRevoke(ctx, approver);
    await controller.replacePickupAuthorization(request(REPLACE, { processId: ctx.processId, authorizationId }, { ...selfBody(ctx), reason: "Arrematante retira pessoalmente" }, approver));
    await controller.recordPickup(request(WRITE, { processId: ctx.processId }));
    const logs = await admin.auditLog.findMany({ where: { tenant_id: ctx.tenantId, action: { in: ["auction.pickup", "auction.pickup_authorized", "auction.pickup_authorization_replaced", "auction.pickup_authorization.replaced"] } } });
    const pickupLog = logs.find((log) => log.action === "auction.pickup");
    assert.ok(pickupLog, "trilha da retirada gravada");
    const metadata = pickupLog!.metadata as Record<string, unknown>;
    const pickupKeys = Object.keys((metadata.details ?? metadata) as Record<string, unknown>).filter((key) => ["pickupId", "exitId", "created", "document", "documentKey", "plate", "collector", "winner"].includes(key)).sort();
    assert.deepEqual(pickupKeys, ["created", "exitId", "pickupId"], "metadata da retirada = só IDs e o flag");
    const parties = await admin.party.findMany({ where: { tenant_id: ctx.tenantId } });
    const forbidden = ["XYZ9K88", "Cegonha", "PROC-2026/01", "Procurador", ...parties.map((p) => p.display_name), ...parties.map((p) => p.document_key).filter((k): k is string => Boolean(k))];
    for (const log of logs) {
      const text = JSON.stringify(log.metadata);
      for (const value of forbidden) assert.equal(text.includes(value), false, `${log.action} sem ${value}`);
    }
    assert.ok(logs.some((log) => log.action === "auction.pickup_authorization.replaced"), "a correção grava a trilha na mesma transação");
  });

  test("T-A19 — atos de autorização e retirada são append-only", async () => {
    const ctx = await seed("a19");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    const first = await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const approver = await createUser(ctx.tenantId, "aprovador");
    await grantRevoke(ctx, approver);
    await service.replacePickupAuthorization(actorOf(ctx.tenantId, approver, REPLACE), ctx.processId, first.authorization.id, { ...thirdBody(ctx), reason: "Terceiro autorizado" });
    await service.recordPickup(actor, ctx.processId);
    const before = await snapshot(ctx.tenantId);
    for (const table of ["auction_pickup_authorizations", "auction_pickup_authorization_revocations", "auction_pickups"]) {
      await assert.rejects(() => withTenantRls(role!.client, ctx.tenantId, (tx) => tx.$executeRawUnsafe(`UPDATE "${table}" SET created_at = created_at WHERE tenant_id = $1::uuid`, ctx.tenantId)), /append|imut|not allowed|permitid|block|mutation/i, `${table} UPDATE`);
      await assert.rejects(() => withTenantRls(role!.client, ctx.tenantId, (tx) => tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, ctx.tenantId)), /append|imut|not allowed|permitid|block|mutation/i, `${table} DELETE`);
    }
    assert.deepEqual(await snapshot(ctx.tenantId), before, "nada mudou");
  });

  test("T-A25 — vínculo do vencedor e retirante pertence ao processo e ao papel certo", async () => {
    const ctx = await seed("a25");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    const legit = await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const other = await seedProcess(ctx.tenantId, ctx.profileId, ctx.userId);
    await withTenantRls(admin, ctx.tenantId, (tx) => seedDbConfirmedWinner(tx, ctx.tenantId, other.processId, ctx.winnerId));
    const ownerOnOther = await admin.processPartyRole.create({ data: { tenant_id: ctx.tenantId, process_id: other.processId, party_id: ctx.winnerId, role: "OWNER", snapshot: { version: 1 }, source: "MANUAL", created_by: ctx.userId } });
    const winnerOfThird = await admin.processPartyRole.create({ data: { tenant_id: ctx.tenantId, process_id: other.processId, party_id: ctx.thirdId, role: "AUCTION_WINNER", snapshot: { version: 1 }, source: "MANUAL", created_by: ctx.userId } });
    const legitRow = await admin.auctionPickupAuthorization.findFirstOrThrow({ where: { id: legit.authorization.id } });
    const cases: Array<{ name: string; role: string }> = [
      { name: "papel de OUTRO processo", role: legitRow.winner_role_id },
      { name: "tipo incorreto (OWNER)", role: ownerOnOther.id },
      { name: "pessoa divergente", role: winnerOfThird.id },
    ];
    for (const row of cases) {
      const id = randomUUID();
      await admin.$executeRawUnsafe(
        `INSERT INTO auction_pickup_authorizations (id, tenant_id, process_id, sold_round, winner_party_id, winner_role_id, collector_party_id,
             collector_role_id, collector_relationship, authorization_document_reference, transport_snapshot, party_snapshot,
             restriction_alerts_snapshot, observation, supersedes_id, authorized_at, authorized_by, snapshot_version, term_template_version)
           SELECT $1::uuid, a.tenant_id, $2::uuid, a.sold_round, a.winner_party_id, $3::uuid, a.collector_party_id, $3::uuid,
                  a.collector_relationship, a.authorization_document_reference, a.transport_snapshot, a.party_snapshot,
                  a.restriction_alerts_snapshot, a.observation, NULL, a.authorized_at, a.authorized_by, a.snapshot_version, a.term_template_version
           FROM auction_pickup_authorizations a WHERE a.id = $4::uuid`,
        id, other.processId, row.role, legit.authorization.id,
      );
      const before = await snapshot(ctx.tenantId);
      await assert.rejects(() => service.recordPickup(actor, other.processId), isAuction(409, "pickup_role_inconsistent"), row.name);
      assert.deepEqual(await snapshot(ctx.tenantId), before, `${row.name}: nada escrito`);
      await teardownAuthorization(ctx.tenantId, id);
    }
    const third = await seedProcess(ctx.tenantId, ctx.profileId, ctx.userId);
    await withTenantRls(admin, ctx.tenantId, (tx) => seedDbConfirmedWinner(tx, ctx.tenantId, third.processId, ctx.winnerId));
    await service.authorizePickup(actor, third.processId, thirdBody(ctx));
    assert.equal((await service.recordPickup(actor, third.processId)).created, true, "terceiro RECIPIENT válido passa");
    assert.equal((await service.recordPickup(actor, ctx.processId)).created, true, "vencedor que retira passa");
  });

  async function teardownAuthorization(tenantId: string, id: string): Promise<void> {
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe(`DELETE FROM auction_pickup_authorizations WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, id);
    });
  }

  test("T-A27 — motivo da correção é obrigatório e fica íntegro", async () => {
    const ctx = await seed("a27");
    const service = await freshService();
    const first = await service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, selfBody(ctx));
    const approver = await createUser(ctx.tenantId, "aprovador");
    await grantRevoke(ctx, approver);
    const replacer = actorOf(ctx.tenantId, approver, REPLACE);
    const before = await snapshot(ctx.tenantId);
    for (const reason of [undefined, "", "   "]) {
      await assert.rejects(() => service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, { ...thirdBody(ctx), reason }), isAuction(422, "replacement_reason_required"), JSON.stringify(reason));
    }
    assert.deepEqual(await snapshot(ctx.tenantId), before, "estado idêntico");
    await service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, { ...thirdBody(ctx), reason: "  Procuração apresentada em cartório  " });
    const revocation = await admin.auctionPickupAuthorizationRevocation.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    assert.equal(revocation.reason, "Procuração apresentada em cartório", "motivo íntegro (aparado)");
  });

  test("T-A28 — permissão cadastrada sem concessão inicial e concessão individual efetiva", async () => {
    const permission = await admin.permission.findMany({ where: { key: "auction:pickup_authorization_revoke" } });
    assert.equal(permission.length, 1, "a chave existe uma vez no catálogo do banco");
    const rolePermissions = await admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE rp.permission_id = ${permission[0]!.id}::uuid AND r.tenant_id IS NULL`;
    assert.equal(rolePermissions[0]!.n, 0, "nenhum papel recebe a chave na migração");
    const { ADMIN_ROLE_PERMISSIONS_UNGATED, DEFAULT_ROLES, resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    for (const roleName of DEFAULT_ROLES) {
      assert.equal((resolvePermissionsForRoles([roleName]) as readonly string[]).includes("auction:pickup_authorization_revoke"), false, `${roleName} sem a chave`);
    }
    // A lista padrão de cada admin, ANTES da trava de herança: as duas defesas valem separadamente.
    for (const [roleName, permissions] of Object.entries(ADMIN_ROLE_PERMISSIONS_UNGATED)) {
      assert.equal((permissions as readonly string[]).includes("auction:pickup_authorization_revoke"), false, `lista padrão de ${roleName} sem a chave`);
    }
    const ctx = await seed("a28");
    const service = await freshService();
    const first = await service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, selfBody(ctx));
    const body = { ...thirdBody(ctx), reason: "Correção" };
    const rows: Array<{ name: string; grant?: Parameters<typeof grantRevoke>[2] | "none"; extraDeny?: boolean }> = [
      { name: "papel com as chaves, sem concessão individual", grant: "none" },
      { name: "concessão expirada", grant: { expiresAt: new Date(Date.now() - HOUR) } },
      { name: "concessão revogada", grant: { revokedAt: new Date(Date.now() - HOUR) } },
      { name: "concessão futura", grant: { startsAt: new Date(Date.now() + DAY), expiresAt: new Date(Date.now() + 2 * DAY) } },
      { name: "allow com deny vigente", grant: {}, extraDeny: true },
    ];
    for (const row of rows) {
      const userId = await createUser(ctx.tenantId, `sem-${row.name.length}`);
      if (row.grant !== "none") await grantRevoke(ctx, userId, row.grant);
      if (row.extraDeny) await grantRevoke(ctx, userId, { effect: "deny", expiresAt: null });
      const before = await snapshot(ctx.tenantId);
      await assert.rejects(() => service.replacePickupAuthorization(actorOf(ctx.tenantId, userId, REPLACE), ctx.processId, first.authorization.id, body), isAuction(403, "pickup_revoke_grant_required"), row.name);
      assert.deepEqual(await snapshot(ctx.tenantId), before, `${row.name}: nada escrito`);
    }
    const allowed = await createUser(ctx.tenantId, "com-concessao");
    await grantRevoke(ctx, allowed);
    const ok = await service.replacePickupAuthorization(actorOf(ctx.tenantId, allowed, REPLACE), ctx.processId, first.authorization.id, body);
    assert.equal(ok.created, true, "concessão individual vigente corrige");
  });

  test("T-A29 — autor não revoga o próprio ato", async () => {
    const ctx = await seed("a29");
    await grantRevoke(ctx, ctx.userId);
    const service = await freshService();
    const author = actorOf(ctx.tenantId, ctx.userId, REPLACE);
    const first = await service.authorizePickup(author, ctx.processId, selfBody(ctx));
    const before = await snapshot(ctx.tenantId);
    await assert.rejects(() => service.replacePickupAuthorization(author, ctx.processId, first.authorization.id, { ...thirdBody(ctx), reason: "Autocorreção" }), isAuction(403, "self_revocation_forbidden"));
    assert.deepEqual(await snapshot(ctx.tenantId), before, "nada escrito");
    const second = await createUser(ctx.tenantId, "segundo");
    await grantRevoke(ctx, second);
    const v2 = await service.replacePickupAuthorization(actorOf(ctx.tenantId, second, REPLACE), ctx.processId, first.authorization.id, { ...thirdBody(ctx), reason: "Terceiro autorizado" });
    assert.equal(v2.created, true, "outro aprovador com as mesmas concessões corrige");
    await assert.rejects(() => service.replacePickupAuthorization(actorOf(ctx.tenantId, second, REPLACE), ctx.processId, v2.authorization.id, { ...selfBody(ctx), reason: "Volta ao arrematante" }), isAuction(403, "self_revocation_forbidden"), "o autor da v2 não corrige a v2");
    const v3 = await service.replacePickupAuthorization(author, ctx.processId, v2.authorization.id, { ...selfBody(ctx), reason: "Volta ao arrematante" });
    assert.equal(v3.created, true, "o autor da v1 corrige a v2 (a comparação é com a versão substituída)");
  });

  test("T-A30 — original imutável e retirada pela sucessora", async () => {
    const ctx = await seed("a30");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    const first = await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const originalBefore = await admin.$queryRawUnsafe<Array<{ data: string }>>(`SELECT to_jsonb(a)::text AS data FROM auction_pickup_authorizations a WHERE id = $1::uuid`, first.authorization.id);
    const approver = await createUser(ctx.tenantId, "aprovador");
    await grantRevoke(ctx, approver);
    const replacer = actorOf(ctx.tenantId, approver, REPLACE);
    const body = { ...thirdBody(ctx), reason: "Terceiro autorizado" };
    const v2 = await service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body);
    assert.equal(v2.created, true);
    const replay = await service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body);
    assert.equal(replay.created, false, "repetição idêntica = 200");
    assert.equal(replay.authorization.id, v2.authorization.id);
    await assert.rejects(() => service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, { ...body, reason: "Outro motivo" }), (error: unknown) => error instanceof AuctionError && error.statusCode === 409);
    const originalAfter = await admin.$queryRawUnsafe<Array<{ data: string }>>(`SELECT to_jsonb(a)::text AS data FROM auction_pickup_authorizations a WHERE id = $1::uuid`, first.authorization.id);
    assert.deepEqual(originalAfter, originalBefore, "original byte a byte igual");
    const revocations = await admin.auctionPickupAuthorizationRevocation.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(revocations.length, 1, "exatamente uma revogação");
    assert.deepEqual([revocations[0]!.revoked_authorization_id, revocations[0]!.replacement_authorization_id, revocations[0]!.revoked_by], [first.authorization.id, v2.authorization.id, approver]);
    const v2Row = await admin.auctionPickupAuthorization.findFirstOrThrow({ where: { id: v2.authorization.id } });
    assert.equal(v2Row.supersedes_id, first.authorization.id);
    assert.notEqual(v2Row.collector_party_id, ctx.winnerId, "sucessora com o retirante novo");
    const v3 = await service.replacePickupAuthorization(actor, ctx.processId, v2.authorization.id, { ...selfBody(ctx), reason: "Volta ao arrematante" }).catch(() => undefined);
    // o autor da v1 sem concessão individual não corrige; usa outro aprovador
    let tip = v2.authorization.id;
    if (!v3) {
      const third = await createUser(ctx.tenantId, "terceiro-aprovador");
      await grantRevoke(ctx, third);
      tip = (await service.replacePickupAuthorization(actorOf(ctx.tenantId, third, REPLACE), ctx.processId, v2.authorization.id, { ...selfBody(ctx), reason: "Volta ao arrematante" })).authorization.id;
    }
    assert.equal(await count("auction_pickup_authorizations", ctx.tenantId), 3, "nova correção prolonga a cadeia");
    const pickup = await service.recordPickup(actor, ctx.processId);
    assert.equal(pickup.pickup.authorizationId, tip, "a retirada usa a última versão");
  });

  test("T-A32 — correção falha no meio e a autorização anterior segue válida", async () => {
    const ctx = await seed("a32");
    const service = await freshService();
    const first = await service.authorizePickup(actorOf(ctx.tenantId, ctx.userId), ctx.processId, selfBody(ctx));
    const approver = await createUser(ctx.tenantId, "aprovador");
    await grantRevoke(ctx, approver);
    const replacer = actorOf(ctx.tenantId, approver, REPLACE);
    const body = { ...thirdBody(ctx), reason: "Terceiro autorizado" };
    const before = await snapshot(ctx.tenantId);
    // (1) depois da gravação da sucessora, antes da revogação
    await withPatched("insertPickupAuthorizationTx", (original) => async function (this: unknown, ...args: unknown[]) {
      await original.apply(this, args);
      throw new Error("falha injetada depois da sucessora");
    }, async () => {
      await assert.rejects(() => service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body), /falha injetada depois da sucessora/);
    });
    assert.deepEqual(await snapshot(ctx.tenantId), before, "(1) fotografia inteira idêntica");
    // (2) depois da revogação e da trilha (fim do ato, ainda dentro da transação)
    await withPatched("replacePickupAuthorizationAtomic", (original) => async function (this: unknown, ...args: unknown[]) {
      await original.apply(this, args);
      throw new Error("falha injetada depois da trilha");
    }, async () => {
      await assert.rejects(() => service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body), /falha injetada depois da trilha/);
    });
    assert.deepEqual(await snapshot(ctx.tenantId), before, "(2) fotografia inteira idêntica");
    // (3) a própria gravação da trilha falha: sem trilha não há correção (o erro não pode ser engolido)
    await withPatched("replacePickupAuthorizationAtomic", (original) => async function (this: unknown, ...args: unknown[]) {
      const repository = this as { client: Record<string, unknown> };
      const client = repository.client;
      repository.client = new Proxy(client, {
        get: (target, key) => key === "auditLog"
          ? { create: async () => { throw new Error("falha injetada na trilha"); } }
          : Reflect.get(target, key),
      });
      return original.apply(this, args);
    }, async () => {
      await assert.rejects(() => service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body), /falha injetada na trilha/);
    });
    assert.deepEqual(await snapshot(ctx.tenantId), before, "(3) fotografia inteira idêntica");
    const ok = await service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body);
    assert.equal(ok.created, true, "sem falha = 201");
  });

  test("T-A33 — correção depois da saída recusa sem escrever", async () => {
    const ctx = await seed("a33");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    const first = await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const approver = await createUser(ctx.tenantId, "aprovador");
    await grantRevoke(ctx, approver);
    const replacer = actorOf(ctx.tenantId, approver, REPLACE);
    const body = { ...thirdBody(ctx), reason: "Terceiro autorizado" };
    const v2 = await service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body);
    assert.equal(v2.created, true, "antes da saída a correção funciona");
    await service.recordPickup(actor, ctx.processId);
    assert.equal((await admin.yardSpot.findFirstOrThrow({ where: { id: ctx.spotId } })).status, "FREE", "vaga liberada");
    const before = await snapshot(ctx.tenantId);
    const other = await createUser(ctx.tenantId, "outro");
    await grantRevoke(ctx, other);
    const beforeGrant = await snapshot(ctx.tenantId);
    await assert.rejects(() => service.replacePickupAuthorization(actorOf(ctx.tenantId, other, REPLACE), ctx.processId, v2.authorization.id, { ...selfBody(ctx), reason: "Nova" }), isAuction(409, "pickup_already_departed"));
    await assert.rejects(() => service.replacePickupAuthorization(replacer, ctx.processId, first.authorization.id, body), isAuction(409, "pickup_already_departed"), "replay da correção anterior também 409");
    assert.deepEqual(await snapshot(ctx.tenantId), beforeGrant, "fotografia intacta");
    assert.equal(before.auction_pickups, beforeGrant.auction_pickups);
  });

  test("T-A36 — saída sob ordem judicial ativa (rito M01) recusa sem efeito operacional", async () => {
    const ctx = await seed("a36");
    const service = await freshService();
    const actor = actorOf(ctx.tenantId, ctx.userId);
    // ordem registrada ANTES da autorização: a autorização não depende de ordem; a saída, sim.
    const hold = await admin.impoundHold.create({ data: { tenant_id: ctx.tenantId, process_id: ctx.processId, origin_status: "AUCTION_CLOSED", foundation: "Ordem judicial de teste", activated_at: new Date(Date.now() - HOUR), created_by: ctx.userId } });
    await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
    const before = await snapshot(ctx.tenantId);
    await assert.rejects(() => service.recordPickup(actor, ctx.processId), isAuction(409, "pickup_judicial_order_active"));
    assert.deepEqual(await snapshot(ctx.tenantId), before, "zero saída, nenhum evento novo, mesma vaga");
    await admin.impoundHold.update({ where: { id: hold.id }, data: { released_at: new Date(), release_reason: "Levantada", release_document_reference: "OFICIO-1/2026", released_by: ctx.userId } });
    assert.equal((await service.recordPickup(actor, ctx.processId)).created, true, "após o levantamento documentado = 201");
    const restricted = await seed("a36-comum");
    await withTenantRls(admin, restricted.tenantId, (tx) => tx.$executeRaw`
      INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
      VALUES (${restricted.tenantId}::uuid, ${restricted.processId}::uuid, 'RENAJUD', 'Bloqueio de transferência', 'MANUAL', now() - interval '1 hour')`);
    const restrictedActor = actorOf(restricted.tenantId, restricted.userId);
    await service.authorizePickup(restrictedActor, restricted.processId, selfBody(restricted));
    assert.equal((await service.recordPickup(restrictedActor, restricted.processId)).created, true, "restrição comum isolada permite saída");
  });
}
