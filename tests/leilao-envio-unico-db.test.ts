import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";

const conflict = { statusCode: 409, reason: "lot_dispatch_already_exists" };

test("envio: um por leilao e reenvio sem quem saiu", async () => {
  await withAuctionPackageFixture(async ({ client, org, eventId, repository, addLot, addAuctioneer }) => {
    const actor = { tenantId: org.tenantId, userId: org.userId };
    const service = new AuctionLotDispatchService(repository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, { providerAvailable: true });
    const auctioneers = [await addAuctioneer(), await addAuctioneer()];
    const create = (auctioneerId: string) => service.create(actor, eventId, { auctioneer_id: auctioneerId });
    // O mesmo alcance que o serviço resolve para este ator: a empresa inteira.
    const scope = scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]);
    const dispatches = () => repository.listDispatches(org.tenantId, eventId, scope);

    const inactive = await addLot("009");
    await client.auctionLot.update({ where: { id: inactive.id }, data: { status: "CANCELLED" } });
    await assert.rejects(() => create(auctioneers[0]), { statusCode: 409, reason: "lot_without_vehicles" });
    assert.deepEqual(await dispatches(), []);
    await addLot(null);

    const clicks = await Promise.allSettled(auctioneers.map(create));
    const accepted = clicks.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    const rejected = clicks.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    assert.equal(accepted.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].statusCode, conflict.statusCode);
    assert.equal(rejected[0].reason, conflict.reason);
    const [first] = await dispatches();
    assert.equal(first.id, accepted[0].id);
    assert.equal(first.itemCount, 1);
    assert.equal(await client.auctionLotDispatchOutbox.count({ where: { tenant_id: org.tenantId } }), 1);

    await client.auctionLotDispatch.update({ where: { id: first.id }, data: { status: "FAILED", artifact_ref: "first.zip" } });
    const replacement = await create(first.auctioneerId);
    await assert.rejects(() => service.send(actor, eventId, first.id, {}, true), conflict);
    assert.deepEqual(new Map((await dispatches()).map(({ id, status }) => [id, status])), new Map([
      [first.id, "FAILED"], [replacement.id, "PREPARING"],
    ]));
    assert.equal(await client.auctionLotDispatchAttempt.count({ where: { tenant_id: org.tenantId } }), 0);
    assert.equal(await client.auctionLotDispatchToken.count({ where: { tenant_id: org.tenantId } }), 0);
    assert.equal(await client.auctionLotDispatchOutbox.count({ where: { tenant_id: org.tenantId } }), 2);
  });
});

test("envio: o índice parcial tem o nome e o predicado previstos", async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='auction_lot_dispatches' AND indexname=$1",
      ["auction_lot_dispatches_active_event_key"],
    );
    assert.deepEqual(rows, [{
      indexdef: "CREATE UNIQUE INDEX auction_lot_dispatches_active_event_key ON public.auction_lot_dispatches USING btree (tenant_id, event_id) WHERE (status <> 'FAILED'::text)",
    }]);
  } finally {
    await client.end();
  }
});

test("envio: a migração conta repetidos e pode subir novamente após a volta", async () => {
  const sql = await readFile(new URL("../prisma/migrations/20270102110000_lot_send_unique/migration.sql", import.meta.url), "utf8");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("CREATE TEMP TABLE auction_lot_dispatches (tenant_id uuid, event_id uuid, status text NOT NULL)");
    const tenant = randomUUID();
    const event = randomUUID();
    await client.query("INSERT INTO pg_temp.auction_lot_dispatches VALUES ($1,$2,'PREPARING'),($1,$2,'SENT'),($1,$2,'FAILED')", [tenant, event]);
    await assert.rejects(() => client.query(sql), /1 leilão\(ões\) com mais de um envio ativo/);
    await client.query("ROLLBACK");
    await client.query("UPDATE pg_temp.auction_lot_dispatches SET status='FAILED' WHERE status='SENT'");
    await client.query(sql);
    await assert.rejects(() => client.query("INSERT INTO pg_temp.auction_lot_dispatches VALUES ($1,$2,'READY')", [tenant, event]), { code: "23505" });
    const reverse = /^-- Volta: (DROP INDEX .+;)$/m.exec(sql)?.[1];
    assert.ok(reverse, "A migração documenta a volta");
    await client.query(reverse);
    await client.query(sql);
    await assert.rejects(() => client.query("INSERT INTO pg_temp.auction_lot_dispatches VALUES ($1,$2,'READY')", [tenant, event]), { code: "23505" });
  } finally {
    await client.end();
  }
});

test("T-E09/reenvio: pacote desatualizado preserva tentativas, links e fila", async () => {
  await withAuctionPackageFixture(async ({ client, org, eventId, repository, addLot, addAuctioneer }) => {
    const actor = { tenantId: org.tenantId, userId: org.userId };
    const service = new AuctionLotDispatchService(repository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, { providerAvailable: true });
    await addLot("001");
    const withdrawn = await addLot("002");
    const dispatch = await service.create(actor, eventId, { auctioneer_id: await addAuctioneer() });
    const where = { tenant_id: org.tenantId, dispatch_id: dispatch.id };
    const markSent = async (attemptId: string) => {
      await client.auctionLotDispatchAttempt.update({ where: { id: attemptId }, data: { status: "SENT" } });
      await client.auctionLotDispatch.update({ where: { id: dispatch.id }, data: { status: "SENT" } });
    };
    const snapshot = async () => ({
      dispatch: await client.auctionLotDispatch.findUniqueOrThrow({ where: { id: dispatch.id } }),
      attempts: await client.auctionLotDispatchAttempt.findMany({ where, orderBy: { attempt_no: "asc" } }),
      links: await client.auctionLotDispatchToken.findMany({ where, orderBy: { id: "asc" } }),
      outbox: await client.auctionLotDispatchOutbox.findMany({ where, orderBy: { id: "asc" } }),
    });

    await client.auctionLotDispatch.update({
      where: { id: dispatch.id },
      data: { status: "READY", artifact_ref: "original.zip" },
    });
    const first = await service.send(actor, eventId, dispatch.id);
    await markSent(first.attemptId);
    const originalOutboxCount = await client.auctionLotDispatchOutbox.count({ where });
    const resend = () => service.send(actor, eventId, dispatch.id, {}, true);
    const current = await resend();
    assert.equal(current.attemptNo, 2);
    await markSent(current.attemptId);

    await client.auctionLot.update({
      where: { id: withdrawn.id },
      data: { withdrawn_at: new Date(), withdrawn_by: org.userId, withdraw_reason: "Retirado" },
    });
    const before = await snapshot();
    assert.deepEqual(before.attempts.map(({ id }) => id), [first.attemptId, current.attemptId]);
    assert.equal(before.links.filter(({ revoked_at }) => revoked_at === null).length, 2);
    assert.equal(before.outbox.length, originalOutboxCount + 1);
    assert.equal(before.dispatch.artifact_ref, "original.zip");
    await assert.rejects(resend, {
      statusCode: 409, code: "LOT_DISPATCH_PACKAGE_OUTDATED", reason: "lot_dispatch_package_outdated",
      message: "Prepare um novo pacote com os veículos que restaram antes de reenviar.",
    });
    assert.deepEqual(await snapshot(), before);
  });
});
