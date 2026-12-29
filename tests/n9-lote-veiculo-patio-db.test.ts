import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { createAuctionLotDispatchPrepareJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";

const notFound = { statusCode: 404, reason: "lot_dispatch_not_found" };

test("envio verifica o pacote inteiro e uma falha definitiva permite outro preparo com histórico", async (t) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL deve apontar para o banco descartável de testes");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const tag = randomUUID();
  const tenant = await client.tenant.create({ data: { name: "Leilão N9", slug: tag } });
  const foreign = randomUUID();
  const tenantId = tenant.id;
  t.after(async () => {
    try {
      await withTenantRls(client, tenantId, async (tx) => {
        const where = { tenant_id: tenantId };
        await tx.auctionLotDispatchOutbox.deleteMany({ where });
        await tx.auctionLotDispatchToken.deleteMany({ where });
        await tx.auctionLotDispatchAttempt.deleteMany({ where });
        await tx.auctionLotDispatchItem.deleteMany({ where });
        await tx.auctionLotDispatch.deleteMany({ where });
        await tx.auctionLot.deleteMany({ where });
        await tx.auctionEvent.deleteMany({ where });
        await tx.officialAuctioneer.deleteMany({ where });
        await tx.impoundProcess.deleteMany({ where });
        await tx.jurisdictionProfile.deleteMany({ where });
        await tx.yard.deleteMany({ where });
        await tx.user.deleteMany({ where });
        await tx.branch.deleteMany({ where });
      });
      await client.tenant.deleteMany({ where: { id: { in: [tenantId, foreign] } } });
    } finally {
      await client.$disconnect();
    }
  });
  await client.tenant.create({ data: { id: foreign, name: "Outra organização", slug: foreign } });

  const fixture = await withTenantRls(client, tenantId, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "N9" } });
    const user = await tx.user.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Operador", email: tag + "@example.test", status: "active" },
    });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "A", address: "Rua A" } });
    const outsideYard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "B", address: "Rua B" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const makeEvent = () => tx.auctionEvent.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Leilão", auction_on: new Date(), status: "DRAFT",
        created_by: user.id, updated_by: user.id, client_action_id: randomUUID() },
    });
    const event = await makeEvent();
    const legacyEvent = await makeEvent();
    const auctioneer = await tx.officialAuctioneer.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Leiloeiro", email: "auctioneer@example.test", created_by: user.id, updated_by: user.id },
    });
    const makeProcess = (yardId: string | null) => tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified,
        unidentified_reason, status, entered_at, custody_seq_head)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yardId}::uuid, 'Autoridade', true, 'Teste', 'ACTIVE_CUSTODY', now(), 0)
      RETURNING id::text
    `;
    const processIds: string[] = [];
    for (const [index, yardId] of [yard.id, outsideYard.id].entries()) {
      const [process] = await makeProcess(yardId);
      const [legacyProcess] = await makeProcess(index === 0 ? yard.id : null);
      await tx.auctionLot.create({
        data: { tenant_id: tenantId, event_id: legacyEvent.id, process_id: legacyProcess.id, status: "PLANNED",
          lot_number: String(index + 1), created_by: user.id, updated_by: user.id },
      });
      await tx.auctionLot.create({
        data: { tenant_id: tenantId, event_id: event.id, process_id: process.id, status: "PLANNED",
          lot_number: String(index + 1), created_by: user.id, updated_by: user.id },
      });
      processIds.push(process.id);
    }
    return { userId: user.id, legacyEventId: legacyEvent.id, eventId: event.id, auctioneerId: auctioneer.id, yard, outsideYard, secondProcessId: processIds[1]! };
  });
  const actor = { tenantId, userId: fixture.userId };
  const repository = new PrismaAuctionLotDispatchRepository(client);
  const scopes = new RlsUserAccessScopeRepository(client);
  const service = new AuctionLotDispatchService(repository, scopes, { providerAvailable: true }, new RlsYardBranchReader(client));
  const create = () => service.create(actor, fixture.eventId, { auctioneer_id: fixture.auctioneerId });
  const list = () => service.list(actor, fixture.eventId);
  const move = (yardId: string | null) => withTenantRls(client, tenantId, (tx) => tx.impoundProcess.updateMany({
    where: { tenant_id: tenantId, id: fixture.secondProcessId }, data: { yard_id: yardId },
  }));

  await assert.rejects(create, notFound);
  assert.deepEqual(await list(), []);

  await move(fixture.yard.id);
  const first = await create();
  await move(fixture.outsideYard.id);
  assert.deepEqual(await list(), []);
  await assert.rejects(service.send(actor, fixture.eventId, first.id, {}, true), notFound);
  assert.equal(await repository.findDispatch(foreign, fixture.eventId, first.id), undefined);
  await assert.rejects(service.send({ ...actor, tenantId: foreign }, fixture.eventId, first.id, {}, true), notFound);
  const companyService = new AuctionLotDispatchService(repository, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const [visible] = await companyService.list(actor, fixture.eventId);
  assert.equal(visible?.itemCount, 2);
  assert.ok(visible && !Object.hasOwn(visible, "vehicleYardIds"));

  let writes = 0;
  let bytes = 0;
  const store = {
    retention: "permanent" as const,
    put: async (artifact: { bytes: number }) => { writes++; bytes = artifact.bytes; return { ref: "verified.zip" }; },
    head: async () => ({ bytes }),
    open: async () => Readable.from([]),
    assertPermanentRetention: async () => undefined,
  };
  const prepare = createAuctionLotDispatchPrepareJobHandler({ client, store });
  const job = (dispatchId: string, attempts: number) => {
    const now = new Date().toISOString();
    return {
      id: randomUUID(), name: "auction.lot-dispatch.prepare" as const, payload: { dispatch_id: dispatchId },
      status: "processing" as const, attempts, maxAttempts: 2, backoffMs: 0,
      tenantId, correlationId: randomUUID(), runAfter: now, createdAt: now, updatedAt: now,
    };
  };
  await prepare({ dispatch_id: first.id }, job(first.id, 0));
  assert.equal(writes, 0);
  await move(fixture.yard.id);
  assert.equal((await list()).find((item) => item.id === first.id)?.prepareError, "lot_prepare_scope_changed");

  const second = await create();
  const failing = createAuctionLotDispatchPrepareJobHandler({
    client, store: { ...store, put: async () => { throw new Error("store_failed"); } },
  });
  await assert.rejects(failing({ dispatch_id: second.id }, job(second.id, 0)), /store_failed/);
  assert.equal((await list()).find((item) => item.id === second.id)?.status, "PREPARING");
  await assert.rejects(failing({ dispatch_id: second.id }, job(second.id, 1)), /store_failed/);
  assert.equal((await list()).find((item) => item.id === second.id)?.status, "FAILED");
  assert.equal((await list()).find((item) => item.id === second.id)?.prepareError, "lot_prepare_artifact_failed");

  const third = await create();
  await prepare({ dispatch_id: third.id }, job(third.id, 0));
  const history = await list();
  assert.equal(writes, 1);
  assert.equal(history.find((item) => item.id === third.id)?.status, "READY");
  assert.equal(history.find((item) => item.id === first.id)?.status, "FAILED");
  assert.equal(history.find((item) => item.id === second.id)?.status, "FAILED");
  assert.equal(history.length, 3);

  const anotherAuctioneer = () => withTenantRls(client, tenantId, (tx) => tx.officialAuctioneer.create({
    data: { tenant_id: tenantId, branch_id: fixture.yard.branch_id, name: "Outro leiloeiro", email: "other@example.test",
      created_by: actor.userId, updated_by: actor.userId },
  }));
  await move(null);
  await t.test("direção cria, lista, acessa o detalhe e reenvia pacote legado sem pátio", async () => {
    const { id: auctioneerId } = await anotherAuctioneer();
    const body = { auctioneer_id: auctioneerId };
    const director = new AuctionLotDispatchService(repository, {
      listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
    }, { providerAvailable: true });
    await assert.rejects(service.create(actor, fixture.legacyEventId, body), notFound);
    const legacy = await director.create(actor, fixture.legacyEventId, body);
    const listed = await director.list(actor, fixture.legacyEventId);
    assert.equal(listed.find((item) => item.id === legacy.id)?.itemCount, 2);
    await assert.rejects(service.send(actor, fixture.legacyEventId, legacy.id), notFound);
    await assert.rejects(director.send(actor, fixture.legacyEventId, legacy.id), {
      statusCode: 409, reason: "lot_dispatch_not_ready",
    });
    await withTenantRls(client, tenantId, (tx) => tx.auctionLotDispatch.updateMany({
      where: { tenant_id: tenantId, id: legacy.id }, data: { status: "SENT", artifact_ref: "legacy.zip" },
    }));
    assert.equal((await director.send(actor, fixture.legacyEventId, legacy.id, {}, true)).attemptNo, 1);
  });

  await t.test("listagem mista retorna apenas o envio acessível com sua contagem completa", async () => {
    await withTenantRls(client, tenantId, (tx) => tx.auctionLotDispatch.updateMany({
      where: { tenant_id: tenantId, id: third.id, status: "READY" }, data: { status: "FAILED" },
    }));
    await withTenantRls(client, tenantId, (tx) => tx.auctionLot.updateMany({
      where: { tenant_id: tenantId, event_id: fixture.eventId, process_id: fixture.secondProcessId },
      data: { withdrawn_at: new Date() },
    }));
    const { id: auctioneerId } = await anotherAuctioneer();
    const visible = await service.create(actor, fixture.eventId, { auctioneer_id: auctioneerId });
    for (const inaccessibleYard of [null, fixture.outsideYard.id]) {
      await move(inaccessibleYard);
      const rows = await list();
      assert.deepEqual(rows.map(({ id, itemCount }) => ({ id, itemCount })), [{ id: visible.id, itemCount: 1 }]);
    }
  });
});
