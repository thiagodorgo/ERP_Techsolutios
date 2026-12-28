import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import test from "node:test";

import { withTenantRls } from "../src/database/rls.js";
import type { AuctionLotArtifactStore } from "../src/modules/auction/auction-lot-artifact-store.js";
import {
  AUCTION_LOT_OUTBOX_LEASE_MS,
  createAuctionLotOutboxConsumer,
  PrismaAuctionLotOutboxRepository,
} from "../src/modules/auction/auction-lot-outbox.job.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { FakeAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import {
  createAuctionLotDispatchPrepareJobHandler,
  createAuctionLotDispatchSendJobHandler,
} from "../src/modules/auction/auction-lot-send.job.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("T-P10 · fila: preparo e envio uma vez, com retomada após o efeito persistido", async () => {
  await withAuctionPackageFixture(async ({ client, org, eventId, repository, addAuctioneer, addLot }) => {
    await addLot("001");
    const service = new AuctionLotDispatchService(repository, new RlsUserAccessScopeRepository(client), {
      providerAvailable: true,
      senderDomain: "test.invalid",
    });
    const auctioneerId = await addAuctioneer();
    const dispatch = await service.create(org, eventId, { auctioneer_id: auctioneerId });
    const tenantId = org.tenantId;
    const readOutbox = () => withTenantRls(client, tenantId, (tx) =>
      tx.auctionLotDispatchOutbox.findMany({ where: { tenant_id: tenantId, dispatch_id: dispatch.id } }));
    const readDispatch = () => withTenantRls(client, tenantId, (tx) =>
      tx.auctionLotDispatch.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenantId, id: dispatch.id } } }));
    const [original] = await readOutbox();
    assert.equal(original.event_type, "auction.lot_dispatch.created");
    assert.equal(original.payload, null);
    assert.equal(original.status, "PENDING");
    assert.equal(original.next_attempt_at, null);
    assert.equal(original.attempts, 0);

    // O driver trunca microssegundos ao converter o carimbo do produtor em Date.
    let now = new Date(original.created_at.getTime() + 1);
    let writes = 0;
    let content = Buffer.alloc(0);
    const writing = deferred();
    const release = deferred();
    const store: AuctionLotArtifactStore = {
      retention: "permanent",
      async put(input) {
        writes += 1;
        content = await readFile(input.filePath);
        writing.resolve();
        await release.promise;
        return { ref: `${input.dispatchId}/v${input.version}.zip` };
      },
      async head() { return { bytes: content.length }; },
      async open() { return Readable.from([content]); },
      async assertPermanentRetention() {},
    };
    const prepare = createAuctionLotDispatchPrepareJobHandler({ client, store });
    const mailer = new FakeAuctionLotMailer();
    const outbox = new PrismaAuctionLotOutboxRepository(client);
    let failNextReservation = true;
    let loseProviderResponse = false;
    const send = createAuctionLotDispatchSendJobHandler({
      client,
      store,
      async reserveDelivery(...args) {
        if (failNextReservation) {
          failNextReservation = false;
          throw new Error("falha antes do provedor");
        }
        return outbox.reserveDelivery(...args);
      },
      mailer: {
        async send(message) {
          const receipt = await mailer.send(message);
          if (loseProviderResponse) throw new Error("resposta do provedor perdida");
          return receipt;
        },
      },
    });
    const ports = { now: () => now, prepare };
    const worker = createAuctionLotOutboxConsumer({ ...ports, repository: outbox });
    const interrupted = createAuctionLotOutboxConsumer({
      ...ports,
      repository: new class extends PrismaAuctionLotOutboxRepository {
        override async finish(): Promise<void> { throw new Error("checkpoint interrompido"); }
      }(client),
    });

    await withTenantRls(client, tenantId, async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM auction_lot_dispatch_outboxes
         WHERE tenant_id=${tenantId}::uuid AND id=${original.id}::uuid FOR UPDATE
      `;
      // Com a linha ocupada, a consulta deve retornar sem aguardar a transação que a chamou.
      assert.equal(await outbox.claim(tenantId, now, false), undefined);
    });

    const first = interrupted(tenantId);
    const stopped = assert.rejects(first, /checkpoint interrompido/);
    try {
      await Promise.race([writing.promise, first]);
      assert.equal((await readDispatch()).status, "PREPARING");
      await worker(tenantId);
      assert.equal(writes, 1, "o segundo worker deve respeitar a reserva vigente");
    } finally {
      release.resolve();
      await stopped;
    }
    assert.equal((await readDispatch()).status, "READY");
    const [reserved] = await readOutbox();
    assert.equal(reserved.processed_at, null);
    assert.equal(reserved.next_attempt_at?.getTime(), now.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
    now = new Date(now.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
    await worker(tenantId);
    assert.equal(writes, 1, "o READY persistido confirma o preparo sem gerar outro ZIP");
    const [prepared] = await readOutbox();
    assert.equal(prepared.status, "COMPLETED");
    assert.deepEqual(prepared.processed_at, now);
    assert.equal(prepared.next_attempt_at, null);
    assert.equal(prepared.last_error_code, null);

    const { attemptId } = await service.send(org, eventId, dispatch.id);
    const readSend = async () => (await readOutbox()).find((row) => row.event_type === "auction.lot_dispatch.send_requested")!;
    const pendingSend = await readSend();
    assert.deepEqual(pendingSend.payload, { attempt_id: attemptId });
    const before = (await readDispatch()).status;
    await worker(tenantId);
    assert.deepEqual(await readSend(), pendingSend);
    assert.equal((await readDispatch()).status, before);
    assert.equal(mailer.messages.length, 0);

    now = new Date(Math.max(now.getTime(), pendingSend.created_at.getTime() + 1));
    const enabled = createAuctionLotOutboxConsumer({ ...ports, repository: outbox, send });
    const dueAt = new Date(now.getTime() + 1_000);
    await withTenantRls(client, tenantId, (tx) => tx.auctionLotDispatchOutbox.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: pendingSend.id } },
      data: { next_attempt_at: dueAt },
    }));
    await enabled(tenantId);
    assert.equal(mailer.messages.length, 0);
    assert.equal((await readSend()).next_attempt_at?.getTime(), dueAt.getTime());
    now = dueAt;
    await enabled(tenantId);
    const retry = await readSend();
    assert.equal((await readDispatch()).status, before);
    assert.equal(retry.status, "PENDING");
    assert.equal(retry.attempts, 1);
    assert.equal(retry.last_error_code, "lot_send_failed");
    assert.equal(retry.next_attempt_at?.getTime(), dueAt.getTime() + 60_000);
    assert.equal(retry.processed_at, null);

    now = retry.next_attempt_at!;
    await enabled(tenantId);
    await enabled(tenantId);
    assert.equal(mailer.messages.length, 1);
    assert.equal((await readDispatch()).status, "SENT");
    const sent = await readSend();
    assert.equal(sent.status, "COMPLETED");
    assert.equal(sent.attempts, 2);
    assert.deepEqual(sent.processed_at, now);
    assert.equal(sent.next_attempt_at, null);
    assert.equal(sent.last_error_code, null);

    const failBeforeProvider = await service.send(org, eventId, dispatch.id, {}, true);
    const findAttempt = (id: string) => withTenantRls(client, tenantId, (tx) => tx.auctionLotDispatchAttempt.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: tenantId, id } },
    }));
    const findRequest = async (id: string) => (await readOutbox()).find((row) =>
      row.event_type === "auction.lot_dispatch.send_requested" &&
      (row.payload as { attempt_id?: string } | null)?.attempt_id === id,
    )!;
    const last = await findRequest(failBeforeProvider.attemptId);
    await withTenantRls(client, tenantId, (tx) => tx.auctionLotDispatchOutbox.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: last.id } },
      data: { attempts: 2 },
    }));
    now = new Date(Math.max(now.getTime(), last.created_at.getTime() + 1));
    failNextReservation = true;
    await enabled(tenantId);
    assert.equal((await readDispatch()).status, "FAILED");
    const failed = await findRequest(failBeforeProvider.attemptId);
    assert.equal(failed.status, "FAILED");
    assert.equal(failed.attempts, 3);
    assert.equal(failed.last_error_code, "lot_send_failed");
    assert.equal((await findAttempt(failBeforeProvider.attemptId)).status, "FAILED");
    assert.equal(mailer.messages.length, 1);

    const uncertain = await service.send(org, eventId, dispatch.id, {}, true);
    const request = await findRequest(uncertain.attemptId);
    now = new Date(Math.max(now.getTime(), request.created_at.getTime() + 1));
    loseProviderResponse = true;
    await enabled(tenantId);
    assert.equal((await readDispatch()).status, "SENDING");
    assert.equal((await findRequest(uncertain.attemptId)).status, "FAILED");
    assert.equal((await findRequest(uncertain.attemptId)).last_error_code, "lot_send_requires_review");
    assert.equal((await findAttempt(uncertain.attemptId)).status, "PENDING");
    assert.equal((await findAttempt(uncertain.attemptId)).error_code, "lot_send_requires_review");
    assert.equal(await withTenantRls(client, tenantId, (tx) => tx.auctionLotDispatchToken.count({
      where: { tenant_id: tenantId, attempt_id: uncertain.attemptId, revoked_at: null },
    })), 2);
    await assert.rejects(() => service.send(org, eventId, dispatch.id), { reason: "lot_dispatch_not_ready" });
    await assert.rejects(() => service.send(org, eventId, dispatch.id, {}, true), { reason: "lot_dispatch_not_sent" });
    now = new Date(now.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
    await enabled(tenantId);
    assert.equal(mailer.messages.length, 2, "o e-mail com resposta perdida foi aceito uma única vez");

  });
});

test("T-P10 · uma volta reserva somente eventos da organização solicitada", async () => {
  await withAuctionPackageFixture(async (first) => {
    await withAuctionPackageFixture(async (second) => {
      const produce = async ({ client, org, repository, eventId, addAuctioneer, addLot }: typeof first) => {
        await addLot("001");
        const service = new AuctionLotDispatchService(repository, new RlsUserAccessScopeRepository(client));
        return service.create(org, eventId, { auctioneer_id: await addAuctioneer() });
      };
      const firstDispatch = await produce(first);
      const secondDispatch = await produce(second);
      const readSecond = () => withTenantRls(second.client, second.org.tenantId, (tx) =>
        tx.auctionLotDispatchOutbox.findFirstOrThrow({
          where: { tenant_id: second.org.tenantId, dispatch_id: secondDispatch.id },
        }));
      const otherBefore = await readSecond();
      const repository = new PrismaAuctionLotOutboxRepository(first.client);
      const now = new Date(Date.now() + 1_000);
      const claim = await repository.claim(first.org.tenantId, now, false);
      assert.equal(claim?.dispatchId, firstDispatch.id);
      assert.equal(claim?.tenantId, first.org.tenantId);
      assert.equal(await repository.claim(first.org.tenantId, now, false), undefined);
      assert.deepEqual(await readSecond(), otherBefore);
    });
  });
});
