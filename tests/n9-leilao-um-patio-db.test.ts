import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";
process.env.JWT_SECRET ??= "n9-leilao-um-patio-fixture-only";

test("T-N9-DB: sessao persistida recorta eventos, aptos, lotes e totais", async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL obrigatoria");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const client = createPrismaClient(databaseUrl);
  (globalThis as { prisma?: typeof client }).prisma = client;
  const { withTenantRls } = await import("../src/database/rls.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { createApp } = await import("../src/app.js");
  const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const { AuctionEventService } = await import("../src/modules/auction/auction.service.js");

  const permissionIds = (await Promise.all(["auction:manage", "impound:read", "impound:transition", "charging:project", "screen:patios.auctions"]
    .map((key) => ensurePermission(client, key)))).map(({ id }) => id);
  const ids: string[] = [];
  t.after(async () => {
    try {
      for (const tenantId of ids) {
        await withTenantRls(client, tenantId, async (tx) => {
          await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLot.deleteMany({ where: { tenant_id: tenantId } });
          // A criação HTTP escreveu trilha append-only. O modo replica vale só para excluir essa trilha do fixture.
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          await tx.auctionEventChange.deleteMany({ where: { tenant_id: tenantId } });
          await tx.custodyEvent.deleteMany({ where: { tenant_id: tenantId } });
          await tx.$executeRaw`SET LOCAL session_replication_role = 'origin'`;
          await tx.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
          await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
          await tx.impoundDailySuspension.deleteMany({ where: { tenant_id: tenantId } });
          // A varredura de avisos de um teste vizinho, no mesmo banco, pode ter criado aviso para estes processos.
          await tx.processNotificationDispatch.deleteMany({ where: { tenant_id: tenantId } });
          await tx.processNotification.deleteMany({ where: { tenant_id: tenantId } });
          await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
          await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
          await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
          await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
          await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
          await tx.role.deleteMany({ where: { tenant_id: tenantId } });
          await tx.user.deleteMany({ where: { tenant_id: tenantId } });
          await tx.tenant.delete({ where: { id: tenantId } });
        });
      }
    } finally {
      await client.$disconnect();
    }
  });

  const makeTenant = async () => {
    const tenant = await client.tenant.create({
      data: { name: "Leilao de teste", slug: `leilao-n9-${randomUUID()}`, modules: ["patios"] },
    });
    ids.push(tenant.id);
    return tenant.id;
  };
  const tenantId = await makeTenant();
  const foreignTenantId = await makeTenant();
  const seedActor = async (tenantId: string, yards: string[] | null, roleKey = "tenant_admin") => withTenantRls(client, tenantId, async (tx) => {
    const email = `${randomUUID()}@test.invalid`;
    const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Operador", email, status: "active" } });
    let role = await tx.role.findFirst({ where: { tenant_id: tenantId, key: roleKey } });
    if (!role) {
      role = await tx.role.create({ data: { tenant_id: tenantId, key: roleKey, name: roleKey, scope: "TENANT" } });
      if (roleKey !== "operator") {
        await tx.rolePermission.createMany({ data: permissionIds.map((id) => ({ role_id: role.id, permission_id: id })) });
      }
    }
    await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    const base = { tenant_id: tenantId, user_id: user.id, created_by: user.id, updated_by: user.id };
    if (yards !== null) await tx.userAccessScope.createMany({ data: yards.length
      ? yards.map((yard_id) => ({ ...base, scope_type: "YARD", yard_id }))
      : [{ ...base, scope_type: "ORGANIZATION" }] });
    return { userId: user.id, email, roleKey };
  });
  const whole = await seedActor(tenantId, []);
  const adminWithoutGrant = await seedActor(tenantId, null);
  const foreign = await seedActor(foreignTenantId, []);
  const seed = await withTenantRls(client, tenantId, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial A", code: "A" } });
    const other = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial B", code: "B" } });
    const yard = (branch_id: string, name: string) => tx.yard.create({ data: { tenant_id: tenantId, branch_id, name, address: name } });
    const a = await yard(branch.id, "Patio A");
    const b = await yard(branch.id, "Patio B");
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const enteredAt = new Date(Date.now() - 100 * 86_400_000);
    const process = (yard_id: string | null) => tx.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id, branch_id: branch.id, profile_id: profile.id, origin_authority: "Autoridade",
      status: "ACTIVE_CUSTODY", entered_at: enteredAt, vehicle_unidentified: true, unidentified_reason: "Sem placa",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const auctionOn = new Date(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
    const event = (branch_id: string | null) => tx.auctionEvent.create({ data: {
      tenant_id: tenantId, branch_id, name: "Leilao", classification: "CONSERVED", auction_on: auctionOn,
      client_action_id: randomUUID(), created_by: whole.userId, updated_by: whole.userId,
    } });
    return {
      a, b, enteredAt, profile, branch, own: await process(a.id), other: await process(b.id),
      noYard: await process(null), moved: await process(a.id), staying: await process(a.id),
      adminProcess: await process(null), branchProcess: await process(b.id),
      global: await event(null), local: await event(branch.id), hidden: await event(other.id),
    };
  });
  const one = await seedActor(tenantId, [seed.a.id], "legacy_yard_supervisor");
  const two = await seedActor(tenantId, [seed.a.id, seed.b.id], "legacy_yard_supervisor");
  const noPermission = await seedActor(tenantId, [seed.a.id], "operator");

  const repository = new RlsPrismaAuctionEventRepository(client);
  // O servico de inclusao usa a aprovacao ja calculada da custodia. Prisma, travas e gravacao sao reais.
  const candidates = [seed.own, seed.other, seed.noYard, seed.moved, seed.staying, seed.adminProcess, seed.branchProcess].map((process) => ({
    processId: process.id, yardId: process.yard_id, branchId: seed.branch.id, authorityId: seed.profile.id,
    enteredAt: seed.enteredAt, ownerArAt: seed.enteredAt, auctionEligibleDay: 60, plate: null, vehicleLabel: null,
    timezone: seed.a.timezone, restrictionAlerts: [], notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
  }));
  const scopes = new RlsUserAccessScopeRepository(client);
  const yards = new RlsYardBranchReader(client);
  const balance = async (_tenant: string, _process: string, asOf: string) =>
    ({ projectionBalance: "20.00", asOf, asOfSource: "requested" });
  const service = new AuctionEventService(repository, scopes, async () => candidates, balance, yards);
  const actor = (who: typeof one) => ({ tenantId, userId: who.userId, roles: [], permissions: ["charging:project"] });
  await service.addLot(actor(whole), seed.global.id, { classification: "CONSERVED", process_id: seed.other.id });
  const added = await service.addLots(actor(one), seed.global.id, { classification: "CONSERVED", process_ids: [seed.own.id] });
  assert.equal(added.created_count, 1);

  const app = createApp(await createCoreSaasService());
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const { port } = server.address() as AddressInfo;
    const requester = async (who: typeof one, tenant = tenantId) => {
      const token = await signAccessToken({ user_id: who.userId, tenant_id: tenant, email: who.email, roles: [who.roleKey] });
      return async (path: string, method = "GET", body?: object) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/auction-events${path}`, {
          method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      };
    };
    const getOne = await requester(one);
    const getTwo = await requester(two);
    const getWhole = await requester(whole);
    const getForeign = await requester(foreign, foreignTenantId);
    const denied = await requester(noPermission);
    const global = `/${seed.global.id}`;
    const local = `/${seed.local.id}`;
    const missing = `/${randomUUID()}`;
    const list = await getOne("?limit=1");
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.total, 2);
    const all = await getOne("");
    assert.equal(all.body.items.find((event: { id: string }) => event.id === seed.global.id).lot_count, 1);
    assert.equal((await getWhole("")).body.total, 3);
    assert.equal((await getOne(local)).status, 200);
    assert.equal((await getOne(global)).status, 200);
    assert.deepEqual(await getOne(`/${seed.hidden.id}`), await getOne(missing));
    assert.deepEqual(await getForeign(global), await getForeign(missing));
    assert.equal((await getForeign("")).body.total, 0);

    const first = await getOne(`${global}/lots?limit=1`);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.total, 1);
    assert.deepEqual(first.body.items.map((row: { process_id: string }) => row.process_id), [seed.own.id]);
    assert.deepEqual((await getOne(`${global}/lots?limit=1&page=2`)).body, { items: [], total: 1 });
    for (const request of [getTwo, getWhole]) assert.equal((await request(`${global}/lots`)).body.total, 2);
    assert.equal((await getOne("/summary")).body.lots_upcoming, 1);

    const eligible = (id: string) => `${global}/eligible?process_id=${id}`;
    const ownEligible = await getOne(eligible(seed.own.id));
    assert.equal(ownEligible.status, 200, JSON.stringify(ownEligible.body));
    assert.equal(ownEligible.body.total, 1);
    assert.equal((await getOne(eligible(seed.other.id))).body.total, 0);
    assert.equal((await getTwo(eligible(seed.other.id))).body.total, 1);
    const post = (process_ids: string[]) => getOne(`${global}/lots`, "POST", { process_ids, classification: "CONSERVED" });
    const rejected = await post([seed.own.id, randomUUID()]);
    assert.equal(rejected.status, 404);
    for (const id of [seed.other.id, seed.noYard.id]) assert.deepEqual(await post([seed.own.id, id]), rejected);
    assert.equal((await post([seed.own.id])).status, 200);
    assert.equal((await denied(`${global}/lots`, "POST", { process_ids: [seed.own.id] })).status, 403);
    assert.equal((await getOne("", "POST", {})).status, 403);
    assert.equal((await getOne(local, "PATCH", { expectedVersion: 1, name: "Alterado" })).status, 403);
    assert.equal((await getOne(`${local}/cancel`, "POST", { expectedVersion: 1, reason: "Teste" })).status, 403);

    const allLots = await repository.listLots(tenantId, seed.global.id, 0, 10);
    const anotherLot = allLots.items.find(({ lot }) => lot.processId === seed.other.id)?.lot;
    assert.ok(anotherLot);
    const withdraw = (id: string) => getOne(`${global}/lots/${id}/withdraw`, "POST", { reason: "Teste" });
    const absentLot = await withdraw(randomUUID());
    assert.equal(absentLot.status, 404, JSON.stringify(absentLot.body));
    assert.deepEqual(await withdraw(anotherLot.id), absentLot);
    assert.equal((await withdraw(added.items[0].lot.id)).status, 200);
    assert.equal(Boolean((await repository.listLots(tenantId, seed.global.id, 0, 10)).items.find(({ lot }) => lot.id === anotherLot.id)?.lot.withdrawnAt), false);

    await t.test("T-N9-retirada: sem pátio exige direção e dois pátios permitem retirar o segundo", async () => {
      const legacy = await service.addLot(actor(whole), seed.global.id, { classification: "CONSERVED", process_id: seed.noYard.id });
      const path = `${global}/lots/${legacy.lot.id}/withdraw`;
      const body = { reason: "Teste" };
      assert.deepEqual(await withdraw(legacy.lot.id), absentLot);
      const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
      const atomic = new RlsPrismaAuctionRepository(client);
      const input = {
        tenantId, eventId: seed.global.id, lotId: legacy.lot.id, processId: seed.noYard.id,
        expectedProcessStatus: "ACTIVE_CUSTODY" as const, actorId: one.userId, occurredAt: new Date(), reason: "Teste",
      };
      await assert.rejects(atomic.withdrawLotAtomic(input), { statusCode: 404, reason: "lot_not_found" });
      assert.equal((await getWhole(path, "POST", body)).status, 200);
      assert.equal((await getTwo(`${global}/lots/${anotherLot.id}/withdraw`, "POST", body)).status, 200);
    });

    await t.test("T-N9-matriz: filial inteira e administrador sem recorte incluem e retiram", async () => {
      const byBranch = await seedActor(tenantId, null, "legacy_yard_supervisor");
      await withTenantRls(client, tenantId, (tx) => tx.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: byBranch.userId, scope_type: "BRANCH", branch_id: seed.branch.id,
          created_by: whole.userId, updated_by: whole.userId },
      }));
      for (const [who, process] of [[adminWithoutGrant, seed.adminProcess], [byBranch, seed.branchProcess]] as const) {
        const request = await requester(who);
        const created = await service.addLots(actor(who), seed.global.id, { classification: "CONSERVED", process_ids: [process.id] });
        assert.equal(created.created_count, 1);
        const result = await request(`${global}/lots/${created.items[0].lot.id}/withdraw`, "POST", { reason: "Teste" });
        assert.equal(result.status, 200, JSON.stringify(result.body));
      }
    });

    await t.test("T-N9-DB-admin-sem-concessao: administrador lista, abre e cria evento", async () => {
      const request = await requester(adminWithoutGrant);
      const list = await request("");
      const detail = await request(local);
      const created = await request("", "POST", {
        branch_id: seed.branch.id, name: "Novo leilão", edict_on: "2026-01-01",
        auction_on: seed.local.auction_on.toISOString().slice(0, 10), client_action_id: randomUUID(),
      });
      assert.deepEqual(
        [list.status, list.body.total, detail.status, created.status],
        [200, 3, 200, 201],
        JSON.stringify([list.body, detail.body.error, created.body.error]),
      );
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  // A transferencia conclui depois da leitura de aptidao e antes da gravacao do lote.
  // O usuario ainda alcanca o destino: a recusa prova que o patio mudou, mesmo com ambos concedidos.
  let transferCompleted = false;
  const transferring = new AuctionEventService(repository, scopes, async () => candidates, async (tenant, process, asOf) => {
    if (process === seed.moved.id) {
      await withTenantRls(client, tenant, (tx) => tx.impoundProcess.updateMany({
        where: { tenant_id: tenant, id: seed.moved.id }, data: { yard_id: seed.b.id },
      }));
      transferCompleted = true;
    }
    return balance(tenant, process, asOf);
  }, yards);
  await assert.rejects(transferring.addLots(actor(two), seed.local.id, { classification: "CONSERVED", process_ids: [seed.staying.id, seed.moved.id] }),
    { statusCode: 404, reason: "process_not_found" });
  assert.equal(transferCompleted, true);
  assert.equal((await repository.listLots(tenantId, seed.local.id, 0, 10)).total, 0);
  const branchLot = await service.addLot(actor(one), seed.local.id, { classification: "CONSERVED", process_id: seed.staying.id });
  assert.equal(branchLot.created, true);

  await t.test("T-N9-rollback: falha ao marcar o lote conserva a suspensão e a custódia", async () => {
    const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const processId = seed.staying.id;
    const where = { tenant_id: tenantId, process_id: processId };
    await withTenantRls(client, tenantId, async (tx) => {
      await tx.impoundProcess.update({ where: { tenant_id: tenantId, id: processId }, data: { status: "LOTTED" } });
      await tx.impoundDailySuspension.create({ data: { ...where, started_at: new Date(), reason: "AUCTION" } });
    });
    const snapshot = () => withTenantRls(client, tenantId, async (tx) => ({
      process: await tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, id: processId } }),
      lot: await tx.auctionLot.findFirstOrThrow({ where }),
      suspension: await tx.impoundDailySuspension.findFirstOrThrow({ where }),
      events: await tx.custodyEvent.findMany({ where }),
    }));
    const before = await snapshot();
    const failing = client.$extends({ query: { auctionLot: { async update() {
      throw new Error("falha ao marcar lote");
    } } } });
    const repo = new RlsPrismaAuctionRepository(failing as unknown as typeof client);
    await assert.rejects(repo.withdrawLotAtomic({
      tenantId, processId, lotId: branchLot.lot.id, eventId: seed.local.id, actorId: whole.userId,
      expectedProcessStatus: "LOTTED", reclaimExpectedCustodySeq: before.process.custody_seq_head, occurredAt: new Date(), reason: "Teste",
    }), /falha ao marcar lote/);
    assert.deepEqual(await snapshot(), before);
  });
});
