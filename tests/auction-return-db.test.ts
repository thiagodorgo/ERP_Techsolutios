import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M06-07 — retorno do leilão em PostgreSQL real: a lista em SQL, a venda e a conferência na mesma transação,
// a corrida entre dois cliques e o isolamento por organização (RLS FORCE, papel sem privilégio de contornar).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("auction-return-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { localDateStr } = await import("../src/modules/charging/charge.accrual.js");
  const { createDefaultAuctionReturnService } = await import("../src/modules/auction/auction.runtime.js");
  const { PrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { PrismaAuctionReturnRepository } = await import("../src/modules/auction/auction-return-prisma.repository.js");

  const client = createPrismaClient(connectionString);
  const created: string[] = [];
  const DAY = 86_400_000;
  type Ctx = { tenantId: string; processId: string; eventId: string; itemId: string; lotId: string; yardId: string; ana: string; bia: string };

  afterEach(async () => {
    for (const tenantId of created.splice(0)) {
      await client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx, tenantId, []);
      }, { timeout: 120_000 });
    }
  });
  after(() => client.$disconnect());

  async function seed({ sent = true, planned = false, auctionEligibleDay = 60, auctionOn: eventDate = new Date(Date.now() - DAY) } = {}): Promise<Ctx> {
    const suffix = randomUUID();
    const tenant = await client.tenant.create({ data: { name: `Retorno ${suffix}`, slug: `retorno-${suffix}` } });
    const tenantId = tenant.id;
    created.push(tenantId);
    const branchId = await insertFilialSql(client, tenantId);
    const yard = await client.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio Central", address: "Rua X, 1" } });
    const service = await client.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const table = await client.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await client.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await client.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", auction_eligible_day: auctionEligibleDay, daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id } });
    const people: string[] = [];
    for (const name of ["Ana Sintética", "Bia Sintética"]) {
      const user = await client.user.create({ data: { tenant_id: tenantId, name, email: `${randomUUID()}@retorno.invalid`, status: "active" } });
      await client.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
        VALUES (${tenantId}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)`;
      for (const key of ["auction:record_return", "impound:transition"]) {
        const permission = await client.permission.upsert({ where: { key }, update: {}, create: { key, description: `Permissão ${key}` } });
        await client.userPermissionGrant.create({ data: { tenant_id: tenantId, user_id: user.id, permission_id: permission.id, effect: "allow", reason: "teste", created_by: user.id, updated_by: user.id } });
      }
      people.push(user.id);
    }
    const [ana, bia] = people as [string, string];
    const enteredAt = new Date(Date.now() - 120 * DAY);
    const process = await client.impoundProcess.create({ data: {
      tenant_id: tenantId, profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade", vehicle_unidentified: true,
      unidentified_reason: "Teste", status: planned ? "AUCTION_ELIGIBLE" : "LOTTED", branch_id: branchId, entered_at: enteredAt, custody_seq_head: 0,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: auctionEligibleDay,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: {},
    } });
    assert.equal(process.regime_auction_eligible_day, auctionEligibleDay);
    const payload = { from: null, to: "IN_REMOVAL" };
    const prevHash = genesisHash(tenantId, process.id);
    const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
    await withTenantRls(client, tenantId, async (tx) => {
      await tx.$executeRaw`INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
        VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${enteredAt}, ${prevHash}, ${hash})`;
      await tx.$executeRaw`UPDATE impound_processes SET custody_seq_head = 1, custody_hash_head = ${hash} WHERE id = ${process.id}::uuid`;
    });
    // A venda exige a vistoria de recepção concluída e o reboque lançado.
    await client.intakeInspection.create({ data: {
      tenant_id: tenantId, process_id: process.id, inspected_at: enteredAt, completed_at: enteredAt, completed_by: ana,
      bodywork_state: "Sem avarias", paint_state: "Original", tires_state: "Bom", internal_objects: "Nenhum", missing_equipment: "Nenhum", signature_status: "ABSENT",
    } });
    await client.processCharge.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", unit_amount: "150.00", total_amount: "150.00" } });
    const notice = await client.processNotification.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "OWNER_INITIAL", status: "ISSUED", channel: "POSTAL", due_at: enteredAt, issued_at: enteredAt } });
    await client.processNotificationDispatch.create({ data: { tenant_id: tenantId, process_id: process.id, notification_id: notice.id, sequence: 1, channel: "POSTAL", ar_number: "AR-SINTETICO", sent_at: enteredAt, returned_at: new Date(enteredAt.getTime() + DAY), result: "DELIVERED", returned_by: ana, created_by: ana } });
    const auctionOn = new Date(`${localDateStr(eventDate, "America/Sao_Paulo")}T00:00:00.000Z`);
    const event = await client.auctionEvent.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Leilão de teste", auction_on: auctionOn, status: "PUBLISHED", client_action_id: randomUUID(), created_by: ana, updated_by: ana } });
    if (!planned) await client.auctionEdict.create({ data: { tenant_id: tenantId, process_id: process.id, event_id: event.id, round_number: 1, status: "LOTTED", conduct: "AUCTIONEER" } });
    const lot = await client.auctionLot.create({ data: { tenant_id: tenantId, event_id: event.id, process_id: process.id, status: "PLANNED", lot_number: "7", created_by: ana, updated_by: ana } });
    if (planned) return { tenantId, processId: process.id, eventId: event.id, itemId: lot.id, lotId: lot.id, yardId: yard.id, ana, bia };
    const auctioneer = await client.officialAuctioneer.create({ data: { tenant_id: tenantId, name: "Leiloeiro Sintético", email: "leiloeiro@retorno.invalid", created_by: ana, updated_by: ana } });
    const dispatch = await client.auctionLotDispatch.create({ data: { tenant_id: tenantId, event_id: event.id, auctioneer_id: auctioneer.id, recipient_email: "leiloeiro@retorno.invalid", status: sent ? "SENT" : "READY", created_by: ana, updated_by: ana } });
    const item = await client.auctionLotDispatchItem.create({ data: { tenant_id: tenantId, dispatch_id: dispatch.id, lot_id: lot.id } });
    await client.auctionLotDispatchAttempt.create({ data: { tenant_id: tenantId, dispatch_id: dispatch.id, attempt_no: 1, status: sent ? "SENT" : "FAILED" } });
    return { tenantId, processId: process.id, eventId: event.id, itemId: item.id, lotId: lot.id, yardId: yard.id, ana, bia };
  }

  const actor = (ctx: Ctx, userId: string) => ({
    tenantId: ctx.tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:record_return", "charging:read", "charging:settle"],
  }) as never;
  const body = (ctx: Ctx, extra: object = {}) => ({ client_action_id: randomUUID(), item_id: ctx.itemId, sale_amount: "1500.00", ...extra });
  const outcome = (work: Promise<unknown>) => work.then(() => "ok", (error: { reason?: string; message: string }) => error.reason ?? error.message);
  const state = (ctx: Ctx) => withTenantRls(client, ctx.tenantId, async (tx) => ({
    process: (await tx.impoundProcess.findUniqueOrThrow({ where: { id: ctx.processId }, select: { status: true } })).status,
    sales: (await tx.auctionAttempt.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId } })).map((row) => [row.outcome, row.sold_amount?.toFixed(2), row.recorded_by]),
    entries: (await tx.auctionReturnEntry.findMany({ where: { tenant_id: ctx.tenantId }, orderBy: { created_at: "asc" } })).map((row) => [row.status, row.created_by, row.reviewed_by]),
  }));

  test("D8 DB: mudança de data recusa 409 e não altera data, versão, histórico nem lote", async () => {
    const ctx = await seed({ auctionEligibleDay: 200, auctionOn: new Date(Date.now() + 220 * DAY) });
    const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const repo = new RlsPrismaAuctionEventRepository(client);
    const before = (await repo.get(ctx.tenantId, ctx.eventId))!;
    const history = await repo.changes(ctx.tenantId, ctx.eventId);
    const lots = await repo.listLots(ctx.tenantId, ctx.eventId, 0, 100);
    // Perfil maior que o piso federal, ainda não alcançado na nova data.
    await assert.rejects(repo.update(ctx.tenantId, ctx.eventId, ctx.ana, before.version, { ...before, auctionOn: new Date(Date.now() + DAY) }, "Correção de teste"),
      (error: unknown) => { assert.equal((error as { statusCode: number }).statusCode, 409); assert.equal((error as { reason: string }).reason, "auction_date_not_eligible"); return true; });
    assert.deepEqual(await repo.get(ctx.tenantId, ctx.eventId), before);
    assert.deepEqual(await repo.changes(ctx.tenantId, ctx.eventId), history);
    assert.deepEqual(await repo.listLots(ctx.tenantId, ctx.eventId, 0, 100), lots);
  });

  test("D8 DB: lançamento e conferência reconferem o prazo, sem gravar venda nem mudar processo", async () => {
    const service = await createDefaultAuctionReturnService();
    const ctx = await seed();
    await withTenantRls(client, ctx.tenantId, (tx) => tx.processNotificationDispatch.updateMany({ where: { process_id: ctx.processId }, data: { returned_at: new Date() } }));
    const initial = await state(ctx);
    assert.equal(await outcome(service.launch(actor(ctx, ctx.ana), ctx.eventId, body(ctx))), "auction_date_not_eligible");
    assert.deepEqual(await state(ctx), initial);
    await withTenantRls(client, ctx.tenantId, (tx) => tx.processNotificationDispatch.updateMany({ where: { process_id: ctx.processId }, data: { returned_at: new Date(Date.now() - 100 * DAY) } }));
    const { entryId } = await service.launch(actor(ctx, ctx.ana), ctx.eventId, body(ctx));
    // Corrigir o AR reconduz ao prazo insuficiente sem alterar o regime imutável.
    await withTenantRls(client, ctx.tenantId, (tx) => tx.processNotificationDispatch.updateMany({ where: { process_id: ctx.processId }, data: { returned_at: new Date() } }));
    const pending = await state(ctx);
    assert.equal(await outcome(service.confirm(actor(ctx, ctx.bia), ctx.eventId, entryId, {})), "auction_date_not_eligible");
    assert.deepEqual(await state(ctx), pending);
  });

  test("D8 DB HTTP: 409 na alteração e na conferência preserva o estado gravado", async () => {
    const ctx = await seed();
    const { createApp } = await import("../src/app.js");
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    await client.tenant.update({ where: { id: ctx.tenantId }, data: { modules: ["dashboard", "patios", "finance"] } });
    const role = await client.role.create({ data: { tenant_id: ctx.tenantId, key: "manager", name: "Gestão sintética", scope: "tenant" } });
    const server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(client), client)).listen(0, "127.0.0.1");
    try {
      for (const key of ["impound:read", "auction:manage", "impound:transition", "auction:record_return", "charging:read", "charging:settle"]) {
        const permission = await client.permission.upsert({ where: { key }, update: {}, create: { key, description: "Permissão de teste" } });
        await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      for (const userId of [ctx.ana, ctx.bia]) await client.userRoleAssignment.create({ data: { tenant_id: ctx.tenantId, user_id: userId, role_id: role.id } });
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
      const port = (server.address() as { port: number }).port;
      const tokens = new Map<string, string>();
      for (const userId of [ctx.ana, ctx.bia]) {
        const user = await client.user.findUniqueOrThrow({ where: { id: userId } });
        tokens.set(userId, await signAccessToken({ user_id: userId, tenant_id: ctx.tenantId, email: user.email!, roles: ["manager"] }));
      }
      const call = async (userId: string, method: string, suffix: string, payload: unknown) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/auction-events/${ctx.eventId}${suffix}`, { method, headers: { authorization: `Bearer ${tokens.get(userId)}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
        return { status: response.status, body: await response.json() as { error?: { reason?: string }; data?: { id?: string }; id?: string } };
      };
      const event = await withTenantRls(client, ctx.tenantId, (tx) => tx.auctionEvent.findUniqueOrThrow({ where: { id: ctx.eventId } }));
      await withTenantRls(client, ctx.tenantId, (tx) => tx.processNotificationDispatch.updateMany({ where: { process_id: ctx.processId }, data: { returned_at: new Date() } }));
      const changed = await call(ctx.ana, "PATCH", "", { expectedVersion: event.version, auction_on: new Date(Date.now() + DAY).toISOString().slice(0, 10), reason: "Correção sintética" });
      assert.equal(changed.status, 409, JSON.stringify(changed.body));
      assert.equal(changed.body.error?.reason, "auction_date_not_eligible");
      assert.deepEqual(await withTenantRls(client, ctx.tenantId, (tx) => tx.auctionEvent.findUniqueOrThrow({ where: { id: ctx.eventId } })), event);
      await withTenantRls(client, ctx.tenantId, (tx) => tx.processNotificationDispatch.updateMany({ where: { process_id: ctx.processId }, data: { returned_at: new Date(Date.now() - 100 * DAY) } }));
      const launched = await call(ctx.ana, "POST", "/return/entries", body(ctx));
      assert.equal(launched.status, 201, JSON.stringify(launched.body));
      const entryId = launched.body.id ?? launched.body.data?.id;
      assert.ok(entryId);
      await withTenantRls(client, ctx.tenantId, (tx) => tx.processNotificationDispatch.updateMany({ where: { process_id: ctx.processId }, data: { returned_at: new Date() } }));
      const pending = await state(ctx);
      const confirmed = await call(ctx.bia, "POST", `/return/entries/${entryId}/confirm`, {});
      assert.equal(confirmed.status, 409, JSON.stringify(confirmed.body));
      assert.equal(confirmed.body.error?.reason, "auction_date_not_eligible");
      assert.deepEqual(await state(ctx), pending);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await client.userRoleAssignment.deleteMany({ where: { role_id: role.id } });
      await client.rolePermission.deleteMany({ where: { role_id: role.id } });
      await client.role.delete({ where: { id: role.id } });
    }
  });

  test("retorno DB: só o lote com envio aceito aparece", async () => {
    const service = await createDefaultAuctionReturnService();
    const sent = await seed();
    const refused = await seed({ sent: false });
    const list = await service.list(actor(sent, sent.bia), sent.eventId, {});
    assert.deepEqual(list.items.map((item) => [item.itemId, item.lotNumber, item.situation, item.roundNumber, item.yardId]), [[sent.itemId, "7", "awaiting", 1, sent.yardId]]);
    assert.equal((await service.list(actor(refused, refused.bia), refused.eventId, {})).total, 0);
    assert.equal(await outcome(service.launch(actor(refused, refused.ana), refused.eventId, body(refused))), "return_item_not_found");
  });

  test("retorno DB: dois cliques no lançamento gravam um só; outra pessoa recebe conflito", async () => {
    const service = await createDefaultAuctionReturnService();
    const ctx = await seed();
    const same = body(ctx);
    const results = await Promise.all([1, 2, 3].map(() => service.launch(actor(ctx, ctx.ana), ctx.eventId, same)));
    assert.equal(new Set(results.map((row) => row.entryId)).size, 1);
    assert.equal(results.filter((row) => row.created).length, 1);
    assert.equal(await outcome(service.launch(actor(ctx, ctx.bia), ctx.eventId, body(ctx))), "return_entry_pending");
    assert.deepEqual(await state(ctx), { process: "LOTTED", sales: [], entries: [["PENDING", ctx.ana, null]] });
  });

  // Barreira: outra transação segura o processo até os dois pedidos passarem da primeira consulta da chave e esperarem a trava.
  async function behindProcessLock<T>(ctx: Ctx, start: (repository: InstanceType<typeof PrismaAuctionReturnRepository>) => Promise<T>): Promise<T> {
    const application = `retorno-${randomUUID()}`;
    const url = new URL(connectionString!);
    url.searchParams.set("application_name", application);
    const racing = createPrismaClient(url.toString());
    try {
      let work: Promise<T> | undefined;
      await client.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM impound_processes WHERE id = ${ctx.processId}::uuid FOR UPDATE`;
        work = start(new PrismaAuctionReturnRepository(racing));
        work.catch(() => undefined);
        let blocked = 0;
        for (let attempt = 0; attempt < 2_000 && blocked < 2; attempt += 1) {
          const [row] = await client.$queryRaw<Array<{ n: number }>>`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND application_name = ${application} AND cardinality(pg_blocking_pids(pid)) > 0`;
          blocked = row!.n;
        }
        assert.equal(blocked, 2, "barreira não atingida");
      }, { timeout: 60_000 });
      return await work!;
    } finally {
      await racing.$disconnect();
    }
  }

  test("retorno DB: dois pedidos presos na mesma trava: o idêntico repete o gravado; o diferente é recusado", async () => {
    const race = async (second: { clientActionId?: string; saleAmount?: string }) => {
      const ctx = await seed();
      const first = {
        tenantId: ctx.tenantId, eventId: ctx.eventId, itemId: ctx.itemId, clientActionId: randomUUID(), saleAmount: "1500.00",
        actorId: ctx.ana, scope: { organizationWide: true } as never,
      };
      const results = await behindProcessLock(ctx, (repository) => Promise.allSettled([repository.launch(first), repository.launch({ ...first, ...second })]));
      assert.equal((await state(ctx)).entries.length, 1);
      return results.map((row) => (row.status === "fulfilled" ? (row.value.created ? "gravou" : "repetiu") : (row.reason as { reason?: string }).reason)).sort();
    };
    assert.deepEqual(await race({}), ["gravou", "repetiu"]);
    assert.deepEqual(await race({ saleAmount: "1600.00" }), ["gravou", "idempotency_conflict"]);
    assert.deepEqual(await race({ clientActionId: randomUUID() }), ["gravou", "return_entry_pending"]);
  });

  test("retorno DB: a conferência simultânea grava uma venda, com a autoria de quem lançou", async () => {
    const service = await createDefaultAuctionReturnService();
    const ctx = await seed();
    const { entryId } = await service.launch(actor(ctx, ctx.ana), ctx.eventId, body(ctx, { winner_name: "Pessoa Sintética", winner_document_type: "CPF", winner_document_number: "52998224725" }));
    assert.equal(await outcome(service.confirm(actor(ctx, ctx.ana), ctx.eventId, entryId, {})), "self_review_forbidden");
    const results = await Promise.all([1, 2].map(() => service.confirm(actor(ctx, ctx.bia), ctx.eventId, entryId, {})));
    assert.deepEqual(results.map((row) => row.created).sort(), [false, true]);
    assert.deepEqual(await state(ctx), { process: "AUCTIONED", sales: [["SOLD", "1500.00", ctx.ana]], entries: [["CONFIRMED", ctx.ana, ctx.bia]] });
    assert.equal((await service.list(actor(ctx, ctx.bia), ctx.eventId, {})).items[0]?.soldAmount, "1500.00");
  });

  test("retorno DB: conferir e devolver ao mesmo tempo, só um vence, e a venda acompanha o vencedor", async () => {
    const service = await createDefaultAuctionReturnService();
    const ctx = await seed();
    const { entryId } = await service.launch(actor(ctx, ctx.ana), ctx.eventId, body(ctx));
    const results = await Promise.all([
      outcome(service.confirm(actor(ctx, ctx.bia), ctx.eventId, entryId, {})),
      outcome(service.sendBack(actor(ctx, ctx.ana), ctx.eventId, entryId, { reason: "Valor errado" })),
    ]);
    assert.deepEqual(results.filter((row) => row !== "ok"), ["return_entry_already_decided"]);
    const now = await state(ctx);
    assert.equal(now.sales.length, results[0] === "ok" ? 1 : 0);
    assert.equal(now.process, results[0] === "ok" ? "AUCTIONED" : "LOTTED");
  });

  test("retorno DB: se a conferência falha dentro da venda, a venda é desfeita", async () => {
    const { AuctionReturnService } = await import("../src/modules/auction/auction-return.service.js");
    const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
    const ctx = await seed();
    const repository = new PrismaAuctionReturnRepository(client);
    repository.confirmInSale = () => async () => { throw new Error("falha provocada na conferência"); };
    const service = new AuctionReturnService(repository, await createDefaultAuctionService(),
      { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } as never, { listYardBranches: async () => [] });
    const { entryId } = await service.launch(actor(ctx, ctx.ana), ctx.eventId, body(ctx));
    assert.equal(await outcome(service.confirm(actor(ctx, ctx.bia), ctx.eventId, entryId, {})), "falha provocada na conferência");
    assert.deepEqual(await state(ctx), { process: "LOTTED", sales: [], entries: [["PENDING", ctx.ana, null]] });
  });

  test("retorno DB: pátio com uma só pessoa habilitada confere sozinha; com outra, a gravação recusa", async () => {
    const service = await createDefaultAuctionReturnService();
    const two = await seed();
    const first = await service.launch(actor(two, two.ana), two.eventId, body(two));
    assert.equal(await outcome(service.confirm(actor(two, two.ana), two.eventId, first.entryId, { sole_reason: "x" })), "self_review_forbidden");
    // Mesmo que a primeira consulta não a visse, a consulta dentro da transação da venda recusa.
    const repository = new PrismaAuctionReturnRepository(client);
    const sale = repository.confirmInSale({ tenantId: two.tenantId, entryId: first.entryId, actorId: two.ana, occurredAt: new Date(), soleReason: "x" });
    await assert.rejects(withTenantRls(client, two.tenantId, (tx) => sale(tx, randomUUID())), { reason: "self_review_forbidden" });
    assert.deepEqual(await state(two), { process: "LOTTED", sales: [], entries: [["PENDING", two.ana, null]] });

    // A outra pessoa só alcança outro pátio: deixa de contar.
    await client.$executeRaw`DELETE FROM user_access_scopes WHERE tenant_id = ${two.tenantId}::uuid AND user_id = ${two.bia}::uuid`;
    assert.equal(await repository.hasOtherReviewer(two.tenantId, two.yardId, two.ana), false);
    assert.equal(await outcome(service.confirm(actor(two, two.ana), two.eventId, first.entryId, {})), "sole_reason_required");
    assert.equal(await outcome(service.confirm(actor(two, two.ana), two.eventId, first.entryId, { sole_reason: "Só eu cuido deste pátio" })), "ok");
    assert.deepEqual(await state(two), { process: "AUCTIONED", sales: [["SOLD", "1500.00", two.ana]], entries: [["CONFIRMED", two.ana, two.ana]] });
    const [row] = await client.$queryRaw<Array<{ sole_reason: string }>>`SELECT sole_reason FROM auction_return_entries WHERE id = ${first.entryId}::uuid`;
    assert.equal(row?.sole_reason, "Só eu cuido deste pátio");
  });

  test("retorno DB: lote marcado como enviado por fora passa ao leiloeiro uma vez só e recebe o valor", async () => {
    const service = await createDefaultAuctionReturnService();
    const ctx = await seed({ planned: true });
    const sender = { ...(actor(ctx, ctx.ana) as object), permissions: ["impound:read", "auction:send_lot"] } as never;
    const request = { sent_on: localDateStr(new Date(), "America/Sao_Paulo"), reason: "Entregue em mãos" };
    const marks = await Promise.all([1, 2].map(() => service.markSentOutside(sender, ctx.eventId, ctx.lotId, request)));
    assert.deepEqual(marks.map((row) => row.created).sort(), [false, true]);
    const counts = await withTenantRls(client, ctx.tenantId, async (tx) => ({
      dispatches: await tx.auctionLotDispatch.count({ where: { tenant_id: ctx.tenantId } }),
      lotted: await tx.custodyEvent.count({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId, type: "AUCTION_LOTTED" } }),
      edicts: await tx.auctionEdict.count({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId, conduct: "AUCTIONEER" } }),
    }));
    assert.deepEqual(counts, { dispatches: 0, lotted: 1, edicts: 1 });
    const list = await service.list(actor(ctx, ctx.bia), ctx.eventId, {});
    assert.deepEqual(list.items.map((item) => [item.itemId, item.situation, item.outside]), [[ctx.lotId, "awaiting", true]]);
    const launched = await service.launch(actor(ctx, ctx.ana), ctx.eventId, body(ctx));
    assert.equal(await outcome(service.confirm(actor(ctx, ctx.bia), ctx.eventId, launched.entryId, {})), "ok");
  });

  test("retorno DB: marcar o envio por fora termina mesmo quando a passagem leva mais de 5 segundos", async (t) => {
    const service = await createDefaultAuctionReturnService();
    const ctx = await seed({ planned: true });
    const original = PrismaAuctionRepository.prototype.handOverToAuctioneerAtomic;
    t.mock.method(PrismaAuctionRepository.prototype, "handOverToAuctioneerAtomic",
      async function (this: InstanceType<typeof PrismaAuctionRepository>, input: Parameters<typeof original>[0]) {
        await new Promise((resolve) => setTimeout(resolve, 5_500));
        return original.call(this, input);
      });
    const sender = { ...(actor(ctx, ctx.ana) as object), permissions: ["impound:read", "auction:send_lot"] } as never;
    const request = { sent_on: localDateStr(new Date(), "America/Sao_Paulo"), reason: "Entregue em mãos" };
    assert.equal((await service.markSentOutside(sender, ctx.eventId, ctx.lotId, request)).created, true);
    assert.equal((await client.impoundProcess.findUniqueOrThrow({ where: { id: ctx.processId } })).status, "LOTTED");
  });

  test("retorno DB: organização e pátio alheios não leem nem gravam, nem por baixo do serviço", async () => {
    const role = await createEphemeralRole(client, connectionString);
    try {
      const [posture] = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
      const service = await createDefaultAuctionReturnService();
      const [mine, other] = [await seed(), await seed()];
      const { entryId } = await service.launch(actor(mine, mine.ana), mine.eventId, body(mine));
      assert.equal(await outcome(service.confirm(actor(other, other.bia), mine.eventId, entryId, {})), "event_not_found");
      const repository = new PrismaAuctionReturnRepository(role.client);
      assert.ok(await repository.findEntry(mine.tenantId, mine.eventId, entryId));
      assert.equal(await repository.findEntry(other.tenantId, mine.eventId, entryId), undefined);
      assert.deepEqual(await repository.listItems(other.tenantId, mine.eventId), []);
      const seen = await withTenantRls(role.client, other.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT id FROM auction_return_entries`);
      assert.deepEqual(seen, []);
      await assert.rejects(withTenantRls(role.client, other.tenantId, (tx) => tx.$executeRaw`
        INSERT INTO auction_return_entries (tenant_id, event_id, dispatch_item_id, lot_id, process_id, round_number, client_action_id, sale_amount, created_by)
        VALUES (${mine.tenantId}::uuid, ${mine.eventId}::uuid, ${mine.itemId}::uuid, ${mine.lotId}::uuid, ${mine.processId}::uuid, 1, ${randomUUID()}::uuid, 100, ${mine.ana}::uuid)`), /row-level security/);

      await client.$executeRaw`DELETE FROM user_access_scopes WHERE tenant_id = ${mine.tenantId}::uuid AND user_id = ${mine.bia}::uuid`;
      const strangerYard = await client.yard.create({ data: { tenant_id: mine.tenantId, branch_id: await insertFilialSql(client, mine.tenantId), name: "Outro pátio", address: "Rua Y, 2" } });
      await client.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
        VALUES (${mine.tenantId}::uuid, ${mine.bia}::uuid, 'YARD', ${strangerYard.id}::uuid, ${mine.ana}::uuid, ${mine.ana}::uuid)`;
      assert.match(await outcome(service.confirm(actor(mine, mine.bia), mine.eventId, entryId, {})), /^(event|return_entry)_not_found$/);
      assert.deepEqual((await state(mine)).sales, []);
    } finally {
      await role.drop();
    }
  });
}
