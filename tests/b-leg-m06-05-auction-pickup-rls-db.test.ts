import { seedDbConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { seedAuctionReleaseTermData } from "./helpers/auction-release-term-fixture.js";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import type { EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M06-05a — isolamento da retirada, PostgreSQL real sob papel NOSUPERUSER/NOBYPASSRLS (o mesmo arnês do
// atomic-db). T-A15 FORCE RLS nas três tabelas e 404 entre organizações · T-A24 alcance persistido em
// user_access_scopes pelo controlador (pátio, filial que deriva o pátio, autoridade, ORGANIZATION e sem concessão),
// estado intacto nas três rotas · T-A31 pátio, outra organização e inexistente devolvem o MESMO 404 sem dados.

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
  test("b-leg-m06-05-auction-pickup-rls-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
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


  type Scope = { scope_type: string; yard_id?: string; branch_id?: string; jurisdiction_profile_id?: string } | null;

  async function scopedUser(ctx: Ctx, label: string, scope: Scope): Promise<string> {
    const userId = await createUser(ctx.tenantId, label, null);
    if (scope) {
      await admin.userAccessScope.create({ data: { tenant_id: ctx.tenantId, user_id: userId, created_by: userId, updated_by: userId, ...scope } });
    }
    return userId;
  }

  function controllerRequest(tenantId: string, userId: string, permissions: readonly string[], params: Record<string, string>, body: unknown = {}) {
    return {
      params, body, headers: {}, ip: "127.0.0.1", get: () => undefined, header: () => undefined,
      tenantContext: { tenantId, userId, roles: ["manager"], permissions: [...permissions] },
      actor: { tenantId, userId, roles: ["manager"], permissions: [...permissions] },
    } as never;
  }

  function publicError(error: unknown): Record<string, unknown> {
    assert.ok(error instanceof AuctionError, `erro de domínio; veio ${String(error)}`);
    return { status: error.statusCode, code: error.code, reason: error.reason, message: error.message };
  }

  async function caught(work: () => Promise<unknown>): Promise<Record<string, unknown>> {
    try {
      await work();
    } catch (error) {
      return publicError(error);
    }
    assert.fail("deveria recusar");
  }

  const NOT_FOUND = { status: 404, code: "AUCTION_PROCESS_NOT_FOUND", reason: "process_not_found", message: "Custody process was not found." };

  test("T-A15 — auction pickup aplica FORCE RLS sob NOSUPERUSER NOBYPASSRLS", async () => {
    const a = await seed("a15-a");
    const b = await seed("a15-b");
    const service = await freshService();
    for (const ctx of [a, b]) {
      const actor = actorOf(ctx.tenantId, ctx.userId);
      await service.authorizePickup(actor, ctx.processId, selfBody(ctx));
      await service.recordPickup(actor, ctx.processId);
    }
    const identity = await role!.client.$queryRaw<Array<{ who: string; rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT current_user AS who, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`;
    assert.equal(identity[0]!.who, role!.roleName, "a conexão da aplicação é o papel efêmero");
    assert.deepEqual([identity[0]!.rolsuper, identity[0]!.rolbypassrls], [false, false], "NOSUPERUSER NOBYPASSRLS");
    for (const table of ["auction_pickup_authorizations", "auction_pickup_authorization_revocations", "auction_pickups"]) {
      const seen = await withTenantRls(role!.client, a.tenantId, (tx) => tx.$queryRawUnsafe<Array<{ tenant_id: string }>>(`SELECT tenant_id::text FROM "${table}"`));
      assert.ok(seen.every((row) => row.tenant_id === a.tenantId), `${table}: A só vê A`);
      const noContext = await role!.client.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}"`);
      assert.equal(noContext[0]!.n, 0, `${table}: sem contexto, zero linhas`);
    }
    const bAuthorizations = await withTenantRls(role!.client, a.tenantId, (tx) => tx.auctionPickupAuthorization.count({ where: { tenant_id: b.tenantId } }));
    assert.equal(bAuthorizations, 0, "A não lê B nem filtrando por B");
    const before = await snapshot(b.tenantId);
    for (const table of ["auction_pickup_authorizations", "auction_pickup_authorization_revocations", "auction_pickups"]) {
      // WITH CHECK da policy é avaliado antes das constraints: a linha com tenant_id de B morre no RLS, não na FK.
      const columns = table === "auction_pickups"
        ? `(tenant_id, process_id, authorization_id, process_exit_id, picked_up_by_party_id, picked_up_at, recorded_by, term_template_version) VALUES ($1::uuid, $2::uuid, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), $3::uuid, 'auction-pickup-v1')`
        : table === "auction_pickup_authorization_revocations"
          ? `(tenant_id, process_id, revoked_authorization_id, replacement_authorization_id, reason, revoked_by, revoked_at) VALUES ($1::uuid, $2::uuid, gen_random_uuid(), gen_random_uuid(), 'x', $3::uuid, now())`
          : `(tenant_id, process_id, sold_round, winner_party_id, winner_role_id, collector_party_id, collector_role_id, transport_snapshot, party_snapshot, restriction_alerts_snapshot, authorized_at, authorized_by, term_template_version) VALUES ($1::uuid, $2::uuid, 1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, now(), $3::uuid, 'auction-pickup-v1')`;
      await assert.rejects(() => withTenantRls(role!.client, a.tenantId, (tx) => tx.$executeRawUnsafe(`INSERT INTO "${table}" ${columns}`, b.tenantId, b.processId, b.userId)), /row-level security/i, `${table}: A não escreve linha de B`);
    }
    assert.deepEqual(await snapshot(b.tenantId), before, "B intacta");
    const foreign = actorOf(a.tenantId, a.userId);
    const beforeB = await snapshot(b.tenantId);
    assert.deepEqual(await caught(() => service.authorizePickup(foreign, b.processId, selfBody(b))), NOT_FOUND, "autorizar processo de B = 404");
    assert.deepEqual(await caught(() => service.recordPickup(foreign, b.processId)), NOT_FOUND, "retirar processo de B = 404");
    assert.deepEqual(await snapshot(b.tenantId), beforeB, "nada escrito em B");
  });

  test("T-A24 — escopo persistido e estado intacto nas três rotas", async () => {
    const ctx = await seed("a24");
    const service = await freshService();
    const controller = new AuctionController(async () => service);
    const [branch] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial Leilão', $2) RETURNING id", ctx.tenantId, `FIL-${randomUUID().slice(0, 8)}`);
    await admin.$executeRawUnsafe("UPDATE yards SET branch_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid", branch!.id, ctx.tenantId, ctx.yardId);
    const otherBranch = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, ctx.tenantId);
    const otherYard = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES ($1::uuid, $2::uuid, 'Outro Pátio', 'Rua Z, 3', 'America/Sao_Paulo') RETURNING id", ctx.tenantId, otherBranch))[0]!.id;
    const otherProfile = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets) VALUES ($1::uuid, 'Outra Autoridade', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb) RETURNING id`, ctx.tenantId))[0]!.id;
    const allowed: Array<[string, Scope]> = [
      ["pátio", { scope_type: "YARD", yard_id: ctx.yardId }],
      ["filial que deriva o pátio", { scope_type: "BRANCH", branch_id: branch!.id }],
      ["autoridade", { scope_type: "AUTHORITY", jurisdiction_profile_id: ctx.profileId }],
      ["ORGANIZATION explícita", { scope_type: "ORGANIZATION" }],
    ];
    const denied: Array<[string, Scope]> = [
      ["outro pátio", { scope_type: "YARD", yard_id: otherYard }],
      ["autoridade não coincidente", { scope_type: "AUTHORITY", jurisdiction_profile_id: otherProfile }],
      ["sem concessão", null],
    ];
    for (const [label, scope] of denied) {
      const userId = await scopedUser(ctx, `neg-${label.length}`, scope);
      const before = await snapshot(ctx.tenantId);
      assert.deepEqual(await caught(() => controller.authorizePickup(controllerRequest(ctx.tenantId, userId, WRITE, { processId: ctx.processId }, selfBody(ctx)))), NOT_FOUND, `${label}: autorizar`);
      assert.deepEqual(await caught(() => controller.recordPickup(controllerRequest(ctx.tenantId, userId, WRITE, { processId: ctx.processId }))), NOT_FOUND, `${label}: retirar`);
      assert.deepEqual(await caught(() => controller.replacePickupAuthorization(controllerRequest(ctx.tenantId, userId, REPLACE, { processId: ctx.processId, authorizationId: randomUUID() }, { ...thirdBody(ctx), reason: "Correção" }))), NOT_FOUND, `${label}: corrigir`);
      assert.deepEqual(await snapshot(ctx.tenantId), before, `${label}: estado intacto`);
    }
    const first = await controller.authorizePickup(controllerRequest(ctx.tenantId, (await scopedUser(ctx, "pos-autoriza", allowed[0]![1])), WRITE, { processId: ctx.processId }, selfBody(ctx)));
    assert.equal(first.status, 201, "pátio permitido autoriza");
    const authorizationId = (first.body as { data: { authorizationId: string } }).data.authorizationId;
    for (const [label, scope] of allowed) {
      const userId = await scopedUser(ctx, `pos-${label.length}`, scope);
      const replay = await controller.authorizePickup(controllerRequest(ctx.tenantId, userId, WRITE, { processId: ctx.processId }, selfBody(ctx)));
      assert.equal(replay.status, 200, `${label}: alcance legítimo (reentrega idêntica = 200)`);
    }
    const replacer = await scopedUser(ctx, "pos-corrige", allowed[0]![1]);
    await grantRevoke(ctx, replacer);
    const replaced = await controller.replacePickupAuthorization(controllerRequest(ctx.tenantId, replacer, REPLACE, { processId: ctx.processId, authorizationId }, { ...thirdBody(ctx), reason: "Terceiro autorizado" }));
    assert.equal(replaced.status, 201, "pátio permitido corrige");
    const picker = await scopedUser(ctx, "pos-retira", allowed[2]![1]);
    const picked = await controller.recordPickup(controllerRequest(ctx.tenantId, picker, WRITE, { processId: ctx.processId }));
    assert.equal(picked.status, 201, "autoridade permitida retira");
  });

  test("T-A31 — pátio e organização compartilham o 404 de inexistente", async () => {
    const ctx = await seed("a31");
    const foreign = await seed("a31-estrangeira");
    const service = await freshService();
    const otherBranch = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, ctx.tenantId);
    const otherYard = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES ($1::uuid, $2::uuid, 'Outro Pátio', 'Rua Z, 3', 'America/Sao_Paulo') RETURNING id", ctx.tenantId, otherBranch))[0]!.id;
    const outOfYard = await scopedUser(ctx, "fora-do-patio", { scope_type: "YARD", yard_id: otherYard });
    await grantRevoke(ctx, outOfYard);
    const admitted = actorOf(ctx.tenantId, ctx.userId);
    const first = await service.authorizePickup(admitted, ctx.processId, selfBody(ctx));
    const cases: Array<[string, AuctionActorContext, string]> = [
      ["fora do pátio", actorOf(ctx.tenantId, outOfYard, REPLACE), ctx.processId],
      ["outra organização", actorOf(foreign.tenantId, foreign.userId, REPLACE), ctx.processId],
      ["inexistente", actorOf(ctx.tenantId, ctx.userId, REPLACE), randomUUID()],
    ];
    const before = await snapshot(ctx.tenantId);
    for (const [label, actor, processId] of cases) {
      assert.deepEqual(await caught(() => service.authorizePickup(actor, processId, selfBody(ctx))), NOT_FOUND, `${label}: autorizar`);
      assert.deepEqual(await caught(() => service.replacePickupAuthorization(actor, processId, first.authorization.id, { ...thirdBody(ctx), reason: "Correção" })), NOT_FOUND, `${label}: corrigir`);
      assert.deepEqual(await caught(() => service.recordPickup(actor, processId)), NOT_FOUND, `${label}: retirar`);
    }
    assert.deepEqual(await snapshot(ctx.tenantId), before, "estado intacto, inclusive no replay");
    const control = await service.recordPickup(admitted, ctx.processId);
    assert.equal(control.created, true, "processo admitido: o ato passa");
  });
}
